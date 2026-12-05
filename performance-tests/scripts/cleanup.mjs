
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { createClient } from "redis";

import {
  resolveTargetUrls,
  validateRunId,
  isValidUuid,
  isValidRiderPattern,
} from "./env-loader.mjs";

const { Pool } = pg;

const {
  locationDbUrl: LOCATION_DB_URL,
  rideDbUrl: RIDE_DB_URL,
  redisUrl: REDIS_URL,
} = resolveTargetUrls();

const DRIVER_GEO_KEY = "drivers:geo";

function parseArgs(argv) {
  const args = { runId: null, dryRun: false };

  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--run-id" && argv[i + 1]) {
      args.runId = argv[++i];
    } else if (argv[i] === "--dry-run") {
      args.dryRun = true;
    } else {
      throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
    }
  }

  if (process.env.DRY_RUN === "true") {
    args.dryRun = true;
  }

  return args;
}

function validateManifest(manifest, expectedRunId) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Malformed manifest: expected JSON object.");
  }

  if (manifest.runId !== expectedRunId) {
    throw new Error("Manifest runId mismatch.");
  }

  if (!isValidRiderPattern(manifest.riderUuidLikePattern)) {
    throw new Error("Malformed manifest: invalid riderUuidLikePattern.");
  }

  if (
    !Array.isArray(manifest.driverIds) ||
    !manifest.driverIds.every(isValidUuid) ||
    new Set(manifest.driverIds).size !== manifest.driverIds.length
  ) {
    throw new Error("Malformed manifest: driverIds must contain unique valid UUIDs.");
  }

  if (
    !Array.isArray(manifest.rideIds) ||
    !manifest.rideIds.every(isValidUuid) ||
    new Set(manifest.rideIds).size !== manifest.rideIds.length
  ) {
    throw new Error("Malformed manifest: rideIds must contain unique valid UUIDs.");
  }
}

async function main() {
  const { runId: rawRunId, dryRun } = parseArgs(process.argv);

  if (!rawRunId) {
    throw new Error("--run-id <RUN_ID> is required. Refusing unrestricted cleanup.");
  }

  const runId = validateRunId(rawRunId);

  const manifestPath = path.resolve(
    process.cwd(),
    ".runs",
    `${runId}.json`,
  );

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Run manifest not found at ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  validateManifest(manifest, runId);

  const driverIds = manifest.driverIds;
  const manifestRideIds = manifest.rideIds;
  const riderPattern = manifest.riderUuidLikePattern;

  const locationPool = new Pool({
    connectionString: LOCATION_DB_URL,
  });

  const ridePool = new Pool({
    connectionString: RIDE_DB_URL,
  });

  const redis = createClient({
    url: REDIS_URL,
  });

  try {
    await redis.connect();

    // 1. Identify rides belonging to this run.
    const rideRowsRes = await ridePool.query(
      `
      SELECT id
      FROM rides
      WHERE id = ANY($1::uuid[])
         OR rider_id::text LIKE $2
      `,
      [manifestRideIds, riderPattern],
    );

    const scopedRideIds = rideRowsRes.rows.map((r) => r.id);

    // 2. Check whether test drivers are referenced by rides outside this run.
    const externalDriverReferencesRes = await ridePool.query(
      `
      SELECT id, driver_id, status
      FROM rides
      WHERE driver_id = ANY($1::uuid[])
        AND NOT (
          id = ANY($2::uuid[])
          OR rider_id::text LIKE $3
        )
      `,
      [driverIds, scopedRideIds, riderPattern],
    );

    if (externalDriverReferencesRes.rows.length > 0) {
      throw new Error(
        `Cleanup blocked: ${externalDriverReferencesRes.rows.length} external ride(s) reference test drivers. No records were deleted.`,
      );
    }

    // 3. Count outbox events belonging to scoped rides.
    let scopedOutboxCount = 0;

    if (scopedRideIds.length > 0) {
      const outboxRes = await ridePool.query(
        `
        SELECT COUNT(*)::int AS cnt
        FROM outbox_events
        WHERE aggregate_id = ANY($1::uuid[])
        `,
        [scopedRideIds],
      );

      scopedOutboxCount = outboxRes.rows[0]?.cnt ?? 0;
    }

    // 4. Count drivers belonging to this run.
    let scopedDriverCount = 0;

    if (driverIds.length > 0) {
      const driverRes = await locationPool.query(
        `
        SELECT COUNT(*)::int AS cnt
        FROM drivers
        WHERE id = ANY($1::uuid[])
        `,
        [driverIds],
      );

      scopedDriverCount = driverRes.rows[0]?.cnt ?? 0;
    }

    // 5. Count Redis GEO members belonging to this run.
    let redisMemberCount = 0;

    if (driverIds.length > 0) {
      const positions = await redis.geoPos(
        DRIVER_GEO_KEY,
        driverIds,
      );

      redisMemberCount = positions.filter((p) => p !== null).length;
    }

    console.log(
      `Cleanup scope for RUN_ID=${runId} (${dryRun ? "DRY-RUN" : "LIVE"}):`,
    );

    console.log(`  ride_db.outbox_events to delete: ${scopedOutboxCount}`);
    console.log(`  ride_db.rides to delete:         ${scopedRideIds.length}`);
    console.log(`  location_db.drivers to delete:   ${scopedDriverCount}`);
    console.log(`  Redis ${DRIVER_GEO_KEY} members to ZREM: ${redisMemberCount}`);

    if (dryRun) {
      console.log("Dry-run complete. No records were modified or deleted.");
      return;
    }

    // 6. Delete scoped rides and outbox events transactionally.
    if (scopedRideIds.length > 0) {
      const client = await ridePool.connect();

      try {
        await client.query("BEGIN");

        await client.query(
          `
          DELETE FROM outbox_events
          WHERE aggregate_id = ANY($1::uuid[])
          `,
          [scopedRideIds],
        );

        await client.query(
          `
          DELETE FROM rides
          WHERE id = ANY($1::uuid[])
          `,
          [scopedRideIds],
        );

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    // 7. Delete only manifest-owned drivers and Redis members.
    if (driverIds.length > 0) {
      await locationPool.query(
        `
        DELETE FROM drivers
        WHERE id = ANY($1::uuid[])
        `,
        [driverIds],
      );

      await redis.zRem(DRIVER_GEO_KEY, driverIds);
    }

    console.log(`Scoped cleanup completed for RUN_ID=${runId}.`);
  } finally {
    if (redis.isOpen) {
      await redis.quit().catch(() => {});
    }

    await locationPool.end().catch(() => {});
    await ridePool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error("Cleanup failed:", err.message);
  process.exit(1);
});
