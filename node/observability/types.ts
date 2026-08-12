import type {
  CatalogProxyOperation,
  CatalogProxyRoute,
} from '../contracts/catalogProxy'

export const LEGACY_ROUTES = [
  'legacy.version',
  'legacy.keyword',
  'legacy.xml',
  'legacy.sitemap',
] as const

export type LegacyRoute = (typeof LEGACY_ROUTES)[number]
export type RouteTemplate = LegacyRoute | CatalogProxyRoute

export const LEGACY_OPERATIONS = [
  'version.get',
  'keyword.get',
  'xml.get',
  'sitemap.get',
] as const

export type LegacyOperation = (typeof LEGACY_OPERATIONS)[number]
export type TelemetryOperation = LegacyOperation | CatalogProxyOperation

export const DEPENDENCIES = [
  'none',
  'turbotraffic',
  'catalog',
  'messages',
  'telemetry_ingress',
] as const

export type Dependency = (typeof DEPENDENCIES)[number]

export const TELEMETRY_OUTCOMES = [
  'success',
  'fallback_redirect',
  'upstream_error',
  'timeout',
  'auth_denied',
  'local_rate_limited',
  'upstream_rate_limited',
  'validation_error',
  'internal_error',
] as const

export type TelemetryOutcome = (typeof TELEMETRY_OUTCOMES)[number]

export const ERROR_KINDS = [
  'none',
  'authentication',
  'authorization',
  'validation',
  'rate_limit',
  'timeout',
  'upstream',
  'internal',
] as const

export type ErrorKind = (typeof ERROR_KINDS)[number]

export const STATUS_CLASSES = [
  '1xx',
  '2xx',
  '3xx',
  '4xx',
  '5xx',
  'unknown',
] as const

export type StatusClass = (typeof STATUS_CLASSES)[number]

export const WORKSPACE_CLASSES = [
  'master',
  'production_workspace',
  'development_workspace',
] as const

export type WorkspaceClass = (typeof WORKSPACE_CLASSES)[number]

export const TELEMETRY_EVENT_NAMES = [
  'request.completed',
  'dependency.completed',
  'telemetry.dropped',
] as const

export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number]

export const TELEMETRY_METHODS = ['GET', 'POST', 'OTHER'] as const
export type TelemetryMethod = (typeof TELEMETRY_METHODS)[number]

export interface LoggerLike {
  debug(message: unknown): void
  info(message: unknown): void
  warn(message: unknown): void
  error(message: unknown): void
}

export interface RequestObservation {
  route: RouteTemplate
  operation: TelemetryOperation
  outcome: TelemetryOutcome
  status: number
  upstreamStatus?: number
  errorKind?: ErrorKind
  failed: boolean
}

export interface DependencyObservation extends RequestObservation {
  dependency: Exclude<Dependency, 'none'>
}

export type CompletedObservation = RequestObservation | DependencyObservation

export interface ObservationContext {
  account: string
  workspace: string
  production: boolean
  appVersion: string
  method: string
  requestId?: string
  correlationId: string
  traceId?: string
  spanId?: string
  parentSpanId?: string
  logger: LoggerLike
}

export interface FleetTelemetryContext
  extends Omit<ObservationContext, 'logger'> {
  workspaceClass: WorkspaceClass
}

export interface FleetTelemetryEvent {
  schemaVersion: 1
  timestamp: string
  event: TelemetryEventName
  account: string
  workspaceClass: WorkspaceClass
  appVersion: string
  route: RouteTemplate
  method: TelemetryMethod
  operation: TelemetryOperation
  dependency: Dependency
  outcome: TelemetryOutcome
  status: number
  statusClass: StatusClass
  upstreamStatus?: number
  durationMs: number
  errorKind: ErrorKind
  correlationId: string
  traceId?: string
  spanId?: string
  parentSpanId?: string
  requestId?: string
}

export interface FleetTelemetryExporter {
  enabled: boolean
  export(event: FleetTelemetryEvent): Promise<boolean>
}
