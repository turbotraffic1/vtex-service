/* eslint-disable jest/expect-expect */

import assert from 'node:assert/strict'
import test from 'node:test'

import { keywordValidate } from '../../middlewares/keywordValidate'
import { xmlValidate } from '../../middlewares/xmlValidate'
import { createContext, createNextSpy, invoke } from './helpers'

for (const keyword of ['product', 'product-123', 'A1-b2-C3']) {
  test(`keyword validation accepts existing slug ${keyword}`, async () => {
    const { ctx, redirects } = createContext({ keyword })
    const spy = createNextSpy()

    await invoke(keywordValidate, ctx, spy.next)

    assert.equal(spy.calls, 1)
    assert.deepEqual(redirects, [])
  })
}

for (const keyword of ['', 's', 'two words', 'bad_value', ['array']]) {
  test(`keyword validation redirects invalid value ${JSON.stringify(
    keyword
  )}`, async () => {
    const { ctx, headers } = createContext({ keyword })
    const spy = createNextSpy()

    await invoke(keywordValidate, ctx, spy.next)

    assert.equal(spy.calls, 0)
    assert.equal(ctx.response.status, 301)
    assert.equal(headers.Location, 'https://store.example.com')
    assert.equal(ctx.body, '')
  })
}

for (const index of ['1', '-1', '1.5', ' 2 ']) {
  test(`XML validation preserves numeric coercion for ${JSON.stringify(
    index
  )}`, async () => {
    const { ctx, redirects } = createContext({ index })
    const spy = createNextSpy()

    await invoke(xmlValidate, ctx, spy.next)

    assert.equal(spy.calls, 1)
    assert.deepEqual(redirects, [])
  })
}

for (const index of ['', '0', 'not-a-number', undefined]) {
  test(`XML validation redirects invalid index ${JSON.stringify(
    index
  )}`, async () => {
    const { ctx, headers } = createContext({ index })
    const spy = createNextSpy()

    await invoke(xmlValidate, ctx, spy.next)

    assert.equal(spy.calls, 0)
    assert.equal(ctx.response.status, 301)
    assert.equal(headers.Location, 'https://store.example.com')
    assert.equal(ctx.body, '')
  })
}
