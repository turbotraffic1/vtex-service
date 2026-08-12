# TurboTraffic VTEX catalog proxy contract

The catalog proxy is a small, read-only bridge for TurboTraffic's external sync
engine. It exposes only the operations listed below, derives the target account
from VTEX IO request context, and authenticates upstream VTEX calls with the
installed app's short-lived `ctx.authToken`.

The caller cannot select a VTEX account, host, HTTP method, or arbitrary
upstream path. The app token and VTEX cookies are never returned to the caller.

VTEX License Manager does not expose Shopify-style read-only scopes for every
Catalog operation used here. Some required named Catalog policies also cover
management screens. The app therefore uses two independent least-privilege
boundaries: manifest outbound access is restricted to the six concrete GET
endpoint families below, and the service exposes no caller-controlled upstream
method or path. The installed app token must be treated as more privileged than
the public proxy contract and must never leave VTEX IO.

## Deployment prerequisite: signing keys

The proxy is intentionally fail-closed until a trusted Ed25519 public-key
keyring is configured. Do not publish or enable sync traffic before the
TurboTraffic credential service has a corresponding private signing key.

Configure one of these sources:

1. Non-public VTEX app setting `catalogProxyJwtKeys` (production preference).
2. `TURBOTRAFFIC_CATALOG_JWT_PUBLIC_KEYS` environment variable (local or
   controlled runtime use).

The value is a JSON array containing at most four public keys:

```json
[
  {
    "kid": "catalog-2026-08-current",
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n"
  },
  {
    "kid": "catalog-2026-09-next",
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n"
  }
]
```

Never put a private key, JWT, VTEX AppKey/AppToken, or app auth token in app
settings or this repository. Missing, empty, malformed, duplicated, or
unreadable key configuration returns `503 proxy_not_configured`; it does not
fall back to anonymous access.

## Caller token

Requests use `Authorization: Bearer <JWT>`. The TurboTraffic credential service
must issue an Ed25519-signed compact JWT with an `EdDSA` header and a configured
`kid`:

```json
{
  "alg": "EdDSA",
  "typ": "JWT",
  "kid": "catalog-2026-08-current"
}
```

Required claims:

```json
{
  "iss": "turbotraffic-catalog-sync",
  "aud": "turbotraffic-vtex-catalog-proxy",
  "sub": "{vtex-account}",
  "scope": ["catalog:products:read", "catalog:translations:read"],
  "iat": 0,
  "exp": 0,
  "jti": "unique-token-id"
}
```

- `sub` must exactly match the installed VTEX account.
- Product/SKU/offer operations require `catalog:products:read`.
- Catalog Multi-language and Messages operations require
  `catalog:translations:read`.
- `iat` and `exp` are integer NumericDate values. Lifetime must not exceed five
  minutes; clock tolerance is 30 seconds.
- `jti` must be unique at the issuer. The proxy validates it structurally but
  does not provide a distributed replay store; short lifetime and the central
  issuer's controls bound replay exposure.
- Tokens, signatures, authorization headers, and raw claims must not be logged.

## Key rotation

1. Add the next public key alongside the current public key in the app setting.
2. Allow at least the app's five-minute keyring cache plus the five-minute
   maximum token lifetime before issuing tokens signed only by the next key.
3. Switch the credential service to the next private key and `kid`.
4. Wait until all current-key tokens have expired.
5. Remove the old public key.

Keep both keys during the overlap. Reusing a `kid` or publishing two entries
with the same `kid` makes configuration invalid and the proxy fails closed.

## Routes

Base path: `/_v/turbotraffic/catalog`

| Method | Path                                             | Upstream operation              |
| ------ | ------------------------------------------------ | ------------------------------- |
| `GET`  | `/products?from=0&to=249`                        | Product and SKU ID enumeration  |
| `GET`  | `/products/:productId`                           | Product general context         |
| `GET`  | `/skus/:skuId?sc=1`                              | SKU context for a sales channel |
| `GET`  | `/products/:productId/offers`                    | Offers across trade policies    |
| `GET`  | `/translations/products/:productId?locale=es-CO` | Product translations            |
| `GET`  | `/translations/skus/:skuId?locale=es-CO`         | SKU translations                |
| `GET`  | `/translations/messages/languages`               | Messages locales                |
| `POST` | `/translations/messages/translate`               | Messages `TranslateArgs` query  |

IDs and sales channels are positive integers no larger than `2147483647`.
Product enumeration is an inclusive window of at most 250 records. Query
parameters are allow-listed and duplicates are rejected. Locales must be
canonical BCP-47 strings, for example `es-CO` rather than `es-co`.

The VTEX offers endpoint does not define a sales-channel query parameter. Its
unchanged response contains `OffersPerSalesChannel`; the sync engine selects
the required trade policy from that array.

The Messages body is strict JSON, at most 64 KiB, with at most 16 source-locale
groups and 256 messages. Each message has at most 4096 content characters and
256 context characters. Only native `TranslateArgs` fields are accepted.

## Request examples

Use placeholders in scripts and secret stores; do not paste a real bearer token
into source control, a ticket, or a shell history file.

Callers may omit `X-TurboTraffic-Correlation-Id` or send an opaque UUID. Values
that are semantic, malformed, or outside the accepted length are replaced with
a generated UUID and are never reflected back verbatim.

```bash
curl --fail-with-body \
  --header "Authorization: Bearer ${TURBOTRAFFIC_VTEX_TOKEN}" \
  --header "Accept: application/json" \
  "https://{account}.myvtex.com/_v/turbotraffic/catalog/products?from=0&to=249"
```

```bash
curl --fail-with-body \
  --header "Authorization: Bearer ${TURBOTRAFFIC_VTEX_TOKEN}" \
  --header "Accept: application/json" \
  "https://{account}.myvtex.com/_v/turbotraffic/catalog/products/42/offers"
```

```bash
curl --fail-with-body \
  --request POST \
  --header "Authorization: Bearer ${TURBOTRAFFIC_VTEX_TOKEN}" \
  --header "Content-Type: application/json" \
  --data '{
    "indexedByFrom": [{
      "from": "en-US",
      "messages": [{"content": "shoe", "behavior": "USER_ONLY"}]
    }],
    "to": "es-CO",
    "encoding": "ICU"
  }' \
  "https://{account}.myvtex.com/_v/turbotraffic/catalog/translations/messages/translate"
```

## Responses and errors

Successful Catalog responses preserve upstream JSON and successful status. The
Messages routes preserve the GraphQL response envelope. Every response has
`X-TurboTraffic-Correlation-Id` and no-store cache headers.

The app refuses to buffer an unbounded VTEX response: Catalog responses are
capped at 8 MiB and Messages responses at 2 MiB after decompression. A response
that exceeds its cap fails through the stable `502 upstream_unavailable`
contract; its partial body and internal client error are never forwarded.

Proxy-generated errors use this stable shape:

```json
{
  "error": {
    "code": "invalid_request",
    "message": "productId must be a positive integer.",
    "correlationId": "00000000-0000-0000-0000-000000000000"
  }
}
```

| Status | Codes                                                                                                | Meaning                                            |
| ------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `400`  | `invalid_request`                                                                                    | Invalid path, query, or body input                 |
| `401`  | `invalid_token`                                                                                      | Missing, malformed, expired, or invalid JWT        |
| `403`  | `account_mismatch`, `insufficient_scope`                                                             | Valid token cannot perform this account operation  |
| `405`  | `method_not_allowed`                                                                                 | HTTP method is not supported by the route          |
| `429`  | `local_capacity_limited`, `local_concurrency_limited`, `local_rate_limited`, `upstream_rate_limited` | Proxy emergency guard or VTEX quota response       |
| `500`  | `internal_error`                                                                                     | Unexpected proxy failure                           |
| `502`  | `upstream_unavailable`, `invalid_upstream_response`                                                  | VTEX dependency failure or invalid response        |
| `503`  | `proxy_not_configured`                                                                               | Public verification keyring unavailable or invalid |
| `504`  | `upstream_timeout`                                                                                   | VTEX dependency exceeded its request budget        |

`Retry-After` is the only upstream header intentionally forwarded for a VTEX
`429`. VTEX cookies, authorization headers, internal stacks, and upstream bodies
are not copied into error responses.

## Capacity and quota behavior

The proxy performs zero automatic retries for Catalog and Messages calls. After
JWT authentication and validation, it uses an emergency per-process guard of
120 requests per minute per account/operation and two concurrent upstream
proxy operations per account. No route-native pre-authentication limiter is
configured: anonymous traffic therefore cannot consume the authenticated sync
budget or produce an uncorrelated platform `429`.
The external sync engine remains authoritative for distributed per-account
queuing, durable retries, and honoring `Retry-After`.

Proxy authentication prevents anonymous access and account confusion; it does
not remove VTEX Catalog or Search API quotas. Catalog Multi-language must be
enabled by VTEX Support and cannot be used simultaneously with legacy Messages
translations for catalog entities.
