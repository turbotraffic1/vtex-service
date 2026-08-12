import { createHash } from 'crypto'

const REDACTED = '[REDACTED]'
const MAX_DEPTH = 8
const MAX_STRING_LENGTH = 2048

const SECRET_KEY =
  /(?:authorization|cookie|token|secret|signature|password|private.?key|appkey|apptoken|auth.?token|jwt)/i

const CATALOG_KEY =
  /(?:keyword|product.?id|sku.?id|price|translation|catalog.?payload|request.?body|response.?body|query.?string|raw.?url)/i

const JWT_SOURCE = '\\beyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\b'
const JWT_DETECT = new RegExp(JWT_SOURCE)
const JWT_REPLACE = new RegExp(JWT_SOURCE, 'g')
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/i
const COOKIE = /\bVtexIdclientAutCookie\s*[=:]\s*[^\s,;]+/i
const AUTH_PAIR =
  /\b(?:X-VTEX-API-AppKey|X-VTEX-API-AppToken|authorization|cookie)\s*[=:]\s*[^\s,;]+/i

const ABSOLUTE_URL = /\bhttps?:\/\/[^\s)\]}]+/i
const VTEX_API_PATH = /\/api\/[A-Za-z0-9._~!$&'()*+,;=:@%/?=-]+/i
const CATALOG_VALUE =
  /\b(?:keyword|product.?id|sku.?id|price|translation|locale)\s*[=:]\s*[^\s,;]+/i

export const sanitizeString = (value: string): string =>
  value
    .replace(JWT_REPLACE, REDACTED)
    .replace(new RegExp(BEARER.source, 'gi'), `Bearer ${REDACTED}`)
    .replace(
      new RegExp(COOKIE.source, 'gi'),
      `VtexIdclientAutCookie=${REDACTED}`
    )
    .replace(new RegExp(AUTH_PAIR.source, 'gi'), REDACTED)
    .replace(new RegExp(ABSOLUTE_URL.source, 'gi'), '[REDACTED_URL]')
    .replace(new RegExp(VTEX_API_PATH.source, 'gi'), '[REDACTED_URL]')
    .replace(new RegExp(CATALOG_VALUE.source, 'gi'), REDACTED)
    .slice(0, MAX_STRING_LENGTH)

const sanitizeUnknown = (
  value: unknown,
  depth = 0,
  seen = new WeakSet()
): unknown => {
  if (depth > MAX_DEPTH) {
    return '[TRUNCATED]'
  }

  if (typeof value === 'string') {
    return sanitizeString(value)
  }

  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }

  if (typeof value !== 'object') {
    return String(value)
  }

  if (seen.has(value)) {
    return '[CIRCULAR]'
  }

  seen.add(value)

  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map((item) => sanitizeUnknown(item, depth + 1, seen))
  }

  const result: Record<string, unknown> = {}

  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key) || CATALOG_KEY.test(key)) {
      result[key] = REDACTED
      continue
    }

    result[key] = sanitizeUnknown(item, depth + 1, seen)
  }

  return result
}

export const sanitizeTelemetry = <T>(value: T): T => sanitizeUnknown(value) as T

const walkObject = (
  value: unknown,
  visit: (key: string, item: unknown) => boolean,
  seen = new WeakSet()
): boolean => {
  if (!value || typeof value !== 'object' || seen.has(value)) {
    return false
  }

  seen.add(value)

  if (Array.isArray(value)) {
    return value.some((item) => walkObject(item, visit, seen))
  }

  return Object.entries(value).some(
    ([key, item]) => visit(key, item) || walkObject(item, visit, seen)
  )
}

const errorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message
  }

  if (typeof error === 'string') {
    return error
  }

  return 'unknown error'
}

export const errorFingerprint = (error: unknown): string => {
  const errorName = error instanceof Error ? error.name : typeof error
  const rawMessage = errorMessage(error)
  const boundedCode =
    error && typeof error === 'object' && 'code' in error
      ? String(error.code)
          .replace(/[^A-Za-z0-9._-]/g, '')
          .slice(0, 64)
      : ''

  const messageClass = /timeout|timed out/i.test(rawMessage)
    ? 'timeout'
    : /rate.?limit|too many requests/i.test(rawMessage)
    ? 'rate_limit'
    : /unauthori|forbidden|permission/i.test(rawMessage)
    ? 'authorization'
    : /invalid|validation|malformed/i.test(rawMessage)
    ? 'validation'
    : 'other'

  return createHash('sha256')
    .update(`${errorName}:${boundedCode}:${messageClass}`)
    .digest('hex')
    .slice(0, 16)
}

export interface SanitizedError {
  name: string
  message: string
  stack?: string
  fingerprint: string
}

export const sanitizeError = (error: unknown): SanitizedError => {
  const source = error instanceof Error ? error : new Error(errorMessage(error))
  const fingerprint = errorFingerprint(source)
  const safeName =
    /^(?:Error|TypeError|RangeError|SyntaxError|URIError|EvalError|AggregateError)$/.test(
      source.name
    )
      ? source.name
      : 'Error'

  return {
    name: safeName,
    message: `[REDACTED_ERROR:${fingerprint}]`,
    fingerprint,
  }
}

const serialized = (value: unknown): string => JSON.stringify(value)

export const containsForbiddenTelemetry = (value: unknown): boolean => {
  const text = serialized(value)
  const forbiddenField = walkObject(value, (key, item) => {
    if (!SECRET_KEY.test(key) && !CATALOG_KEY.test(key)) {
      return false
    }

    return item !== REDACTED
  })

  return (
    forbiddenField ||
    JWT_DETECT.test(text) ||
    /VtexIdclientAutCookie/i.test(text) ||
    /X-VTEX-API-App(?:Key|Token)/i.test(text)
  )
}

export const hasForbiddenTelemetryField = (value: unknown): boolean =>
  walkObject(value, (key) => SECRET_KEY.test(key) || CATALOG_KEY.test(key))
