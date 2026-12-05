export const SUMMARY_TREND_STATS = ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"];

function assertLocalUrl(url, label) {
  if (__ENV.ALLOW_REMOTE === "true") {
    return url;
  }
  const match = /^https?:\/\/([^/:]+)/i.exec(url);
  const host = match ? match[1].toLowerCase() : "";
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
    throw new Error(
      `Refusing non-local ${label} (${url}). Set ALLOW_REMOTE=true to override.`,
    );
  }
  return url;
}

export const CONFIG = {
  locationBaseUrl: assertLocalUrl(__ENV.LOCATION_SERVICE_URL || "http://localhost:3001", "LOCATION_SERVICE_URL"),
  rideBaseUrl: assertLocalUrl(__ENV.RIDE_SERVICE_URL || "http://localhost:3002", "RIDE_SERVICE_URL"),
  matchBaseUrl: assertLocalUrl(__ENV.MATCH_SERVICE_URL || "http://localhost:3003", "MATCH_SERVICE_URL"),
  runId: __ENV.RUN_ID || "",
  manifestPath: __ENV.MANIFEST_PATH || "",
  requestTimeout: __ENV.REQUEST_TIMEOUT || "10s",
  defaultRadius: Number(__ENV.SEARCH_RADIUS || 3000),
  maxRidesPerVu: Number(__ENV.MAX_RIDES_PER_VU || 500),
};

export function getProgressiveVus() {
  const vus = Number(__ENV.VUS || 1);
  if (!Number.isFinite(vus) || vus < 1) {
    return 1;
  }
  return Math.floor(vus);
}

export function getDuration(fallback = "30s") {
  return __ENV.DURATION || fallback;
}
