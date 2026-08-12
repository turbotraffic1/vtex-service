import type {
  Dependency,
  ErrorKind,
  StatusClass,
  TelemetryOperation,
  TelemetryOutcome,
} from './types'

export const METRIC_NAMES = {
  httpRequests: 'turbotraffic_vtex_http_requests_total',
  upstreamRequests: 'turbotraffic_vtex_upstream_requests_total',
  inflightRequests: 'turbotraffic_vtex_inflight_requests',
  authFailures: 'turbotraffic_vtex_auth_failures_total',
  rateLimitRejections: 'turbotraffic_vtex_rate_limit_rejections_total',
  telemetryDropped: 'turbotraffic_vtex_telemetry_dropped_total',
  appInfo: 'turbotraffic_vtex_app_info',
} as const

interface MetricAttributes {
  [key: string]: string | number | boolean
}

interface DiagnosticsMetricsLike {
  incrementCounter(
    name: string,
    value: number,
    attributes?: MetricAttributes
  ): void
  recordLatency(
    value: [number, number] | number,
    attributes?: MetricAttributes
  ): void
  setGauge(name: string, value: number, attributes?: MetricAttributes): void
}

export interface RequestMetric {
  route: string
  operation: TelemetryOperation
  outcome: TelemetryOutcome
  statusClass: StatusClass
  errorKind: ErrorKind
  appVersion: string
  durationMs: number
}

export interface DependencyMetric extends RequestMetric {
  dependency: Exclude<Dependency, 'none'>
}

const diagnostics = (): DiagnosticsMetricsLike | undefined =>
  (
    globalThis as typeof globalThis & {
      diagnosticsMetrics?: DiagnosticsMetricsLike
    }
  ).diagnosticsMetrics

/**
 * Builder 7 supplies `global.diagnosticsMetrics`. Every call is isolated so an
 * unavailable/initializing diagnostics client can never affect the app route.
 */
const guarded = (emit: (client: DiagnosticsMetricsLike) => void): void => {
  try {
    const client = diagnostics()

    if (client) {
      emit(client)
    }
  } catch {
    // Observability is intentionally fail-open.
  }
}

const requestAttributes = (
  metric: Omit<RequestMetric, 'durationMs'>
): MetricAttributes => ({
  route: metric.route,
  operation: metric.operation,
  outcome: metric.outcome,
  status_class: metric.statusClass,
  error_kind: metric.errorKind,
})

const requestLatencyAttributes = (
  metric: Omit<RequestMetric, 'durationMs'>
): MetricAttributes => ({
  telemetry_scope: 'turbotraffic_request',
  route: metric.route,
  outcome: metric.outcome,
  status_class: metric.statusClass,
  error_kind: metric.errorKind,
})

export const emitRequestMetric = (metric: RequestMetric): void => {
  const attributes = requestAttributes(metric)

  guarded((client) => {
    client.incrementCounter(METRIC_NAMES.httpRequests, 1, attributes)
    client.recordLatency(metric.durationMs, requestLatencyAttributes(metric))
  })
}

export const emitDependencyMetric = (metric: DependencyMetric): void => {
  const attributes = {
    dependency: metric.dependency,
    operation: metric.operation,
    outcome: metric.outcome,
    status_class: metric.statusClass,
    error_kind: metric.errorKind,
  }

  guarded((client) => {
    client.incrementCounter(METRIC_NAMES.upstreamRequests, 1, attributes)
    client.recordLatency(metric.durationMs, {
      telemetry_scope: 'turbotraffic_upstream',
      dependency: metric.dependency,
      operation: metric.operation,
      outcome: metric.outcome,
      status_class: metric.statusClass,
    })
  })
}

export const setInflightMetric = (
  route: string,
  dependency: Dependency,
  value: number
): void =>
  guarded((client) =>
    client.setGauge(METRIC_NAMES.inflightRequests, value, {
      route,
      dependency,
    })
  )

export const incrementAuthFailure = (
  route: string,
  errorKind: ErrorKind
): void =>
  guarded((client) =>
    client.incrementCounter(METRIC_NAMES.authFailures, 1, {
      route,
      error_kind: errorKind,
    })
  )

export const incrementRateLimitRejection = (
  route: string,
  source: 'local' | 'upstream'
): void =>
  guarded((client) =>
    client.incrementCounter(METRIC_NAMES.rateLimitRejections, 1, {
      route,
      source,
    })
  )

export const incrementTelemetryDropped = (
  reason: 'disabled' | 'buffer_full' | 'timeout' | 'transport' | 'invalid_event'
): void =>
  guarded((client) =>
    client.incrementCounter(METRIC_NAMES.telemetryDropped, 1, { reason })
  )

export const publishAppInfo = (appVersion: string): void =>
  guarded((client) =>
    client.setGauge(METRIC_NAMES.appInfo, 1, { app_version: appVersion })
  )
