import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import {
  beginDependencyObservation,
  beginObservation,
} from '../../observability/observer'
import type {
  FleetTelemetryEvent,
  FleetTelemetryExporter,
} from '../../observability/types'

interface CounterCall {
  name: string
  attributes?: Record<string, unknown>
}

const diagnosticsGlobal = global as typeof global & {
  diagnosticsMetrics?: {
    incrementCounter(
      name: string,
      value: number,
      attributes?: Record<string, unknown>
    ): void
    recordLatency(): void
    setGauge(): void
  }
}

const context = {
  account: 'store',
  workspace: 'master',
  production: true,
  appVersion: '6.6.0',
  method: 'GET',
  correlationId: 'correlation-1',
  logger: {
    debug() {},
    info() {},
    warn() {},
    error() {},
  },
}

const capture = () => {
  const events: FleetTelemetryEvent[] = []
  const exporter: FleetTelemetryExporter = {
    enabled: true,
    async export(event) {
      events.push(event)

      return true
    },
  }

  return { events, exporter }
}

afterEach(() => {
  delete diagnosticsGlobal.diagnosticsMetrics
})

describe('request and dependency observation boundaries', () => {
  it('a route completion emits only a request metric/event', async () => {
    const counters: CounterCall[] = []
    const { events, exporter } = capture()

    diagnosticsGlobal.diagnosticsMetrics = {
      incrementCounter(name, _value, attributes) {
        counters.push({ name, attributes })
      },
      recordLatency() {},
      setGauge() {},
    }

    const observation = beginObservation(context, exporter)

    await observation.finish({
      route: 'catalog.products.get',
      operation: 'products.get',
      outcome: 'auth_denied',
      status: 401,
      errorKind: 'authentication',
      failed: false,
    })
    await new Promise((resolve) => setImmediate(resolve))

    assert.deepEqual(
      counters.map((call) => call.name),
      ['turbotraffic_vtex_http_requests_total']
    )
    assert.equal(events.length, 1)
    assert.equal(events[0].event, 'request.completed')
    assert.equal(events[0].dependency, 'none')
  })

  it('an actual client call emits only a dependency metric/event', async () => {
    const counters: CounterCall[] = []
    const { events, exporter } = capture()

    diagnosticsGlobal.diagnosticsMetrics = {
      incrementCounter(name, _value, attributes) {
        counters.push({ name, attributes })
      },
      recordLatency() {},
      setGauge() {},
    }

    const observation = beginDependencyObservation(context, exporter)

    await observation.finish({
      route: 'catalog.products.get',
      operation: 'products.get',
      dependency: 'catalog',
      outcome: 'success',
      status: 200,
      upstreamStatus: 200,
      errorKind: 'none',
      failed: false,
    })
    await new Promise((resolve) => setImmediate(resolve))

    assert.deepEqual(
      counters.map((call) => call.name),
      ['turbotraffic_vtex_upstream_requests_total']
    )
    assert.equal(events.length, 1)
    assert.equal(events[0].event, 'dependency.completed')
    assert.equal(events[0].dependency, 'catalog')
  })

  it('isolates synchronous logger and exporter failures', async () => {
    const failure = (): never => {
      throw new Error('instrumentation unavailable')
    }

    const observation = beginObservation(
      {
        ...context,
        logger: {
          debug: failure,
          info: failure,
          warn: failure,
          error: failure,
        },
      },
      {
        enabled: true,
        export: failure,
      }
    )

    await assert.doesNotReject(
      observation.finish({
        route: 'catalog.products.get',
        operation: 'products.get',
        outcome: 'upstream_error',
        status: 502,
        errorKind: 'upstream',
        failed: true,
      })
    )
  })
})
