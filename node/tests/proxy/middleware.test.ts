/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, it } from 'node:test'

import { authenticateCatalogProxy } from '../../middlewares/proxy/authenticate'
import { catalogProxyBoundary } from '../../middlewares/proxy/boundary'
import { guardCatalogProxy } from '../../middlewares/proxy/guard'
import {
  getMessageLanguages,
  getProduct,
  translateMessages,
} from '../../middlewares/proxy/handlers'
import { catalogProxyServiceRoutes } from '../../middlewares/proxy/routes'
import { observeVtexRoute } from '../../observability'

class MockUpstreamError extends Error {
  constructor(
    public readonly response: {
      headers: Record<string, string>
      status: number
    }
  ) {
    super('Mock upstream failure')
  }
}

const NOW: number = Math.floor(Date.now() / 1000)
const CORRELATION_ID = '11111111-1111-4111-8111-111111111111'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const publicKeyPem = publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString()

const tokenFor = (sub = 'merchant-account'): string => {
  const header = Buffer.from(
    JSON.stringify({ alg: 'EdDSA', kid: 'test' })
  ).toString('base64url')

  const claims = Buffer.from(
    JSON.stringify({
      iss: 'turbotraffic-catalog-sync',
      aud: 'turbotraffic-vtex-catalog-proxy',
      sub,
      scope: ['catalog:products:read'],
      iat: NOW - 1,
      exp: NOW + 60,
      jti: 'test-request',
    })
  ).toString('base64url')

  const input = `${header}.${claims}`

  return `${input}.${sign(null, Buffer.from(input), privateKey).toString(
    'base64url'
  )}`
}

const baseContext = (): Context => {
  const responseHeaders: Record<string, string> = {}

  return {
    clients: {},
    get(name: string) {
      return name.toLowerCase() === 'authorization'
        ? `Bearer ${tokenFor()}`
        : ''
    },
    set(name: string, value: string) {
      responseHeaders[name] = value
    },
    method: 'GET',
    state: {},
    vtex: {
      account: 'merchant-account',
      production: false,
      workspace: 'master',
    },
    responseHeaders,
  } as unknown as Context
}

describe('catalog proxy middleware contract', () => {
  it('provides stable names for VTEX middleware timing and diagnostics', () => {
    assert.equal(
      catalogProxyBoundary('products.get').name,
      'catalogProxyBoundaryMiddleware'
    )
    assert.equal(
      authenticateCatalogProxy('catalog:products:read').name,
      'authenticateCatalogProxyMiddleware'
    )
    assert.equal(
      guardCatalogProxy('products.get').name,
      'guardCatalogProxyMiddleware'
    )
    assert.equal(
      observeVtexRoute({
        route: 'catalog.products.get',
        operation: 'products.get',
      }).name,
      'observeVtexRouteMiddleware'
    )
  })

  it('reuses a valid caller correlation ID and echoes the canonical header', async () => {
    const ctx = baseContext()

    ctx.get = (name: string) =>
      name.toLowerCase() === 'x-turbotraffic-correlation-id'
        ? CORRELATION_ID
        : ''

    await catalogProxyBoundary('products.get')(ctx, async () => {
      ctx.status = 204
    })

    assert.equal(
      (ctx as unknown as { responseHeaders: Record<string, string> })
        .responseHeaders['X-TurboTraffic-Correlation-Id'],
      CORRELATION_ID
    )
  })

  it('does not call next when caller authentication fails', async () => {
    const ctx = baseContext()
    let calledNext = false

    ctx.state.catalogProxy = {
      correlationId: CORRELATION_ID,
      operation: 'products.get',
    }

    await assert.rejects(
      authenticateCatalogProxy('catalog:products:read', async () => [
        { kid: 'test', publicKeyPem },
      ])(
        {
          ...ctx,
          get: () => `Bearer ${tokenFor('other-account')}`,
        } as Context,
        async () => {
          calledNext = true
        }
      )
    )
    assert.equal(calledNext, false)
  })

  it('maps auth failures to a stable correlated response without token text', async () => {
    const ctx = baseContext()
    const boundary = catalogProxyBoundary('products.get')

    await boundary(ctx, async () => {
      await authenticateCatalogProxy('catalog:products:read', async () => [
        { kid: 'test', publicKeyPem },
      ])(
        { ...ctx, get: () => 'Bearer broken.token.value' } as Context,
        async () => {}
      )
    })

    assert.equal(ctx.status, 401)
    assert.equal(ctx.type, 'application/json')
    assert.equal(
      (ctx.body as { error: { code: string } }).error.code,
      'invalid_token'
    )
    assert.match(
      (ctx.body as { error: { correlationId: string } }).error.correlationId,
      /^[0-9a-f-]{36}$/
    )
    assert.doesNotMatch(JSON.stringify(ctx.body), /broken\.token\.value/)
  })

  it('forwards raw successful Catalog JSON and invokes the remaining chain', async () => {
    const ctx = baseContext()
    let calledNext = false

    ctx.state.catalogProxy = {
      correlationId: CORRELATION_ID,
      operation: 'products.get',
      productId: 42,
    }
    Object.defineProperty(ctx.clients, 'catalogProxy', {
      value: {
        getProduct: async () => ({
          data: { Id: 42, Name: 'Raw product' },
          headers: { 'content-type': 'application/json; charset=utf-8' },
          status: 200,
        }),
      },
    })

    await getProduct(ctx, async () => {
      calledNext = true
    })

    assert.equal(calledNext, true)
    assert.equal(ctx.status, 200)
    assert.deepEqual(ctx.body, { Id: 42, Name: 'Raw product' })
    assert.equal(
      (ctx as unknown as { responseHeaders: Record<string, string> })
        .responseHeaders['Content-Type'],
      'application/json; charset=utf-8'
    )
  })

  it('rejects a 200 HTML/WAF response instead of treating it as catalog JSON', async () => {
    const ctx = baseContext()

    ctx.state.catalogProxy = {
      correlationId: CORRELATION_ID,
      operation: 'products.get',
      productId: 42,
    }
    Object.defineProperty(ctx.clients, 'catalogProxy', {
      value: {
        getProduct: async () => ({
          data: '<html>blocked</html>',
          headers: { 'content-type': 'text/html' },
          status: 200,
        }),
      },
    })

    await assert.rejects(
      getProduct(ctx, async () => {}),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'invalid_upstream_response'
    )
  })

  it('rejects 200 Catalog JSON error, empty, and wrong-entity payloads', async () => {
    const invalidPayloads = [
      { error: { message: 'blocked' } },
      {},
      { Id: 99, Name: 'A different product' },
    ]

    await Promise.all(
      invalidPayloads.map(async (data) => {
        const ctx = baseContext()

        ctx.state.catalogProxy = {
          correlationId: CORRELATION_ID,
          operation: 'products.get',
          productId: 42,
        }
        Object.defineProperty(ctx.clients, 'catalogProxy', {
          value: {
            getProduct: async () => ({
              data,
              headers: { 'content-type': 'application/json' },
              status: 200,
            }),
          },
        })

        await assert.rejects(
          getProduct(ctx, async () => {}),
          (error: unknown) =>
            error instanceof Error &&
            'code' in error &&
            error.code === 'invalid_upstream_response'
        )
      })
    )
  })

  it('rejects a successful status with an empty Catalog body', async () => {
    const ctx = baseContext()

    ctx.state.catalogProxy = {
      correlationId: CORRELATION_ID,
      operation: 'products.get',
      productId: 42,
    }
    Object.defineProperty(ctx.clients, 'catalogProxy', {
      value: {
        getProduct: async () => ({
          data: undefined,
          headers: { 'content-type': 'application/json' },
          status: 204,
        }),
      },
    })

    await assert.rejects(
      getProduct(ctx, async () => {}),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'invalid_upstream_response'
    )
  })

  it('validates Messages result shapes and preserves valid GraphQL envelopes', async () => {
    const languagesContext = baseContext()

    languagesContext.state.catalogProxy = {
      correlationId: CORRELATION_ID,
      operation: 'translations.messages.languages',
    }
    Object.defineProperty(languagesContext.clients, 'messagesProxy', {
      value: {
        getLanguages: async () => ({
          data: {
            languages: { default: 'en-US', supported: ['en-US', 'es-CO'] },
          },
        }),
      },
    })

    await getMessageLanguages(languagesContext, async () => {})
    assert.deepEqual(languagesContext.body, {
      data: {
        languages: { default: 'en-US', supported: ['en-US', 'es-CO'] },
      },
    })

    const invalidLanguagesContext = baseContext()

    invalidLanguagesContext.state.catalogProxy = {
      correlationId: CORRELATION_ID,
      operation: 'translations.messages.languages',
    }
    Object.defineProperty(invalidLanguagesContext.clients, 'messagesProxy', {
      value: { getLanguages: async () => ({ data: {} }) },
    })

    await assert.rejects(
      getMessageLanguages(invalidLanguagesContext, async () => {}),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'invalid_upstream_response'
    )
  })

  it('rejects empty, malformed, and error-bearing Messages translations', async () => {
    const invalidResponses = [
      { data: { translate: [] } },
      { data: { translate: [42] } },
      {
        data: { translate: ['zapato'] },
        errors: [{ message: 'partial failure' }],
      },
    ]

    await Promise.all(
      invalidResponses.map(async (response) => {
        const ctx = baseContext()

        ctx.state.catalogProxy = {
          correlationId: CORRELATION_ID,
          operation: 'translations.messages.translate',
          translateArgs: {
            indexedByFrom: [{ from: 'en-US', messages: [{ content: 'shoe' }] }],
            to: 'es-CO',
          },
        }
        Object.defineProperty(ctx.clients, 'messagesProxy', {
          value: { translate: async () => response },
        })

        await assert.rejects(
          translateMessages(ctx, async () => {}),
          (error: unknown) =>
            error instanceof Error &&
            'code' in error &&
            error.code === 'invalid_upstream_response'
        )
      })
    )
  })

  it('wraps unsupported verbs for every proxy route in the stable boundary', async () => {
    const unsupportedRequests = [
      ['catalogProducts', 'POST', 'GET'],
      ['catalogProduct', 'POST', 'GET'],
      ['catalogSku', 'POST', 'GET'],
      ['catalogProductOffers', 'POST', 'GET'],
      ['catalogProductTranslations', 'POST', 'GET'],
      ['catalogSkuTranslations', 'POST', 'GET'],
      ['catalogMessageLanguages', 'POST', 'GET'],
      ['catalogMessageTranslate', 'GET', 'POST'],
    ] as const

    const previousMetrics = Reflect.get(globalThis, 'metrics')

    Reflect.set(globalThis, 'metrics', { batch() {} })

    try {
      await Promise.all(
        unsupportedRequests.map(
          async ([routeName, unsupportedMethod, allowedMethod]) => {
            const ctx = baseContext()

            ctx.method = unsupportedMethod
            await catalogProxyServiceRoutes[routeName](ctx, async () => {})

            const headers = (
              ctx as unknown as {
                responseHeaders: Record<string, string>
              }
            ).responseHeaders

            assert.equal(ctx.status, 405)
            assert.equal(
              (ctx.body as { error: { code: string } }).error.code,
              'method_not_allowed'
            )
            assert.equal(headers.Allow, allowedMethod)
            assert.equal(
              headers['Cache-Control'],
              'private, no-store, max-age=0, must-revalidate'
            )
            assert.match(
              (ctx.body as { error: { correlationId: string } }).error
                .correlationId,
              /^[0-9a-f-]{36}$/
            )
          }
        )
      )
    } finally {
      if (previousMetrics === undefined) {
        Reflect.deleteProperty(globalThis, 'metrics')
      } else {
        Reflect.set(globalThis, 'metrics', previousMetrics)
      }
    }
  })

  it('returns only Retry-After when VTEX responds with 429', async () => {
    const ctx = baseContext()
    const boundary = catalogProxyBoundary('products.get')

    await boundary(ctx, async () => {
      ctx.state.catalogProxy = {
        correlationId: CORRELATION_ID,
        operation: 'products.get',
        productId: 42,
      }
      Object.defineProperty(ctx.clients, 'catalogProxy', {
        value: {
          getProduct: async () =>
            Promise.reject(
              new MockUpstreamError({
                headers: {
                  'retry-after': '17',
                  'set-cookie': 'VtexIdclientAutCookie=never-forward',
                },
                status: 429,
              })
            ),
        },
      })

      await getProduct(ctx, async () => {})
    })

    assert.equal(ctx.status, 429)
    assert.equal(
      (ctx as unknown as { responseHeaders: Record<string, string> })
        .responseHeaders['Retry-After'],
      '17'
    )
    assert.doesNotMatch(JSON.stringify(ctx.body), /VtexIdclientAutCookie/)
  })
})
