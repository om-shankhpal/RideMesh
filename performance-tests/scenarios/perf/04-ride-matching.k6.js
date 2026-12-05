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

http.setResponseCallback(http.expectedStatuses(200, 201, 409));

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

  const ridePayload = JSON.stringify({
    riderId,
    pickupLatitude: jitterCoordinate(route.pickupLatitude, 0.002),
    pickupLongitude: jitterCoordinate(route.pickupLongitude, 0.002),
    dropoffLatitude: jitterCoordinate(route.dropoffLatitude, 0.002),
    dropoffLongitude: jitterCoordinate(route.dropoffLongitude, 0.002),
  });

  const startMs = Date.now();
  const createRes = http.post(`${CONFIG.rideBaseUrl}/rides`, ridePayload, {
    headers: { "Content-Type": "application/json" },
    timeout: CONFIG.requestTimeout,
    tags: { service: "ride-service", endpoint: "POST /rides" },
  });

  recordResponseMetrics(createRes, serviceMetrics.rideLatency);

  if (createRes.status !== 201) {
    sleep(0.2);
    return;
  }

  const rideId = createRes.json("data.id");
  const matchRes = http.post(`${CONFIG.matchBaseUrl}/matches/${rideId}`, null, {
    timeout: CONFIG.requestTimeout,
    tags: { service: "match-service", endpoint: "POST /matches/:rideId" },
  });

  recordResponseMetrics(matchRes, serviceMetrics.matchLatency, { allow409: true });
  serviceMetrics.e2eRideMatchLatency.add(Date.now() - startMs);

  check(matchRes, {
    "match returned 200 or expected 409": (r) => r.status === 200 || r.status === 409,
  });

  sleep(0.2);
}

export const handleSummary = buildSummaryHandler("04-ride-matching");
