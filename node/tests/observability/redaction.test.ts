import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  containsForbiddenTelemetry,
  errorFingerprint,
  hasForbiddenTelemetryField,
  sanitizeError,
  sanitizeTelemetry,
} from '../../observability/redaction'

describe('telemetry redaction', () => {
  it('removes credentials, JWTs, and catalog/customer data recursively', () => {
    const secret =
      'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJzdG9yZSJ9.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

    const sanitized = sanitizeTelemetry({
      authorization: `Bearer ${secret}`,
      nested: {
        authToken: 'vtex-token',
        cookie: 'VtexIdclientAutCookie=rotating-token',
        keyword: 'private-keyword',
        productId: 123,
        price: 99.9,
      },
      safe: 'catalog request failed',
    })

    const serialized = JSON.stringify(sanitized)

    assert.doesNotMatch(
      serialized,
      /vtex-token|rotating-token|private-keyword|123|99\.9/
    )
    assert.doesNotMatch(serialized, /eyJhbGci/)
    assert.equal(containsForbiddenTelemetry(sanitized), false)
  })

  it('produces a stable fingerprint without preserving volatile IDs', () => {
    assert.equal(
      errorFingerprint(new Error('SKU 123 failed at https://one.example/path')),
      errorFingerprint(new Error('SKU 456 failed at https://two.example/path'))
    )
  })

  it('sanitizes error messages and stacks', () => {
    const token = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJhIn0.signature'
    const sanitized = sanitizeError(
      new Error(
        `Bearer ${token} productId=123 https://store.example/api/catalog/pvt/product/123/language`
      )
    )

    assert.doesNotMatch(
      JSON.stringify(sanitized),
      /eyJhbGci|productId=123|store\.example|\/api\/catalog/
    )
    assert.equal(sanitized.stack, undefined)
    assert.match(sanitized.message, /^\[REDACTED_ERROR:[a-f0-9]{16}\]$/)
  })

  it('does not preserve attacker-controlled Error names', () => {
    const error = new Error('failed')

    error.name = 'Bearer secret-in-error-name'

    const sanitized = sanitizeError(error)

    assert.equal(sanitized.name, 'Error')
    assert.doesNotMatch(JSON.stringify(sanitized), /secret-in-error-name/)
  })

  it('redacts every JWT when a string contains more than one', () => {
    const first = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJhIn0.firstsignature'
    const second = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJiIn0.secondsignature'
    const sanitized = sanitizeTelemetry(`tokens: ${first} then ${second}`)

    assert.doesNotMatch(sanitized, /eyJhbGci/)
    assert.equal((sanitized.match(/\[REDACTED\]/g) ?? []).length, 2)
  })

  it('detects forbidden fields immediately before transport', () => {
    assert.equal(hasForbiddenTelemetryField({ productId: '[REDACTED]' }), true)
    assert.equal(
      containsForbiddenTelemetry({ event: 'request.completed', route: 'safe' }),
      false
    )
  })
})
