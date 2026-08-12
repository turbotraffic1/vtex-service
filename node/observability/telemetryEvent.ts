import { CATALOG_PROXY_ROUTE_BY_OPERATION } from '../contracts/catalogProxy'
import {
  newCorrelationId,
  normalizeAccount,
  normalizeAppVersion,
  normalizeCorrelationId,
  normalizeRequestId,
  normalizeSpanId,
  normalizeTraceId,
  statusClass,
} from './context'
import {
  DEPENDENCIES,
  ERROR_KINDS,
  LEGACY_OPERATIONS,
  LEGACY_ROUTES,
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_METHODS,
  TELEMETRY_OUTCOMES,
  WORKSPACE_CLASSES,
  type Dependency,
  type ErrorKind,
  type FleetTelemetryEvent,
  type RouteTemplate,
  type TelemetryEventName,
  type TelemetryMethod,
  type TelemetryOperation,
  type TelemetryOutcome,
  type WorkspaceClass,
} from './types'

export const MAX_TELEMETRY_PAYLOAD_BYTES = 16 * 1024
const MAX_DURATION_MS = 120_000
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

const ROUTES = new Set<string>([
  ...LEGACY_ROUTES,
  ...Object.values(CATALOG_PROXY_ROUTE_BY_OPERATION),
])

const OPERATIONS = new Set<string>([
  ...LEGACY_OPERATIONS,
  ...Object.keys(CATALOG_PROXY_ROUTE_BY_OPERATION),
])

const enumValue = <T extends string>(
  value: unknown,
  allowed: readonly string[],
  field: string
): T => {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new TypeError(`Invalid fleet telemetry ${field}`)
  }

  return value as T
}

const setValue = <T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
  field: string
): T => {
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new TypeError(`Invalid fleet telemetry ${field}`)
  }

  return value as T
}

const timestampValue = (value: unknown): string => {
  if (
    typeof value !== 'string' ||
    !ISO_TIMESTAMP.test(value) ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw new TypeError('Invalid fleet telemetry timestamp')
  }

  return value
}

const statusValue = (value: unknown, field: string): number => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 100 ||
    value > 599
  ) {
    throw new TypeError(`Invalid fleet telemetry ${field}`)
  }

  return value
}

const durationValue = (value: unknown): number => {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > MAX_DURATION_MS
  ) {
    throw new TypeError('Invalid fleet telemetry duration')
  }

  return value
}

export const normalizeTelemetryMethod = (value: unknown): TelemetryMethod => {
  if (typeof value !== 'string') {
    return 'OTHER'
  }

  const method = value.toUpperCase()

  return TELEMETRY_METHODS.includes(method as TelemetryMethod)
    ? (method as TelemetryMethod)
    : 'OTHER'
}

/**
 * Constructs a new event from the public fleet schema only. Extra properties
 * on the source object are never copied into queues, logs, or transport calls.
 */
export const projectFleetTelemetryEvent = (
  event: FleetTelemetryEvent
): FleetTelemetryEvent => {
  const status = statusValue(event.status, 'status')
  const traceId = normalizeTraceId(
    typeof event.traceId === 'string' ? event.traceId : undefined
  )

  const spanId = normalizeSpanId(
    typeof event.spanId === 'string' ? event.spanId : undefined
  )

  const parentSpanId = normalizeSpanId(
    typeof event.parentSpanId === 'string' ? event.parentSpanId : undefined
  )

  const requestId = normalizeRequestId(
    typeof event.requestId === 'string' ? event.requestId : undefined
  )

  const upstreamStatus =
    event.upstreamStatus === undefined
      ? undefined
      : statusValue(event.upstreamStatus, 'upstream status')

  return Object.freeze({
    schemaVersion: 1,
    timestamp: timestampValue(event.timestamp),
    event: enumValue<TelemetryEventName>(
      event.event,
      TELEMETRY_EVENT_NAMES,
      'event name'
    ),
    account: normalizeAccount(
      typeof event.account === 'string' ? event.account : undefined
    ),
    workspaceClass: enumValue<WorkspaceClass>(
      event.workspaceClass,
      WORKSPACE_CLASSES,
      'workspace class'
    ),
    appVersion: normalizeAppVersion(
      typeof event.appVersion === 'string' ? event.appVersion : undefined
    ),
    route: setValue<RouteTemplate>(event.route, ROUTES, 'route'),
    method: normalizeTelemetryMethod(event.method),
    operation: setValue<TelemetryOperation>(
      event.operation,
      OPERATIONS,
      'operation'
    ),
    dependency: enumValue<Dependency>(
      event.dependency,
      DEPENDENCIES,
      'dependency'
    ),
    outcome: enumValue<TelemetryOutcome>(
      event.outcome,
      TELEMETRY_OUTCOMES,
      'outcome'
    ),
    status,
    statusClass: statusClass(status),
    ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
    durationMs: durationValue(event.durationMs),
    errorKind: enumValue<ErrorKind>(event.errorKind, ERROR_KINDS, 'error kind'),
    correlationId:
      normalizeCorrelationId(
        typeof event.correlationId === 'string'
          ? event.correlationId
          : undefined
      ) ?? newCorrelationId(),
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    ...(parentSpanId ? { parentSpanId } : {}),
    ...(requestId ? { requestId } : {}),
  })
}
