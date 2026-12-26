# Minimal host adapter

One tool call and one model call, replayable. Start here.

```bash
node run-live.mjs
```

```bash
reeprov host-replay --run <run_id> --adapter adapter.mjs --server <url> --upload
```

`run-live.mjs` needs `REEPROV_URL` and `REEPROV_INGEST_KEY`; the CLI needs `REEPROV_ACCESS_KEY`. Contract: [`docs/replay/host-contract.md`](../../../docs/replay/host-contract.md).
