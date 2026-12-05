import fs from "node:fs";
import path from "node:path";

const RAW_DIR = path.resolve(process.cwd(), "reports", "raw");
const OUT_DIR = path.resolve(process.cwd(), "reports");

function readJsonIfExists(filename) {
  const fullPath = path.join(RAW_DIR, filename);
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(fullPath, "utf8"));
}

function fmtMs(metric, key) {
  const val = metric?.values?.[key];
  return typeof val === "number" ? `${val.toFixed(2)} ms` : "N/A";
}

function fmtPct(metric) {
  const val = metric?.values?.rate;
  return typeof val === "number" ? `${(val * 100).toFixed(2)}%` : "N/A";
}

function fmtRate(metric) {
  const val = metric?.values?.rate;
  return typeof val === "number" ? `${val.toFixed(2)} req/s` : "N/A";
}

function renderScenarioTable(title, summaryData, latencyMetricKey = "http_req_duration") {
  if (!summaryData) {
    return `### ${title}\n\n_Not yet executed._\n`;
  }
  const m = summaryData.metrics || {};
  const lat = m[latencyMetricKey] || m.http_req_duration;
  const reqs = m.http_reqs;
  const errRate = m.unexpected_error_rate;
  const timeoutRate = m.request_timeout_rate;
  const conflictRate = m.expected_conflict_409_rate;

  return [
    `### ${title}`,
    "",
    "| Metric | Value |",
    "| :--- | :--- |",
    `| Total Requests | ${reqs?.values?.count ?? "N/A"} |`,
    `| Throughput | ${fmtRate(reqs)} |`,
    `| Average Latency | ${fmtMs(lat, "avg")} |`,
    `| Median Latency | ${fmtMs(lat, "med")} |`,
    `| P90 Latency | ${fmtMs(lat, "p(90)")} |`,
    `| P95 Latency | ${fmtMs(lat, "p(95)")} |`,
    `| P99 Latency | ${fmtMs(lat, "p(99)")} |`,
    `| Unexpected Error Rate | ${fmtPct(errRate)} |`,
    `| Timeout Rate | ${fmtPct(timeoutRate)} |`,
    `| Expected 409 Conflict Rate | ${fmtPct(conflictRate)} |`,
    "",
  ].join("\n");
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const locUpdates = readJsonIfExists("01-location-updates.json");
  const nearbySearch = readJsonIfExists("02-nearby-search.json");
  const rideRequests = readJsonIfExists("03-ride-requests.json");
  const rideMatching = readJsonIfExists("04-ride-matching.json");
  const sustained = readJsonIfExists("05-sustained-traffic.json");
  const stress = readJsonIfExists("06-gradual-stress.json");
  const doubleDirect = readJsonIfExists("correctness-double-assign-direct.json");
  const doubleMatch = readJsonIfExists("correctness-double-assign-match.json");
  const invariants = readJsonIfExists("concurrency-invariants.json");

  fs.writeFileSync(
    path.join(OUT_DIR, "location-service-report.md"),
    [
      "# Location Service Performance Report",
      "",
      renderScenarioTable("Concurrent Driver Location Updates (`PATCH /drivers/:id/location`)", locUpdates, "location_service_duration"),
      renderScenarioTable("Nearby Driver Search (`GET /drivers/nearby`)", nearbySearch, "location_service_duration"),
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(OUT_DIR, "ride-service-report.md"),
    [
      "# Ride Service Performance Report",
      "",
      renderScenarioTable("Concurrent Ride Requests (`POST /rides`)", rideRequests, "ride_service_duration"),
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(OUT_DIR, "match-service-report.md"),
    [
      "# Match Service Performance Report",
      "",
      renderScenarioTable("Simultaneous Ride Matching (`POST /matches/:rideId`)", rideMatching, "match_service_duration"),
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(OUT_DIR, "e2e-ridemesh-report.md"),
    [
      "# End-to-End RideMesh Performance Report",
      "",
      renderScenarioTable("End-to-End Ride Creation + Matching", rideMatching, "e2e_ride_match_duration"),
      renderScenarioTable("Sustained Mixed API Traffic", sustained, "http_req_duration"),
      renderScenarioTable("Gradual Stress Test", stress, "http_req_duration"),
    ].join("\n"),
  );

  const invariantSection = invariants
    ? [
        "### Database Invariant Verification",
        "",
        `- Checked At: \`${invariants.checkedAt}\``,
        `- Invariants Passed: **${invariants.invariantsPassed}**`,
        `- Duplicate Active Drivers: \`${invariants.duplicateActiveDrivers.length}\``,
        `- Orphan Matched Rides: \`${invariants.orphanMatchedRides.length}\``,
        "",
      ].join("\n")
    : "### Database Invariant Verification\n\n_Not yet executed._\n";

  fs.writeFileSync(
    path.join(OUT_DIR, "concurrency-correctness-report.md"),
    [
      "# Concurrency Correctness Report",
      "",
      renderScenarioTable("Direct Assignment Contention (`PATCH /rides/:id/assign`)", doubleDirect, "ride_service_duration"),
      renderScenarioTable("Match Service Scarcity Contention (`POST /matches/:rideId`)", doubleMatch, "match_service_duration"),
      invariantSection,
    ].join("\n"),
  );

  console.log("Generated Markdown reports in performance-tests/reports/.");
}

main();

