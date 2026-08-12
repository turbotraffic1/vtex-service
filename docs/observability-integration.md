# Observability integration guide

The reusable implementation is under `node/observability/`. It deliberately has
no runtime dependencies beyond Node.js and `@vtex/api` 7.

## Client integration

Register the existing `TelemetryIngressClient` in `Clients` as
`telemetryIngress`. The builder 7 `IOClients` base class already exposes the
`Apps` client as `apps`; no custom registration is required for
`getAppSettings`. The telemetry ingress client enforces zero retries and a
750 ms request timeout.

The route adapter does not create or enqueue a request-scoped lazy exporter.
After the response observation completes, it copies only primitive fields from
each event into the strict telemetry contract and sends the copy through bounded
per-installation admission. No Koa context, request/response body, or attached
object graph is retained.

Admission checks the five-minute account/workspace settings cache first. A
settings-confirmed disabled installation is discarded before the global transport
queue. A cache miss starts one coalesced Apps lookup after the response path and
uses a small unresolved-admission buffer capped by installation, event count,
per-installation count, and total bytes. Only a settings-confirmed enabled
installation enters the dispatcher, which is independently bounded by event
count, bytes, concurrency, and events per installation. Its round-robin lanes
prevent one account from monopolizing admitted capacity.

Settings failure returns `{ enabled: false }`; no customer response awaits Apps,
the telemetry ingress, or a dispatcher slot. Export remains fail-open, uses no
retry, and emits rate-limited native warnings. Credentials are held only in the
bounded five-minute settings cache and short-lived enabled exporter; they are
never placed in an event or queue payload.

## Legacy route integration

Add `observeVtexRoute(...)` as the **first** middleware in each method array,
with the fixed route template:

```ts
GET: [
  observeVtexRoute({
    route: 'legacy.keyword',
    operation: 'keyword.get',
  }),
  keywordValidate,
  keywordGetter,
]
```

The route wrapper always emits `request.completed`; it never emits an upstream
counter. The wrapper calls `next()`, observes the already-produced status, and does not
read or modify `ctx.body`, `Content-Type`, cache headers, or `Location`. It must
stay outside the characterized legacy handlers. Use `handle.mark` only where the
handler knows a `301/302` is an upstream fallback rather than a normal redirect.

## Proxy route integration

Use `beginVtexRouteObservation` in the proxy request setup, immediately after the
correlation ID is chosen. Preserve the proxy's canonical
`X-TurboTraffic-Correlation-Id` response header (do not add it to legacy responses).
Before completion, call `mark` with the exact result, for example:

```ts
handle.mark({
  outcome: 'upstream_rate_limited',
  status: 429,
  upstreamStatus: 429,
  errorKind: 'rate_limit',
})
```

Call `finish` in a `finally` block. The handle is idempotent, all observability
work is guarded, and fleet export is fire-and-forget.

Wrap each **actual** TurboTraffic, Catalog, or Messages client invocation with
`observeVtexDependency`. Do not wrap authentication, validation, or a local rate
guard; a short-circuit must not count as an upstream call:

```ts
const result = await observeVtexDependency(
  ctx,
  {
    route: 'catalog.products.get',
    operation: 'products.get',
    dependency: 'catalog',
    classifyResult: (response) => ({
      status: response.status,
      outcome: response.status === 429 ? 'upstream_rate_limited' : 'success',
      errorKind: response.status === 429 ? 'rate_limit' : 'none',
    }),
  },
  () => ctx.clients.catalogProxy.getProduct(productId)
)
```

This emits `dependency.completed` and the upstream metric exactly once and times
only the real dependency call. The surrounding route observation independently
emits `request.completed`. The dependency helper automatically reuses the
active route's bounded correlation and trace context. Proxy code may still pass
`correlationId` explicitly when its boundary owns correlation independently.

Fleet events carry valid W3C-sized `traceId`, `spanId`, and parent linkage. The
collector derives span start time from completion `timestamp - durationMs`, so
Tempo receives actual parent/child request and dependency spans rather than
trace-shaped log records.

The HTTP clients intentionally disable `@vtex/api`'s automatic client-error
trace sampling because its raw error report can serialize URLs, parameters,
headers, and response bodies. Native dependency visibility comes from the
fixed-field `observeVtexDependency` wrapper and its bounded span tags; do not
re-enable framework client-error tracing for Catalog, Messages, or customer-data
requests.

That client option does not disable VTEX's platform-owned OpenTelemetry HTTP
instrumentation, which can record inbound and outbound URLs before application
code runs. Keep those account-local platform traces out of the central Grafana
pipeline. Only the fixed-field completion-event contract is normalized into
central Loki, Mimir, and Tempo data.

Call the focused metric helpers at decisions the generic wrapper cannot infer:

- `incrementAuthFailure` for rejected JWTs;
- `incrementRateLimitRejection` with `local` or `upstream`;
- `setInflightMetric` when acquiring/releasing an emergency proxy permit;
- `publishAppInfo` once per worker/app version.

Never supply product/SKU IDs, keywords, locale values, raw URLs, request IDs, or
trace IDs as metric attributes.
