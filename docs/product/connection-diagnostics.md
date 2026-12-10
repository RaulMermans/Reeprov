# Connection diagnostics

Stable codes from `lib/studio/connectionLifecycle.ts`. Never include ingest keys or payloads.

| Code | Meaning |
| --- | --- |
| `incorrect_endpoint` | Studio URL unreachable |
| `invalid_credentials` | Ingest key rejected |
| `project_mismatch` | Key belongs to another project |
| `invalid_event_schema` | Event rejected |
| `network_timeout` | First run did not arrive within 90s |
| `incomplete_evidence` | Run stored with limited capture |
| `duplicate_event` | Idempotent retry |
| `unsupported_method` | Integration method still unimplemented |
| `otlp_endpoint` | OTLP exporter URL is not `/v1/traces` |
| `unsupported_encoding` | Encoding other than OTLP/HTTP JSON or protobuf |
| `partial_trace` | Batch stored without completion evidence |
| `conflicting_duplicate` | Same id, different payload; original kept |
| `demo_readonly` | Public demo will not connect live agents |

Polling: 2s interval, 90s timeout, cancelled on wizard unmount.
