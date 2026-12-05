import fs from "node:fs";
import path from "node:path";

const SAFE_RUN_ID_REGEX = /^[a-zA-Z0-9_-]{3,80}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RIDER_PATTERN_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8%$/;

export function validateRunId(runId) {
  if (typeof runId !== "string" || !SAFE_RUN_ID_REGEX.test(runId)) {
    throw new Error(
      `Invalid RUN_ID "${runId}". Must match ${SAFE_RUN_ID_REGEX} (no path separators, traversal, or special characters).`,
    );
  }
  return runId;
}

export function isValidUuid(value) {
  return typeof value === "string" && UUID_REGEX.test(value);
}

export function isValidRiderPattern(pattern) {
  return typeof pattern === "string" && RIDER_PATTERN_REGEX.test(pattern);
}

function parseDotEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const parsed = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(trimmed);
    if (match) {
      parsed[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
  return parsed;
}

export function assertLocalTarget(urlString, label) {
  if (process.env.ALLOW_REMOTE === "true") {
    return urlString;
  }
  const hostname = new URL(urlString).hostname.toLowerCase();
  if (!["localhost", "127.0.0.1", "::1"].includes(hostname)) {
    throw new Error(
      `Refusing non-local ${label} (${urlString}). Set ALLOW_REMOTE=true to override.`,
    );
  }
  return urlString;
}

export function resolveTargetUrls() {
  const repoRoot = path.resolve(process.cwd(), "..");
  const locationEnv = parseDotEnvFile(path.join(repoRoot, "location-service", ".env"));
  const rideEnv = parseDotEnvFile(path.join(repoRoot, "ride-service", ".env"));

  const locationServiceUrl = assertLocalTarget(
    process.env.LOCATION_SERVICE_URL || "http://localhost:3001",
    "LOCATION_SERVICE_URL",
  );
  const rideServiceUrl = assertLocalTarget(
    process.env.RIDE_SERVICE_URL || "http://localhost:3002",
    "RIDE_SERVICE_URL",
  );
  const locationDbUrl = assertLocalTarget(
    process.env.LOCATION_DATABASE_URL ||
      locationEnv.DATABASE_URL ||
      "postgresql://postgres:postgres@localhost:5432/location_db",
    "LOCATION_DATABASE_URL",
  );
  const rideDbUrl = assertLocalTarget(
    process.env.RIDE_DATABASE_URL ||
      rideEnv.DATABASE_URL ||
      "postgresql://postgres:postgres@localhost:5432/ride_db",
    "RIDE_DATABASE_URL",
  );
  const redisUrl = assertLocalTarget(
    process.env.REDIS_URL ||
      locationEnv.REDIS_URL ||
      rideEnv.REDIS_URL ||
      "redis://localhost:6379",
    "REDIS_URL",
  );

  return {
    locationServiceUrl,
    rideServiceUrl,
    locationDbUrl,
    rideDbUrl,
    redisUrl,
  };
}

