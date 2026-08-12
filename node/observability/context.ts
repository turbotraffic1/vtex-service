import { randomBytes, randomUUID } from 'crypto'

import type { WorkspaceClass } from './types'

const CORRELATION_HEADER = 'x-turbotraffic-correlation-id'
const FALLBACK_CORRELATION_HEADER = 'x-correlation-id'
const CORRELATION_FORMAT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const TRACEPARENT_FORMAT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i
const TRACE_ID_FORMAT = /^[0-9a-f]{32}$/i
const SPAN_ID_FORMAT = /^[0-9a-f]{16}$/i
const ACCOUNT_FORMAT = /^[a-z0-9][a-z0-9-]{0,127}$/
const APP_VERSION_FORMAT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/
const REQUEST_ID_FORMAT =
  /^(?:[0-9a-f]{16,128}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i

interface HeaderReader {
  get(name: string): string | undefined
}

export const newCorrelationId = (): string => {
  try {
    return randomUUID()
  } catch {
    return randomBytes(16).toString('hex')
  }
}

export const newTraceId = (): string => randomBytes(16).toString('hex')

export const newSpanId = (): string => randomBytes(8).toString('hex')

export const normalizeAccount = (account: string | undefined): string =>
  account && ACCOUNT_FORMAT.test(account) ? account : 'unknown'

export const normalizeAppVersion = (version: string | undefined): string =>
  version && APP_VERSION_FORMAT.test(version) ? version : 'unknown'

export const normalizeCorrelationId = (
  correlationId: string | undefined
): string | undefined =>
  correlationId && CORRELATION_FORMAT.test(correlationId)
    ? correlationId.toLowerCase()
    : undefined

export const normalizeTraceId = (
  traceId: string | undefined
): string | undefined =>
  traceId &&
  TRACE_ID_FORMAT.test(traceId) &&
  traceId !== '00000000000000000000000000000000'
    ? traceId.toLowerCase()
    : undefined

export const normalizeSpanId = (
  spanId: string | undefined
): string | undefined =>
  spanId && SPAN_ID_FORMAT.test(spanId) && spanId !== '0000000000000000'
    ? spanId.toLowerCase()
    : undefined

export const normalizeRequestId = (
  requestId: string | undefined
): string | undefined =>
  requestId && REQUEST_ID_FORMAT.test(requestId)
    ? requestId.toLowerCase()
    : undefined

export interface TraceparentContext {
  traceId: string
  parentSpanId: string
}

export const traceContextFromTraceparent = (
  traceparent: string | undefined
): TraceparentContext | undefined => {
  const match = traceparent ? TRACEPARENT_FORMAT.exec(traceparent) : null

  if (
    !match ||
    match[1] === '00000000000000000000000000000000' ||
    match[2] === '0000000000000000'
  ) {
    return undefined
  }

  return {
    traceId: match[1].toLowerCase(),
    parentSpanId: match[2].toLowerCase(),
  }
}

export const correlationIdFromHeaders = (headers: HeaderReader): string => {
  const incoming = headers.get(CORRELATION_HEADER)
  const fallback = headers.get(FALLBACK_CORRELATION_HEADER)
  const candidate = incoming ?? fallback

  return normalizeCorrelationId(candidate) ?? newCorrelationId()
}

export const traceIdFromTraceparent = (
  traceparent: string | undefined
): string | undefined => traceContextFromTraceparent(traceparent)?.traceId

export const workspaceClass = (
  workspace: string,
  production: boolean
): WorkspaceClass => {
  if (workspace === 'master') {
    return 'master'
  }

  return production ? 'production_workspace' : 'development_workspace'
}

export const statusClass = (
  status: number
): '1xx' | '2xx' | '3xx' | '4xx' | '5xx' | 'unknown' => {
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    return `${Math.floor(status / 100)}xx` as
      | '1xx'
      | '2xx'
      | '3xx'
      | '4xx'
      | '5xx'
  }

  return 'unknown'
}
