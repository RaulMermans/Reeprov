# Streaming and interruption: reference external agent (synthetic)

Writes a short article from streamed model output. The "model" is a script.

- `adapter.mjs`: the host adapter. Resume points at steps 0 and 2. Without `cite_sources` the article names no source: the defect under test.
- `run-live.mjs`: live run. Writes go to `./outbox`. `WRITER_SCENARIO`:
  - `broken-stream` (default): the review breaks after four chunks and is continued from there
  - `killed`: the process dies inside the review. Replay ends with `RECORDING_INCOMPLETE`; a fork from `after_draft` finishes the work
  - `uncertain-publish`: the publisher never answers. The agent does not publish twice, and replay says that the effect is unknown
- `eval-suite.json`: deterministic assertions.

`npm run test:replay` in the repository runs the whole sequence. Contract: [`docs/replay/host-contract.md`](../../../docs/replay/host-contract.md).
