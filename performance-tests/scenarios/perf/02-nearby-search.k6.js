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

const RADII = [1000, 3000, 5000];

export default function () {
  if (!manifests[0].driverIds?.length) {
    throw new Error("Manifest has no seeded driverIds for nearby search");
  }

  const base = pickLocation(__VU + __ITER);
  const latitude = jitterCoordinate(base.latitude, 0.003);
  const longitude = jitterCoordinate(base.longitude, 0.003);
  const radius = RADII[__ITER % RADII.length];

  const url = `${CONFIG.locationBaseUrl}/drivers/nearby?latitude=${latitude}&longitude=${longitude}&radius=${radius}`;
  const res = http.get(url, {
    timeout: CONFIG.requestTimeout,
    tags: { service: "location-service", endpoint: "GET /drivers/nearby" },
  });

  recordResponseMetrics(res, serviceMetrics.locationLatency);
  serviceMetrics.dbQueryEndpointLatency.add(res.timings.duration);

  check(res, {
    "status is 200": (r) => r.status === 200,
  });

  sleep(0.1);
}

export const handleSummary = buildSummaryHandler("02-nearby-search");
