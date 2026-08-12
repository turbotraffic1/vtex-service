# TurboTraffic VTEX service

VTEX IO service for the existing TurboTraffic storefront routes and a new,
allow-listed Catalog and translations proxy. It runs on VTEX Node builder
`7.x`, the latest VTEX-supported runtime (Node.js 20).

The modernization keeps the existing public contract intact:

- `GET /t/version`
- `GET /t/:keyword`
- `GET /t/xmls/:index`
- `GET /t/sitemap`

The proxy is disabled until TurboTraffic's Ed25519 public verification keys are
configured. Its routes, JWT contract, scopes, limits, and rotation procedure are
defined in [Proxy contract](proxy-contract.md).

Operational telemetry, Grafana dashboards, alerts, and production prerequisites
are described in [Operations runbook](operations-runbook.md) and
[Observability integration](observability-integration.md).

## Workspace validation

Link the local candidate in a development workspace:

```sh
vtex use {developmentWorkspaceName}
vtex link
```

VTEX does not allow `vtex link` in production workspaces. Once a beta exists,
create a production workspace and install its exact version for the canary:

```sh
vtex use {productionWorkspaceName} --production
vtex install estrategiamicpartnerco.turbotraffic-app@{exactBetaVersion}
```

Do not use a bare `vtex install` for candidate validation because that resolves
the published stable app.

Verify the four legacy routes, Catalog permissions, proxy authentication and
account isolation, throttling, and telemetry. Promotion and rollback gates are
defined in the repository's `IMPLEMENTATION_PLAN.md`.

Support: development@turbotraffic.com
