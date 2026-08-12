import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Readable } from 'node:stream'

import type { CatalogProxyRequestState } from '../../contracts/catalogProxy'
import { CatalogProxyError } from '../../contracts/proxyError'
import {
  validateProductOffers,
  validateProductRange,
  validateSku,
} from '../../middlewares/proxy/entityValidation'
import {
  parseJsonBody,
  parseTranslateArgs,
} from '../../middlewares/proxy/messageValidation'
import { canonicalLocale } from '../../middlewares/proxy/validationCommon'

const context = (
  querystring = '',
  params: Record<string, unknown> = {}
): Context =>
  ({
    querystring,
    state: {
      catalogProxy: {
        correlationId: '11111111-1111-4111-8111-111111111111',
        operation: 'products.list',
      } satisfies CatalogProxyRequestState,
    },
    vtex: { route: { params } },
  } as unknown as Context)

const expectInvalid = async (call: () => unknown | Promise<unknown>) => {
  await assert.rejects(Promise.resolve().then(call), (error: unknown) => {
    assert.ok(error instanceof CatalogProxyError)
    assert.equal(error.status, 400)
    assert.equal(error.code, 'invalid_request')

    return true
  })
}

describe('catalog proxy validation', () => {
  it('applies the default inclusive product window', async () => {
    const ctx = context()
    let reachedHandler = false

    await validateProductRange(ctx, async () => {
      reachedHandler = true
    })

    assert.equal(reachedHandler, true)
    assert.equal(ctx.state.catalogProxy?.from, 0)
    assert.equal(ctx.state.catalogProxy?.to, 249)
  })

  it('rejects duplicate, unsupported, reversed, and oversized query ranges', async () => {
    await Promise.all(
      [
        'from=0&from=1&to=2',
        'from=0&to=1&account=other',
        'from=4&to=3',
        'from=0&to=250',
      ].map((query) =>
        expectInvalid(() =>
          validateProductRange(context(query), async () => {})
        )
      )
    )
  })

  it('accepts only positive SKU IDs and positive sales channels', async () => {
    const ctx = context('sc=2', { skuId: '42' })

    await validateSku(ctx, async () => {})
    assert.equal(ctx.state.catalogProxy?.skuId, 42)
    assert.equal(ctx.state.catalogProxy?.salesChannel, 2)

    await expectInvalid(() =>
      validateSku(context('sc=0', { skuId: '42' }), async () => {})
    )
    await expectInvalid(() =>
      validateSku(context('', { skuId: '../42' }), async () => {})
    )
  })

  it('rejects undocumented query parameters on the product offers route', async () => {
    const ctx = context('', { productId: '42' })

    await validateProductOffers(ctx, async () => {})
    assert.equal(ctx.state.catalogProxy?.productId, 42)

    await expectInvalid(() =>
      validateProductOffers(
        context('sc=1', { productId: '42' }),
        async () => {}
      )
    )
  })

  it('accepts bounded canonical BCP-47 extension tags', () => {
    assert.equal(
      canonicalLocale('en-US-u-ca-gregory', 'locale'),
      'en-US-u-ca-gregory'
    )
    assert.throws(() => canonicalLocale('es-co', 'locale'))
  })

  it('validates and preserves the native Messages TranslateArgs shape', () => {
    const args = parseTranslateArgs({
      indexedByFrom: [
        {
          from: 'en-US',
          messages: [{ content: 'shoe', behavior: 'USER_ONLY' }],
        },
      ],
      to: 'es-CO',
      encoding: 'ICU',
    })

    assert.deepEqual(args, {
      indexedByFrom: [
        {
          from: 'en-US',
          messages: [{ content: 'shoe', behavior: 'USER_ONLY' }],
        },
      ],
      to: 'es-CO',
      encoding: 'ICU',
    })
  })

  it('rejects noncanonical locales, unknown fields, and message overflows', () => {
    for (const body of [
      {
        indexedByFrom: [{ from: 'en-us', messages: [{ content: 'shoe' }] }],
        to: 'es-CO',
      },
      {
        indexedByFrom: [{ from: 'en-US', messages: [{ content: 'shoe' }] }],
        to: 'es-CO',
        arbitraryUpstreamPath: '/api/anything',
      },
      {
        indexedByFrom: [
          {
            from: 'en-US',
            messages: Array.from({ length: 257 }, () => ({ content: 'x' })),
          },
        ],
        to: 'es-CO',
      },
    ]) {
      assert.throws(
        () => parseTranslateArgs(body),
        (error: unknown) =>
          error instanceof CatalogProxyError && error.status === 400
      )
    }
  })

  it('enforces JSON content type and a streamed 64 KiB limit', async () => {
    const makeBodyContext = (
      serialized: string,
      contentType: string
    ): Context => {
      const req = Readable.from([
        serialized,
      ]) as unknown as NodeJS.ReadableStream & {
        headers: Record<string, string>
      }

      req.headers = {
        'content-length': String(Buffer.byteLength(serialized)),
        'content-type': contentType,
      }

      return {
        req,
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? contentType : '',
      } as unknown as Context
    }

    assert.deepEqual(
      await parseJsonBody(
        makeBodyContext('{"value":true}', 'application/json; charset=utf-8')
      ),
      { value: true }
    )
    await expectInvalid(() =>
      parseJsonBody(makeBodyContext('{}', 'text/plain'))
    )
    await expectInvalid(() =>
      parseJsonBody(
        makeBodyContext(
          JSON.stringify({ value: 'x'.repeat(65 * 1024) }),
          'application/json'
        )
      )
    )
  })
})
