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
const EXPECTED_LOCATION_DB = "location_db";
const EXPECTED_RIDE_DB = "ride_db";
const DRIVER_GEO_KEY = "drivers:geo";

const {
  locationDbUrl: LOCATION_DB_URL,
  rideDbUrl: RIDE_DB_URL,
  redisUrl: REDIS_URL,
} = resolveTargetUrls();

function parseArgs(argv) {
  const args = { runId: null, dryRun: process.env.DRY_RUN === "true" };

  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--run-id") {
      if (args.runId || !argv[i + 1] || argv[i + 1].startsWith("--")) {
        throw new Error("Invalid or duplicate --run-id argument.");
      }
      args.runId = argv[++i];
    } else if (argv[i] === "--dry-run") {
      args.dryRun = true;
    } else {
      throw new Error(`Unsupported argument: ${argv[i]}`);
    }
  }

  return args;
}

function validateManifest(manifest, expectedRunId) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Malformed manifest: expected JSON object.");
  }

  if (manifest.runId !== expectedRunId) {
    throw new Error("Manifest RUN_ID mismatch.");
  }

  if (!isValidRiderPattern(manifest.riderUuidLikePattern)) {
    throw new Error("Invalid rider UUID pattern in manifest.");
  }

  for (const field of ["driverIds", "rideIds"]) {
    const ids = manifest[field];

    if (!Array.isArray(ids) || !ids.every(isValidUuid)) {
      throw new Error(`Malformed manifest: ${field} must contain valid UUIDs.`);
    }

    if (new Set(ids).size !== ids.length) {
      throw new Error(`Malformed manifest: duplicate IDs in ${field}.`);
    }
  }
}

async function assertDatabaseIdentity(pool, expectedName) {
  const result = await pool.query("SELECT current_database() AS name");
  const actualName = result.rows[0]?.name;

  if (actualName !== expectedName) {
    throw new Error(
      `Database safety check failed: expected ${expectedName}, connected to ${actualName}.`,
    );
  }
}

async function assertNoExternalRideReferences(
  ridePool,
  driverIds,
  scopedRideIds,
) {
  if (driverIds.length === 0) return;

  const result = await ridePool.query(
    `SELECT id, driver_id
     FROM rides
     WHERE driver_id = ANY($1::uuid[])
       AND NOT (id = ANY($2::uuid[]))
     LIMIT 10`,
    [driverIds, scopedRideIds],
  );

  if (result.rows.length > 0) {
    throw new Error(
      `Cleanup aborted: ${result.rows.length} or more rides outside this run reference test drivers. No deletion performed.`,
    );
  }
}

async function main() {
  const { runId: rawRunId, dryRun } = parseArgs(process.argv);

  if (!rawRunId) {
    throw new Error("--run-id <RUN_ID> is required. Refusing unrestricted cleanup.");
  }

  const runId = validateRunId(rawRunId);
  const manifestPath = path.resolve(process.cwd(), ".runs", `${runId}.json`);

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Run manifest not found: ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  validateManifest(manifest, runId);

  const driverIds = manifest.driverIds;
  const manifestRideIds = manifest.rideIds;
  const riderPattern = manifest.riderUuidLikePattern;

  const locationPool = new Pool({ connectionString: LOCATION_DB_URL });
  const ridePool = new Pool({ connectionString: RIDE_DB_URL });
  const redis = createClient({ url: REDIS_URL });

  try {
    await Promise.all([
      assertDatabaseIdentity(locationPool, EXPECTED_LOCATION_DB),
      assertDatabaseIdentity(ridePool, EXPECTED_RIDE_DB),
      redis.connect(),
    ]);

    const rideRowsRes = await ridePool.query(
      `SELECT id
       FROM rides
       WHERE id = ANY($1::uuid[])
          OR rider_id::text LIKE $2`,
      [manifestRideIds, riderPattern],
    );

    const scopedRideIds = rideRowsRes.rows.map((row) => row.id);

    await assertNoExternalRideReferences(
      ridePool,
      driverIds,
      scopedRideIds,
    );

    let scopedOutboxCount = 0;

    if (scopedRideIds.length > 0) {
      const outboxRes = await ridePool.query(
        `SELECT COUNT(*)::int AS cnt
         FROM outbox_events
         WHERE aggregate_id = ANY($1::uuid[])`,
        [scopedRideIds],
      );

      scopedOutboxCount = outboxRes.rows[0]?.cnt ?? 0;
    }

    let scopedDriverCount = 0;

    if (driverIds.length > 0) {
      const driverRes = await locationPool.query(
        `SELECT COUNT(*)::int AS cnt
         FROM drivers
         WHERE id = ANY($1::uuid[])`,
        [driverIds],
      );

      scopedDriverCount = driverRes.rows[0]?.cnt ?? 0;
    }

    let redisMemberCount = 0;

    if (driverIds.length > 0) {
      const positions = await redis.geoPos(DRIVER_GEO_KEY, driverIds);
      redisMemberCount = positions.filter((position) => position !== null).length;
    }

    console.log(`Cleanup scope for RUN_ID=${runId} (${dryRun ? "DRY-RUN" : "LIVE"}):`);
    console.log(`  Database identity checks:      PASSED`);
    console.log(`  External ride reference check: PASSED`);
    console.log(`  ride_db.outbox_events:         ${scopedOutboxCount}`);
    console.log(`  ride_db.rides:                 ${scopedRideIds.length}`);
    console.log(`  location_db.drivers:           ${scopedDriverCount}`);
    console.log(`  Redis GEO members:             ${redisMemberCount}`);

    if (dryRun) {
      console.log("Dry-run complete. No records were modified or deleted.");
      return;
    }

    // PostgreSQL and Redis do not share a distributed transaction.
    // Each database is protected by its own transaction.

    if (scopedRideIds.length > 0) {
      const client = await ridePool.connect();

      try {
        await client.query("BEGIN");

        await client.query(
          `DELETE FROM outbox_events
           WHERE aggregate_id = ANY($1::uuid[])`,
          [scopedRideIds],
        );

        await client.query(
          `DELETE FROM rides
           WHERE id = ANY($1::uuid[])`,
          [scopedRideIds],
        );

        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    if (driverIds.length > 0) {
      const client = await locationPool.connect();

      try {
        await client.query("BEGIN");

        await client.query(
          `DELETE FROM drivers
           WHERE id = ANY($1::uuid[])`,
          [driverIds],
        );

        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }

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

main().catch((error) => {
  console.error("Cleanup failed:", error.message);
  process.exitCode = 1;
});


