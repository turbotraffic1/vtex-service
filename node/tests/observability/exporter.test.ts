import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  FailOpenFleetTelemetryExporter,
  TELEMETRY_CONTRACT_VERSION,
  TelemetryWarningThrottle,
} from '../../observability/exporter'
import type { FleetTelemetryEvent, LoggerLike } from '../../observability/types'

const logger: LoggerLike = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

const credential = 'test-fleet-credential-32-characters'

const event: FleetTelemetryEvent = {
  schemaVersion: 1,
  timestamp: '2026-08-12T00:00:00.000Z',
  event: 'request.completed',
  account: 'store',
  workspaceClass: 'master',
  appVersion: '6.6.0',
  route: 'legacy.version',
  method: 'GET',
  operation: 'version.get',
  dependency: 'none',
  outcome: 'success',
  status: 200,
  statusClass: '2xx',
  durationMs: 4,
  errorKind: 'none',
  correlationId: 'correlation-1',
}

describe('fail-open fleet telemetry exporter', () => {
  it('is disabled unless transport and config are both present', async () => {
    const exporter = new FailOpenFleetTelemetryExporter({
      enabled: true,
      credential,
      logger,
    })

    assert.equal(exporter.enabled, false)
    assert.equal(await exporter.export(event), false)
  })

  it('sends the fixed-field versioned event contract', async () => {
    let capturedHeaders: Record<string, string> | undefined
    let capturedPayload: FleetTelemetryEvent | undefined
    const exporter = new FailOpenFleetTelemetryExporter({
      enabled: true,
      credential,
      logger,
      transport: {
        async send(payload, headers) {
          capturedPayload = payload
          capturedHeaders = headers
        },
      },
    })

    const eventWithExtraFields: FleetTelemetryEvent & {
      requestContext: { authorization: string }
      productId: number
    } = {
      ...event,
      requestContext: { authorization: 'test-only-extra-field' },
      productId: 123,
    }

    assert.equal(await exporter.export(eventWithExtraFields), true)
    assert.equal(
      capturedHeaders?.['X-TurboTraffic-Telemetry-Contract'],
      TELEMETRY_CONTRACT_VERSION
    )
    assert.equal(capturedHeaders?.Authorization, `Bearer ${credential}`)
    assert.ok(capturedPayload)
    assert.equal('requestContext' in capturedPayload, false)
    assert.equal('productId' in capturedPayload, false)
    assert.doesNotMatch(
      JSON.stringify(capturedPayload),
      /test-only-extra-field/
    )
  })

  it('never exposes transport failure to the request path', async () => {
    const exporter = new FailOpenFleetTelemetryExporter({
      enabled: true,
      credential,
      logger,
      transport: {
        async send() {
          throw new Error('collector down')
        },
      },
    })

    assert.equal(await exporter.export(event), false)
  })

  it('rejects malformed values inside allowed fields before transport', async () => {
    let called = false
    const warnings: unknown[] = []
    const exporter = new FailOpenFleetTelemetryExporter({
      enabled: true,
      credential,
      logger: {
        ...logger,
        warn(message) {
          warnings.push(message)
        },
      },
      transport: {
        async send() {
          called = true
        },
      },
    })

    assert.equal(
      await exporter.export({
        ...event,
        operation: {
          nested: { credential: 'test-only-nested-field' },
        } as unknown as FleetTelemetryEvent['operation'],
      }),
      false
    )
    assert.equal(called, false)
    assert.deepEqual(warnings, [
      {
        event: 'observability.telemetry_dropped',
        reason: 'invalid_event',
      },
    ])
  })

  it('shares warning throttling across recreated installation exporters', async () => {
    let warnings = 0
    const throttle = new TelemetryWarningThrottle()
    const warningLogger: LoggerLike = {
      ...logger,
      warn() {
        warnings++
      },
    }

    const transport = {
      async send() {
        throw new Error('collector down')
      },
    }

    const first = new FailOpenFleetTelemetryExporter({
      enabled: true,
      credential,
      logger: warningLogger,
      transport,
      warningThrottle: throttle,
    })

    const recreated = new FailOpenFleetTelemetryExporter({
      enabled: true,
      credential,
      logger: warningLogger,
      transport,
      warningThrottle: throttle,
    })

    await first.export(event)
    await recreated.export(event)

    assert.equal(warnings, 1)
  })
})
