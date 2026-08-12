# TurboTraffic VTEX service

VTEX IO service for TurboTraffic storefront delivery plus an authenticated,
read-only Catalog/translation proxy. The app targets the latest VTEX-supported
runtime: Node builder `7.x` (Node.js 20).

The original public routes remain compatible:

- `GET /t/version`
- `GET /t/:keyword`
- `GET /t/xmls/:index`
- `GET /t/sitemap`

The new proxy is documented in [docs/proxy-contract.md](docs/proxy-contract.md).
It fails closed until TurboTraffic Ed25519 public verification keys are
configured. Optional fleet observability, Grafana assets, and incident handling
are documented in [docs/operations-runbook.md](docs/operations-runbook.md).
The complete implementation and rollout plan is in
[IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

## Local verification

Use Node.js 20 and Yarn 1.22.22:

```sh
yarn install --frozen-lockfile
yarn lint
cd node
yarn install --frozen-lockfile
yarn lint
yarn test
```

## VTEX workspace validation

Link the local candidate in a development workspace first:

```sh
vtex use {developmentWorkspaceName}
vtex link
```

VTEX does not allow `vtex link` in production workspaces. After a beta has been
published, create a production workspace and install that exact beta version:

```sh
vtex use {productionWorkspaceName} --production
vtex install estrategiamicpartnerco.turbotraffic-app@{exactBetaVersion}
```

A bare `vtex install` would install the currently published stable app, not the
candidate you are validating.

Verify `https://{workspaceName}--{account}.myvtex.com/t/version`, the other
legacy routes, Catalog permissions, proxy authentication, and telemetry. Only
after the canary gates in the plan pass should the stable app be installed in
`master`.

Support: development@turbotraffic.com
