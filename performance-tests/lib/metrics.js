import { Trend, Rate, Counter } from "k6/metrics";

export const serviceMetrics = {
  locationLatency: new Trend("location_service_duration", true),
  rideLatency: new Trend("ride_service_duration", true),
  matchLatency: new Trend("match_service_duration", true),
  e2eRideMatchLatency: new Trend("e2e_ride_match_duration", true),
  dbQueryEndpointLatency: new Trend("db_backed_endpoint_duration", true),

  unexpectedErrorRate: new Rate("unexpected_error_rate"),
  timeoutRate: new Rate("request_timeout_rate"),
  conflictRate: new Rate("expected_conflict_409_rate"),

  unexpectedErrors: new Counter("unexpected_errors_total"),
  timeouts: new Counter("request_timeouts_total"),
  conflicts409: new Counter("expected_conflicts_409_total"),
};

export function recordResponseMetrics(res, serviceTrend, { allow409 = false } = {}) {
  const isTimeout = res.status === 0 || (res.error_code !== undefined && res.error_code !== 0);
  const is409 = res.status === 409;
  const isSuccess = res.status >= 200 && res.status < 300;
  const isUnexpectedError = isTimeout || (!isSuccess && !(allow409 && is409));

  if (serviceTrend && res.timings && typeof res.timings.duration === "number") {
    serviceTrend.add(res.timings.duration);
  }

  serviceMetrics.timeoutRate.add(isTimeout ? 1 : 0);
  if (isTimeout) {
    serviceMetrics.timeouts.add(1);
  }

  serviceMetrics.conflictRate.add(is409 ? 1 : 0);
  if (is409) {
    serviceMetrics.conflicts409.add(1);
  }

  serviceMetrics.unexpectedErrorRate.add(isUnexpectedError ? 1 : 0);
  if (isUnexpectedError) {
    serviceMetrics.unexpectedErrors.add(1);
  }

  return { isTimeout, is409, isSuccess, isUnexpectedError };
}

