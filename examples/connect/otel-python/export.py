#!/usr/bin/env python3
"""Official OpenTelemetry OTLP/HTTP exporter (opentelemetry-exporter-otlp-proto-http)."""

from __future__ import annotations

import json
import os
import sys

try:
    from opentelemetry import trace
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor
    from opentelemetry.trace import Status, StatusCode
except ImportError:
    print("pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http", file=sys.stderr)
    raise SystemExit(2)

url = os.environ.get("REEPROV_URL", "http://127.0.0.1:3000").rstrip("/")
key = os.environ.get("REEPROV_INGEST_KEY")
project = os.environ.get("REEPROV_PROJECT_ID", "otel-python")
if not key:
    print("REEPROV_INGEST_KEY is required", file=sys.stderr)
    raise SystemExit(1)

provider = TracerProvider(resource=Resource.create({"service.name": "otel-python"}))
provider.add_span_processor(
    BatchSpanProcessor(
        OTLPSpanExporter(
            endpoint=f"{url}/v1/traces",
            headers={
                "x-reeprov-key": key,
                "x-reeprov-project-id": project,
            },
        )
    )
)
trace.set_tracer_provider(provider)
tracer = trace.get_tracer("reeprov-official-otel-python")

with tracer.start_as_current_span(
    "invoke_agent",
    attributes={"gen_ai.operation.name": "invoke_agent", "reeprov.execution.complete": True},
) as root:
    with tracer.start_as_current_span(
        "chat",
        attributes={
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": "mock-model",
            "gen_ai.usage.input_tokens": 4,
        },
    ) as child:
        child.set_status(Status(StatusCode.OK))
    root.set_status(Status(StatusCode.OK))

provider.shutdown()
print(json.dumps({"ok": True, "project": project, "exporter": "opentelemetry-exporter-otlp-proto-http"}))
