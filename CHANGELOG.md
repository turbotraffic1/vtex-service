# Changelog

## [6.6.0] - 2026-08-12

### Added

- Authenticated, account-bound read-only proxy for Catalog, offers, and translations.
- Native VTEX diagnostics plus optional fixed-field fleet telemetry.
- Grafana dashboards, alert rules, operations runbook, and automated contract/security tests.

### Changed

- Upgraded to VTEX Node builder 7.x, Node.js 20, TypeScript 5.5, and `@vtex/api` 7.x.
- Corrected VTEX service limits and bounded legacy client retries/timeouts while preserving the four existing route contracts.

### Security

- Added short-lived Ed25519 JWT verification, account/scope binding, strict input allow-lists, and bounded local guards for proxy traffic.
- Restricted outbound policies and prevented credentials or catalog payloads from entering fleet telemetry.

## [1.0.0] - 2023-05-11

### Added

- Inicialización del servicio

## [2.0.0] - 2023-05-12

### major

- Redirigir correctamente a la página cuando el servicio falla o la palabra clave no es válida
- Se agrega documentación y billing options

## [2.0.1] - 2023-05-12

### patch

- Se adapta el readme para vtex

## [2.0.2] - 2023-05-12

### patch

- Se actualiza el correo de contacto

## [3.0.0] - 2023-06-20

### major

- Se actualiza el consumo a la nueva versión de Turbotraffic API

## [3.0.1] - 2023-09-12

### patch

- Se modifica el manifest para tener un ttl largo

## [3.0.2] - 2023-09-12

### patch

- Se modifica memory y valores del servicio

## [4.0.0] - 2023-10-02

### major

- Se modifica memory y valores del servicio
- Se agrega consulta de xml con ruta aparte
- Se mejora el validador de ruta para las keywords

## [4.0.1] - 2023-10-03

### patch

- Se agrega documentación sobre la ruta XML

## [4.1.0] - 2023-10-03

### minor

- Se agrega funcionalidad de redirección por consulta a la página original

## [5.0.0] - 2024-01-29

### major

- Se agrega endpoint de version

## [6.0.0] - 2024-04-25

### major

- Se agrega endpoint de sitemap

## [6.1.0] - 2025-02-10

### patch

- Se asigna status 301 a las paginas eliminadas

## [6.1.1] - 2025-02-10

### patch

- Se asigna status 301 a todas las rutas y fallas posibles

## [6.2.0] - 2025-02-11

### patch

- Se actualiza la asignación de status 302 a productos no disponibles

## [6.3.0] - 2025-03-26

### patch

- Se hace redireccion cuando solo se tenga /t/ sin query param

## [6.4.0] - 2025-05-09

### patch

- Se actualiza el readme

## [6.4.1] - 2025-05-09

### patch

- Se actualiza el readme

## [6.5.0] - 2025-05-28

### mayor

- Se saca la version base
