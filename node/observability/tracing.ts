import type { Span } from '@vtex/api'

import type { ErrorKind, LoggerLike } from './types'
import { sanitizeError } from './redaction'

interface TracerLike {
  startSpan: (name: string) => Span
  traceId?: string
}

export interface SpanHandle {
  span?: Span
  traceId?: string
  finish(status: number, errorKind: ErrorKind, error?: unknown): void
}

interface SpanInput {
  tracer?: TracerLike
  logger: LoggerLike
  name: string
  tags: Record<string, string | number | boolean>
}

export const startObservedSpan = ({
  tracer,
  logger,
  name,
  tags,
}: SpanInput): SpanHandle => {
  let span: Span | undefined

  try {
    span = tracer?.startSpan(name)

    for (const [key, value] of Object.entries(tags)) {
      span?.setTag(key, value)
    }
  } catch {
    span = undefined
  }

  return {
    span,
    traceId: tracer?.traceId,
    finish(status, errorKind, error) {
      try {
        span?.setTag('http.status_code', status)

        if (error) {
          const sanitized = sanitizeError(error)

          span?.setTag('error', true)
          span?.log({
            event: 'error',
            error_kind: errorKind,
            error_fingerprint: sanitized.fingerprint,
          })
        }

        span?.finish()
      } catch (traceError) {
        try {
          logger.warn({
            event: 'observability.trace_failure',
            error: sanitizeError(traceError),
          })
        } catch {
          // Trace and logger failures are both isolated from route behavior.
        }
      }
    },
  }
}
