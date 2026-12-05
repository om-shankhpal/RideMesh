import http from "k6/http";
import { check, sleep } from "k6";
import { CONFIG, SUMMARY_TREND_STATS } from "../../config/env.js";
import {
  loadRunManifest,
  buildScopedUuid,
  pickLocation,
  pickRoute,
} from "../../lib/data.js";
import { serviceMetrics, recordResponseMetrics } from "../../lib/metrics.js";
import { buildSummaryHandler } from "../../lib/summary.js";

http.setResponseCallback(http.expectedStatuses(200, 201, 409));

const manifests = loadRunManifest();
const ALLOW_HIGH_LOAD = __ENV.ALLOW_HIGH_LOAD === "true";

// Progressive stages up to 20 VUs by default; >20 VUs requires explicit ALLOW_HIGH_LOAD=true
const stages = ALLOW_HIGH_LOAD
  ? [
      { duration: "20s", target: 5 },
      { duration: "20s", target: 10 },
      { duration: "20s", target: 20 },
      { duration: "30s", target: 35 },
      { duration: "30s", target: 50 },
      { duration: "15s", target: 0 },
    ]
  : [
      { duration: "15s", target: 1 },
      { duration: "20s", target: 5 },
      { duration: "20s", target: 10 },
      { duration: "20s", target: 20 },
      { duration: "10s", target: 0 },
    ];

export const options = {
  stages,
  summaryTrendStats: SUMMARY_TREND_STATS,
};

export default function () {
  const { driverIds, runPrefix15 } = manifests[0];
  if (!driverIds?.length) {
    throw new Error("Manifest has no seeded driverIds");
  }

  const step = (__VU + __ITER) % 3;

  if (step === 0) {
    const driverId = driverIds[(__VU + __ITER) % driverIds.length];
    const base = pickLocation(__ITER);
    const res = http.patch(
      `${CONFIG.locationBaseUrl}/drivers/${driverId}/location`,
      JSON.stringify({ latitude: base.latitude, longitude: base.longitude }),
      {
        headers: { "Content-Type": "application/json" },
        timeout: CONFIG.requestTimeout,
        tags: { service: "location-service", endpoint: "PATCH /drivers/:id/location" },
      },
    );
    recordResponseMetrics(res, serviceMetrics.locationLatency);
    check(res, { "location update 200": (r) => r.status === 200 });
  } else if (step === 1) {
    const base = pickLocation(__ITER);
    const res = http.get(
      `${CONFIG.locationBaseUrl}/drivers/nearby?latitude=${base.latitude}&longitude=${base.longitude}&radius=${CONFIG.defaultRadius}`,
      {
        timeout: CONFIG.requestTimeout,
        tags: { service: "location-service", endpoint: "GET /drivers/nearby" },
      },
    );
    recordResponseMetrics(res, serviceMetrics.locationLatency);
    check(res, { "nearby search 200": (r) => r.status === 200 });
  } else {
    if (__ITER >= CONFIG.maxRidesPerVu) {
      sleep(0.1);
      return;
    }

    const route = pickRoute(__ITER);
    const riderId = buildScopedUuid(runPrefix15, __VU, __ITER + 1);
    const createRes = http.post(
      `${CONFIG.rideBaseUrl}/rides`,
      JSON.stringify({
        riderId,
        pickupLatitude: route.pickupLatitude,
        pickupLongitude: route.pickupLongitude,
        dropoffLatitude: route.dropoffLatitude,
        dropoffLongitude: route.dropoffLongitude,
      }),
      {
        headers: { "Content-Type": "application/json" },
        timeout: CONFIG.requestTimeout,
        tags: { service: "ride-service", endpoint: "POST /rides" },
      },
    );
    recordResponseMetrics(createRes, serviceMetrics.rideLatency);
    check(createRes, { "create ride 201": (r) => r.status === 201 });
  }

  sleep(0.1);
}

export const handleSummary = buildSummaryHandler("06-gradual-stress");
