import type { LoggerLike } from './types'
import { errorFingerprint } from './redaction'
import type { FleetTelemetrySettings } from './exporter'

const APP_AT_MAJOR = 'estrategiamicpartnerco.turbotraffic-app@6.x'

export const FLEET_SETTINGS_CACHE_MS = 5 * 60 * 1000
export const MAX_FLEET_SETTINGS_CACHE_ENTRIES = 256
const VALID_CREDENTIAL = /^[\x21-\x7e]{32,2048}$/

export interface AppsSettingsClient {
  getAppSettings(appAtMajor: string): Promise<unknown>
}

export interface LoadFleetSettingsInput {
  account: string
  workspace: string
  apps: AppsSettingsClient
  logger: LoggerLike
  now?: number
}

interface CacheEntry {
  expiresAt: number
  settings: FleetTelemetrySettings
}

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<FleetTelemetrySettings>>()

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const disabled: FleetTelemetrySettings = { enabled: false }

const deleteExpired = (now: number): void => {
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) {
      cache.delete(key)
    }
  }
}

const makeCacheRoom = (now: number): void => {
  deleteExpired(now)

  while (cache.size >= MAX_FLEET_SETTINGS_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value as string | undefined

    if (oldest === undefined) {
      return
    }

    cache.delete(oldest)
  }
}

const cacheSettings = (
  installation: string,
  settings: FleetTelemetrySettings,
  now: number
): void => {
  cache.delete(installation)
  makeCacheRoom(now)
  cache.set(installation, {
    expiresAt: now + FLEET_SETTINGS_CACHE_MS,
    settings,
  })
}

const cacheKey = (account: string, workspace: string): string =>
  `${account}\u0000${workspace}`

export const peekFleetTelemetrySettings = (
  account: string,
  workspace: string,
  now = Date.now()
): FleetTelemetrySettings | undefined => {
  const installation = cacheKey(account, workspace)
  const cached = cache.get(installation)

  if (!cached) {
    return undefined
  }

  if (cached.expiresAt <= now) {
    cache.delete(installation)

    return undefined
  }

  cache.delete(installation)
  cache.set(installation, cached)

  return cached.settings
}

const parseSettings = (value: unknown): FleetTelemetrySettings => {
  if (!isRecord(value)) {
    return disabled
  }

  const enabled = value.fleetTelemetryEnabled === true
  const credential = value.fleetTelemetryCredential

  if (
    !enabled ||
    typeof credential !== 'string' ||
    !VALID_CREDENTIAL.test(credential)
  ) {
    return disabled
  }

  return {
    enabled: true,
    bearerCredential: credential,
  }
}

/**
 * Settings loader for the external fleet path. Native diagnostics never depend
 * on it. Failures return disabled settings and are cached briefly to avoid
 * causing repeated Apps API traffic during an outage.
 */
export const loadFleetTelemetrySettings = async ({
  account,
  workspace,
  apps,
  logger,
  now = Date.now(),
}: LoadFleetSettingsInput): Promise<FleetTelemetrySettings> => {
  const installation = cacheKey(account, workspace)
  const cachedSettings = peekFleetTelemetrySettings(account, workspace, now)

  if (cachedSettings) {
    return cachedSettings
  }

  const existing = inflight.get(installation)

  if (existing) {
    return existing
  }

  if (inflight.size >= MAX_FLEET_SETTINGS_CACHE_ENTRIES) {
    return disabled
  }

  const loading = (async (): Promise<FleetTelemetrySettings> => {
    let settings = disabled

    try {
      settings = parseSettings(
        await apps.getAppSettings(process.env.VTEX_APP_ID ?? APP_AT_MAJOR)
      )
    } catch (error) {
      try {
        logger.warn({
          event: 'observability.settings_unavailable',
          account,
          errorFingerprint: errorFingerprint(error),
        })
      } catch {
        // Logger failures cannot affect route behavior.
      }
    }

    cacheSettings(installation, settings, now)

    return settings
  })()

  inflight.set(installation, loading)

  try {
    return await loading
  } finally {
    if (inflight.get(installation) === loading) {
      inflight.delete(installation)
    }
  }
}

export const clearFleetTelemetrySettingsCache = (): void => {
  cache.clear()
  inflight.clear()
}

export const getFleetTelemetrySettingsCacheStats = (): {
  cached: number
  inflight: number
} => ({ cached: cache.size, inflight: inflight.size })
