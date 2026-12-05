
import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";
import {
  CONFIG,
  SUMMARY_TREND_STATS,
  getProgressiveVus,
} from "../../config/env.js";
import { loadRunManifest } from "../../lib/data.js";
import {
  serviceMetrics,
  recordResponseMetrics,
} from "../../lib/metrics.js";
import { buildSummaryHandler } from "../../lib/summary.js";

http.setResponseCallback(http.expectedStatuses(200, 409));

const manifests = loadRunManifest();

const successfulSameDriverAssignments = new Counter(
  "successful_same_driver_assignments_total",
);
const successfulSameRideAssignments = new Counter(
  "successful_same_ride_assignments_total",
);

const vus = getProgressiveVus();

export const options = {
  summaryTrendStats: SUMMARY_TREND_STATS,

  thresholds: {
    successful_same_driver_assignments_total: ["count==1"],
    successful_same_ride_assignments_total: ["count==1"],
  },

  scenarios: {
    // Multiple distinct rides competing for the same driver.
    same_driver_contention: {
      executor: "per-vu-iterations",
      vus,
      iterations: 1,
      maxDuration: "30s",
      exec: "sameDriverContention",
      startTime: "0s",
    },

    // Multiple distinct drivers competing for the same ride.
    same_ride_contention: {
      executor: "per-vu-iterations",
      vus,
      iterations: 1,
      maxDuration: "30s",
      exec: "sameRideContention",
      startTime: "5s",
    },
  },
};

function getManifest() {
  const manifest = manifests[0];

  if (
    !manifest ||
    !Array.isArray(manifest.driverIds) ||
    !Array.isArray(manifest.rideIds)
  ) {
    throw new Error("Manifest must contain driverIds and rideIds arrays.");
  }

  return manifest;
}

export function sameDriverContention() {
  const { driverIds, rideIds } = getManifest();

  if (driverIds.length < 1 || rideIds.length < vus) {
    throw new Error(
      `Same-driver contention requires at least 1 driver and ${vus} rides.`,
    );
  }

  const targetDriverId = driverIds[0];
  const targetRideId = rideIds[__VU - 1];

  const res = http.patch(
    `${CONFIG.rideBaseUrl}/rides/${targetRideId}/assign`,
    JSON.stringify({ driverId: targetDriverId }),
    {
      headers: { "Content-Type": "application/json" },
      timeout: CONFIG.requestTimeout,
      tags: {
        service: "ride-service",
        endpoint: "PATCH /rides/:id/assign",
        contention: "same-driver",
      },
    },
  );

  recordResponseMetrics(res, serviceMetrics.rideLatency, {
    allow409: true,
  });

  if (res.status === 200) {
    successfulSameDriverAssignments.add(1);
  }

  check(res, {
    "same-driver contention: 200 or expected 409": (r) =>
      r.status === 200 || r.status === 409,
  });
}

export function sameRideContention() {
  const { driverIds, rideIds } = getManifest();

  if (driverIds.length < vus + 1 || rideIds.length < vus + 1) {
    throw new Error(
      `Same-ride contention requires at least ${vus + 1} drivers and ${vus + 1} rides.`,
    );
  }

  // Use a fresh ride and fresh drivers, disjoint from sameDriverContention.
  const targetRideId = rideIds[vus];
  const targetDriverId = driverIds[__VU];

  const res = http.patch(
    `${CONFIG.rideBaseUrl}/rides/${targetRideId}/assign`,
    JSON.stringify({ driverId: targetDriverId }),
    {
      headers: { "Content-Type": "application/json" },
      timeout: CONFIG.requestTimeout,
      tags: {
        service: "ride-service",
        endpoint: "PATCH /rides/:id/assign",
        contention: "same-ride",
      },
    },
  );

  recordResponseMetrics(res, serviceMetrics.rideLatency, {
    allow409: true,
  });

  if (res.status === 200) {
    successfulSameRideAssignments.add(1);
  }

  check(res, {
    "same-ride contention: 200 or expected 409": (r) =>
      r.status === 200 || r.status === 409,
  });
}

export const handleSummary = buildSummaryHandler(
  "correctness-double-assign-direct",
);
