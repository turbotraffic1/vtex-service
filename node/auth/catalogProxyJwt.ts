import { createPublicKey, verify } from 'crypto'

import type {
  CatalogProxyClaims,
  CatalogProxyScope,
  TrustedProxyKey,
} from '../contracts/catalogProxy'
import { CatalogProxyError } from '../contracts/proxyError'

const EXPECTED_ISSUER = 'turbotraffic-catalog-sync'
const EXPECTED_AUDIENCE = 'turbotraffic-vtex-catalog-proxy'
const MAX_TOKEN_LIFETIME_SECONDS = 5 * 60
const CLOCK_TOLERANCE_SECONDS = 30
const MAX_TOKEN_LENGTH = 4096

interface JwtHeader {
  alg: 'EdDSA'
  kid: string
  typ?: 'JWT'
}

export interface VerifyCatalogProxyJwtOptions {
  account: string
  requiredScope: CatalogProxyScope
  keys: readonly TrustedProxyKey[]
  nowSeconds?: number
}

const unauthorized = (): CatalogProxyError =>
  new CatalogProxyError(
    401,
    'invalid_token',
    'A valid catalog proxy bearer token is required.'
  )

const forbidden = (code: string, message: string): CatalogProxyError =>
  new CatalogProxyError(403, code, message)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const decodeJson = (segment: string): unknown => {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw unauthorized()
  }

  try {
    const decoded = Buffer.from(segment, 'base64url')
    const canonical = decoded.toString('base64url')

    if (canonical !== segment) {
      throw unauthorized()
    }

    return JSON.parse(decoded.toString('utf8'))
  } catch (error) {
    if (error instanceof CatalogProxyError) {
      throw error
    }

    throw unauthorized()
  }
}

const parseHeader = (value: unknown): JwtHeader => {
  if (
    !isRecord(value) ||
    value.alg !== 'EdDSA' ||
    typeof value.kid !== 'string' ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(value.kid) ||
    (value.typ !== undefined && value.typ !== 'JWT')
  ) {
    throw unauthorized()
  }

  return {
    alg: 'EdDSA',
    kid: value.kid,
    ...(value.typ === 'JWT' ? { typ: 'JWT' as const } : {}),
  }
}

const parseScopes = (value: unknown): CatalogProxyScope[] => {
  if (!Array.isArray(value) || value.length === 0) {
    throw unauthorized()
  }

  const scopes: CatalogProxyScope[] = []

  for (const scope of value) {
    if (
      scope !== 'catalog:products:read' &&
      scope !== 'catalog:translations:read'
    ) {
      throw unauthorized()
    }

    if (!scopes.includes(scope)) {
      scopes.push(scope)
    }
  }

  return scopes
}

const parseClaims = (value: unknown): CatalogProxyClaims => {
  if (!isRecord(value)) {
    throw unauthorized()
  }

  const { iss, aud, sub, scope, iat, exp, jti } = value

  if (
    iss !== EXPECTED_ISSUER ||
    aud !== EXPECTED_AUDIENCE ||
    typeof sub !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,127}$/.test(sub) ||
    typeof iat !== 'number' ||
    !Number.isSafeInteger(iat) ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp) ||
    typeof jti !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(jti)
  ) {
    throw unauthorized()
  }

  return {
    iss,
    aud,
    sub,
    scope: parseScopes(scope),
    iat,
    exp,
    jti,
  }
}

const assertTimeClaims = (
  claims: CatalogProxyClaims,
  nowSeconds: number
): void => {
  const lifetime = claims.exp - claims.iat

  if (
    lifetime <= 0 ||
    lifetime > MAX_TOKEN_LIFETIME_SECONDS ||
    claims.iat > nowSeconds + CLOCK_TOLERANCE_SECONDS ||
    claims.exp <= nowSeconds - CLOCK_TOLERANCE_SECONDS
  ) {
    throw unauthorized()
  }
}

export const verifyCatalogProxyJwt = (
  token: string,
  options: VerifyCatalogProxyJwtOptions
): CatalogProxyClaims => {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    throw unauthorized()
  }

  const segments = token.split('.')

  if (
    segments.length !== 3 ||
    segments.some((segment) => segment.length === 0)
  ) {
    throw unauthorized()
  }

  const [encodedHeader, encodedClaims, encodedSignature] = segments
  const header = parseHeader(decodeJson(encodedHeader))
  const claims = parseClaims(decodeJson(encodedClaims))
  const key = options.keys.find((candidate) => candidate.kid === header.kid)

  if (!key || !/^[A-Za-z0-9_-]+$/.test(encodedSignature)) {
    throw unauthorized()
  }

  let signature: Buffer

  try {
    signature = Buffer.from(encodedSignature, 'base64url')
  } catch {
    throw unauthorized()
  }

  if (
    signature.length !== 64 ||
    signature.toString('base64url') !== encodedSignature
  ) {
    throw unauthorized()
  }

  try {
    const publicKey = createPublicKey(key.publicKeyPem)

    if (
      publicKey.asymmetricKeyType !== 'ed25519' ||
      !verify(
        null,
        Buffer.from(`${encodedHeader}.${encodedClaims}`, 'ascii'),
        publicKey,
        signature
      )
    ) {
      throw unauthorized()
    }
  } catch (error) {
    if (error instanceof CatalogProxyError) {
      throw error
    }

    throw unauthorized()
  }

  assertTimeClaims(claims, options.nowSeconds ?? Math.floor(Date.now() / 1000))

  if (claims.sub !== options.account) {
    throw forbidden(
      'account_mismatch',
      'The token is not valid for this VTEX account.'
    )
  }

  if (!claims.scope.includes(options.requiredScope)) {
    throw forbidden(
      'insufficient_scope',
      'The token does not grant this catalog operation.'
    )
  }

  return claims
}

export const readBearerToken = (authorization: string): string => {
  const match =
    /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(
      authorization
    )

  if (!match) {
    throw unauthorized()
  }

  return match[1]
}
