/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { IOContext } from '@vtex/api'

import CatalogProxyClient from '../../clients/catalogProxy'
import KeywordFetcher from '../../clients/keywordFetcher'
import MessagesProxyClient from '../../clients/messagesProxy'
import SitemapFetcher from '../../clients/sitemapFetcher'
import TelemetryIngressClient from '../../clients/telemetryIngress'
import XmlFetcher from '../../clients/xmlFetcher'
import type { FleetTelemetryEvent } from '../../observability'

const ioContext = (): IOContext =>
  ({
    account: 'merchant-account',
    authToken: 'vtex-app-token',
    binding: null,
    logger: { debug() {}, error() {}, info() {}, warn() {} },
    operationId: 'operation',
    production: false,
    product: 'store',
    region: 'aws-us-east-1',
    requestId: 'request',
    route: { declarer: '', id: '', params: {}, type: 'public' },
    segmentToken: '',
    sessionToken: '',
    tenant: null,
    userAgent: 'tests',
    workspace: 'master',
  } as unknown as IOContext)

interface HttpCapture {
  config: Record<string, unknown>
  path: string
}

const captureCatalog = (): {
  calls: HttpCapture[]
  client: CatalogProxyClient
} => {
  const calls: HttpCapture[] = []
  const client = new CatalogProxyClient(ioContext())
  const http = {
    getRaw: async (path: string, config: Record<string, unknown>) => {
      calls.push({ config, path })

      return { data: {}, headers: {}, status: 200 }
    },
  }

  Object.defineProperty(client, 'http', { value: http })

  return { calls, client }
}

describe('catalog proxy VTEX clients', () => {
  it('sets an app-token header, zero retries, and a ten-second budget', () => {
    const catalog = new CatalogProxyClient(ioContext())
    const messages = new MessagesProxyClient(ioContext())

    for (const client of [catalog, messages]) {
      const options = Reflect.get(client, 'options')

      assert.equal(options.retries, 0)
      assert.equal(options.timeout, 10_000)
      assert.equal(options.headers.VtexIdclientAutCookie, 'vtex-app-token')
    }
  })

  it('disables framework error tracing that can serialize customer data', () => {
    const clients = [
      new CatalogProxyClient(ioContext()),
      new MessagesProxyClient(ioContext()),
      new KeywordFetcher(ioContext()),
      new SitemapFetcher(ioContext()),
      new XmlFetcher(ioContext()),
      new TelemetryIngressClient(ioContext()),
    ]

    for (const client of clients) {
      const options = Reflect.get(client, 'options')

      assert.equal(options.tracer.isTraceSampled, false)
    }
  })

  it('calls only the allow-listed Catalog/Search paths with exact params', async () => {
    const { calls, client } = captureCatalog()

    await client.getProductsAndSkus(0, 249)
    await client.getProduct(42)
    await client.getSku(43, 2)
    await client.getProductOffers(42)
    await client.getProductTranslations(42, 'es-CO')
    await client.getSkuTranslations(43)

    assert.deepEqual(calls, [
      {
        path: '/api/catalog_system/pvt/products/GetProductAndSkuIds',
        config: {
          maxContentLength: 8 * 1024 * 1024,
          metric: 'catalog-proxy-products-list',
          params: { _from: 0, _to: 249 },
        },
      },
      {
        path: '/api/catalog_system/pvt/products/productget/42',
        config: {
          maxContentLength: 8 * 1024 * 1024,
          metric: 'catalog-proxy-product-get',
        },
      },
      {
        path: '/api/catalog_system/pvt/sku/stockkeepingunitbyid/43',
        config: {
          maxContentLength: 8 * 1024 * 1024,
          metric: 'catalog-proxy-sku-get',
          params: { sc: 2 },
        },
      },
      {
        path: '/api/catalog_system/pub/products/offers/42',
        config: {
          maxContentLength: 8 * 1024 * 1024,
          metric: 'catalog-proxy-product-offers',
        },
      },
      {
        path: '/api/catalog/pvt/product/42/language',
        config: {
          maxContentLength: 8 * 1024 * 1024,
          metric: 'catalog-proxy-product-translations',
          params: { locale: 'es-CO' },
        },
      },
      {
        path: '/api/catalog/pvt/stockkeepingunit/43/language',
        config: {
          maxContentLength: 8 * 1024 * 1024,
          metric: 'catalog-proxy-sku-translations',
        },
      },
    ])
  })

  it('uses fixed Messages queries and bounded metric names', async () => {
    const calls: Array<Record<string, unknown>> = []
    const client = new MessagesProxyClient(ioContext())
    const graphql = {
      query: async (
        operation: Record<string, unknown>,
        config: Record<string, unknown>
      ) => {
        calls.push({ config, operation })

        return { data: {} }
      },
    }

    Object.defineProperty(client, 'graphql', { value: graphql })

    await client.getLanguages()
    await client.translate({
      indexedByFrom: [{ from: 'en-US', messages: [{ content: 'shoe' }] }],
      to: 'es-CO',
    })

    assert.equal(
      (calls[0].config as Record<string, unknown>).metric,
      'catalog-proxy-message-languages'
    )
    assert.equal(
      (calls[0].config as Record<string, unknown>).maxContentLength,
      2 * 1024 * 1024
    )
    assert.match(
      (calls[0].operation as Record<string, string>).query,
      /languages\s*\{\s*supported\s+default/
    )
    assert.equal(
      (calls[1].config as Record<string, unknown>).metric,
      'catalog-proxy-message-translate'
    )
    assert.equal(
      (calls[1].config as Record<string, unknown>).maxContentLength,
      2 * 1024 * 1024
    )
    assert.match(
      (calls[1].operation as Record<string, string>).query,
      /translate\(args: \$args\)/
    )
  })

  it('caps the telemetry ingress response without retrying', async () => {
    const calls: Array<Record<string, unknown>> = []
    const client = new TelemetryIngressClient(ioContext())
    const http = {
      async post(
        path: string,
        payload: Record<string, unknown>,
        config: Record<string, unknown>
      ) {
        calls.push({ config, path, payload })
      },
    }

    Object.defineProperty(client, 'http', { value: http })

    const payload: FleetTelemetryEvent = {
      schemaVersion: 1,
      timestamp: '2026-08-12T00:00:00.000Z',
      event: 'request.completed',
      account: 'merchant-account',
      workspaceClass: 'master',
      appVersion: '6.6.0',
      route: 'legacy.version',
      method: 'GET',
      operation: 'version.get',
      dependency: 'none',
      outcome: 'success',
      status: 200,
      statusClass: '2xx',
      durationMs: 1,
      errorKind: 'none',
      correlationId: '019ff71c-dc83-7a32-a82a-8f391a7e546a',
    }

    await client.send(payload, { Authorization: 'Bearer test-credential' })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, 'telemetry/v1/vtex/events')
    assert.deepEqual(calls[0].config, {
      headers: { Authorization: 'Bearer test-credential' },
      maxContentLength: 64 * 1024,
      metric: 'telemetry-ingress-export',
      retries: 0,
      timeout: 750,
    })
  })
})
