# OpenTelemetry / OTLP

Reeprov implements an **OTLP/HTTP traces receiver**.

Supported protocol: **OTLP/HTTP** traces, proto **1.5.0**, encodings **JSON** and **protobuf**, compression **gzip** and **deflate**. Authentication: `x-reeprov-key` or `Authorization: Bearer`. Maximum compressed payload: 4 MB (uncompressed 8 MB, 1000 spans/request). Multi-trace batches persist each trace as its own canonical execution.

Hosted CI sends traces with both official exporters: `examples/connect/otel-node` (`@opentelemetry/exporter-trace-otlp-http` 0.223.3 with SDK 2.12.0, JSON, plain and gzip) and `examples/connect/otel-python` (`opentelemetry-exporter-otlp-proto-http` 1.46.2, protobuf, plain, gzip and deflate).

Spans above the limit are counted in `partialSuccess.rejectedSpans`. A span sent twice is stored once. A key used with the project id of another project is refused with 403. `gen_ai.agent.id` becomes the agent of the step.

Supported semantic conventions: GenAI `gen_ai.operation.name`, `gen_ai.request.model`, `gen_ai.usage.*`. Unsupported attributes are recorded as warnings, not dropped as the whole trace.

A batch does not complete a run unless `x-reeprov-complete: 1` or `reeprov.execution.complete=true`. Otherwise the run stays **partial**.

Not supported: OTLP/gRPC, metrics, logs, vendor collectors as a product surface.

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
