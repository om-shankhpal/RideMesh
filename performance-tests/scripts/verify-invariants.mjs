
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import {
  resolveTargetUrls,
  validateRunId,
  isValidUuid,
  isValidRiderPattern,
} from "./env-loader.mjs";

const { Pool } = pg;
const { rideDbUrl: RIDE_DB_URL } = resolveTargetUrls();

function parseArgs(argv) {
  const args = { runId: null };

  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--run-id" && argv[i + 1]) {
      args.runId = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
    }
  }

  return args;
}

function validateManifest(manifest, expectedRunId) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Malformed manifest: expected JSON object.");
  }

  if (manifest.runId !== expectedRunId) {
    throw new Error(
      `Manifest runId mismatch: expected "${expectedRunId}", got "${manifest.runId}".`,
    );
  }

  if (!isValidRiderPattern(manifest.riderUuidLikePattern)) {
    throw new Error("Malformed manifest: invalid riderUuidLikePattern.");
  }

  if (!Array.isArray(manifest.rideIds) || !manifest.rideIds.every(isValidUuid)) {
    throw new Error("Malformed manifest: rideIds must be an array of valid UUIDs.");
  }

  if (!Array.isArray(manifest.driverIds) || !manifest.driverIds.every(isValidUuid)) {
    throw new Error("Malformed manifest: driverIds must be an array of valid UUIDs.");
  }

  const expectedPrefix = manifest.runPrefix15;

  if (
    typeof expectedPrefix !== "string" ||
    !/^[a-f0-9]{15}$/.test(expectedPrefix) ||
    manifest.riderUuidLikePattern !==
      `${expectedPrefix.slice(0, 8)}-${expectedPrefix.slice(8, 12)}-4${expectedPrefix.slice(12, 15)}-8%`
  ) {
    throw new Error("Malformed manifest: runPrefix15 and rider pattern do not match.");
  }
}

async function main() {
  const { runId: rawRunId } = parseArgs(process.argv);

  if (!rawRunId) {
    throw new Error("--run-id <RUN_ID> is required.");
  }

  const runId = validateRunId(rawRunId);
  const manifestPath = path.resolve(process.cwd(), ".runs", `${runId}.json`);

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Run manifest not found at ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  validateManifest(manifest, runId);

  const ridePool = new Pool({ connectionString: RIDE_DB_URL });

  try {
    const globalDuplicateActiveDrivers = await ridePool.query(`
      SELECT driver_id, COUNT(*)::int AS active_ride_count
      FROM rides
      WHERE driver_id IS NOT NULL
        AND status IN ('MATCHED', 'IN_PROGRESS')
      GROUP BY driver_id
      HAVING COUNT(*) > 1
    `);

    const runOrphanMatchedRides = await ridePool.query(
      `
      SELECT id, status
      FROM rides
      WHERE (id = ANY($1::uuid[]) OR rider_id::text LIKE $2)
        AND status IN ('MATCHED', 'IN_PROGRESS')
        AND driver_id IS NULL
      `,
      [manifest.rideIds, manifest.riderUuidLikePattern],
    );

    const runDuplicateDrivers = await ridePool.query(
      `
      SELECT driver_id, COUNT(*)::int AS active_ride_count
      FROM rides
      WHERE (id = ANY($1::uuid[]) OR rider_id::text LIKE $2)
        AND driver_id IS NOT NULL
        AND status IN ('MATCHED', 'IN_PROGRESS')
      GROUP BY driver_id
      HAVING COUNT(*) > 1
      `,
      [manifest.rideIds, manifest.riderUuidLikePattern],
    );

    const rideStatusRes = await ridePool.query(
      `
      SELECT status, COUNT(*)::int AS count
      FROM rides
      WHERE id = ANY($1::uuid[]) OR rider_id::text LIKE $2
      GROUP BY status
      `,
      [manifest.rideIds, manifest.riderUuidLikePattern],
    );

    const outboxRes = await ridePool.query(
      `
      SELECT oe.status, COUNT(*)::int AS count
      FROM outbox_events oe
      JOIN rides r ON r.id = oe.aggregate_id
      WHERE r.id = ANY($1::uuid[]) OR r.rider_id::text LIKE $2
      GROUP BY oe.status
      `,
      [manifest.rideIds, manifest.riderUuidLikePattern],
    );

    const report = {
      checkedAt: new Date().toISOString(),
      runId,
      invariantsPassed:
        globalDuplicateActiveDrivers.rows.length === 0 &&
        runDuplicateDrivers.rows.length === 0 &&
        runOrphanMatchedRides.rows.length === 0,
      globalDuplicateActiveDrivers: globalDuplicateActiveDrivers.rows,
      runDuplicateDrivers: runDuplicateDrivers.rows,
      runOrphanMatchedRides: runOrphanMatchedRides.rows,
      rideStatusCounts: rideStatusRes.rows,
      outboxStatusCounts: outboxRes.rows,
    };

    const rawDir = path.resolve(process.cwd(), "reports", "raw");
    fs.mkdirSync(rawDir, { recursive: true });

    fs.writeFileSync(
      path.join(rawDir, "concurrency-invariants.json"),
      JSON.stringify(report, null, 2),
    );

    console.log(`Database Invariant Verification (RUN_ID=${runId}):`);
    console.log(`  Global duplicate active drivers: ${report.globalDuplicateActiveDrivers.length}`);
    console.log(`  Run duplicate active drivers:    ${report.runDuplicateDrivers.length}`);
    console.log(`  Run orphan matched rides:        ${report.runOrphanMatchedRides.length}`);
    console.log(`  Invariants Passed:               ${report.invariantsPassed}`);
    console.log("  Run ride statuses:", report.rideStatusCounts);
    console.log("  Run outbox statuses:", report.outboxStatusCounts);

    if (!report.invariantsPassed) {
      process.exitCode = 1;
    }
  } finally {
    await ridePool.end();
  }
}

main().catch((err) => {
  console.error("Invariant verification failed:", err.message);
  process.exit(1);
});
