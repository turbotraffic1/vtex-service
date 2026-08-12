export class CatalogProxyError extends Error {
  public readonly retryAfter?: string

  constructor(
    public readonly status: number,
    public readonly code: string,
    details: string | { message: string; retryAfter?: string }
  ) {
    super(typeof details === 'string' ? details : details.message)
    this.name = 'CatalogProxyError'
    const retryAfter =
      typeof details === 'string' ? undefined : details.retryAfter

    this.retryAfter =
      retryAfter && /^[0-9]{1,10}$/.test(retryAfter) ? retryAfter : undefined
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const readHeader = (headers: unknown, name: string): string | undefined => {
  if (!isRecord(headers)) {
    return undefined
  }

  const value = headers[name] ?? headers[name.toLowerCase()]

  if (typeof value === 'string') {
    return value
  }

  if (typeof value === 'number') {
    return String(value)
  }

  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0]
  }

  return undefined
}

const isTimeout = (error: Record<string, unknown>): boolean => {
  const { code } = error
  const { message } = error

  return (
    code === 'ECONNABORTED' ||
    code === 'ETIMEDOUT' ||
    (typeof message === 'string' && /timeout/i.test(message))
  )
}

export const mapUpstreamError = (error: unknown): CatalogProxyError => {
  if (!isRecord(error)) {
    return new CatalogProxyError(
      502,
      'upstream_unavailable',
      'The VTEX upstream service is unavailable.'
    )
  }

  if (isTimeout(error)) {
    return new CatalogProxyError(
      504,
      'upstream_timeout',
      'The VTEX upstream service timed out.'
    )
  }

  const { response } = error

  if (isRecord(response) && response.status === 429) {
    return new CatalogProxyError(429, 'upstream_rate_limited', {
      message: 'VTEX rate limited this operation.',
      retryAfter: readHeader(response.headers, 'retry-after'),
    })
  }

  return new CatalogProxyError(
    502,
    'upstream_unavailable',
    'The VTEX upstream service is unavailable.'
  )
}
