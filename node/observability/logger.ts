import { createHmac, randomBytes } from 'crypto'

import type {
  FleetTelemetryContext,
  CompletedObservation,
  FleetTelemetryEvent,
  LoggerLike,
} from './types'
import {
  normalizeTelemetryMethod,
  projectFleetTelemetryEvent,
} from './telemetryEvent'

const SLOW_REQUEST_MS = 3000
const SUCCESS_SAMPLE_RATE = 0.1
const RETAINED_LOG_BURST = 100
const RETAINED_LOG_REFILL_PER_SECOND = 20
const MAX_LOG_LIMITERS = 256

interface LogLimiter {
  lastSeenAt: number
  tokens: number
}

const samplingKey = (() => {
  try {
    return randomBytes(32)
  } catch {
    return Buffer.from(
      `turbotraffic-observability-${process.pid}-${Date.now()}`,
      'utf8'
    )
  }
})()

const retainedLogLimiters = new Map<string, LogLimiter>()

interface LogContext extends FleetTelemetryContext {
  logger: LoggerLike
}

interface EventInput {
  context: FleetTelemetryContext
  observation: CompletedObservation
  durationMs: number
  event?: FleetTelemetryEvent['event']
}

interface LogObservationInput extends EventInput {
  context: LogContext
  event: 'request.completed' | 'dependency.completed'
}

const shouldLogSuccess = (correlationId: string): boolean => {
  const digest = createHmac('sha256', samplingKey)
    .update(correlationId)
    .digest()

  const bucket = digest.readUInt32BE(0) / 0x1_0000_0000

  return bucket < SUCCESS_SAMPLE_RATE
}

const removeOldestLimiter = (): void => {
  const oldest = retainedLogLimiters.keys().next().value as string | undefined

  if (oldest !== undefined) {
    retainedLogLimiters.delete(oldest)
  }
}

const allowRetainedLog = (account: string, now = Date.now()): boolean => {
  let limiter = retainedLogLimiters.get(account)

  if (!limiter) {
    while (retainedLogLimiters.size >= MAX_LOG_LIMITERS) {
      removeOldestLimiter()
    }

    limiter = { lastSeenAt: now, tokens: RETAINED_LOG_BURST }
  } else {
    const elapsedSeconds = Math.max(0, now - limiter.lastSeenAt) / 1000

    limiter.tokens = Math.min(
      RETAINED_LOG_BURST,
      limiter.tokens + elapsedSeconds * RETAINED_LOG_REFILL_PER_SECOND
    )
    retainedLogLimiters.delete(account)
  }

  limiter.lastSeenAt = now
  retainedLogLimiters.set(account, limiter)

  if (limiter.tokens < 1) {
    return false
  }

  limiter.tokens--

  return true
}

export const clearObservationLogLimiters = (): void => {
  retainedLogLimiters.clear()
}

export const observationLogLimiterSize = (): number => retainedLogLimiters.size

export const toFleetTelemetryEvent = ({
  context,
  observation,
  durationMs,
  event = 'request.completed',
}: EventInput): FleetTelemetryEvent => {
  const errorKind = observation.errorKind ?? 'none'

  return projectFleetTelemetryEvent({
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    event,
    account: context.account,
    workspaceClass: context.workspaceClass,
    appVersion: context.appVersion,
    route: observation.route,
    method: normalizeTelemetryMethod(context.method),
    operation: observation.operation,
    dependency: 'dependency' in observation ? observation.dependency : 'none',
    outcome: observation.outcome,
    status: observation.status,
    statusClass: 'unknown',
    ...(observation.upstreamStatus !== undefined
      ? { upstreamStatus: observation.upstreamStatus }
      : {}),
    durationMs: Math.round(durationMs * 1000) / 1000,
    errorKind,
    correlationId: context.correlationId,
    ...(context.traceId ? { traceId: context.traceId } : {}),
    ...(context.spanId ? { spanId: context.spanId } : {}),
    ...(context.parentSpanId ? { parentSpanId: context.parentSpanId } : {}),
    ...(context.requestId ? { requestId: context.requestId } : {}),
  })
}

export const logObservation = (
  { context, observation, durationMs, event: eventType }: LogObservationInput,
  now = Date.now()
): FleetTelemetryEvent => {
  const event = toFleetTelemetryEvent({
    context,
    observation,
    durationMs,
    event: eventType,
  })

  const fullRetention =
    observation.outcome !== 'success' ||
    observation.status === 429 ||
    durationMs >= SLOW_REQUEST_MS

  try {
    if (fullRetention) {
      if (!allowRetainedLog(event.account, now)) {
        return event
      }

      if (observation.failed) {
        context.logger.error(event)
      } else {
        context.logger.warn(event)
      }
    } else if (shouldLogSuccess(event.correlationId)) {
      context.logger.info(event)
    }
  } catch {
    // A broken logger must not affect the observed request or dependency.
  }

  return event
}
