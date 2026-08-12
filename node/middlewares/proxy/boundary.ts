import type {
  CatalogProxyErrorBody,
  CatalogProxyOperation,
  CatalogProxyRoute,
} from '../../contracts/catalogProxy'
import { CATALOG_PROXY_ROUTE_BY_OPERATION } from '../../contracts/catalogProxy'
import { CatalogProxyError } from '../../contracts/proxyError'
import {
  beginVtexRouteObservation,
  correlationIdFromHeaders,
  incrementAuthFailure,
  incrementRateLimitRejection,
} from '../../observability'
import type {
  ErrorKind,
  RouteObservationHandle,
  TelemetryOutcome,
} from '../../observability'

const setErrorResponse = (
  ctx: Context,
  error: CatalogProxyError,
  correlationId: string
): void => {
  const body: CatalogProxyErrorBody = {
    error: {
      code: error.code,
      message: error.message,
      correlationId,
    },
  }

  ctx.status = error.status
  ctx.type = 'application/json'
  ctx.body = body

  if (error.retryAfter) {
    ctx.set('Retry-After', error.retryAfter)
  }

  if (error.status === 401) {
    ctx.set(
      'WWW-Authenticate',
      'Bearer realm="turbotraffic-catalog", error="invalid_token"'
    )
  }
}

interface ErrorObservation {
  errorKind: ErrorKind
  outcome: TelemetryOutcome
}

const classifyProxyError = (error: CatalogProxyError): ErrorObservation => {
  if (error.status === 401) {
    return { errorKind: 'authentication', outcome: 'auth_denied' }
  }

  if (error.status === 403) {
    return { errorKind: 'authorization', outcome: 'auth_denied' }
  }

  if (error.status === 400 || error.status === 405) {
    return { errorKind: 'validation', outcome: 'validation_error' }
  }

  if (error.status === 429) {
    return {
      errorKind: 'rate_limit',
      outcome:
        error.code === 'upstream_rate_limited'
          ? 'upstream_rate_limited'
          : 'local_rate_limited',
    }
  }

  if (error.status === 504) {
    return { errorKind: 'timeout', outcome: 'timeout' }
  }

  if (error.status === 502) {
    return { errorKind: 'upstream', outcome: 'upstream_error' }
  }

  return { errorKind: 'internal', outcome: 'internal_error' }
}

const recordProxyRejection = (
  route: CatalogProxyRoute,
  error: CatalogProxyError,
  observation: ErrorObservation
): void => {
  if (observation.outcome === 'auth_denied') {
    incrementAuthFailure(route, observation.errorKind)
  }

  if (error.status === 429) {
    incrementRateLimitRejection(
      route,
      error.code === 'upstream_rate_limited' ? 'upstream' : 'local'
    )
  }
}

export const catalogProxyBoundary = (operation: CatalogProxyOperation) =>
  async function catalogProxyBoundaryMiddleware(
    ctx: Context,
    next: () => Promise<unknown>
  ): Promise<void> {
    const correlationId = correlationIdFromHeaders({
      get: (name) => ctx.get(name) || undefined,
    })

    const route = CATALOG_PROXY_ROUTE_BY_OPERATION[operation]
    let observation: RouteObservationHandle | undefined

    ctx.state.catalogProxy = { correlationId, operation }
    ctx.set('X-TurboTraffic-Correlation-Id', correlationId)
    ctx.set('Cache-Control', 'private, no-store, max-age=0, must-revalidate')
    ctx.set('Pragma', 'no-cache')
    ctx.set('Expires', '0')

    try {
      observation = beginVtexRouteObservation(ctx, {
        route,
        operation,
        correlationId,
      })
    } catch {
      // Observability is fail-open and cannot block the proxy.
    }

    try {
      await next()
    } catch (error) {
      const proxyError =
        error instanceof CatalogProxyError
          ? error
          : new CatalogProxyError(
              500,
              'internal_error',
              'The catalog proxy could not complete the request.'
            )

      const errorObservation = classifyProxyError(proxyError)

      observation?.mark({
        ...errorObservation,
        status: proxyError.status,
        failed: true,
      })

      recordProxyRejection(route, proxyError, errorObservation)
      setErrorResponse(ctx, proxyError, correlationId)
    } finally {
      try {
        await observation?.finish()
      } catch {
        // Observability must never replace an already-produced proxy response.
      }
    }
  }
