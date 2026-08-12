import { createPublicKey } from 'node:crypto'

import type { TrustedProxyKey } from '../contracts/catalogProxy'
import { CatalogProxyError } from '../contracts/proxyError'

const KEYRING_ENV = 'TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS'
const KEYRING_SETTING = 'catalogProxyJwtKeys'
const CACHE_TTL_MS = 5 * 60 * 1000
const MAX_CACHE_ENTRIES = 256
const MAX_KEYS = 4

interface CachedKeyring {
  expiresAt: number
  result: Promise<readonly TrustedProxyKey[]>
}

const cache = new Map<string, CachedKeyring>()

const makeCacheSpace = (now: number): void => {
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) {
      cache.delete(key)
    }
  }

  while (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value

    if (oldestKey === undefined) {
      return
    }

    cache.delete(oldestKey)
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseSerializedKeyring = (value: string): unknown => {
  try {
    return JSON.parse(value)
  } catch {
    throw new CatalogProxyError(
      503,
      'proxy_not_configured',
      'Catalog proxy authentication is not configured.'
    )
  }
}

const isEd25519PublicKey = (publicKeyPem: string): boolean => {
  try {
    return createPublicKey(publicKeyPem).asymmetricKeyType === 'ed25519'
  } catch {
    return false
  }
}

export const parseTrustedProxyKeys = (
  candidate: unknown
): readonly TrustedProxyKey[] => {
  const value =
    typeof candidate === 'string'
      ? parseSerializedKeyring(candidate)
      : candidate

  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_KEYS) {
    throw new CatalogProxyError(
      503,
      'proxy_not_configured',
      'Catalog proxy authentication is not configured.'
    )
  }

  const seenKids = new Set<string>()
  const keys = value.map((entry): TrustedProxyKey => {
    if (!isRecord(entry)) {
      throw new CatalogProxyError(
        503,
        'proxy_not_configured',
        'Catalog proxy authentication is not configured.'
      )
    }

    const { kid, publicKeyPem } = entry

    if (
      typeof kid !== 'string' ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(kid) ||
      seenKids.has(kid) ||
      typeof publicKeyPem !== 'string' ||
      publicKeyPem.length > 2048 ||
      !/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/.test(
        publicKeyPem
      ) ||
      !isEd25519PublicKey(publicKeyPem)
    ) {
      throw new CatalogProxyError(
        503,
        'proxy_not_configured',
        'Catalog proxy authentication is not configured.'
      )
    }

    seenKids.add(kid)

    return { kid, publicKeyPem }
  })

  return Object.freeze(keys)
}

const readSetting = (settings: unknown): unknown =>
  isRecord(settings) ? settings[KEYRING_SETTING] : undefined

const notConfigured = (): CatalogProxyError =>
  new CatalogProxyError(
    503,
    'proxy_not_configured',
    'Catalog proxy authentication is not configured.'
  )

const loadKeyring = async (
  ctx: Context
): Promise<readonly TrustedProxyKey[]> => {
  const environmentKeyring = process.env[KEYRING_ENV]

  if (environmentKeyring) {
    return parseTrustedProxyKeys(environmentKeyring)
  }

  const appId = process.env.VTEX_APP_ID

  if (!appId) {
    throw notConfigured()
  }

  try {
    const settings = await ctx.clients.apps.getAppSettings(appId)

    return parseTrustedProxyKeys(readSetting(settings))
  } catch (error) {
    if (error instanceof CatalogProxyError) {
      throw error
    }

    throw notConfigured()
  }
}

export const loadTrustedProxyKeys = async (
  ctx: Context
): Promise<readonly TrustedProxyKey[]> => {
  const { account, workspace } = ctx.vtex
  const installation = `${account}\u0000${workspace}`
  const now: number = Date.now()
  const cached = cache.get(installation)

  if (cached && cached.expiresAt > now) {
    cache.delete(installation)
    cache.set(installation, cached)

    return cached.result
  }

  cache.delete(installation)
  makeCacheSpace(now)

  const result = loadKeyring(ctx).catch((error) => {
    const current = cache.get(installation)

    if (current?.result === result) {
      cache.delete(installation)
    }

    throw error
  })

  cache.set(installation, { expiresAt: now + CACHE_TTL_MS, result })

  return result
}

export const clearTrustedProxyKeyCache = (): void => {
  cache.clear()
}
