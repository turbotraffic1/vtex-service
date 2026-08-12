import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { describe, it } from 'node:test'

import {
  readBearerToken,
  verifyCatalogProxyJwt,
  type VerifyCatalogProxyJwtOptions,
} from '../../auth/catalogProxyJwt'
import type { CatalogProxyScope } from '../../contracts/catalogProxy'
import { CatalogProxyError } from '../../contracts/proxyError'

const NOW = 1_800_000_000
const KID = 'test-current'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const publicKeyPem = publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString()

const baseClaims = {
  iss: 'turbotraffic-catalog-sync',
  aud: 'turbotraffic-vtex-catalog-proxy',
  sub: 'merchant-account',
  scope: ['catalog:products:read', 'catalog:translations:read'],
  iat: NOW - 10,
  exp: NOW + 120,
  jti: 'request-123',
}

const encoded = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

const tokenFor = (
  claims: Record<string, unknown> = baseClaims,
  key: KeyObject = privateKey,
  header: Record<string, unknown> = { alg: 'EdDSA', typ: 'JWT', kid: KID }
): string => {
  const signingInput = `${encoded(header)}.${encoded(claims)}`
  const signature = sign(null, Buffer.from(signingInput), key).toString(
    'base64url'
  )

  return `${signingInput}.${signature}`
}

const options = (
  requiredScope: CatalogProxyScope = 'catalog:products:read'
): VerifyCatalogProxyJwtOptions => ({
  account: 'merchant-account',
  requiredScope,
  nowSeconds: NOW,
  keys: [{ kid: KID, publicKeyPem }],
})

const expectProxyError = (
  call: () => unknown,
  status: number,
  code: string
): void => {
  assert.throws(call, (error: unknown) => {
    assert.ok(error instanceof CatalogProxyError)
    assert.equal(error.status, status)
    assert.equal(error.code, code)

    return true
  })
}

describe('catalog proxy JWT verification', () => {
  it('accepts a short-lived account-bound Ed25519 token', () => {
    const claims = verifyCatalogProxyJwt(tokenFor(), options())

    assert.equal(claims.sub, 'merchant-account')
    assert.deepEqual(claims.scope, [
      'catalog:products:read',
      'catalog:translations:read',
    ])
  })

  it('supports current/next key rotation by kid', () => {
    const nextKey = generateKeyPairSync('ed25519')
    const nextKid = 'test-next'
    const token = tokenFor(baseClaims, nextKey.privateKey, {
      alg: 'EdDSA',
      kid: nextKid,
    })

    const nextPublicKeyPem = nextKey.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString()

    assert.equal(
      verifyCatalogProxyJwt(token, {
        ...options(),
        keys: [
          { kid: KID, publicKeyPem },
          { kid: nextKid, publicKeyPem: nextPublicKeyPem },
        ],
      }).jti,
      'request-123'
    )
  })

  it('rejects unknown keys and tampered signatures', () => {
    expectProxyError(
      () =>
        verifyCatalogProxyJwt(
          tokenFor(baseClaims, privateKey, { alg: 'EdDSA', kid: 'unknown' }),
          options()
        ),
      401,
      'invalid_token'
    )

    const token = tokenFor()
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`

    expectProxyError(
      () => verifyCatalogProxyJwt(tampered, options()),
      401,
      'invalid_token'
    )
  })

  it('rejects expired, future, and over-five-minute tokens', () => {
    for (const claims of [
      { ...baseClaims, iat: NOW - 200, exp: NOW - 31 },
      { ...baseClaims, iat: NOW + 31, exp: NOW + 120 },
      { ...baseClaims, iat: NOW, exp: NOW + 301 },
    ]) {
      expectProxyError(
        () => verifyCatalogProxyJwt(tokenFor(claims), options()),
        401,
        'invalid_token'
      )
    }
  })

  it('rejects account and scope mismatches before upstream access', () => {
    expectProxyError(
      () =>
        verifyCatalogProxyJwt(
          tokenFor({ ...baseClaims, sub: 'another-account' }),
          options()
        ),
      403,
      'account_mismatch'
    )
    expectProxyError(
      () =>
        verifyCatalogProxyJwt(
          tokenFor({ ...baseClaims, scope: ['catalog:products:read'] }),
          options('catalog:translations:read')
        ),
      403,
      'insufficient_scope'
    )
  })

  it('requires an exact Bearer scheme without token leakage', () => {
    const token = tokenFor()

    assert.equal(readBearerToken(`Bearer ${token}`), token)
    expectProxyError(() => readBearerToken(token), 401, 'invalid_token')
    expectProxyError(
      () => readBearerToken(`Bearer ${token} extra`),
      401,
      'invalid_token'
    )
  })
})
