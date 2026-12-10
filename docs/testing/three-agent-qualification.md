# Three-agent qualification

`npm run test:qualify` starts an isolated Studio (`REEPROV_STORE_DIR` temp), creates three projects, installs local SDK artifacts (not npm/PyPI registries), and ingests through:

1. Python `reeprov-client` wheel
2. TypeScript `@reeprov/client` tarball in a fresh npm project
3. REST `examples/connect/http-agent/ingest.mjs` (no SDK)

Each path must persist success and failure runs. The command fails if any primary integration does not produce canonical evidence associated with its project.

Evidence JSON: `docs/sprints/s15.1-qualification-evidence.json` (no raw keys).

Does not duplicate Release Candidate packaging jobs; it consumes the same local build/pack steps only as needed to talk to a live Studio.
