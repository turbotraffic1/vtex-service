import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  FleetTelemetryDispatcher,
  materializeTelemetryEvent,
} from '../../observability/dispatcher'
import type {
  FleetTelemetryEvent,
  FleetTelemetryExporter,
} from '../../observability/types'

const FIRST_ID = '019ff71c-dc83-7a32-a82a-8f391a7e546a'
const SECOND_ID = '019ff71c-dc83-7a32-a82a-8f391a7e546b'

const event = (
  correlationId: string,
  account = 'store'
): FleetTelemetryEvent => ({
  schemaVersion: 1,
  timestamp: '2026-08-12T00:00:00.000Z',
  event: 'request.completed',
  account,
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
  correlationId,
})

const waitFor = async (
  predicate: () => boolean,
  attemptsRemaining = 200
): Promise<void> => {
  if (predicate()) {
    return
  }

  if (attemptsRemaining === 0) {
    assert.fail('dispatcher did not reach the expected state')
  }

  await new Promise<void>((resolve) => setImmediate(() => resolve()))
  await waitFor(predicate, attemptsRemaining - 1)
}

describe('fleet telemetry dispatcher', () => {
  it('bounds concurrency and drains queued events in order', async () => {
    const dispatcher = new FleetTelemetryDispatcher({
      maxConcurrentExports: 1,
      maxQueuedEvents: 4,
    })

    const sent: string[] = []
    let releaseFirst: (() => void) | undefined
    const exporter: FleetTelemetryExporter = {
      enabled: true,
      async export(item) {
        sent.push(item.correlationId)

        if (item.correlationId === FIRST_ID) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve
          })
        }

        return true
      },
    }

    dispatcher.enqueue('store\0master', exporter, [
      event(FIRST_ID),
      event(SECOND_ID),
    ])
    await waitFor(() => dispatcher.activeExports === 1)

    assert.equal(dispatcher.queued, 1)
    assert.deepEqual(sent, [FIRST_ID])
    releaseFirst?.()
    await waitFor(() => dispatcher.idle)

    assert.deepEqual(sent, [FIRST_ID, SECOND_ID])
    assert.equal(dispatcher.installationLanes, 0)
  })

  it('round-robins installations without concurrent sends per installation', async () => {
    const dispatcher = new FleetTelemetryDispatcher({
      maxConcurrentExports: 4,
      maxQueuedEvents: 8,
    })

    const sent: string[] = []
    const activeByInstallation = new Map<string, number>()
    let maxPerInstallation = 0
    const exporter: FleetTelemetryExporter = {
      enabled: true,
      async export(item) {
        const active = (activeByInstallation.get(item.account) ?? 0) + 1

        activeByInstallation.set(item.account, active)
        maxPerInstallation = Math.max(maxPerInstallation, active)
        sent.push(item.account)
        await new Promise((resolve) => setImmediate(resolve))
        activeByInstallation.set(item.account, active - 1)

        return true
      },
    }

    dispatcher.enqueue('a\0master', exporter, [
      event('a1', 'a'),
      event('a2', 'a'),
    ])
    dispatcher.enqueue('b\0master', exporter, [
      event('b1', 'b'),
      event('b2', 'b'),
    ])
    await waitFor(() => dispatcher.idle)

    assert.equal(maxPerInstallation, 1)
    assert.equal(sent.filter((account) => account === 'a').length, 2)
    assert.equal(sent.filter((account) => account === 'b').length, 2)
    assert.deepEqual(
      sent.slice(0, 2).sort((left, right) => left.localeCompare(right)),
      ['a', 'b']
    )
  })

  it('bounds queue count and bytes and ignores disabled exporters', () => {
    const dispatcher = new FleetTelemetryDispatcher({
      maxConcurrentExports: 1,
      maxQueuedBytes: 900,
      maxQueuedEvents: 2,
    })

    const enabled: FleetTelemetryExporter = {
      enabled: true,
      async export() {
        return true
      },
    }

    const disabled: FleetTelemetryExporter = {
      enabled: false,
      async export() {
        assert.fail('disabled exporter cannot be admitted')
      },
    }

    assert.equal(
      dispatcher.enqueue('disabled', disabled, [event('disabled')]),
      0
    )
    dispatcher.enqueue('store\0master', enabled, [
      event('kept'),
      event('bounded'),
      event('dropped'),
    ])

    assert.ok(dispatcher.queued <= 2)
    assert.ok(dispatcher.queuedBytes <= 900)
    assert.equal(dispatcher.installationLanes, 1)
  })

  it('caps each installation so one account cannot fill the global queue', () => {
    const dispatcher = new FleetTelemetryDispatcher({
      maxConcurrentExports: 1,
      maxEventsPerInstallation: 2,
      maxQueuedBytes: 16_000,
      maxQueuedEvents: 16,
    })

    const exporter: FleetTelemetryExporter = {
      enabled: true,
      async export() {
        return true
      },
    }

    assert.equal(
      dispatcher.enqueue('a\0master', exporter, [
        event(FIRST_ID, 'a'),
        event(SECOND_ID, 'a'),
        event('019ff71c-dc83-7a32-a82a-8f391a7e546c', 'a'),
      ]),
      2
    )
    assert.equal(
      dispatcher.enqueue('b\0master', exporter, [
        event('019ff71c-dc83-7a32-a82a-8f391a7e546d', 'b'),
      ]),
      1
    )
    assert.equal(dispatcher.queued, 3)
  })

  it('materializes only contract fields and cannot retain attached object graphs', () => {
    const requestContext = {
      authorization: 'secret',
      responseBody: { productId: 123 },
    }

    const source = Object.assign(event('safe'), {
      requestContext,
      productId: 123,
    })

    const queued = materializeTelemetryEvent(source as FleetTelemetryEvent)

    assert.ok(queued)
    assert.equal('requestContext' in queued.event, false)
    assert.equal('productId' in queued.event, false)
    assert.doesNotMatch(JSON.stringify(queued.event), /secret|productId|123/)
  })

  it('fails open when an allowed field contains a malformed value', () => {
    const malformed = {
      ...event(FIRST_ID),
      operation: { nested: 'value' },
    } as unknown as FleetTelemetryEvent

    let materialized: ReturnType<typeof materializeTelemetryEvent> | null = null

    assert.doesNotThrow(() => {
      materialized = materializeTelemetryEvent(malformed)
    })
    assert.equal(materialized, undefined)
  })
})
