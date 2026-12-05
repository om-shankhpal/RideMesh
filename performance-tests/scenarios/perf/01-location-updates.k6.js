import http from "k6/http";
import { check, sleep } from "k6";
import { CONFIG, SUMMARY_TREND_STATS, getProgressiveVus, getDuration } from "../../config/env.js";
import { loadRunManifest, pickLocation, jitterCoordinate } from "../../lib/data.js";
import { serviceMetrics, recordResponseMetrics } from "../../lib/metrics.js";
import { buildSummaryHandler } from "../../lib/summary.js";

const manifests = loadRunManifest();

export const options = {
  vus: getProgressiveVus(),
  duration: getDuration("30s"),
  summaryTrendStats: SUMMARY_TREND_STATS,
};

export default function () {
  const driverIds = manifests[0].driverIds;
  if (!driverIds || driverIds.length === 0) {
    throw new Error("Manifest has no seeded driverIds");
  }

  const idx = (__VU + __ITER) % driverIds.length;
  const driverId = driverIds[idx];
  const base = pickLocation(idx);

  const payload = JSON.stringify({
    latitude: jitterCoordinate(base.latitude, 0.004),
    longitude: jitterCoordinate(base.longitude, 0.004),
  });

  const res = http.patch(
    `${CONFIG.locationBaseUrl}/drivers/${driverId}/location`,
    payload,
    {
      headers: { "Content-Type": "application/json" },
      timeout: CONFIG.requestTimeout,
      tags: { service: "location-service", endpoint: "PATCH /drivers/:id/location" },
    },
  );

  recordResponseMetrics(res, serviceMetrics.locationLatency);
  serviceMetrics.dbQueryEndpointLatency.add(res.timings.duration);

  check(res, {
    "status is 200": (r) => r.status === 200,
  });

  sleep(0.1);
}

export const handleSummary = buildSummaryHandler("01-location-updates");
