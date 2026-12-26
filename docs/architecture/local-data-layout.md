# Architecture: Local Data Storage Layout

Reeprov persists its data locally using structured subdirectories under a dedicated home path, managed by `lib/storage/dataPath.ts`.

## Root Path Resolution

The root storage directory is resolved via `getReeprovHome()`:

1. `REEPROV_STORE_DIR`, then `REEPROV_HOME`.
2. Default fallback: `~/.reeprov/` in the user's home directory.

## Subdirectory Hierarchy

The storage layout organizes artifacts into specialized directories:

```text
~/.reeprov/
├── integrations/             # Projects and their ingest keys, as hashes
├── runs/                     # <run>.json (status, events), <run>.canonical.json (evidence), index.json
├── blobs/                    # Payloads above 4 KB, by SHA-256
├── replays/ comparisons/ intelligence/
├── evals/                    # definitions, suites, datasets, runs
├── regressions/              # baselines, policies, gates, reports
├── investigations/ experiments/
├── capabilities/ policy-drift/ releases/
├── diagnostics/              # Rejected ingest requests
└── reports/ workflows/       # Repository scanner
```

There is no database file. `index.json` is derived: if it is damaged or missing, it is rebuilt from the run files. To back up, stop the server and copy the directory. With `DATABASE_URL` set, PostgreSQL holds all of this and the files are only local copies; see [persistence guarantees](architecture-map.md#persistence-guarantees).

## Git Safety Guard

All paths under `.reeprov/`, `*.db`, `*.sqlite`, and credentials files are declared in `.gitignore` to guarantee local data is never committed to version control.
