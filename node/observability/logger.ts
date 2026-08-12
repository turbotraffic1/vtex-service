import { createHmac, randomBytes } from 'crypto'

import type {
  FleetTelemetryContext,
  CompletedObservation,
  LoggerLike,
  SanitizedTelemetryEvent,
} from './types'
import { errorFingerprint, sanitizeError, sanitizeTelemetry } from './redaction'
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
  event?: SanitizedTelemetryEvent['event']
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

export const toSanitizedEvent = ({
  context,
  observation,
  durationMs,
  event = 'request.completed',
}: EventInput): SanitizedTelemetryEvent => {
  const errorKind = observation.errorKind ?? 'none'
  const traceId = normalizeTraceId(context.traceId)
  const spanId = normalizeSpanId(context.spanId)
  const parentSpanId = normalizeSpanId(context.parentSpanId)
  const requestId = normalizeRequestId(context.requestId)

  return sanitizeTelemetry({
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    event,
    account: normalizeAccount(context.account),
    workspaceClass: context.workspaceClass,
    appVersion: normalizeAppVersion(context.appVersion),
    route: observation.route,
    method: context.method,
    operation: observation.operation,
    dependency: 'dependency' in observation ? observation.dependency : 'none',
    outcome: observation.outcome,
    status: observation.status,
    statusClass: statusClass(observation.status),
    ...(observation.upstreamStatus
      ? { upstreamStatus: observation.upstreamStatus }
      : {}),
    durationMs: Math.round(durationMs * 1000) / 1000,
    errorKind,
    ...(observation.error
      ? { errorFingerprint: errorFingerprint(observation.error) }
      : {}),
    correlationId:
      normalizeCorrelationId(context.correlationId) ?? newCorrelationId(),
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    ...(parentSpanId ? { parentSpanId } : {}),
    ...(requestId ? { requestId } : {}),
  })
}

export const logObservation = (
  { context, observation, durationMs, event: eventType }: LogObservationInput,
  now = Date.now()
): SanitizedTelemetryEvent => {
  const event = toSanitizedEvent({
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

      if (observation.error) {
        context.logger.error({
          ...event,
          error: sanitizeError(observation.error),
        })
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
