import type { Span } from '@vtex/api'

import {
  correlationIdFromHeaders,
  newCorrelationId,
  newSpanId,
  newTraceId,
  normalizeAccount,
  normalizeAppVersion,
  normalizeCorrelationId,
  normalizeRequestId,
  normalizeTraceId,
  traceContextFromTraceparent,
  traceIdFromTraceparent,
} from './context'
import { fleetTelemetryDispatcher } from './dispatcher'
import type {
  FleetTelemetrySettings,
  FleetTelemetryTransport,
} from './exporter'
import {
  fleetAdmissionFromContext,
  scheduleFleetAdmission,
  type FleetAdmissionInput,
} from './fleetAdmission'
import type { AppsSettingsClient } from './settings'
import type {
  DependencyObservation,
  FleetTelemetryEvent,
  FleetTelemetryExporter,
  RequestObservation,
  RouteTemplate,
  TelemetryOperation,
  TelemetryOutcome,
} from './types'
import { publishAppInfo } from './metrics'
import { beginDependencyObservation, beginObservation } from './observer'
import { startObservedSpan } from './tracing'

interface VtexTracer {
  traceId?: string
  startSpan(name: string): Span
}

interface ObservableVtexContext {
  account: string
  workspace: string
  production: boolean
  requestId?: string
  logger: {
    debug(message: unknown): void
    info(message: unknown): void
    warn(message: unknown): void
    error(message: unknown): void
  }
  tracer?: VtexTracer
  settings?: {
    fleetTelemetry?: FleetTelemetrySettings
  }
}

export interface ObservableContext {
  method: string
  status: number
  get(name: string): string
  vtex: ObservableVtexContext
  clients?: {
    telemetryIngress?: FleetTelemetryTransport
    apps?: AppsSettingsClient
  }
}

interface ActiveObservationContext {
  correlationId: string
  traceId?: string
  spanId: string
  bufferedExporter: FleetTelemetryExporter
  fleetAdmission?: FleetAdmissionInput
  pendingEvents: FleetTelemetryEvent[]
}

const activeObservations = new WeakMap<
  ObservableContext,
  ActiveObservationContext
>()

const bufferedExporter = (
  pendingEvents: FleetTelemetryEvent[]
): FleetTelemetryExporter => ({
  enabled: true,
  async export(event) {
    pendingEvents.push(event)

    return true
  },
})

export interface RouteObservationOptions {
  route: RouteTemplate
  operation: TelemetryOperation
  exporter?: FleetTelemetryExporter
  correlationId?: string
}

export interface RouteObservationHandle {
  correlationId: string
  traceId?: string
  mark(observation: Partial<RequestObservation>): void
  finish(failed?: boolean): Promise<void>
}

const appVersion = (): string => {
  const match = process.env.VTEX_APP_ID?.match(/@([\d.]+)/)

  return normalizeAppVersion(match?.[1])
}

const inferOutcome = (status: number): TelemetryOutcome => {
  if (status === 401 || status === 403) {
    return 'auth_denied'
  }

  if (status === 429) {
    return 'local_rate_limited'
  }

  if (status >= 500) {
    return 'internal_error'
  }

  if (status >= 400) {
    return 'validation_error'
  }

  if (status >= 300) {
    return 'fallback_redirect'
  }

  return 'success'
}

export interface DependencyObservationOptions {
  route: RouteTemplate
  operation: TelemetryOperation
  dependency: DependencyObservation['dependency']
  correlationId?: string
  exporter?: FleetTelemetryExporter
}

export interface DependencyCallResult {
  status?: number
  outcome?: TelemetryOutcome
  errorKind?: DependencyObservation['errorKind']
}

export interface ObserveDependencyOptions<T>
  extends DependencyObservationOptions {
  classifyResult?: (value: T) => DependencyCallResult
  classifyError?: (error: unknown) => DependencyCallResult
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const statusFromError = (error: unknown): number | undefined => {
  if (!isRecord(error)) {
    return undefined
  }

  const responseStatus = isRecord(error.response)
    ? error.response.status
    : undefined

  const raw = responseStatus ?? error.status

  return typeof raw === 'number' && Number.isInteger(raw) ? raw : undefined
}

const classifyDependencyError = (error: unknown): DependencyCallResult => {
  const status = statusFromError(error)
  const code =
    isRecord(error) && error.code !== undefined ? String(error.code) : ''

  if (status === 429) {
    return {
      status,
      outcome: 'upstream_rate_limited',
      errorKind: 'rate_limit',
    }
  }

  if (
    status === 504 ||
    code === 'ECONNABORTED' ||
    code === 'ETIMEDOUT' ||
    code === 'upstream_timeout'
  ) {
    return { status: 504, outcome: 'timeout', errorKind: 'timeout' }
  }

  return {
    status: status ?? 502,
    outcome: 'upstream_error',
    errorKind: 'upstream',
  }
}

/**
 * Instruments exactly one dependency call. Auth/validation/guard short-circuits
 * never invoke this helper, so they cannot be counted as upstream traffic.
 */
export const observeVtexDependency = async <T>(
  ctx: ObservableContext,
  options: ObserveDependencyOptions<T>,
  call: () => Promise<T>
): Promise<T> => {
  if (
    typeof ctx.get !== 'function' ||
    typeof ctx.method !== 'string' ||
    typeof ctx.vtex?.workspace !== 'string' ||
    typeof ctx.vtex.production !== 'boolean' ||
    !ctx.vtex.logger
  ) {
    return call()
  }

  let activeContext: ActiveObservationContext | undefined

  try {
    activeContext = activeObservations.get(ctx)
  } catch {
    return call()
  }

  const correlationId =
    normalizeCorrelationId(options.correlationId) ??
    activeContext?.correlationId ??
    newCorrelationId()

  const traceId =
    activeContext?.traceId ??
    normalizeTraceId(ctx.vtex.tracer?.traceId) ??
    traceIdFromTraceparent(ctx.get('traceparent') || undefined) ??
    newTraceId()

  const spanId = newSpanId()

  let observation: ReturnType<typeof beginDependencyObservation>
  let span: ReturnType<typeof startObservedSpan>

  try {
    observation = beginDependencyObservation(
      {
        account: normalizeAccount(ctx.vtex.account),
        workspace: ctx.vtex.workspace,
        production: ctx.vtex.production,
        appVersion: appVersion(),
        method: ctx.method,
        requestId: normalizeRequestId(ctx.vtex.requestId),
        correlationId,
        traceId,
        spanId,
        parentSpanId: activeContext?.spanId,
        logger: ctx.vtex.logger,
      },
      options.exporter ?? activeContext?.bufferedExporter
    )

    span = startObservedSpan({
      tracer: ctx.vtex.tracer,
      logger: ctx.vtex.logger,
      name: `turbotraffic.dependency.${options.operation}`,
      tags: {
        route: options.route,
        operation: options.operation,
        dependency: options.dependency,
      },
    })
  } catch {
    return call()
  }

  try {
    const value = await call()
    let classified: DependencyCallResult = {
      status: 200,
      outcome: 'success',
      errorKind: 'none',
    }

    try {
      classified = options.classifyResult?.(value) ?? classified
    } catch {
      // A classifier is instrumentation only; preserve the dependency result.
    }

    const status = classified.status ?? 200
    const errorKind = classified.errorKind ?? 'none'

    try {
      await observation.finish({
        route: options.route,
        operation: options.operation,
        dependency: options.dependency,
        outcome: classified.outcome ?? inferOutcome(status),
        status,
        upstreamStatus: status,
        errorKind,
        failed: false,
      })
    } catch {
      // Instrumentation cannot change a successful dependency result.
    } finally {
      span.finish(status, errorKind, false)
    }

    return value
  } catch (error) {
    let classified = classifyDependencyError(error)

    try {
      classified = options.classifyError?.(error) ?? classified
    } catch {
      // A classifier is instrumentation only; preserve the original error.
    }

    const status = classified.status ?? 502
    const errorKind = classified.errorKind ?? 'upstream'

    try {
      await observation.finish({
        route: options.route,
        operation: options.operation,
        dependency: options.dependency,
        outcome: classified.outcome ?? inferOutcome(status),
        status,
        upstreamStatus: statusFromError(error),
        errorKind,
        failed: true,
      })
    } catch {
      // Preserve the original dependency error.
    } finally {
      span.finish(status, errorKind, true)
    }

    throw error
  }
}

export const beginVtexRouteObservation = (
  ctx: ObservableContext,
  options: RouteObservationOptions
): RouteObservationHandle => {
  publishAppInfo(appVersion())

  const explicitCorrelation = normalizeCorrelationId(options.correlationId)
  const incomingCorrelation = explicitCorrelation
    ? undefined
    : correlationIdFromHeaders({
        get: (name) => ctx.get(name) || undefined,
      })

  const correlationId =
    explicitCorrelation ?? incomingCorrelation ?? newCorrelationId()

  const incomingTrace = traceContextFromTraceparent(
    ctx.get('traceparent') || undefined
  )

  // A W3C trace ID and parent span are one context. Never combine a parent
  // supplied by the caller with VTEX's independent Jaeger trace ID.
  const traceId =
    incomingTrace?.traceId ??
    normalizeTraceId(ctx.vtex.tracer?.traceId) ??
    newTraceId()

  const spanId = newSpanId()

  const fleetAdmission = options.exporter
    ? undefined
    : fleetAdmissionFromContext(ctx)

  const directExporter = options.exporter

  const pendingEvents: FleetTelemetryEvent[] = []
  const routeBufferedExporter = bufferedExporter(pendingEvents)

  const observation = beginObservation(
    {
      account: normalizeAccount(ctx.vtex.account),
      workspace: ctx.vtex.workspace,
      production: ctx.vtex.production,
      appVersion: appVersion(),
      method: ctx.method,
      requestId: normalizeRequestId(ctx.vtex.requestId),
      correlationId,
      traceId,
      spanId,
      parentSpanId: incomingTrace?.parentSpanId,
      logger: ctx.vtex.logger,
    },
    routeBufferedExporter
  )

  activeObservations.set(ctx, {
    correlationId,
    traceId,
    spanId,
    bufferedExporter: routeBufferedExporter,
    fleetAdmission,
    pendingEvents,
  })

  const span = startObservedSpan({
    tracer: ctx.vtex.tracer,
    logger: ctx.vtex.logger,
    name: `turbotraffic.${options.operation}`,
    tags: {
      route: options.route,
      operation: options.operation,
    },
  })

  let details: Partial<RequestObservation> = {}
  let finished = false

  return {
    correlationId,
    traceId,
    mark(next) {
      details = { ...details, ...next }
    },
    async finish(failed = false) {
      if (finished) {
        return
      }

      finished = true
      const didFail = details.failed === true || failed
      const status = details.status ?? (didFail ? 500 : ctx.status)
      const errorKind =
        details.errorKind ?? (didFail ? 'internal' : ('none' as const))

      try {
        await observation.finish({
          route: options.route,
          operation: options.operation,
          outcome: details.outcome ?? inferOutcome(status),
          status,
          upstreamStatus: details.upstreamStatus,
          errorKind,
          failed: didFail,
        })
      } catch {
        // Native and fleet observability are both fail-open.
      } finally {
        span.finish(status, errorKind, didFail)

        const activeContext = activeObservations.get(ctx)

        if (activeContext) {
          activeObservations.delete(ctx)

          if (activeContext.fleetAdmission) {
            scheduleFleetAdmission(
              activeContext.fleetAdmission,
              activeContext.pendingEvents
            )
          } else if (directExporter) {
            fleetTelemetryDispatcher.enqueue(
              `${ctx.vtex.account}\u0000${ctx.vtex.workspace}`,
              directExporter,
              activeContext.pendingEvents
            )
          }
        }
      }
    },
  }
}

export const observeVtexRoute = (
  options: Omit<RouteObservationOptions, 'exporter'> & {
    exporter?: (ctx: ObservableContext) => FleetTelemetryExporter | undefined
  }
) =>
  async function observeVtexRouteMiddleware(
    ctx: ObservableContext,
    next: () => Promise<unknown>
  ): Promise<void> {
    let handle: RouteObservationHandle

    try {
      const { exporter: exporterFactory, ...routeOptions } = options
      const injectedExporter = exporterFactory?.(ctx)

      handle = beginVtexRouteObservation(ctx, {
        ...routeOptions,
        ...(injectedExporter ? { exporter: injectedExporter } : {}),
      })
    } catch {
      await next()

      return
    }

    let routeFailed = false

    try {
      await next()
    } catch (error) {
      routeFailed = true
      throw error
    } finally {
      try {
        await handle.finish(routeFailed)
      } catch {
        // Observability cannot change a route response or thrown route error.
      }
    }
  }
