import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import {
  clearFleetTelemetrySettingsCache,
  getFleetTelemetrySettingsCacheStats,
  loadFleetTelemetrySettings,
  MAX_FLEET_SETTINGS_CACHE_ENTRIES,
} from '../../observability/settings'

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

const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

describe('fleet telemetry settings', () => {
  beforeEach(() => clearFleetTelemetrySettingsCache())

  it('fails disabled when credential is absent or invalid', async () => {
    const settings = await loadFleetTelemetrySettings({
      account: 'store',
      workspace: 'master',
      apps: {
        async getAppSettings() {
          return { fleetTelemetryEnabled: true }
        },
      },
      logger,
    })

    assert.deepEqual(settings, { enabled: false })
  })

  it('loads and caches valid app settings without exposing the credential', async () => {
    let calls = 0
    const credential = 'valid-settings-credential-32-characters'
    const apps = {
      async getAppSettings() {
        calls++

        return {
          fleetTelemetryEnabled: true,
          fleetTelemetryCredential: credential,
        }
      },
    }

    const first = await loadFleetTelemetrySettings({
      account: 'store',
      workspace: 'master',
      apps,
      logger,
      now: 100,
    })

    const second = await loadFleetTelemetrySettings({
      account: 'store',
      workspace: 'master',
      apps,
      logger,
      now: 200,
    })

    assert.deepEqual(first, { enabled: true, bearerCredential: credential })
    assert.deepEqual(second, first)
    assert.equal(calls, 1)
  })

  it('isolates cached credentials between workspaces in the same account', async () => {
    let calls = 0
    const apps = {
      async getAppSettings() {
        calls++

        return {
          fleetTelemetryEnabled: true,
          fleetTelemetryCredential: `workspace-credential-at-least-32-${calls}`,
        }
      },
    }

    const master = await loadFleetTelemetrySettings({
      account: 'store',
      workspace: 'master',
      apps,
      logger,
    })

    const development = await loadFleetTelemetrySettings({
      account: 'store',
      workspace: 'development',
      apps,
      logger,
    })

    assert.notDeepEqual(master, development)
    assert.equal(calls, 2)
  })

  it('fails disabled when Apps settings cannot be loaded', async () => {
    const settings = await loadFleetTelemetrySettings({
      account: 'store',
      workspace: 'master',
      apps: {
        async getAppSettings() {
          throw new Error('Apps unavailable')
        },
      },
      logger,
    })

    assert.deepEqual(settings, { enabled: false })
  })

  it('hard-caps cached installation credentials', async () => {
    await repeatSequentially(
      MAX_FLEET_SETTINGS_CACHE_ENTRIES + 20,
      async (index) => {
        await loadFleetTelemetrySettings({
          account: `store-${index}`,
          workspace: 'master',
          apps: {
            async getAppSettings() {
              return {
                fleetTelemetryEnabled: true,
                fleetTelemetryCredential: `credential-at-least-32-characters-${index}`,
              }
            },
          },
          logger,
          now: index,
        })
      }
    )

    assert.deepEqual(getFleetTelemetrySettingsCacheStats(), {
      cached: MAX_FLEET_SETTINGS_CACHE_ENTRIES,
      inflight: 0,
    })
  })
})
