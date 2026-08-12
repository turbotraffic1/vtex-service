# VTEX IO App Modernization, Catalog Proxy, and Observability Plan

**App:** `estrategiamicpartnerco.turbotraffic-app`

**Current version:** `6.5.0`

**Target release:** `6.6.0` (beta/canary before stable)

**Status:** Implementation and local release gates are complete on `feat/vtex-catalog-proxy-observability`: 120 Node 20 tests pass, TypeScript and zero-warning ESLint pass, formatting and both frozen installs pass, the manifest/Grafana assets validate, and the thermo-nuclear review has no open P0/P1 findings. No VTEX link, release, deployment, or installation has been performed.

## 1. Executive decision

Modernize the existing VTEX IO app without changing the successful public behavior of its four current `/t/...` routes. Add a small, allow-listed, read-only catalog proxy that uses the installed app's VTEX token internally. Keep catalog synchronization, pagination, queues, checkpoints, retries, and persistence in TurboTraffic's external sync engine.

Add fleet-level Grafana observability so requests can be investigated by VTEX installation, app version, route, dependency, outcome, log, and trace. The app will emit native VTEX telemetry and a typed, fixed-field event contract to a TurboTraffic-controlled collector. Catalog payloads and credentials are not fields in that contract.

### The three hard boundaries

1. **Latest means latest supported by VTEX IO.** Node builder `7.x` is the newest stable builder and fixes the deployed runtime at Node.js 20, `@types/node` 20, and TypeScript 5.5.3. A newer upstream Node release cannot be selected for this app until VTEX ships a newer builder.
2. **Successful legacy wire contracts stay stable.** Existing paths, successful status codes, bodies, content types, cache headers, redirects, and upstream URL construction are characterized before refactoring and compared in a VTEX workspace.
3. **The app is a thin bridge, not a sync engine.** It authenticates, validates, calls an allow-listed VTEX operation, and returns the result. The external engine owns all orchestration.

## 2. Target architecture

```mermaid
flowchart LR
    S["TurboTraffic sync engine"]
    P["Public, allow-listed VTEX IO proxy"]
    C["VTEX Catalog API"]
    M["vtex.messages GraphQL"]
    V["VTEX native logs and diagnostics"]
    I["TurboTraffic telemetry ingress"]
    O["Grafana Alloy / OTel Collector"]
    G["Mimir or Prometheus + Loki + Tempo + Grafana"]

    S -->|"short-lived account-bound JWT"| P
    P -->|"VtexIdclientAutCookie: ctx.authToken"| C
    P -->|"VtexIdclientAutCookie: ctx.authToken"| M
    P -->|"structured logs + diagnostics metrics"| V
    P -. "typed, authenticated, fail-open export" .-> I
    I --> O --> G
```

The external caller never receives `ctx.authToken`, an AppKey, or an AppToken. The IO app derives the VTEX account from `ctx.vtex.account`; the caller cannot supply a different account or arbitrary upstream path.

## 3. Scope

### In scope

- Upgrade the VTEX Node builder and all app dependencies to the newest stable versions proven compatible with builder `7.x` at implementation time.
- Preserve the existing `/t/...` customer-facing functionality.
- Correct invalid service settings, pathological retry behavior, dead cache wiring, unused code, and missing failure visibility.
- Add an authenticated, rate-limited, read-only proxy for product, SKU, offer, and translation reads.
- Add structured logs, metrics, traces, dashboards, alerts, and an operations runbook.
- Add automated characterization, security, contract, telemetry, and failure-path tests.
- Release through beta, workspace verification, and a one-account canary.

### Explicitly out of scope

- Running a full sync, scheduler, queue, checkpoint, or catalog database inside VTEX IO.
- Storing catalog records in the app.
- Creating or exporting merchant AppKey/AppToken credentials.
- An arbitrary URL/path proxy.
- Automatically publishing, deploying, or installing the app as part of implementation.
- Changing known legacy wire quirks unless separately approved and versioned.

## 4. Current-state findings

- The app uses Node builder `6.x`, Node 16-era types, TypeScript 3.9.7, and `@vtex/api` 6.48.0.
- `node/service.json` declares values outside current VTEX limits: `ttl: 900000`, `timeout: 900000`, and `maxReplicas: 50`.
- Every external client inherits `retries: 50` and an 80-second per-attempt timeout. This can hold resources long after the platform request budget is exhausted.
- The LRU cache is registered under the nonexistent client key `status`, so it does not cache any real client. Enabling it accidentally would also conflict with the routes' no-cache response intent.
- The current app calls only `api.turbotraffic.com`; it has no Catalog or translation client and no VTEX catalog permissions.
- The four routes are public and currently have no catalog proxy, installation registration, or central observability pipeline.
- Catch blocks redirect or swallow upstream failures without enough structured context, leaving operations effectively blind.

## 5. Workstream A — modernize the runtime safely

### 5.1 Version policy

Resolve versions on the implementation day and lock the exact working set in the lockfile.

| Component             |               Current | Target rule                                                       |
| --------------------- | --------------------: | ----------------------------------------------------------------- |
| VTEX Node builder     |                 `6.x` | `7.x`, the newest stable VTEX builder                             |
| Deployed Node runtime |                    16 | 20, fixed by builder `7.x`                                        |
| TypeScript            |                 3.9.7 | 5.5.3, fixed by builder `7.x`                                     |
| `@types/node`         |                  12.x | VTEX builder-7-compatible Node 20 types                           |
| `@vtex/api`           |                6.48.0 | Latest stable 7.x release verified with builder `7.x`             |
| `@vtex/tsconfig`      |                 0.5.6 | Latest compatible release; document any known peer warning        |
| Test runner           |                  None | Node 20 `node:test`, with the smallest TS loader needed           |
| Package manager       | Mixed/stale artifacts | One reproducible lockfile/toolchain supported by the VTEX builder |

Do not upgrade a package merely because a newer upstream major exists. A version is accepted only when it installs reproducibly, type-checks, links with VTEX builder `7.x`, and passes the compatibility suite.

#### Implemented compatibility holds (2026-08-12)

- VTEX Node builder `7.x` is the current stable ceiling and deploys Node.js 20; upstream Node.js majors cannot be selected independently.
- Root linting uses `eslint@8.57.1` because the newest `eslint-config-vtex@15.1.0` supports ESLint 8, not ESLint 9 or 10.
- Formatting uses `prettier@2.8.8` because the newest `@vtex/prettier-config@1.0.0` supports Prettier 2, not Prettier 3.
- Husky remains on the newest 4.x release and lint-staged on the newest 10.x release so the existing package-based hook configuration remains functional on Node 20. Moving to modern Husky's filesystem hooks is a separate repository-workflow migration, not an app-runtime change.
- `@vtex/tsconfig@0.6.0` is the latest published VTEX config. Its declared TypeScript peer range predates TypeScript 5, so Yarn reports the known peer warning described in VTEX's builder-7 migration guidance; TypeScript 5.5.3 type-checking is the acceptance gate.
- The latest `tsx@4.23.12` is a root-only development tool and is deliberately absent from `node/package.json`. VTEX's Builder Hub still resolves the service package on Node 16 even though builder `7.x` runs the app on Node 20; keeping the Node 18+ test runner outside the builder package avoids making `vtex link` fail before the runtime image is produced.
- The latest supported `@vtex/api@7.4.2` currently brings 1 low, 11 moderate, and 10 high transitive audit advisories in VTEX's OpenTelemetry/diagnostics and legacy framework graph; there are no critical findings, and the app's direct production-dependency audit is clean. These transitive packages cannot be safely major-overridden independently of VTEX. Dependabot monitors both package roots weekly; upgrades follow VTEX releases, and this upstream platform risk must be rechecked before promotion.

### 5.2 Service limits

Use current documented VTEX units and limits:

```json
{
  "memory": 512,
  "ttl": 60,
  "timeout": 60,
  "minReplicas": 10,
  "maxReplicas": 40,
  "workers": 4
}
```

- `ttl` is minutes.
- `timeout` is seconds.
- Keep `minReplicas` and `workers` initially to avoid a capacity change in the modernization release.
- Revisit replica cost and worker count only after Grafana has enough production latency and saturation data.

### 5.3 Client budgets

- Existing TurboTraffic clients: 15-second per-attempt timeout, at most two retries, exponential backoff with jitter.
- Catalog and Messages clients: 10-second timeout, zero automatic retries, and decompressed response caps of 8 MiB and 2 MiB respectively.
- Telemetry exporter: sub-second connection/request budget, zero retries, a 64 KiB response cap, bounded buffer, and fail-open behavior.
- The external sync engine—not the proxy—honors VTEX `Retry-After` and performs durable retries.

### 5.4 Safe cleanup

- Remove the ineffective LRU cache and its cache metrics. Do not silently activate response caching.
- Remove unused state, `ramda`, obsolete Jest/test-tools packages, and stale type resolutions after the new type-check passes. Retain `co-body@6.2.0` as an explicit direct runtime dependency: VTEX IO HTTP routes do not pre-populate the POST body, and the Messages translation route uses it for strict JSON parsing with a 64 KiB limit.
- Add a bounded outcome and error kind for every currently swallowed exception without changing the route's response; native log emission remains rate-capped.
- Restrict existing outbound access from `api.turbotraffic.com/*` to the exact `/consult/*` and telemetry-ingress paths used by the app.
- Retain deprecated `credentialType: "absolute"` for this compatibility-focused release because removing it can change authorization semantics. Track its removal separately.

## 6. Workstream B — protect the legacy contract

### 6.1 Routes that must remain compatible

- `GET /t/version`
- `GET /t/:keyword`
- `GET /t/xmls/:index`
- `GET /t/sitemap`

For successful calls, preserve the exact path, route precedence, upstream path/query construction, status, body, content type, cache headers, redirect behavior, and metric name.

### 6.2 Known quirks intentionally retained in 6.6.0

The existing XML route accepts some negative/decimal numeric indices and returns the complete upstream object while declaring XML. Those behaviors are questionable, but changing them is a wire change. Characterization tests will lock them for 6.6.0.

If they should be fixed later, do one of the following:

- add a corrected versioned route, or
- approve an explicit breaking release with customer validation.

Operational corrections in this plan can change prolonged outage timing—especially invalid platform timeouts and the 50-retry storm—but must not change successful responses that complete inside the new request budget.

### 6.3 Characterization suite

Before refactoring, test and capture:

- accepted and rejected keyword forms;
- static-route precedence versus `/t/:keyword`;
- version environment present, malformed, and missing;
- sitemap and keyword success, permanent redirect, temporary redirect, and thrown error;
- XML truthy/falsy payloads, current numeric coercions, and thrown error;
- exact status, body bytes, `Content-Type`, `Cache-Control`, `Pragma`, `Expires`, and `Location`;
- exact upstream URL and client metric name;
- `next()` behavior and non-GET `405` behavior;
- deployed behavior for `/t`, `/t/`, `/t/xmls`, `/t/xmls/`, `/t/version`, and `/t/sitemap`.

Use synthetic or anonymized fixtures; never commit captured customer data.

## 7. Workstream C — thin catalog proxy

### 7.1 Public contract

Base path: `/_v/turbotraffic/catalog`

| Method | Proxy route                                      | Purpose                                                               |
| ------ | ------------------------------------------------ | --------------------------------------------------------------------- |
| `GET`  | `/products?from=0&to=249`                        | Enumerate product IDs and their SKU IDs                               |
| `GET`  | `/products/:productId`                           | Read raw product registration/context                                 |
| `GET`  | `/skus/:skuId?sc=1`                              | Read raw SKU context, images, categories, specifications, and sellers |
| `GET`  | `/products/:productId/offers`                    | Read offers for all returned trade policies                           |
| `GET`  | `/translations/products/:productId?locale=es-CO` | Read Catalog Multi-language product data                              |
| `GET`  | `/translations/skus/:skuId?locale=es-CO`         | Read Catalog Multi-language SKU data                                  |
| `GET`  | `/translations/messages/languages`               | List configured legacy Messages locales                               |
| `POST` | `/translations/messages/translate`               | Execute native `vtex.messages` `TranslateArgs` reads                  |

The app implements only these named operations. It must never accept a host, VTEX account, HTTP method, or upstream path from the caller.

### 7.2 Authentication decision

Use short-lived Ed25519-signed JWTs issued by TurboTraffic's central credential service.

Required claims:

```json
{
  "iss": "turbotraffic-catalog-sync",
  "aud": "turbotraffic-vtex-catalog-proxy",
  "sub": "{vtex-account}",
  "scope": ["catalog:products:read", "catalog:translations:read"],
  "iat": 0,
  "exp": 0,
  "jti": "unique-request-token-id"
}
```

- Maximum token lifetime: five minutes.
- The app embeds only public verification keys; the private signing key stays in TurboTraffic infrastructure.
- Include `kid` and ship current plus next public keys to support rotation.
- Compare `sub` to `ctx.vtex.account` before any VTEX call.
- Check the route-specific scope before any VTEX call.
- Reject missing/invalid/expired tokens with a stable `401`; reject account/scope mismatches with a stable `403`.
- Do not log the JWT, authorization header, signature, or claims beyond the account and accepted scope enum.

This authorizes the TurboTraffic-to-proxy call. It is not a VTEX AppKey/AppToken and cannot be used to call arbitrary VTEX APIs.

### 7.3 VTEX-side authentication

Create a dedicated `JanusClient` for Catalog calls and an `AppGraphQLClient` for `vtex.messages@1`. Both explicitly set:

```text
VtexIdclientAutCookie: ctx.authToken
```

The app token is temporary, rotating, and governed by manifest policies. It is
sent only to allow-listed VTEX APIs in `VtexIdclientAutCookie`; app code must
never copy it to a TurboTraffic/third-party header, log, response, error
envelope, trace, or telemetry event.

### 7.4 Input limits

- Product/SKU IDs: positive integers only.
- `from`/`to`: integers, `0 <= from <= to`, with a maximum inclusive window of 250.
- Sales channel: positive integer; default `1`.
- Locale: canonical, bounded BCP-47 form; reject control characters and unexpected lengths.
- Messages translation body: valid native shape, maximum 64 KiB, bounded message count, and bounded string lengths.
- VTEX response buffering: maximum 8 MiB for Catalog and 2 MiB for Messages after decompression; oversized responses map to a stable `502` without exposing their body.
- Reject duplicate or unsupported query parameters.

### 7.5 Response contract

- Forward successful upstream JSON unchanged wherever the client permits it.
- Preserve upstream status and `Retry-After` for VTEX `429` responses.
- Use stable proxy-generated errors:
  - `400` invalid input;
  - `401` missing/invalid/expired caller token;
  - `403` account or scope mismatch;
  - `429` local emergency throttle;
  - `502` invalid/unavailable upstream response;
  - `504` upstream timeout.
- Return a correlation ID on every proxy response.
- Never forward VTEX cookies, internal authorization headers, or internal stack traces.

### 7.6 Rate and concurrency guards

- Central sync engine: distributed per-account queue and rate limiter; authoritative protection.
- IO proxy: emergency per-instance/per-account guard, initially two concurrent proxy calls and a bounded burst per route.
- Catalog client: zero retries so `429` reaches the durable engine immediately.
- Make local limits configuration constants and expose rejections as a separate telemetry outcome from upstream VTEX `429`.

### 7.7 Manifest permissions

Start with the smallest documented policies required by the chosen endpoints and validate each one in a VTEX development workspace:

- `ProdutoForm.aspx`
- `Produto.aspx`
- `Sku.aspx`
- `CategoriaForm.aspx`
- `vtex.messages:graphql-translate-messages`

Important caveats:

- VTEX currently documents `CategoriaForm.aspx` (Categories Management) for Catalog Multi-language. It is broader than a perfect translation-read-only scope.
- Catalog Multi-language requires VTEX Support activation.
- Catalog Multi-language and legacy Messages translations are alternative systems for catalog entities; a store cannot use both simultaneously.
- App tokens are not constrained by a user's License Manager role, so no extra manifest permission is added without a test proving it is required.

## 8. Workstream D — complete Grafana observability

### 8.1 Architecture decision

Use two complementary telemetry paths:

1. **Native VTEX path:** builder-7 diagnostics metrics are attempted for every completed request, while structured `ctx.vtex.logger` events are sampled and safety-capped. This remains the local fallback and supports VTEX-side investigation.
2. **TurboTraffic fleet path:** typed, fixed-field, authenticated events exported to a TurboTraffic-controlled ingress, normalized by Grafana Alloy or an OpenTelemetry Collector, and written to Mimir/Prometheus, Loki, and Tempo.

Do not assume that VTEX's internal telemetry is directly queryable across every customer's account. Native VTEX logs have per-account retention/volume limits, so a central per-installation Grafana view requires the external fleet path unless VTEX confirms a suitable cross-account datasource.

Telemetry code must be guarded and fail-open: logging, metric, collector, or exporter failure cannot change a legacy route, proxy response, or VTEX upstream call.

### 8.2 Correlation model

- Accept W3C `traceparent` from the sync engine on proxy routes when valid.
- Treat the W3C trace ID and parent span as an inseparable pair. When no valid
  W3C context exists, use the VTEX trace ID without grafting an unrelated parent.
- Generate a trace and correlation ID when absent.
- Return the correlation ID to the caller.
- Add the same IDs to structured errors and upstream dependency spans.
- Never use trace/request IDs as metric labels.

### 8.3 Metrics

The fleet collector materializes exactly four Prometheus-compatible metric
families from successfully delivered completion events:

- `turbotraffic_vtex_http_requests_total`
- `turbotraffic_vtex_http_request_duration_seconds`
- `turbotraffic_vtex_upstream_requests_total`
- `turbotraffic_vtex_upstream_request_duration_seconds`

Central authentication, local-throttle, upstream-throttle, and release views are
derived from the `outcome`, `error_kind`, and `app_version` labels on those four
families. No separate central series is required for them.

Native VTEX diagnostics also emit five installation-local signals:

- `turbotraffic_vtex_inflight_requests`
- `turbotraffic_vtex_auth_failures_total`
- `turbotraffic_vtex_rate_limit_rejections_total`
- `turbotraffic_vtex_telemetry_dropped_total`
- `turbotraffic_vtex_app_info`

Do not query those five native-only signals from central Grafana unless an
independent VTEX-to-Mimir bridge is deployed. Exporter drops cannot be reported
reliably through the exporter that is failing. `Retry-After` remains a proxy
response header for the sync engine and is not a fleet telemetry field.

Allowed bounded dimensions:

- VTEX account/installation;
- workspace class (`master`, production workspace, development workspace), not raw arbitrary workspace where avoidable;
- app version;
- route template;
- dependency (`turbotraffic`, `catalog`, `messages`, `telemetry_ingress`);
- operation enum;
- explicit outcome;
- HTTP status class;
- error kind.

Never use keyword, product ID, SKU ID, locale text, raw URL, query string, request ID, trace ID, error message, or stack as a metric label.

Explicit outcomes are required because legacy redirects can represent failures even when their HTTP class alone is misleading:

- `success`
- `fallback_redirect`
- `upstream_error`
- `timeout`
- `auth_denied`
- `local_rate_limited`
- `upstream_rate_limited`
- `validation_error`
- `internal_error`

### 8.4 Structured logs

Every failure path is eligible for one fixed-field structured event, retained at
100% until the process-local safety cap is reached, with:

- timestamp and severity;
- event name;
- VTEX account and bounded workspace class;
- app version and route template;
- method, operation, dependency, and outcome;
- final status, upstream status, and duration;
- bounded error kind;
- correlation ID, trace ID, and VTEX request ID when available;

Raw `Error` objects, messages, and stacks are not part of the event contract.

These guarantees cover app-emitted structured logs, diagnostics attributes,
custom spans, and fleet events. VTEX's `@vtex/api` diagnostics HTTP
instrumentation is owned by the platform and may attach inbound and outbound
URLs before user middleware or the app's fixed-field dependency wrapper runs;
keep those account-local platform traces out of the central fleet pipeline and
use the fixed-field completion spans as the central trace contract.

Never log:

- bearer/JWT values or signatures;
- `ctx.authToken`, cookies, or authorization headers;
- request or response bodies;
- raw query strings;
- keywords, product/SKU data, translations, prices, or customer catalog data.

Successful request logs are sampled; metrics remain unsampled. Error, timeout, `429`, auth-denial, and slow-request logs are retained at 100% subject to a bounded safety cap.

### 8.5 Traces

Create one inbound route span and one child span around each actual
TurboTraffic, Catalog, or Messages call. Authentication, validation, and local
guard short-circuits are recorded as bounded request outcomes, not misleading
dependency spans. Exporter health remains a native metric/warning because an
exporter cannot reliably report its own outage through the failing path.

Fleet completion events are emitted for every observed request/dependency that
survives the strict bounded queues. Native success logs use deterministic 10%
sampling; failures, timeouts, `429`s, and slow requests are retained subject to
the per-account safety cap. Link Tempo spans to Loki events and Mimir metrics in
Grafana using the bounded trace and correlation fields.

### 8.6 Export safety

- Use an authenticated TLS endpoint under TurboTraffic control.
- Bind each ingress credential to one installation/account and reject any
  envelope whose body account does not match; never authorize from body fields.
- Restrict the manifest outbound path to the exact ingress route.
- Keep app-side event queues and payloads strictly bounded; let the ingress/collector batch envelopes and aggregate histogram buckets.
- Use zero exporter retries inside the IO request path.
- On ingress failure, increment the native telemetry-drop metric and log a rate-limited native warning.
- Never let an exporter await exceed the request's remaining budget.
- Schema-projection tests inspect serialized telemetry immediately before transport and prove that undeclared fields are not exported.
- In a development workspace, capture the telemetry ingress request and prove
  VTEX's outbound router consumes its internal `Proxy-Authorization` header
  instead of forwarding the app token to the third-party origin.

### 8.7 Dashboards as code

Version the following seven Grafana dashboards in the repository:

1. **Fleet overview:** installations that emitted telemetry, request volume, explicit error ratio, p50/p95/p99, upstream `429`, and app-version filtering/comparison derived from completion labels.
2. **Installation drill-down:** account selector with legacy/proxy routes, outcomes, latency, completion-derived auth denials and local throttling, dependency calls, logs, and traces.
3. **Catalog quota:** Catalog operations, request volume, completion-derived upstream versus local throttling, Catalog latency, and fixed-field upstream-`429` events.
4. **Legacy route health:** keyword, sitemap, XML, and version outcomes, including fallback redirects that HTTP status alone would hide.
5. **Dependency health:** TurboTraffic API, Catalog, and Messages latency, failures, and timeouts. Telemetry-ingress health stays native/infrastructure-side because the exporter cannot report its own outage centrally.
6. **Release comparison:** latency/error/outcome comparison by app version for beta, canary, and stable rollout.
7. **Error explorer:** Loki events grouped by bounded error kind and outcome, with direct trace links.

Use “installations that emitted telemetry,” not “all installed accounts,” unless an authoritative installation registry is connected.

### 8.8 Initial alerts

Provision seven central alerts as code, then tune after two weeks of baseline
data:

- explicit error ratio above 5% for 5 minutes with a minimum traffic threshold;
- more than five `5xx` or timeout outcomes in 5 minutes;
- Catalog upstream `429` ratio above 1% warning and 5% critical;
- p95 request latency above 3 seconds for 10 minutes with minimum traffic;
- completion-derived authentication/authorization denials above 20 in 5 minutes per account or across the fleet;
- new-version regression versus the prior version during canary.

Monitor telemetry-export drops with the native VTEX diagnostic metric and
rate-limited warning, plus independent ingress health monitoring. Do not create a
central drop alert that depends on the failing export path.

Only add “installation silent/last seen” alerts after connecting an authoritative installation registry and defining when each installation is expected to have traffic.

## 9. Testing strategy

### 9.1 Automated suites

- Legacy characterization tests covering the matrix in Section 6.
- Client tests that assert the exact upstream URL, headers, timeout, retry count, and metric operation.
- Proxy authentication tests for signature, `kid`, expiry, issuer, audience, account binding, scope, and key rotation.
- Validation/property tests for IDs, pagination windows, sales channels, locales, bodies, and duplicate parameters.
- Account-isolation tests proving the caller cannot select another account.
- Response tests for raw success JSON, upstream errors, `429` plus `Retry-After`, timeouts, and stable proxy errors.
- Translation tests for Catalog Multi-language and Messages modes.
- Telemetry tests for metric labels, explicit outcomes, correlation, sampling, exporter failure, and fixed-field schema projection.
- Boundary tests that assert proxy errors remain generic and undeclared event fields do not reach the queue or transport.
- Concurrency tests proving the local guard releases permits on success, error, timeout, and cancellation.

### 9.2 Workspace verification

In a VTEX development workspace:

- use VTEX CLI 4.1.0 or newer;
- link with builder `7.x` and confirm the resolved runtime/dependency set;
- compare 6.5.0 and the candidate across all existing routes on both `myvtex.com` and a custom storefront domain;
- validate each manifest policy individually;
- exercise product, SKU, offers, Catalog Multi-language, and Messages endpoints with a non-sensitive test catalog;
- generate controlled 401, 403, 429, timeout, upstream 5xx, and exporter-failure cases;
- verify Grafana metric, log, and trace correlation by account and app version;
- confirm no credential, payload, product/SKU ID, keyword, or translation appears in telemetry.

### 9.3 Performance gates

- No material p95 regression on successful legacy routes versus the captured baseline.
- Authentication and instrumentation overhead measured independently from upstream latency.
- Telemetry ingress failure has no customer-facing response change.
- No request remains alive beyond the 60-second VTEX service ceiling.
- No automatic retry is performed for Catalog `429`.

## 10. Release and rollback

1. Capture the 6.5.0 contract and commit only synthetic or anonymized fixtures.
2. Land runtime/dependency/config modernization as a separate commit.
3. Land native observability instrumentation as a separate commit.
4. Land proxy/auth clients and contract tests as separate commits.
5. Land external collector contract, Grafana dashboards, and alert rules.
6. Publish `6.6.0-beta` only after all local and workspace checks pass.
7. Install the beta in one development workspace, then one low-risk account.
8. Observe at least one representative sync cycle and legacy traffic window in Grafana.
9. Promote to stable only when compatibility, security, and telemetry gates pass.
10. Retain 6.5.0 and documented reinstall instructions for immediate rollback.

Rollback triggers include:

- any successful legacy contract mismatch;
- meaningful latency or error regression;
- proxy account-isolation/authentication failure;
- unexpected Catalog load or `429` amplification;
- telemetry containing a credential or catalog payload;
- telemetry failure affecting customer responses.

## 11. Implemented repository layout

```text
node/
  clients/
    catalogProxy.ts
    messagesProxy.ts
    telemetryIngress.ts
  middlewares/
    proxy/
  observability/
    metrics.ts
    logger.ts
    tracing.ts
    telemetryEvent.ts
  tests/
    legacy/
    proxy/
    observability/
grafana/
  dashboards/
  alerts/
docs/
  operations-runbook.md
  proxy-contract.md
```

Keep shared helpers small. Do not refactor the legacy handlers into the new proxy abstraction unless characterization tests prove the result is identical.

## 12. Definition of done

- Builder `7.x` links and runs with Node 20 and the locked compatible dependency set.
- Every existing successful route case matches the 6.5.0 characterization contract.
- The app exposes only the eight allow-listed catalog/translation operations.
- Unauthorized, expired, wrong-account, and wrong-scope proxy calls never reach VTEX APIs.
- `ctx.authToken` never leaves VTEX IO.
- VTEX `429` and `Retry-After` reach the external sync engine without proxy retries.
- Central dashboards filter by installation, route, dependency, outcome, and app version.
- An operator can move from an alert to a metric, fixed-field event, and sampled trace using correlation data.
- Controlled tests prove alerts, event-schema projection, key rotation, exporter failure, and rollback.
- No catalog payload, credential, product/SKU ID, keyword, price, or translation is present in app-emitted/fleet telemetry; platform-owned native HTTP traces may contain URLs, remain account-confidential, and are not centrally bridged.
- Runbooks describe deploy, key rotation, alert response, dashboard use, VTEX quota response, and rollback.

## 13. Production rollout prerequisites

Before production rollout, confirm:

- access to a VTEX development workspace and a safe test catalog;
- a source of synthetic or anonymized 6.5.0 response fixtures;
- where the Ed25519 private signing key will live in TurboTraffic infrastructure;
- the TurboTraffic telemetry-ingress URL and authentication mechanism;
- whether the existing Grafana stack will be reused or a managed/self-hosted LGTM stack must be provisioned;
- which accounts use Catalog Multi-language versus legacy Messages translations.

These choices do not change the thin-proxy boundary, but they are required before production rollout.

## 14. Primary references

- [VTEX Node builder versions](https://developers.vtex.com/docs/guides/vtex-io-documentation-node-builder)
- [Node builder 7.x migration](https://developers.vtex.com/docs/guides/node-builder-7x-migration-guide)
- [VTEX service configuration](https://developers.vtex.com/docs/guides/vtex-io-documentation-service)
- [VTEX app authentication using auth tokens](https://developers.vtex.com/docs/guides/app-authentication-using-auth-tokens)
- [Connecting to Core Commerce APIs](https://developers.vtex.com/docs/guides/how-to-connect-with-vtex-core-commerce-apis-using-vtex-io)
- [VTEX Catalog API](https://developers.vtex.com/docs/api-reference/catalog-api)
- [Catalog Multi-language](https://developers.vtex.com/docs/guides/catalog-multi-language-integration-guide)
- [VTEX application logs](https://developers.vtex.com/docs/guides/vtex-io-documentation-managing-application-logs)
- [Grafana OpenTelemetry Collector](https://grafana.com/docs/opentelemetry/collector/opentelemetry-collector/)
- [Grafana Loki](https://grafana.com/docs/loki/latest/)
- [Grafana Tempo](https://grafana.com/docs/tempo/latest/)
