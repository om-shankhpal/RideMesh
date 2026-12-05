import http from "k6/http";
import { check, sleep } from "k6";
import { CONFIG, SUMMARY_TREND_STATS, getProgressiveVus, getDuration } from "../../config/env.js";
import {
  loadRunManifest,
  buildScopedUuid,
  pickLocation,
  pickRoute,
  jitterCoordinate,
} from "../../lib/data.js";
import { serviceMetrics, recordResponseMetrics } from "../../lib/metrics.js";
import { buildSummaryHandler } from "../../lib/summary.js";

http.setResponseCallback(http.expectedStatuses(200, 201, 409));

const manifests = loadRunManifest();

export const options = {
  vus: getProgressiveVus(),
  duration: getDuration("2m"),
  summaryTrendStats: SUMMARY_TREND_STATS,
};

export default function () {
  const { driverIds, runPrefix15 } = manifests[0];
  if (!driverIds?.length) {
    throw new Error("Manifest has no seeded driverIds");
  }

  const roll = (__VU + __ITER) % 10;

  if (roll < 4) {
    // 40%: Driver location update
    const driverId = driverIds[(__VU + __ITER) % driverIds.length];
    const base = pickLocation(__ITER);
    const res = http.patch(
      `${CONFIG.locationBaseUrl}/drivers/${driverId}/location`,
      JSON.stringify({
        latitude: jitterCoordinate(base.latitude, 0.004),
        longitude: jitterCoordinate(base.longitude, 0.004),
      }),
      {
        headers: { "Content-Type": "application/json" },
        timeout: CONFIG.requestTimeout,
        tags: { service: "location-service", endpoint: "PATCH /drivers/:id/location" },
      },
    );
    recordResponseMetrics(res, serviceMetrics.locationLatency);
    check(res, { "location update 200": (r) => r.status === 200 });
  } else if (roll < 7) {
    // 30%: Nearby driver search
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
    // 30%: Create ride + trigger match (bounded by maxRidesPerVu)
    if (__ITER >= CONFIG.maxRidesPerVu) {
      sleep(0.2);
      return;
    }

    const route = pickRoute(__ITER);
    const riderId = buildScopedUuid(runPrefix15, __VU, __ITER + 1);
    const startMs = Date.now();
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

    if (createRes.status === 201) {
      const rideId = createRes.json("data.id");
      const matchRes = http.post(`${CONFIG.matchBaseUrl}/matches/${rideId}`, null, {
        timeout: CONFIG.requestTimeout,
        tags: { service: "match-service", endpoint: "POST /matches/:rideId" },
      });
      recordResponseMetrics(matchRes, serviceMetrics.matchLatency, { allow409: true });
      serviceMetrics.e2eRideMatchLatency.add(Date.now() - startMs);
      check(matchRes, { "match 200 or 409": (r) => r.status === 200 || r.status === 409 });
    }
  }

  sleep(0.2);
}

export const handleSummary = buildSummaryHandler("05-sustained-traffic");
