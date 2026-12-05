import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";
import { CONFIG, SUMMARY_TREND_STATS, getProgressiveVus } from "../../config/env.js";
import { loadRunManifest } from "../../lib/data.js";
import { serviceMetrics, recordResponseMetrics } from "../../lib/metrics.js";
import { buildSummaryHandler } from "../../lib/summary.js";

http.setResponseCallback(http.expectedStatuses(200, 409));

const manifests = loadRunManifest();
const successfulMatches = new Counter("successful_matches_total");

const vus = getProgressiveVus();

export const options = {
  summaryTrendStats: SUMMARY_TREND_STATS,
  scenarios: {
    match_scarcity_contention: {
      executor: "per-vu-iterations",
      vus,
      iterations: 1,
      maxDuration: "30s",
    },
  },
};

export default function () {
  const { rideIds } = manifests[0];
  if (!rideIds?.length || rideIds.length < vus) {
    throw new Error(`Manifest must contain at least ${vus} seeded rideIds`);
  }

  const targetRideId = rideIds[__VU - 1];

  const res = http.post(`${CONFIG.matchBaseUrl}/matches/${targetRideId}`, null, {
    timeout: CONFIG.requestTimeout,
    tags: { service: "match-service", endpoint: "POST /matches/:rideId" },
  });

  recordResponseMetrics(res, serviceMetrics.matchLatency, { allow409: true });

  if (res.status === 200) {
    successfulMatches.add(1);
  }

  check(res, {
    "status is 200 or expected 409 conflict": (r) => r.status === 200 || r.status === 409,
  });
}

export const handleSummary = buildSummaryHandler("correctness-double-assign-match");
