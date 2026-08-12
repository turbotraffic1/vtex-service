/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'

import {
  clearTrustedProxyKeyCache,
  loadTrustedProxyKeys,
  parseTrustedProxyKeys,
} from '../../auth/proxyKeyring'
import { CatalogProxyError } from '../../contracts/proxyError'

const publicKeyPem = generateKeyPairSync('ed25519')
  .publicKey.export({ type: 'spki', format: 'pem' })
  .toString()

const nonEd25519PublicKeyPem = generateKeyPairSync('x25519')
  .publicKey.export({ type: 'spki', format: 'pem' })
  .toString()

const nextPublicKeyPem = generateKeyPairSync('ed25519')
  .publicKey.export({ type: 'spki', format: 'pem' })
  .toString()

const previousAppId = process.env.VTEX_APP_ID
const previousEnvironmentKeyring =
  process.env.TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS

afterEach(() => {
  clearTrustedProxyKeyCache()

  if (previousAppId === undefined) {
    delete process.env.VTEX_APP_ID
  } else {
    process.env.VTEX_APP_ID = previousAppId
  }

  if (previousEnvironmentKeyring === undefined) {
    delete process.env.TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS
  } else {
    process.env.TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS =
      previousEnvironmentKeyring
  }
})

describe('catalog proxy keyring', () => {
  it('accepts a bounded current/next Ed25519 public-key configuration', () => {
    const keys = parseTrustedProxyKeys(
      JSON.stringify([
        { kid: 'current', publicKeyPem },
        { kid: 'next', publicKeyPem },
      ])
    )

    assert.deepEqual(
      keys.map(({ kid }) => kid),
      ['current', 'next']
    )
    assert.ok(Object.isFrozen(keys))
  })

  it('fails closed for empty, malformed, duplicate, or oversized keyrings', () => {
    const invalidKeyrings: unknown[] = [
      undefined,
      [],
      'not json',
      [{ kid: 'x', publicKeyPem: 'not a PEM key' }],
      [{ kid: 'x', publicKeyPem: nonEd25519PublicKeyPem }],
      [
        { kid: 'same', publicKeyPem },
        { kid: 'same', publicKeyPem },
      ],
      Array.from({ length: 5 }, (_, index) => ({
        kid: `key-${index}`,
        publicKeyPem,
      })),
    ]

    for (const candidate of invalidKeyrings) {
      assert.throws(
        () => parseTrustedProxyKeys(candidate),
        (error: unknown) =>
          error instanceof CatalogProxyError &&
          error.status === 503 &&
          error.code === 'proxy_not_configured'
      )
    }
  })

  it('isolates cached public keys between workspaces in the same account', async () => {
    delete process.env.TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS
    process.env.VTEX_APP_ID = 'estrategiamicpartnerco.turbotraffic-app@6.6.0'
    let settingsCalls = 0
    const context = (workspace: string, configuredKey: string): Context =>
      ({
        clients: {
          apps: {
            async getAppSettings() {
              settingsCalls++

              return {
                catalogProxyJwtKeys: [
                  { kid: workspace, publicKeyPem: configuredKey },
                ],
              }
            },
          },
        },
        vtex: { account: 'store', workspace },
      } as unknown as Context)

    const master = await loadTrustedProxyKeys(context('master', publicKeyPem))
    const development = await loadTrustedProxyKeys(
      context('development', nextPublicKeyPem)
    )

    assert.equal(master[0].kid, 'master')
    assert.equal(development[0].kid, 'development')
    assert.equal(settingsCalls, 2)
  })

  it('hard-caps installation key caches and evicts the least recently used entry', async () => {
    delete process.env.TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS
    process.env.VTEX_APP_ID = 'estrategiamicpartnerco.turbotraffic-app@6.6.0'
    let settingsCalls = 0
    const context = (account: string): Context =>
      ({
        clients: {
          apps: {
            async getAppSettings() {
              settingsCalls++

              return {
                catalogProxyJwtKeys: [{ kid: 'current', publicKeyPem }],
              }
            },
          },
        },
        vtex: { account, workspace: 'master' },
      } as unknown as Context)

    const contexts = Array.from({ length: 257 }, (_, index) =>
      context(`store-${index}`)
    )

    await Promise.all(contexts.map(loadTrustedProxyKeys))
    await loadTrustedProxyKeys(contexts[256])

    assert.equal(settingsCalls, 257)

    await loadTrustedProxyKeys(contexts[0])

    assert.equal(settingsCalls, 258)
  })

  it('does not cache a transient Apps settings failure', async () => {
    delete process.env.TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS
    process.env.VTEX_APP_ID = 'estrategiamicpartnerco.turbotraffic-app@6.6.0'
    let calls = 0
    const ctx = {
      clients: {
        apps: {
          async getAppSettings() {
            calls++

            if (calls === 1) {
              throw new Error('temporary Apps failure')
            }

            return { catalogProxyJwtKeys: [{ kid: 'current', publicKeyPem }] }
          },
        },
      },
      vtex: { account: 'recovering-store', workspace: 'master' },
    } as unknown as Context

    await assert.rejects(loadTrustedProxyKeys(ctx))
    assert.equal((await loadTrustedProxyKeys(ctx))[0].kid, 'current')
    assert.equal(calls, 2)
  })
})
