# OpenAI Agents SDK

Python **TracingProcessor** interface compatibility: `examples/connect/openai-agents-sdk/`. This does not prove a full OpenAI Agents Runner execution.

Target: `openai-agents` public tracing processor (`on_trace_start`, `on_span_start`, `on_span_end`, `on_trace_end`).

The example prefers a fake/local model. If the SDK is not installed, `run.py` still exercises the processor contract. That fallback is not a substitute for a live SDK run.
