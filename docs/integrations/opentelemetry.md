# OpenTelemetry / OTLP

Reeprov implements an **OTLP/HTTP traces receiver**. That is not official OpenTelemetry exporter qualification.

Supported protocol: **OTLP/HTTP** traces, proto **1.5.0**, encodings **JSON** and **protobuf**, compression **gzip** and **deflate**. Multi-trace batches persist each trace as its own canonical execution.

Not supported: OTLP/gRPC, metrics, logs.

## Endpoint

```text
POST {REEPROV_URL}/v1/traces
```

Equivalent path: `/api/v1/traces`. Configure ordinary exporters:

```bash
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$REEPROV_URL/v1/traces"
export OTEL_EXPORTER_OTLP_TRACES_PROTOCOL="http/json"  # or http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="x-reeprov-key=$REEPROV_INGEST_KEY,x-reeprov-project-id=$REEPROV_PROJECT_ID"
```

Do not put ingest keys in the URL.

## Completion

A batch does not complete a run. Send `x-reeprov-complete: 1` or span attribute `reeprov.execution.complete=true` when the execution is finished. Otherwise the run stays **partial**.

## Replay

OTLP evidence is observation. Recorded replay still requires Reeprov execution boundaries and a host adapter.
