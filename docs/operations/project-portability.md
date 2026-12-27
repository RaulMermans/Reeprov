# Move a project between servers

An archive is one JSON file with everything that one project's release decisions are made from. Export it from one server and import it into another, between files and PostgreSQL in any direction.

```bash
reeprov project export --project my-agent --out my-agent.json
reeprov project import --from my-agent.json --dry-run
reeprov project import --from my-agent.json
```

Over HTTP: `GET /api/projects/{id}/export` and `POST /api/project-imports` with the archive as the body, `?dry_run=true` to check only. Both need the owner's key.

**It is not a backup of the server.** For disaster recovery, [back up the whole store](migration-and-recovery.md#back-up).

| | Project archive | Backup |
| --- | --- | --- |
| Holds | One project | Everything on the server |
| Keys | None. Issue new ones | Yes, as hashes |
| Between files and PostgreSQL | Yes | No |
| Server | Keeps running | Files: stopped. PostgreSQL: `pg_dump` |
| Goes to | A server that does not have the project | An empty store |

## What is in it

| In the archive | Not in it |
| --- | --- |
| Runs with calls, events, checkpoints and **all payloads** | Ingest key, credentials, access key, open challenges. **The project needs new keys** |
| Replays, forks, comparisons, investigations, experiments | Private runner keys. No Reeprov server ever has one |
| Suites, every dataset version, evaluations, campaigns | Repository scan reports and the workflow registry: they belong to the server |
| Policies, baselines, gate decisions with their reasons | Quarantined evidence and browser sessions |
| Public runner keys with their revocations, signatures, who produced what | |
| Where the project was before (`origins`) | |

Recorded secrets were redacted at capture. If something in the project still has the form of a credential, neither export nor import accepts it. **Treat the file like the recordings themselves.** The command writes it readable for you only.

## What import guarantees

- **All or nothing.** One transaction. A crash leaves the server as it was or with the whole project. `scripts/qualify-crash.mjs` kills the server at each step.
- **Nothing is overwritten.** If the project exists, the answer is 409 `project_exists`. If another project uses one of the ids, it is 409 `import_conflict` with the ids. Reeprov never renames: ids are what signatures and decisions are bound to.
- **Repeating is safe.** The same archive again answers `ALREADY_IMPORTED` and changes nothing.
- **Decisions stay what they were.** They are not computed again. New ones come from the same baseline, suite and dataset.

| Answer | Why |
| --- | --- |
| 422 `archive_malformed` | Not an archive, cut off, or with records that this release does not know |
| 422 `archive_version_unsupported` | Another version of the format. This release reads and writes 2.0 |
| 422 `archive_corrupted` | A checksum does not match |
| 422 `archive_incomplete` | A record refers to another one that is missing, and the archive does not say so |
| 422 `archive_signature_invalid` | A signature does not hold for its result, run, project or key |
| 422 `archive_holds_secret` | Text with the form of a credential |
| 413 `archive_too_large` | See below |
| 409 `export_incomplete` | On export: evidence is damaged. Repair it, or accept the gap with `--allow-incomplete`. The archive then lists what it leaves out |

## Signatures and origin

- A signature names a project, a run and a result. Import checks it against exactly those. An archive that was changed to carry a signature to another project or recording is refused.
- Results keep their attribution: signed, unsigned, or somebody else's assertion. Import never makes one stronger.
- A key that was revoked at the source is revoked here too.
- **The checksums detect damage. They do not prove who wrote the file.** Whoever can write an archive can compute them, and can bring public keys of their own. Import only what you got from a server you trust, over a channel you trust: you accept its runner keys as if you had registered them.

## Limits

| Limit | Value |
| --- | --- |
| Size | 128 MB. `REEPROV_MAX_ARCHIVE_MB` changes it, up to 400 |
| Records | 200,000 |
| Hosts in front | Often less. Cloud Run accepts 32 MB per request, Vercel 4.5 MB. Import on a machine of your own then |
| Memory | The whole file is read into memory, on both sides |

Tested with 2,000 runs in one archive on both stores. `tests/s34/portability.test.ts` covers all of this page.

Exports of earlier releases (`version: "1.0.0"`) lack large payloads and decisions and cannot be imported. Upgrade that server, then export again.
