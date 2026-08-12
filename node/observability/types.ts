import type { CatalogProxyRoute } from '../contracts/catalogProxy'

export type RouteTemplate =
  | 'legacy.version'
  | 'legacy.keyword'
  | 'legacy.xml'
  | 'legacy.sitemap'
  | CatalogProxyRoute

export type Dependency =
  | 'none'
  | 'turbotraffic'
  | 'catalog'
  | 'messages'
  | 'telemetry_ingress'

export type TelemetryOutcome =
  | 'success'
  | 'fallback_redirect'
  | 'upstream_error'
  | 'timeout'
  | 'auth_denied'
  | 'local_rate_limited'
  | 'upstream_rate_limited'
  | 'validation_error'
  | 'internal_error'

export type ErrorKind =
  | 'none'
  | 'authentication'
  | 'authorization'
  | 'validation'
  | 'rate_limit'
  | 'timeout'
  | 'upstream'
  | 'internal'

export type StatusClass = '1xx' | '2xx' | '3xx' | '4xx' | '5xx' | 'unknown'

export type WorkspaceClass =
  | 'master'
  | 'production_workspace'
  | 'development_workspace'

export interface LoggerLike {
  debug(message: unknown): void
  info(message: unknown): void
  warn(message: unknown): void
  error(message: unknown): void
}

export interface RequestObservation {
  route: RouteTemplate
  operation: string
  outcome: TelemetryOutcome
  status: number
  upstreamStatus?: number
  errorKind?: ErrorKind
  error?: unknown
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

export interface SanitizedTelemetryEvent {
  schemaVersion: 1
  timestamp: string
  event: 'request.completed' | 'dependency.completed' | 'telemetry.dropped'
  account: string
  workspaceClass: WorkspaceClass
  appVersion: string
  route: RouteTemplate
  method: string
  operation: string
  dependency: Dependency
  outcome: TelemetryOutcome
  status: number
  statusClass: StatusClass
  upstreamStatus?: number
  durationMs: number
  errorKind: ErrorKind
  errorFingerprint?: string
  correlationId: string
  traceId?: string
  spanId?: string
  parentSpanId?: string
  requestId?: string
}

export interface FleetTelemetryExporter {
  enabled: boolean
  export(event: SanitizedTelemetryEvent): Promise<boolean>
}
