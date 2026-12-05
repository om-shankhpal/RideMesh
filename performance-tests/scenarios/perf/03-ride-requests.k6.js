import http from "k6/http";
import { check, sleep } from "k6";
import { CONFIG, SUMMARY_TREND_STATS, getProgressiveVus, getDuration } from "../../config/env.js";
import {
  loadRunManifest,
  buildScopedUuid,
  pickRoute,
  jitterCoordinate,
} from "../../lib/data.js";
import { serviceMetrics, recordResponseMetrics } from "../../lib/metrics.js";
import { buildSummaryHandler } from "../../lib/summary.js";

const manifests = loadRunManifest();

export const options = {
  vus: getProgressiveVus(),
  duration: getDuration("30s"),
  summaryTrendStats: SUMMARY_TREND_STATS,
};

export default function () {
  if (__ITER >= CONFIG.maxRidesPerVu) {
    sleep(0.5);
    return;
  }

  const runPrefix15 = manifests[0].runPrefix15;
  const route = pickRoute(__VU + __ITER);
  const riderId = buildScopedUuid(runPrefix15, __VU, __ITER + 1);

  const payload = JSON.stringify({
    riderId,
    pickupLatitude: jitterCoordinate(route.pickupLatitude, 0.002),
    pickupLongitude: jitterCoordinate(route.pickupLongitude, 0.002),
    dropoffLatitude: jitterCoordinate(route.dropoffLatitude, 0.002),
    dropoffLongitude: jitterCoordinate(route.dropoffLongitude, 0.002),
  });

  const res = http.post(`${CONFIG.rideBaseUrl}/rides`, payload, {
    headers: { "Content-Type": "application/json" },
    timeout: CONFIG.requestTimeout,
    tags: { service: "ride-service", endpoint: "POST /rides" },
  });

  recordResponseMetrics(res, serviceMetrics.rideLatency);
  serviceMetrics.dbQueryEndpointLatency.add(res.timings.duration);

  check(res, {
    "status is 201": (r) => r.status === 201,
  });

  sleep(0.1);
}

export const handleSummary = buildSummaryHandler("03-ride-requests");
