import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createClient } from "redis";
import { resolveTargetUrls, validateRunId, isValidUuid } from "./env-loader.mjs";

const {
  locationServiceUrl: LOCATION_URL,
  rideServiceUrl: RIDE_URL,
  redisUrl: REDIS_URL,
} = resolveTargetUrls();

const DRIVER_GEO_KEY = "drivers:geo";
const TEST_CENTER = { latitude: -60.0, longitude: 0.0 };
const ISOLATION_RADIUS_METERS = 50000;
const MAX_SEED_DRIVERS = 1000;
const MAX_SEED_RIDES = 1000;

const TEST_COORDS = [
  { latitude: -60.0, longitude: 0.0 },
  { latitude: -59.998, longitude: 0.001 },
  { latitude: -60.002, longitude: -0.001 },
  { latitude: -60.001, longitude: 0.002 },
  { latitude: -59.999, longitude: -0.002 },
  { latitude: -60.0015, longitude: 0.0015 },
];

function parseNonNegativeInt(raw, flagName, max) {
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0 || num > max) {
    throw new Error(`${flagName} must be a non-negative integer <= ${max} (got "${raw}").`);
  }
  return num;
}

function parseArgs(argv) {
  const args = { drivers: 20, rides: 0, runId: null };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--drivers") {
      if (!argv[i + 1]) throw new Error("--drivers requires a value.");
      args.drivers = parseNonNegativeInt(argv[++i], "--drivers", MAX_SEED_DRIVERS);
    } else if (argv[i] === "--rides") {
      if (!argv[i + 1]) throw new Error("--rides requires a value.");
      args.rides = parseNonNegativeInt(argv[++i], "--rides", MAX_SEED_RIDES);
    } else if (argv[i] === "--run-id") {
      if (!argv[i + 1]) throw new Error("--run-id requires a value.");
      args.runId = validateRunId(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  return args;
}

function buildScopedUuid(prefix15, index) {
  const p8 = prefix15.slice(0, 8);
  const p4 = prefix15.slice(8, 12);
  const p3 = prefix15.slice(12, 15);
  const iterHex12 = Math.floor(index).toString(16).padStart(12, "0").slice(-12);
  return `${p8}-${p4}-4${p3}-8000-${iterHex12}`;
}

async function verifyIsolatedTestZone() {
  const redis = createClient({
    url: REDIS_URL,
    socket: { connectTimeout: 5000 },
  });

  try {
    await redis.connect();
    const existingMembers = await redis.geoSearch(
      DRIVER_GEO_KEY,
      { longitude: TEST_CENTER.longitude, latitude: TEST_CENTER.latitude },
      { radius: ISOLATION_RADIUS_METERS, unit: "m" },
    );

    if (existingMembers.length > 0) {
      throw new Error(
        `Preflight isolation check failed: found ${existingMembers.length} existing driver(s) in ${DRIVER_GEO_KEY} within ${ISOLATION_RADIUS_METERS}m of (${TEST_CENTER.latitude}, ${TEST_CENTER.longitude}). Aborting before any writes.`,
      );
    }
  } finally {
    await redis.quit().catch(() => {});
  }
}

async function jsonRequest(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`${options.method || "GET"} ${url} failed (${res.status}): ${JSON.stringify(body)}`);
  }
  return body;
}

function persistManifest(manifestPath, manifest) {
  const tempPath = `${manifestPath}.tmp`;

  fs.writeFileSync(tempPath, JSON.stringify(manifest, null, 2), {
    flag: "w",
  });

  fs.renameSync(tempPath, manifestPath);
}

async function main() {
  const { drivers, rides, runId: customRunId } = parseArgs(process.argv);

  // Fail-closed preflight check: must pass before any manifest, DB, or Redis writes.
  await verifyIsolatedTestZone();

  const runId = validateRunId(
    customRunId || `perf-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomBytes(2).toString("hex")}`,
  );
  const runPrefix15 = crypto.createHash("sha256").update(runId).digest("hex").slice(0, 15);
  const riderUuidLikePattern = `${runPrefix15.slice(0, 8)}-${runPrefix15.slice(8, 12)}-4${runPrefix15.slice(12, 15)}-8%`;

  const runsDir = path.resolve(process.cwd(), ".runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const manifestPath = path.join(runsDir, `${runId}.json`);

  const manifest = {
    runId,
    runPrefix15,
    riderUuidLikePattern,
    testCenter: TEST_CENTER,
    createdAt: new Date().toISOString(),
    driverIds: [],
    rideIds: [],
  };

  // Atomic create-only write: never overwrite an existing manifest for the same run ID.
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { flag: "wx" });

  for (let i = 0; i < drivers; i++) {
    const driverName = `[${runId}] Driver ${i + 1}`.slice(0, 100);
    const vehicleType = i % 2 === 0 ? "CAR" : "BIKE";
    const created = await jsonRequest(`${LOCATION_URL}/drivers`, {
      method: "POST",
      body: JSON.stringify({ name: driverName, vehicleType }),
    });
    const driverId = created?.data?.id;
    if (!isValidUuid(driverId)) {
      throw new Error(`POST /drivers returned invalid driver ID: ${driverId}`);
    }

    // Persist immediately after creation, before status/location requests.
    manifest.driverIds.push(driverId);
    persistManifest(manifestPath, manifest);

    await jsonRequest(`${LOCATION_URL}/drivers/${driverId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "AVAILABLE" }),
    });

    const base = TEST_COORDS[i % TEST_COORDS.length];
    const jitterLat = Number((base.latitude + ((i % 5) - 2) * 0.0005).toFixed(6));
    const jitterLng = Number((base.longitude + ((i % 5) - 2) * 0.0005).toFixed(6));

    await jsonRequest(`${LOCATION_URL}/drivers/${driverId}/location`, {
      method: "PATCH",
      body: JSON.stringify({ latitude: jitterLat, longitude: jitterLng }),
    });
  }

  for (let i = 0; i < rides; i++) {
    const base = TEST_COORDS[i % TEST_COORDS.length];
    const riderId = buildScopedUuid(runPrefix15, i + 1);
    const created = await jsonRequest(`${RIDE_URL}/rides`, {
      method: "POST",
      body: JSON.stringify({
        riderId,
        pickupLatitude: base.latitude,
        pickupLongitude: base.longitude,
        dropoffLatitude: Number((base.latitude + 0.005).toFixed(6)),
        dropoffLongitude: Number((base.longitude + 0.005).toFixed(6)),
      }),
    });
    const rideId = created?.data?.id;
    if (!isValidUuid(rideId)) {
      throw new Error(`POST /rides returned invalid ride ID: ${rideId}`);
    }

    // Persist immediately after creation before continuing.
    manifest.rideIds.push(rideId);
    persistManifest(manifestPath, manifest);
  }

  console.log("Seed completed:");
  console.log(`  RUN_ID=${runId}`);
  console.log(`  RUN_PREFIX15=${runPrefix15}`);
  console.log(`  MANIFEST_PATH=.runs/${runId}.json`);
  console.log(`  Test zone: (${TEST_CENTER.latitude}, ${TEST_CENTER.longitude})`);
  console.log(`  Seeded drivers: ${manifest.driverIds.length}`);
  console.log(`  Seeded rides:   ${manifest.rideIds.length}`);
}

main().catch((err) => {
  console.error("Seed failed:", err.message);
  process.exit(1);
});
