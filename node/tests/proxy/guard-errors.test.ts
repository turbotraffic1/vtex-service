import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { mapUpstreamError } from '../../contracts/proxyError'
import { CatalogProxyGuard } from '../../middlewares/proxy/guard'

describe('catalog proxy guard and upstream errors', () => {
  it('limits concurrency per account and route, then releases permits', () => {
    const guard = new CatalogProxyGuard({
      maxConcurrent: 2,
      requestsPerMinute: 120,
    })

    const first = guard.acquire('account-a', 'products.get')
    const second = guard.acquire('account-a', 'products.get')

    assert.equal(first.inflight, 1)
    assert.equal(second.inflight, 2)

    assert.throws(
      () => guard.acquire('account-a', 'products.get'),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'local_concurrency_limited'
    )

    assert.doesNotThrow(() =>
      guard.acquire('account-b', 'products.get').release()
    )
    assert.throws(
      () => guard.acquire('account-a', 'skus.get'),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'local_concurrency_limited'
    )

    assert.equal(first.release(), 1)
    assert.doesNotThrow(() => guard.acquire('account-a', 'skus.get').release())
    assert.equal(second.release(), 0)
  })

  it('uses a token bucket for the per-route emergency rate limit', () => {
    let now = 0
    const guard = new CatalogProxyGuard({
      maxConcurrent: 2,
      requestsPerMinute: 2,
      now: () => now,
    })

    guard.acquire('account', 'products.list').release()
    guard.acquire('account', 'products.list').release()
    assert.throws(() => guard.acquire('account', 'products.list'))

    now += 30_000
    assert.doesNotThrow(() =>
      guard.acquire('account', 'products.list').release()
    )
  })

  it('evicts the least recently used idle account instead of growing its maps', () => {
    let now = 0
    const guard = new CatalogProxyGuard({
      maxConcurrent: 2,
      maxTrackedAccounts: 2,
      maxTrackedStates: 8,
      requestsPerMinute: 1,
      now: () => now,
    })

    guard.acquire('account-a', 'products.get').release()
    now += 1
    guard.acquire('account-b', 'products.get').release()
    now += 1

    assert.throws(() => guard.acquire('account-a', 'products.get'))
    now += 1
    guard.acquire('account-c', 'products.get').release()

    assert.doesNotThrow(() =>
      guard.acquire('account-b', 'products.get').release()
    )
  })

  it('evicts idle route state but never an inflight route state', () => {
    const guard = new CatalogProxyGuard({
      maxConcurrent: 2,
      maxTrackedAccounts: 2,
      maxTrackedStates: 1,
      requestsPerMinute: 1,
    })

    guard.acquire('account', 'products.get').release()
    assert.doesNotThrow(() => guard.acquire('account', 'skus.get').release())
    assert.doesNotThrow(() =>
      guard.acquire('account', 'products.get').release()
    )

    const inflight = guard.acquire('account', 'products.list')

    assert.throws(
      () => guard.acquire('account', 'products.offers'),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'local_capacity_limited'
    )
    inflight.release()
  })

  it('fails closed when every account entry at capacity is inflight', () => {
    const guard = new CatalogProxyGuard({
      maxConcurrent: 2,
      maxTrackedAccounts: 2,
      maxTrackedStates: 2,
      requestsPerMinute: 120,
    })

    const accountA = guard.acquire('account-a', 'products.get')
    const accountB = guard.acquire('account-b', 'products.get')

    assert.throws(
      () => guard.acquire('account-c', 'products.get'),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'local_capacity_limited'
    )

    accountA.release()
    accountB.release()
  })

  it('maps upstream timeouts without exposing internal error text', () => {
    const mapped = mapUpstreamError({
      code: 'ETIMEDOUT',
      message: 'secret auth token and upstream stack',
    })

    assert.equal(mapped.status, 504)
    assert.equal(mapped.code, 'upstream_timeout')
    assert.doesNotMatch(mapped.message, /secret|token|stack/i)
  })

  it('maps oversized upstream responses to a stable generic 502', () => {
    const mapped = mapUpstreamError({
      code: 'ERR_BAD_RESPONSE',
      message: 'maxContentLength size of 8388608 exceeded',
    })

    assert.equal(mapped.status, 502)
    assert.equal(mapped.code, 'upstream_unavailable')
    assert.doesNotMatch(mapped.message, /8388608|maxContentLength/i)
  })

  it('preserves only Retry-After for upstream VTEX 429 responses', () => {
    const mapped = mapUpstreamError({
      response: {
        status: 429,
        headers: {
          'retry-after': '12',
          'set-cookie': 'VtexIdclientAutCookie=must-not-leak',
        },
      },
    })

    assert.equal(mapped.status, 429)
    assert.equal(mapped.code, 'upstream_rate_limited')
    assert.equal(mapped.retryAfter, '12')
    assert.doesNotMatch(JSON.stringify(mapped), /VtexIdclientAutCookie/)
  })

  it('drops malformed Retry-After values before they reach a response header', () => {
    const mapped = mapUpstreamError({
      response: {
        status: 429,
        headers: { 'retry-after': '1\r\nX-Injected: true' },
      },
    })

    assert.equal(mapped.retryAfter, undefined)
  })
})
