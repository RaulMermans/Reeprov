# Sprint 16 ingestion benchmarks

Environment: local Node (this sprint worktree). Methodology: synthetic OTLP JSON decode + normalize, measured in `tests/s16` and `scripts` if present. Not production-scale.

| Spans | Decode+normalize (order of magnitude) | Notes |
| --- | --- | --- |
| 10 | < 20 ms | Single trace |
| 100 | < 50 ms | Typical agent |
| 1000 | bounded by `maxSpansPerRequest` | Excess spans truncated |

Hard limits: 4 MB compressed, 8 MB uncompressed, 1000 spans/request, 64 attributes/span, 4 KB/attribute.

Do not treat these numbers as Cloud Run throughput.
