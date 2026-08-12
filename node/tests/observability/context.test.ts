import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  correlationIdFromHeaders,
  normalizeRequestId,
  statusClass,
  traceIdFromTraceparent,
  workspaceClass,
} from '../../observability/context'

describe('observability request context', () => {
  it('retains bounded correlation IDs and replaces invalid input', () => {
    const uuid = '019ff71c-dc83-7a32-a82a-8f391a7e546a'

    assert.equal(correlationIdFromHeaders({ get: () => uuid }), uuid)
    assert.match(
      correlationIdFromHeaders({
        get: () => 'sync-01:attempt-2-product-summer-dress',
      }),
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
  })

  it('exports only bounded opaque request IDs', () => {
    assert.equal(
      normalizeRequestId('019ff71c-dc83-7a32-a82a-8f391a7e546a'),
      '019ff71c-dc83-7a32-a82a-8f391a7e546a'
    )
    assert.equal(normalizeRequestId('product-summer-dress-123'), undefined)
  })

  it('accepts only valid W3C traceparent trace IDs', () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'

    assert.equal(
      traceIdFromTraceparent(`00-${traceId}-00f067aa0ba902b7-01`),
      traceId
    )
    assert.equal(traceIdFromTraceparent('00-invalid'), undefined)
    assert.equal(
      traceIdFromTraceparent(
        '00-00000000000000000000000000000000-00f067aa0ba902b7-01'
      ),
      undefined
    )
  })

  it('uses bounded workspace and status dimensions', () => {
    assert.equal(workspaceClass('master', true), 'master')
    assert.equal(workspaceClass('blue', true), 'production_workspace')
    assert.equal(workspaceClass('dev', false), 'development_workspace')
    assert.equal(statusClass(429), '4xx')
    assert.equal(statusClass(999), 'unknown')
  })
})
