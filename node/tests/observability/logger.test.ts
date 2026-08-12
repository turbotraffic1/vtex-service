import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import {
  clearObservationLogLimiters,
  logObservation,
  observationLogLimiterSize,
} from '../../observability/logger'

const context = (
  account: string,
  calls: { error: number; info: number; warn: number }
) => ({
  account,
  workspace: 'master',
  workspaceClass: 'master' as const,
  production: true,
  appVersion: '6.6.0',
  method: 'GET',
  correlationId: '019ff71c-dc83-7a32-a82a-8f391a7e546a',
  logger: {
    debug() {},
    info() {
      calls.info++
    },
    warn() {
      calls.warn++
    },
    error() {
      calls.error++
    },
  },
})

describe('bounded structured observation logging', () => {
  beforeEach(() => clearObservationLogLimiters())

  it('caps retained failure logs without falling through to success sampling', () => {
    const calls = { error: 0, info: 0, warn: 0 }
    const logContext = context('store', calls)

    for (let index = 0; index < 500; index++) {
      logObservation(
        {
          context: logContext,
          observation: {
            route: 'catalog.products.get',
            operation: 'products.get',
            outcome: 'upstream_error',
            status: 502,
            errorKind: 'upstream',
            failed: true,
          },
          durationMs: 10,
          event: 'request.completed',
        },
        1_786_492_800_000
      )
    }

    assert.equal(calls.error, 100)
    assert.equal(calls.info, 0)
  })

  it('hard-caps per-account limiter state', () => {
    for (let index = 0; index < 300; index++) {
      const calls = { error: 0, info: 0, warn: 0 }

      logObservation({
        context: context(`store-${index}`, calls),
        observation: {
          route: 'legacy.version',
          operation: 'version.get',
          outcome: 'internal_error',
          status: 500,
          errorKind: 'internal',
          failed: true,
        },
        durationMs: 1,
        event: 'request.completed',
      })
    }

    assert.equal(observationLogLimiterSize(), 256)
  })
})
