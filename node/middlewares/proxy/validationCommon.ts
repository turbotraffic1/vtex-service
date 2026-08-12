import { CatalogProxyError } from '../../contracts/proxyError'

export const MAX_CATALOG_ID = 2_147_483_647

export const invalid = (message: string): CatalogProxyError =>
  new CatalogProxyError(400, 'invalid_request', message)

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const assertExactKeys = (
  value: Record<string, unknown>,
  allowed: readonly string[],
  field: string
): void => {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw invalid(`${field} contains an unsupported field.`)
  }
}

export const parsePositiveInteger = (value: unknown, field: string): number => {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) {
    throw invalid(`${field} must be a positive integer.`)
  }

  const parsed = Number(value)

  if (!Number.isSafeInteger(parsed) || parsed > MAX_CATALOG_ID) {
    throw invalid(`${field} is outside the supported range.`)
  }

  return parsed
}

export const canonicalLocale = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.length < 2 || value.length > 35) {
    throw invalid(`${field} must be a canonical BCP-47 locale.`)
  }

  try {
    const [canonical] = Intl.getCanonicalLocales(value)

    if (canonical !== value) {
      throw invalid(`${field} must be a canonical BCP-47 locale.`)
    }
  } catch (error) {
    if (error instanceof CatalogProxyError) {
      throw error
    }

    throw invalid(`${field} must be a canonical BCP-47 locale.`)
  }

  return value
}

export const queryParams = (
  ctx: Context,
  allowed: readonly string[]
): URLSearchParams => {
  const params = new URLSearchParams(ctx.querystring)

  for (const key of params.keys()) {
    if (!allowed.includes(key)) {
      throw invalid(`Query parameter ${key} is not supported.`)
    }
  }

  for (const key of allowed) {
    if (params.getAll(key).length > 1) {
      throw invalid(`Query parameter ${key} must not be repeated.`)
    }
  }

  return params
}
