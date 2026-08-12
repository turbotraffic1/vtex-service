import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import {
  emitDependencyMetric,
  emitRequestMetric,
  METRIC_NAMES,
} from '../../observability/metrics'

interface MetricCall {
  type: 'counter' | 'latency'
  name?: string
  value: number | [number, number]
  attributes?: Record<string, unknown>
}

const diagnosticsGlobal = global as typeof global & {
  diagnosticsMetrics?: {
    incrementCounter(
      name: string,
      value: number,
      attributes?: Record<string, unknown>
    ): void
    recordLatency(
      value: number | [number, number],
      attributes?: Record<string, unknown>
    ): void
    setGauge(): void
  }
}

afterEach(() => {
  delete diagnosticsGlobal.diagnosticsMetrics
})

describe('builder 7 native diagnostics metrics', () => {
  it('degrades to a no-op when diagnostics are unavailable', () => {
    assert.doesNotThrow(() =>
      emitRequestMetric({
        route: 'legacy.version',
        operation: 'version.get',
        outcome: 'success',
        statusClass: '2xx',
        errorKind: 'none',
        appVersion: '6.6.0',
        durationMs: 10,
      })
    )
  })

  it('uses fixed names and bounded dimensions', () => {
    const calls: MetricCall[] = []

    diagnosticsGlobal.diagnosticsMetrics = {
      incrementCounter(name, value, attributes) {
        calls.push({ type: 'counter', name, value, attributes })
      },
      recordLatency(value, attributes) {
        calls.push({ type: 'latency', value, attributes })
      },
      setGauge() {},
    }

    emitDependencyMetric({
      route: 'catalog.products.list',
      operation: 'products.list',
      dependency: 'catalog',
      outcome: 'upstream_rate_limited',
      statusClass: '4xx',
      errorKind: 'rate_limit',
      appVersion: '6.6.0',
      durationMs: 27,
    })

    assert.equal(calls[0].name, METRIC_NAMES.upstreamRequests)
    assert.deepEqual(calls[0].attributes, {
      dependency: 'catalog',
      operation: 'products.list',
      outcome: 'upstream_rate_limited',
      status_class: '4xx',
      error_kind: 'rate_limit',
    })
    assert.equal(calls[1].type, 'latency')
    assert.equal(calls[1].attributes?.telemetry_scope, 'turbotraffic_upstream')
    assert.equal(calls[1].attributes?.dependency, 'catalog')
    assert.equal(Object.keys(calls[0].attributes ?? {}).length, 5)
    assert.equal(Object.keys(calls[1].attributes ?? {}).length, 5)
    assert.equal(calls[1].attributes?.app_version, undefined)
  })

  it('never exceeds the conservative builder custom-attribute limit', () => {
    const calls: MetricCall[] = []

    diagnosticsGlobal.diagnosticsMetrics = {
      incrementCounter(name, value, attributes) {
        calls.push({ type: 'counter', name, value, attributes })
      },
      recordLatency(value, attributes) {
        calls.push({ type: 'latency', value, attributes })
      },
      setGauge() {},
    }

    emitRequestMetric({
      route: 'legacy.version',
      operation: 'version.get',
      outcome: 'success',
      statusClass: '2xx',
      errorKind: 'none',
      appVersion: '6.6.0',
      durationMs: 5,
    })

    assert.equal(calls.length, 2)
    assert.ok(
      calls.every(({ attributes }) => Object.keys(attributes ?? {}).length <= 5)
    )
    assert.equal(calls[1].attributes?.telemetry_scope, 'turbotraffic_request')
  })

  it('swallows diagnostics client failures', () => {
    diagnosticsGlobal.diagnosticsMetrics = {
      incrementCounter() {
        throw new Error('diagnostics down')
      },
      recordLatency() {
        throw new Error('diagnostics down')
      },
      setGauge() {},
    }

    assert.doesNotThrow(() =>
      emitRequestMetric({
        route: 'legacy.keyword',
        operation: 'keyword.get',
        outcome: 'upstream_error',
        statusClass: '3xx',
        errorKind: 'upstream',
        appVersion: '6.6.0',
        durationMs: 100,
      })
    )
  })
})
