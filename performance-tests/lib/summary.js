export function buildSummaryHandler(reportName) {
  return function handleSummary(data) {
    const outDir = __ENV.REPORT_RAW_DIR || "reports/raw";
    const filePath = `${outDir}/${reportName}.json`;
    return {
      [filePath]: JSON.stringify(data, null, 2),
      stdout: formatStdoutSummary(reportName, data),
    };
  };
}

function formatMetric(metric, key, unit = "ms") {
  if (!metric || !metric.values || metric.values[key] === undefined) {
    return "N/A";
  }
  const val = metric.values[key];
  return `${val.toFixed(2)}${unit}`;
}

function formatStdoutSummary(name, data) {
  const m = data.metrics || {};
  const dur = m.http_req_duration;
  const reqs = m.http_reqs;
  const errRate = m.unexpected_error_rate;
  const timeoutRate = m.request_timeout_rate;
  const conflictRate = m.expected_conflict_409_rate;

  return [
    `\n=== RideMesh k6 Summary: ${name} ===`,
    `Requests: ${reqs?.values?.count ?? 0} (${formatMetric(reqs, "rate", " req/s")})`,
    `Latency avg=${formatMetric(dur, "avg")} med=${formatMetric(dur, "med")} p90=${formatMetric(dur, "p(90)")} p95=${formatMetric(dur, "p(95)")} p99=${formatMetric(dur, "p(99)")}`,
    `Unexpected Error Rate: ${errRate ? (errRate.values.rate * 100).toFixed(2) + "%" : "N/A"}`,
    `Timeout Rate: ${timeoutRate ? (timeoutRate.values.rate * 100).toFixed(2) + "%" : "N/A"}`,
    `Expected 409 Conflict Rate: ${conflictRate ? (conflictRate.values.rate * 100).toFixed(2) + "%" : "N/A"}`,
    `=========================================\n`,
  ].join("\n");
}

