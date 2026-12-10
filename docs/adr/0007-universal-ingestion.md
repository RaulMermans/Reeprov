# ADR 0007 — Universal ingestion adapters converge on canonical evidence

## Status

Accepted (Sprint 16)

## Decision

External runtimes keep executing agents. Reeprov receives evidence through versioned adapters (OTLP/HTTP, LangGraph callback export, OpenAI Agents TracingProcessor, REST/webhook, JSON import) and normalizes into the existing `TraceEvent` / `RunArtifact` store.

Telemetry is not replay. A span batch is not completion. Checkpoint identifiers observed in a framework are not restorable Reeprov checkpoints. Project identity comes from authenticated ingest context, never from spoofable resource attributes.

## OTLP scope

Implemented: OTLP/HTTP JSON and protobuf traces, gzip/deflate, `/v1/traces` rewrite to `/api/v1/traces`, GenAI semantic attributes from the experimental 1.37 family.

Deferred: OTLP/gRPC, metrics, logs, Kafka, a second database.

## Framework priority

LangGraph and OpenAI Agents SDK were implemented because they cover graph orchestration and SDK tracing without requiring a proprietary Reeprov runtime. CrewAI, Claude Agent SDK, and hosted n8n remain compatible in principle via REST/OTLP.
