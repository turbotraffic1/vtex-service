# Datasource expectations

Dashboards use datasource variables named `DS_PROMETHEUS`, `DS_LOKI`, and
`DS_TEMPO`. Set them to the UIDs of the existing Mimir/Prometheus, Loki, and
Tempo datasources while provisioning dashboards. Alert rules use
`${DS_PROMETHEUS}` and should be rendered by the deployment system before
Grafana loads the file.

The repository intentionally does not commit datasource URLs or credentials.

Configure the Loki datasource with a derived field that links the strict
32-hex `traceId` JSON field to Tempo. With provisioning-time substitution for
the Tempo UID, the relevant datasource block is:

```yaml
jsonData:
  derivedFields:
    - name: TraceID
      matcherRegex: '"traceId":"([0-9a-f]{32})"'
      datasourceUid: ${DS_TEMPO}
      url: '$${__value.raw}'
```

This is the direct log-to-trace link used by **Error explorer**. Verify it with
a controlled event before declaring the Grafana rollout complete; the repository
cannot provision the Loki URL or credential itself.
