# TurboTraffic VTEX observability operations runbook

## Scope and operating model

The app has two independent observability paths:

1. **Native VTEX diagnostics** use builder 7 `global.diagnosticsMetrics`,
   `ctx.vtex.logger`, and `ctx.vtex.tracer`. This path is always attempted and
   degrades to a no-op when a runtime facility is unavailable.
2. **Fleet telemetry** sends a strict, fixed-field event envelope to the
   TurboTraffic ingress. It is optional, is disabled until explicitly configured,
   has a 750 ms transport deadline, performs no retry, and is never awaited by a
   customer response. Fleet dashboards use only signals that can be derived from
   successfully delivered request/dependency completion events.

The app's structured logs, diagnostics attributes, custom spans, and fleet
envelopes may not contain authorization headers, cookies, the VTEX app token,
catalog payloads, keywords, product/SKU IDs, prices, translations, request or
response bodies, raw URLs, or query strings. VTEX's platform-owned diagnostics
HTTP instrumentation may attach inbound and outbound URLs before app middleware
or the app's dependency wrapper runs. Treat those native platform traces as
account-confidential, short-retention diagnostics; do not bridge them into the
central fleet stack. The fixed-field custom completion events/spans are the
central trace contract.

## Installation configuration

Add these fields to the app's `settingsSchema` in `manifest.json`:

```json
{
  "fleetTelemetryEnabled": {
    "title": "Enable TurboTraffic fleet telemetry",
    "type": "boolean",
    "default": false
  },
  "fleetTelemetryCredential": {
    "title": "TurboTraffic fleet telemetry credential",
    "type": "string",
    "format": "password"
  }
}
```

The settings loader calls `ctx.clients.apps.getAppSettings` for
`estrategiamicpartnerco.turbotraffic-app@6.x` and caches the validated result per
account for five minutes. Export remains disabled unless the flag is exactly
`true`, the password is printable and between 32 and 2048 characters, and a
telemetry transport is registered. The credential is used only as a bearer
header on the ingress request and is never returned, logged, traced, or included
in a metric.

The telemetry ingress must authenticate that credential independently of the
event body and bind it to exactly one VTEX installation/account. It must reject
an event whose `account` does not match that binding, enforce the documented
16 KiB event ceiling plus per-installation rate limits, and reject fields outside
the documented schema before storage. Never authorize or route telemetry solely
from the caller-controlled `event.account` field.

The manifest also needs outbound access restricted to:

```text
api.turbotraffic.com/telemetry/v1/vtex/events
```

Do not enable an unrestricted telemetry path. Native VTEX telemetry remains
available if the optional setting or policy is absent.

VTEX `ExternalClient` adds an internal `Proxy-Authorization` header for the IO
outbound router. Before production enablement, capture the telemetry-ingress
request in a development workspace and prove that the router consumes that
header rather than forwarding the app token to the third-party origin.

## Ingress normalization contract

The IO app emits `FleetTelemetryEvent` version `1` with contract header
`X-TurboTraffic-Telemetry-Contract: 2026-08-12`. Grafana Alloy or the OTel
Collector must normalize events as follows:

- increment `turbotraffic_vtex_http_requests_total` for `request.completed`;
- observe `durationMs / 1000` in
  `turbotraffic_vtex_http_request_duration_seconds`;
- increment `turbotraffic_vtex_upstream_requests_total` for
  `dependency.completed`;
- observe `durationMs / 1000` in
  `turbotraffic_vtex_upstream_request_duration_seconds`;
- retain the event JSON in Loki with `account`, `route`, `dependency`, `outcome`,
  and `appVersion` indexed using bounded values, and attach the fixed stream
  label `service_name="turbotraffic-vtex"` used by the provisioned dashboards;
- turn each request/dependency completion event into a Tempo span. Use the
  provided 32-hex `traceId`, 16-hex `spanId`, optional `parentSpanId`,
  `operation` as the span name, `timestamp` as the end time, and
  `timestamp - durationMs` as the start time. Set `service.name` to
  `turbotraffic-vtex` and `vtex.account.name` to the bounded event `account` as
  resource attributes. Copy only the remaining bounded event fields as span
  attributes. Set span status to error when `outcome != "success"` so the
  provisioned TraceQL error view matches the contract.

Normalize event fields to metric labels consistently: `appVersion` to
`app_version`, `workspaceClass` to `workspace_class`, `statusClass` to
`status_class`, and `errorKind` to `error_kind`. Keep the other bounded enum and
identity fields named as documented by the event contract.

Use histogram buckets appropriate for HTTP dependencies (for example 0.01,
0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60 seconds). The dashboard
p50/p95/p99 panels require the generated `*_seconds_bucket` series. Builder 7's
native histogram is `io_app_operation_duration_milliseconds`; it is separate
from these normalized fleet histograms.

### Central versus native signals

The four metric families above are the complete central Mimir/Prometheus
contract. Central dashboards derive additional views from their bounded labels:

- authentication and authorization denials use
  `turbotraffic_vtex_http_requests_total{outcome="auth_denied"}`;
- local guard throttling uses
  `turbotraffic_vtex_http_requests_total{outcome="local_rate_limited"}`;
- upstream throttling uses
  `turbotraffic_vtex_upstream_requests_total{outcome="upstream_rate_limited"}`;
- release/version views use the `app_version` label on completion metrics.

Native VTEX diagnostics additionally emit `turbotraffic_vtex_inflight_requests`,
`turbotraffic_vtex_auth_failures_total`,
`turbotraffic_vtex_rate_limit_rejections_total`,
`turbotraffic_vtex_telemetry_dropped_total`, and `turbotraffic_vtex_app_info`.
These five signals are available only in the installation's VTEX diagnostics;
they are not central Grafana series unless an independent VTEX-to-Mimir bridge is
deployed. In particular, exporter drops cannot be monitored through the same
exporter that is dropping them.

`Retry-After` is returned to the external sync engine on the proxy response and
is intentionally absent from the fixed-field fleet event. Central Grafana shows
the bounded `upstream_rate_limited` outcome, not the header value.

## Provision Grafana assets

1. Provision Mimir/Prometheus, Loki, and Tempo datasources without committing
   their URLs or credentials.
2. Render `${DS_PROMETHEUS}`, `${DS_LOKI}`, and `${DS_TEMPO}` to the actual
   datasource UIDs.
3. Copy all seven `grafana/dashboards/*.json` files to the path configured in
   `grafana/provisioning/dashboards/turbotraffic-vtex.yaml`.
4. Render `${CANDIDATE_APP_VERSION}` and `${BASELINE_APP_VERSION}` in the alert
   file, then load its seven central rules from
   `grafana/alerts/turbotraffic-vtex-rules.yaml` through Grafana provisioning.
5. Route warning and critical labels to the correct contact points outside this
   repository.
6. Generate one controlled error, timeout, upstream 429, and auth denial in a
   development workspace; verify central metric, log, and trace correlation.
7. Generate one controlled ingress failure and verify the native VTEX
   `turbotraffic_vtex_telemetry_dropped_total` signal and rate-limited warning.
   Do not expect that failure to reach central Grafana through the failed path.
8. Attempt to submit a valid envelope whose `account` differs from the
   credential-bound installation and verify the ingress rejects it without
   storing a metric, log, or trace.

Dashboards count **installations that emitted telemetry**, not every account
where the app is installed. Do not add silence/last-seen alerts without an
authoritative installation registry and an expected-traffic schedule.

## Triage workflow

1. Open **Fleet overview** and confirm the scope, app version, and first affected
   account/route.
2. Open **Installation drill-down** for that account.
3. Compare explicit `outcome`; redirects may be failures even when the HTTP class
   is `3xx`.
4. Open the matching dependency, legacy, or catalog dashboard.
5. In **Error explorer**, group by `errorKind` and `outcome`, then click the
   Loki-derived `TraceID` link to open the Tempo trace. If the link is absent,
   stop and repair the required Loki derived-field provisioning. Use
   `correlationId` to compare with the sync engine.
6. Confirm telemetry contains no credentials or catalog data. A suspected leak is
   an immediate rollback trigger.

## Error ratio or 5xx alert

1. Determine whether one account, route, dependency, or new app version dominates.
2. Separate `fallback_redirect`, `timeout`, and `upstream_error`; status class alone
   is insufficient.
3. Inspect a fixed-field event and trace. Never request or paste a customer's catalog
   response into an incident channel.
4. If the candidate release materially regresses the stable version, pause
   promotion and follow rollback.

## Request latency alert

1. Confirm the route has at least 20 completed requests in five minutes; the
   alert intentionally ignores low-volume quantiles.
2. Compare request p95 with the matching upstream dependency p95 to separate
   VTEX dependency latency from app processing latency.
3. Break down by account, route, outcome, and app version, then inspect a
   correlated fixed-field event and trace.
4. Pause synchronization or release promotion if p95 remains above three seconds
   for ten minutes and customer impact is growing.

## Catalog 429 alert

1. Confirm `outcome=upstream_rate_limited`, not `local_rate_limited`.
2. Stop or reduce the external per-account queue and honor the response
   `Retry-After` value.
3. Confirm the proxy performed zero automatic retry.
4. Look for traffic amplification by operation/account and unexpected concurrent
   calls.
5. Escalate to VTEX only with account, operation, timestamps, status,
   and request/correlation IDs—never app tokens or catalog payloads.

## Authentication failure alert

This central alert is derived from request completion events with
`outcome="auth_denied"`; it includes both authentication and authorization
denials.

1. Compare issuer time with UTC and the five-minute token lifetime.
2. Confirm `iss`, `aud`, account-bound `sub`, route scope, and `kid`.
3. Verify current/next public-key rotation; do not send a bearer token to logs or
   chat.
4. If failures are abusive, throttle at the ingress/WAF while keeping account
   isolation.

## Fleet telemetry outage investigation

Fleet telemetry is fail-open. Customer requests should remain unchanged. There
is deliberately no central telemetry-drop alert because a broken exporter cannot
reliably deliver its own failure signal.

1. Check the collector/ingress health, TLS, DNS, and manifest outbound policy.
2. Confirm the app setting is enabled and the password-formatted credential is
   valid. Do not print the credential.
3. Check for `invalid_event`; this may indicate an oversized envelope or an
   invalid fixed-field contract.
4. Use the native VTEX `turbotraffic_vtex_telemetry_dropped_total` metric and
   rate-limited warning while central telemetry is unavailable.
5. Disable fleet telemetry in app settings if ingress instability creates noise.

## Release regression alert

1. Confirm the alert compares the actual beta/canary and stable versions.
2. Compare by account, route, dependency, outcome, and p95/p99 latency.
3. Check that traffic volumes are representative and no external VTEX incident
   explains both versions.
4. Pause rollout for any successful legacy wire mismatch, account-isolation issue,
   token/data leak, retry amplification, or meaningful error/latency regression.

## Key/credential rotation

1. Issue a new telemetry ingress credential and store it in the password app
   setting for the canary account.
2. Allow for the five-minute settings cache.
3. Verify fleet telemetry resumes without drops.
4. Roll out account by account, then revoke the old credential.
5. For proxy Ed25519 keys, ship the next public key before signing with it; remove
   the old public key only after every installation has upgraded and old JWTs have
   expired.

## Rollback

Rollback immediately for successful legacy contract changes, auth/account
isolation failures, credential/catalog telemetry leaks, unexpected VTEX load, or
telemetry that alters a customer response.

1. Disable fleet export first if it alone is implicated.
2. Pause external synchronization for quota or proxy incidents.
3. Reinstall the last known-good `6.5.0` app version according to the release
   procedure.
4. Verify `/t/version`, `/t/:keyword`, `/t/xmls/:index`, and `/t/sitemap` from
   both myvtex and the storefront domain.
5. Preserve correlation identifiers and record the rollback time/version.

## Alert tuning

The seven central rules are deliberately conservative. After two representative
weeks, review per-account traffic floors, expected latency, and known VTEX quota
behavior. Monitor exporter health independently through native VTEX diagnostics
or ingress infrastructure. Change provisioned files through review; do not
hand-edit Grafana and lose the source of truth.
