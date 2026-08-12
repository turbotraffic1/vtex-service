/* eslint-disable jest/expect-expect */

import assert from 'node:assert/strict'
import test from 'node:test'

import { keywordGetter } from '../../middlewares/keywordGetter'
import { sitemapGetter } from '../../middlewares/sitemapGetter'
import { versionGetter } from '../../middlewares/versionGetter'
import { xmlGetter } from '../../middlewares/xmlGetter'
import { createContext, createNextSpy, invoke } from './helpers'

const NO_CACHE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
  Expires: '0',
  Pragma: 'no-cache',
}

test('keyword success preserves body bytes and no-cache headers', async () => {
  const payload = {
    data: '<html>legacy body</html>',
    errorRedirectUrl: 'https://fallback.example.com',
    isTemporal: false,
    success: true,
  }

  const { ctx, headers } = createContext(
    { keyword: 'legacy' },
    { keyword: payload }
  )

  const spy = createNextSpy()

  await invoke(keywordGetter, ctx, spy.next)

  assert.equal(ctx.body, payload.data)
  assert.deepEqual(headers, NO_CACHE_HEADERS)
  assert.equal(spy.calls, 1)
})

for (const [isTemporal, expectedStatus] of [
  [false, 301],
  [true, 302],
] as const) {
  test(`keyword failure preserves the ${expectedStatus} redirect`, async () => {
    const payload = {
      data: '',
      errorRedirectUrl: 'https://fallback.example.com',
      isTemporal,
      success: false,
    }

    const { ctx, headers } = createContext(
      { keyword: 'legacy' },
      { keyword: payload }
    )

    const spy = createNextSpy()

    await invoke(keywordGetter, ctx, spy.next)

    assert.equal(ctx.response.status, expectedStatus)
    assert.equal(headers.Location, payload.errorRedirectUrl)
    assert.equal(ctx.body, '')
    assert.equal(spy.calls, 1)
  })
}

test('keyword upstream exceptions redirect to the forwarded host and stop the chain', async () => {
  const { ctx, headers } = createContext({ keyword: 'legacy' })

  ctx.clients.keywordFetcher.getHtml = async () => {
    throw new Error('upstream unavailable')
  }

  const spy = createNextSpy()

  await invoke(keywordGetter, ctx, spy.next)

  assert.equal(ctx.response.status, 301)
  assert.equal(headers.Location, 'https://store.example.com')
  assert.equal(ctx.body, '')
  assert.equal(spy.calls, 0)
})

test('sitemap success and failure preserve body, headers, redirect, and next behavior', async () => {
  const successPayload = {
    data: '<urlset />',
    errorRedirectUrl: 'https://fallback.example.com',
    success: true,
  }

  const success = createContext({}, { sitemap: successPayload })
  const successSpy = createNextSpy()

  await invoke(sitemapGetter, success.ctx, successSpy.next)

  assert.equal(success.ctx.body, successPayload.data)
  assert.deepEqual(success.headers, NO_CACHE_HEADERS)
  assert.equal(successSpy.calls, 1)

  const failurePayload = { ...successPayload, success: false }
  const failure = createContext({}, { sitemap: failurePayload })
  const failureSpy = createNextSpy()

  await invoke(sitemapGetter, failure.ctx, failureSpy.next)

  assert.equal(failure.ctx.response.status, 301)
  assert.equal(failure.headers.Location, failurePayload.errorRedirectUrl)
  assert.equal(failure.ctx.body, '')
  assert.equal(failureSpy.calls, 1)
})

test('sitemap upstream exceptions preserve host redirect and continue the chain', async () => {
  const { ctx, headers } = createContext()

  ctx.clients.sitemapFetcher.getSitemapHtml = async () => {
    throw new Error('upstream unavailable')
  }

  const spy = createNextSpy()

  await invoke(sitemapGetter, ctx, spy.next)

  assert.equal(ctx.response.status, 301)
  assert.equal(headers.Location, 'https://store.example.com')
  assert.equal(ctx.body, '')
  assert.equal(spy.calls, 1)
})

test('XML success preserves the complete object and declared XML headers', async () => {
  const payload = { success: true, xmls: '<urlset />' }
  const { ctx, headers } = createContext({ index: '1' }, { xml: payload })
  const spy = createNextSpy()

  await invoke(xmlGetter, ctx, spy.next)

  assert.equal(ctx.body, payload)
  assert.deepEqual(headers, {
    ...NO_CACHE_HEADERS,
    'Content-Type': 'application/xml',
  })
  assert.equal(spy.calls, 1)
})

test('XML falsy payloads and exceptions preserve host redirects', async () => {
  const falsy = createContext({ index: '1' }, { xml: null })
  const falsySpy = createNextSpy()

  await invoke(xmlGetter, falsy.ctx, falsySpy.next)

  assert.equal(falsy.ctx.response.status, 301)
  assert.equal(falsy.headers.Location, 'https://store.example.com')
  assert.equal(falsy.ctx.body, '')
  assert.equal(falsySpy.calls, 1)

  const thrown = createContext({ index: '1' })

  thrown.ctx.clients.xmlFetcher.getXml = async () => {
    throw new Error('upstream unavailable')
  }

  const thrownSpy = createNextSpy()

  await invoke(xmlGetter, thrown.ctx, thrownSpy.next)

  assert.equal(thrown.ctx.response.status, 301)
  assert.equal(thrown.headers.Location, 'https://store.example.com')
  assert.equal(thrown.ctx.body, '')
  assert.equal(thrownSpy.calls, 1)
})

test('version route preserves parsed, malformed, and missing environment behavior', async () => {
  const previousAppId = process.env.VTEX_APP_ID

  try {
    process.env.VTEX_APP_ID = 'estrategiamicpartnerco.turbotraffic-app@6.6.0'
    const parsed = createContext()
    const parsedSpy = createNextSpy()

    await invoke(versionGetter, parsed.ctx, parsedSpy.next)

    assert.equal(parsed.ctx.body, '6.6.0')
    assert.equal(parsedSpy.calls, 1)

    process.env.VTEX_APP_ID = 'malformed-app-id'
    const malformed = createContext()
    const malformedSpy = createNextSpy()

    await invoke(versionGetter, malformed.ctx, malformedSpy.next)

    assert.equal(malformed.ctx.body, 'version not found')
    assert.equal(malformedSpy.calls, 1)

    delete process.env.VTEX_APP_ID
    const missing = createContext()
    const missingSpy = createNextSpy()

    await invoke(versionGetter, missing.ctx, missingSpy.next)

    assert.equal(missing.ctx.response.status, 302)
    assert.equal(missing.headers.Location, 'https://store.example.com')
    assert.equal(missingSpy.calls, 1)
  } finally {
    if (previousAppId === undefined) {
      delete process.env.VTEX_APP_ID
    } else {
      process.env.VTEX_APP_ID = previousAppId
    }
  }
})
