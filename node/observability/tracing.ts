import type { Span } from '@vtex/api'

import type { ErrorKind, LoggerLike } from './types'

interface TracerLike {
  startSpan: (name: string) => Span
  traceId?: string
}

export interface SpanHandle {
  span?: Span
  traceId?: string
  finish(status: number, errorKind: ErrorKind, failed: boolean): void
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
    finish(status, errorKind, failed) {
      try {
        span?.setTag('http.status_code', status)

        if (failed) {
          span?.setTag('error', true)
          span?.log({
            event: 'error',
            error_kind: errorKind,
          })
        }

        span?.finish()
      } catch {
        try {
          logger.warn({
            event: 'observability.trace_failure',
          })
        } catch {
          // Trace and logger failures are both isolated from route behavior.
        }
      }
    },
  }
}
