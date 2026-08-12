import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import {
  beginVtexRouteObservation,
  observeVtexDependency,
  observeVtexRoute,
} from '../../observability/integration'
import {
  clearInstallationFleetSinks,
  installationFleetSinkCount,
} from '../../observability/fleetAdmission'
import { clearFleetTelemetrySettingsCache } from '../../observability/settings'
import type { FleetTelemetryEvent } from '../../observability/types'

const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

const waitForImmediate = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(() => resolve())
  })

const waitFor = async (
  predicate: () => boolean,
  attemptsRemaining = 200
): Promise<void> => {
  if (predicate()) {
    return
  }

  if (attemptsRemaining === 0) {
    assert.fail('telemetry integration did not reach the expected state')
  }

  await waitForImmediate()
  await waitFor(predicate, attemptsRemaining - 1)
}

const repeatSequentially = async (
  count: number,
  action: (index: number) => Promise<void>,
  index = 0
): Promise<void> => {
  if (index >= count) {
    return
  }

  await action(index)
  await repeatSequentially(count, action, index + 1)
}

describe('lazy fleet telemetry integration', () => {
  beforeEach(() => {
    clearFleetTelemetrySettingsCache()
    clearInstallationFleetSinks()
  })

  it('buffers request and dependency events until route completion', async () => {
    let settingsCalls = 0
    const sent: FleetTelemetryEvent[] = []
    const ctx = {
      method: 'GET',
      status: 200,
      get: (name: string) =>
        name === 'x-turbotraffic-correlation-id'
          ? '019ff71c-dc83-7a32-a82a-8f391a7e546a'
          : '',
      vtex: {
        account: 'deferred-store',
        workspace: 'master',
        production: true,
        logger,
      },
      clients: {
        apps: {
          async getAppSettings() {
            settingsCalls++

            return {
              fleetTelemetryEnabled: true,
              fleetTelemetryCredential:
                'deferred-export-credential-at-least-32-characters',
            }
          },
        },
        telemetryIngress: {
          async send(payload: FleetTelemetryEvent) {
            sent.push(payload)
          },
        },
      },
    }

    const route = beginVtexRouteObservation(ctx, {
      route: 'catalog.products.get',
      operation: 'products.get',
    })

    assert.equal(settingsCalls, 0)
    await observeVtexDependency(
      ctx,
      {
        route: 'catalog.products.get',
        operation: 'products.get',
        dependency: 'catalog',
      },
      async () => ({ status: 200 })
    )
    assert.equal(settingsCalls, 0)
    assert.equal(sent.length, 0)

    await route.finish()
    assert.equal(settingsCalls, 0)

    await waitFor(() => sent.length === 2)

    assert.equal(settingsCalls, 1)
    assert.deepEqual(
      sent.map((item) => item.event),
      ['dependency.completed', 'request.completed']
    )
    assert.deepEqual(
      sent.map((item) => item.correlationId),
      [
        '019ff71c-dc83-7a32-a82a-8f391a7e546a',
        '019ff71c-dc83-7a32-a82a-8f391a7e546a',
      ]
    )
  })

  it('does not emit an upstream event for an auth short-circuit', async () => {
    const sent: FleetTelemetryEvent[] = []
    const ctx = {
      method: 'GET',
      status: 401,
      get: () => '',
      vtex: {
        account: 'auth-store',
        workspace: 'master',
        production: true,
        logger,
      },
      clients: {
        apps: {
          async getAppSettings() {
            return {
              fleetTelemetryEnabled: true,
              fleetTelemetryCredential:
                'auth-export-credential-at-least-32-characters',
            }
          },
        },
        telemetryIngress: {
          async send(payload: FleetTelemetryEvent) {
            sent.push(payload)
          },
        },
      },
    }

    const route = beginVtexRouteObservation(ctx, {
      route: 'catalog.products.get',
      operation: 'products.get',
    })

    route.mark({
      status: 401,
      outcome: 'auth_denied',
      errorKind: 'authentication',
    })
    await route.finish()
    await waitFor(() => sent.length === 1)

    assert.equal(sent.length, 1)
    assert.equal(sent[0].event, 'request.completed')
    assert.equal(sent[0].dependency, 'none')
  })

  it('classifies mapped upstream rate limits and timeouts without reading bodies', async () => {
    const sent: FleetTelemetryEvent[] = []
    const ctx = {
      method: 'GET',
      status: 502,
      get: () => '',
      vtex: {
        account: 'mapped-error-store',
        workspace: 'master',
        production: true,
        logger,
      },
    }

    const route = beginVtexRouteObservation(ctx, {
      route: 'catalog.products.get',
      operation: 'products.get',
      exporter: {
        enabled: true,
        async export(payload: FleetTelemetryEvent) {
          sent.push(payload)

          return true
        },
      },
    })

    const mappedRateLimit = Object.assign(new Error('rate limited'), {
      status: 429,
      code: 'upstream_rate_limited',
    })

    const response = {
      status: 504,
      get data(): never {
        throw new Error('response bodies must not be inspected')
      },
    }

    const mappedTimeout = Object.assign(new Error('timed out'), {
      status: 504,
      code: 'upstream_timeout',
      response,
    })

    await assert.rejects(
      observeVtexDependency(
        ctx,
        {
          route: 'catalog.products.get',
          operation: 'products.get',
          dependency: 'catalog',
        },
        async () => {
          throw mappedRateLimit
        }
      ),
      (error) => error === mappedRateLimit
    )
    await assert.rejects(
      observeVtexDependency(
        ctx,
        {
          route: 'catalog.products.get',
          operation: 'products.get',
          dependency: 'catalog',
        },
        async () => {
          throw mappedTimeout
        }
      ),
      (error) => error === mappedTimeout
    )

    await route.finish()
    await waitFor(() => sent.length === 3)

    const dependencyEvents = sent.filter(
      (payload) => payload.event === 'dependency.completed'
    )

    assert.deepEqual(
      dependencyEvents.map(({ status, outcome, errorKind }) => ({
        status,
        outcome,
        errorKind,
      })),
      [
        {
          status: 429,
          outcome: 'upstream_rate_limited',
          errorKind: 'rate_limit',
        },
        { status: 504, outcome: 'timeout', errorKind: 'timeout' },
      ]
    )
  })

  it('preserves the original dependency error when classifyError throws', async () => {
    const original = Object.assign(new Error('upstream failed'), {
      status: 429,
    })

    const ctx = {
      method: 'GET',
      status: 502,
      get: () => '',
      vtex: {
        account: 'classifier-store',
        workspace: 'master',
        production: true,
        logger,
      },
    }

    await assert.rejects(
      observeVtexDependency(
        ctx,
        {
          route: 'catalog.products.get',
          operation: 'products.get',
          dependency: 'catalog',
          classifyError() {
            throw new Error('instrumentation classifier failed')
          },
        },
        async () => {
          throw original
        }
      ),
      (error) => error === original
    )
  })

  it('records a falsy thrown dependency value as a failure', async () => {
    const sent: FleetTelemetryEvent[] = []
    const ctx = {
      method: 'GET',
      status: 200,
      get: () => '',
      vtex: {
        account: 'falsy-dependency-store',
        workspace: 'master',
        production: true,
        logger,
      },
    }

    let rejected = false

    try {
      await observeVtexDependency(
        ctx,
        {
          route: 'catalog.products.get',
          operation: 'products.get',
          dependency: 'catalog',
          exporter: {
            enabled: true,
            async export(payload: FleetTelemetryEvent) {
              sent.push(payload)

              return true
            },
          },
        },
        () => Promise.reject(0)
      )
    } catch (error) {
      rejected = true
      assert.equal(error, 0)
    }

    assert.equal(rejected, true)
    await waitFor(() => sent.length === 1)
    assert.deepEqual(
      {
        status: sent[0].status,
        outcome: sent[0].outcome,
        errorKind: sent[0].errorKind,
      },
      { status: 502, outcome: 'upstream_error', errorKind: 'upstream' }
    )
  })

  it('records a route that throws undefined as a failure', async () => {
    const sent: FleetTelemetryEvent[] = []
    const middleware = observeVtexRoute({
      route: 'legacy.version',
      operation: 'version.get',
      exporter: () => ({
        enabled: true,
        async export(payload: FleetTelemetryEvent) {
          sent.push(payload)

          return true
        },
      }),
    })

    const ctx = {
      method: 'GET',
      status: 200,
      get: () => '',
      vtex: {
        account: 'falsy-route-store',
        workspace: 'master',
        production: true,
        logger,
      },
    }

    let rejected = false

    try {
      await middleware(ctx, () => Promise.reject(undefined))
    } catch (error) {
      rejected = true
      assert.equal(error, undefined)
    }

    assert.equal(rejected, true)
    await waitFor(() => sent.length === 1)
    assert.deepEqual(
      {
        status: sent[0].status,
        outcome: sent[0].outcome,
        errorKind: sent[0].errorKind,
      },
      { status: 500, outcome: 'internal_error', errorKind: 'internal' }
    )
  })

  it('keeps an incoming W3C trace ID and parent span as one context', async () => {
    const incomingTraceId = '11111111111111111111111111111111'
    const incomingParentSpanId = '2222222222222222'
    const nativeTraceId = '33333333333333333333333333333333'
    const sent: FleetTelemetryEvent[] = []
    const ctx = {
      method: 'GET',
      status: 200,
      get: (name: string) =>
        name === 'traceparent'
          ? `00-${incomingTraceId}-${incomingParentSpanId}-01`
          : '',
      vtex: {
        account: 'trace-context-store',
        workspace: 'master',
        production: true,
        logger,
        tracer: {
          traceId: nativeTraceId,
          startSpan(): never {
            throw new Error('native span unavailable in unit test')
          },
        },
      },
    }

    const route = beginVtexRouteObservation(ctx, {
      route: 'catalog.products.get',
      operation: 'products.get',
      exporter: {
        enabled: true,
        async export(payload: FleetTelemetryEvent) {
          sent.push(payload)

          return true
        },
      },
    })

    assert.equal(route.traceId, incomingTraceId)
    await route.finish()
    await waitFor(() => sent.length === 1)

    assert.equal(sent[0].traceId, incomingTraceId)
    assert.equal(sent[0].parentSpanId, incomingParentSpanId)
    assert.notEqual(sent[0].traceId, nativeTraceId)
  })

  it('fails disabled installations before global dispatcher admission', async () => {
    let settingsCalls = 0
    let transportCalls = 0
    const ctx = {
      method: 'GET',
      status: 200,
      get: () => '',
      vtex: {
        account: 'disabled-store',
        workspace: 'master',
        production: true,
        logger,
      },
      clients: {
        apps: {
          async getAppSettings() {
            settingsCalls++

            return { fleetTelemetryEnabled: false }
          },
        },
        telemetryIngress: {
          async send() {
            transportCalls++
          },
        },
      },
    }

    await repeatSequentially(20, async () => {
      const route = beginVtexRouteObservation(ctx, {
        route: 'legacy.version',
        operation: 'version.get',
      })

      await route.finish()
    })

    await waitForImmediate()
    await waitForImmediate()

    assert.equal(settingsCalls, 1)
    assert.equal(transportCalls, 0)
    assert.equal(installationFleetSinkCount(), 0)
  })

  it('uses bounded admission by default for legacy route wrappers', async () => {
    let nextCompleted = false
    let settingsCalls = 0
    let transportCalls = 0
    const middleware = observeVtexRoute({
      route: 'legacy.version',
      operation: 'version.get',
    })

    const ctx = {
      method: 'GET',
      status: 200,
      get: () => '',
      vtex: {
        account: 'legacy-store',
        workspace: 'master',
        production: true,
        logger,
      },
      clients: {
        apps: {
          async getAppSettings() {
            assert.equal(nextCompleted, true)
            settingsCalls++

            return { fleetTelemetryEnabled: false }
          },
        },
        telemetryIngress: {
          async send() {
            transportCalls++
          },
        },
      },
    }

    await middleware(ctx, async () => {
      nextCompleted = true
    })
    assert.equal(settingsCalls, 0)

    await waitForImmediate()
    await waitForImmediate()

    assert.equal(settingsCalls, 1)
    assert.equal(transportCalls, 0)
  })

  it('hard-caps installation sink state', async () => {
    await repeatSequentially(300, async (index) => {
      const route = beginVtexRouteObservation(
        {
          method: 'GET',
          status: 200,
          get: () => '',
          vtex: {
            account: `store-${index}`,
            workspace: 'master',
            production: true,
            logger,
          },
          clients: {
            apps: {
              async getAppSettings() {
                return { fleetTelemetryEnabled: false }
              },
            },
            telemetryIngress: {
              async send() {
                return undefined
              },
            },
          },
        },
        { route: 'legacy.version', operation: 'version.get' }
      )

      await route.finish()
    })

    assert.equal(installationFleetSinkCount(), 128)
  })
})
