import { SharedArray } from "k6/data";
import { CONFIG } from "../config/env.js";

// Isolated South Atlantic geographic test area centered at (-60.0, 0.0).
// All presets stay within +/-0.004 deg (~445m lat, ~222m lng) so pickup points
// are guaranteed to be within the match service's 3000m search radius of seeded drivers.
export const TEST_CENTER = {
  latitude: -60.0,
  longitude: 0.0,
};

export const TEST_ROUTE_PRESETS = [
  {
    name: "Test Zone Alpha -> Beta",
    pickupLatitude: -60.001,
    pickupLongitude: -0.001,
    dropoffLatitude: -59.996,
    dropoffLongitude: 0.004,
  },
  {
    name: "Test Zone Beta -> Gamma",
    pickupLatitude: -59.999,
    pickupLongitude: 0.001,
    dropoffLatitude: -60.004,
    dropoffLongitude: -0.004,
  },
  {
    name: "Test Zone Gamma -> Delta",
    pickupLatitude: -60.002,
    pickupLongitude: 0.002,
    dropoffLatitude: -59.997,
    dropoffLongitude: -0.002,
  },
  {
    name: "Test Zone Delta -> Alpha",
    pickupLatitude: -59.998,
    pickupLongitude: -0.002,
    dropoffLatitude: -60.003,
    dropoffLongitude: 0.003,
  },
];

export const TEST_LOCATION_PRESETS = [
  { name: "Test Zone Center", latitude: -60.0, longitude: 0.0 },
  { name: "Test Zone North", latitude: -59.998, longitude: 0.001 },
  { name: "Test Zone South", latitude: -60.002, longitude: -0.001 },
  { name: "Test Zone East", latitude: -60.001, longitude: 0.002 },
  { name: "Test Zone West", latitude: -59.999, longitude: -0.002 },
  { name: "Test Zone Hub", latitude: -60.0015, longitude: 0.0015 },
];

/**
 * Loads the run manifest JSON.
 * Uses import.meta.resolve() so paths resolve relative to performance-tests/lib/data.js
 * in both current and future k6 versions.
 */
export function loadRunManifest() {
  const resolvedPath =
    CONFIG.manifestPath ||
    (CONFIG.runId ? import.meta.resolve(`../.runs/${CONFIG.runId}.json`) : "");

  if (!resolvedPath) {
    throw new Error(
      "RUN_ID or MANIFEST_PATH is required (e.g., -e RUN_ID=<RUN_ID>)",
    );
  }

  return new SharedArray("run_manifest", function () {
    const raw = open(resolvedPath);
    const parsed = JSON.parse(raw);
    if (!parsed.runId || !parsed.runPrefix15) {
      throw new Error(`Invalid run manifest at ${resolvedPath}`);
    }
    return [parsed];
  });
}

export function buildScopedUuid(prefix15, vu, iter) {
  const p8 = prefix15.slice(0, 8);
  const p4 = prefix15.slice(8, 12);
  const p3 = prefix15.slice(12, 15);
  const vuHex3 = (Math.floor(vu) % 4096).toString(16).padStart(3, "0");
  const iterHex12 = Math.floor(iter).toString(16).padStart(12, "0").slice(-12);
  return `${p8}-${p4}-4${p3}-8${vuHex3}-${iterHex12}`;
}

export function jitterCoordinate(base, maxOffset = 0.003) {
  const offset = (Math.random() * 2 - 1) * maxOffset;
  return Number((base + offset).toFixed(6));
}

export function pickRoute(index) {
  return TEST_ROUTE_PRESETS[index % TEST_ROUTE_PRESETS.length];
}

export function pickLocation(index) {
  return TEST_LOCATION_PRESETS[index % TEST_LOCATION_PRESETS.length];
}
