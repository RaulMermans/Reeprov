# Upgrade, backup and recovery

For an operator. Tests: `tests/s29/upgrade.test.ts` and `tests/s29/recovery.test.ts` with a store written by Sprint 28 (`tests/fixtures/s28-store`), and `scripts/qualify-upgrade.mjs`, which runs the earlier release itself.

## Back up

| Storage | Do |
| --- | --- |
| Files | Stop the server. Copy the whole store directory |
| PostgreSQL | `pg_dump --no-owner "$DATABASE_URL" > reeprov.sql` |

A [project archive](project-portability.md) moves one project between servers. It is not a backup: it leaves out keys, scan reports and the workflow registry.

To restore, put the directory back, or load the dump into an **empty** database with `psql`. Then start the release that made the backup, or a newer one.

## Upgrade from 0.1.0-beta.1, the only published release

The same steps as [from Sprint 28](#upgrade-from-sprint-28). What it recorded, also with the SDKs from npm and PyPI, is read as before. Its keys go on working, and so do its SDKs.

**With Docker:** stop the old container, copy the volume, and start the new image with the same volume. Nothing else.

```bash
docker run --rm -u 0 --entrypoint tar -v reeprov-data:/data:ro -v "$PWD":/backup reeprov -czf /backup/reeprov.tgz -C /data .
```

`reeprov` is the name of your image. To restore, unpack that file into an empty volume the same way, with `-xzf`.

## Upgrade from Sprint 29, 32, 33 or 34

1. Back up, and stop every server.
2. Install and start the new release. PostgreSQL goes from schema 2 to 3 with the first request: one new table and one new column. From Sprint 34 there is nothing to migrate. Files need no step.
3. Run `reeprov storage verify`.

Suites, baselines, keys and decisions go on working. Do not run old and new servers on one database: the old one refuses it with 503 `schema_too_new`. Before schema 3, PostgreSQL did not keep the canonical family of a recorded evaluation (`canonical_family`). Files did. What was not stored cannot be added later.

## Upgrade from Sprint 28

1. **Back up.**
2. Stop **every** server of the earlier release. It does not know the new locks and deletions.
3. Start the new release. PostgreSQL is migrated with the first request; files need no step.
4. Run `reeprov storage verify`. Exit code 0 means that every record and payload is intact.
5. With PostgreSQL, run `reeprov storage gc` on each server, look at `leftover_copies`, then run it with `--apply`. Earlier releases kept copies of evidence next to the database, also of runs that were deleted since.

| Starting version | Target | Backup | Upgrade | Verified records | Recovery |
| --- | --- | --- | --- | --- | --- |
| Sprint 28, files | Sprint 29 | Copy of the directory | None. A record is rewritten in the new form when it next changes | Every run, call, payload, checkpoint, replay and project of the fixture | Copy restored and read |
| Sprint 28, PostgreSQL (schema 1) | Schema 2 | `pg_dump` before | Automatic, one transaction per version | The same, from the database alone | Dump restored and migrated again |
| Schema 1, migration killed between versions | Schema 2 | Same | Goes on at the next start | Same | Not needed |
| Schema 1, several servers start together | Schema 2 | Same | Runs once, the others wait | Same | Not needed |
| Sprint 33, files | Sprint 34 | Copy of the directory | None | Runs with payloads, suite, dataset, baseline, keys, the same refusal, export and import | Copy restored, read by the earlier release |
| Sprint 33, PostgreSQL (schema 2) | Schema 3 | `pg_dump` before | Automatic | The same | Dump restored, read by the earlier release |
| 0.1.0-beta.1, files | Sprint 35 | Copy of the directory | None | Runs and calls of the published SDK, keys | Copy restored, read by the earlier release |
| 0.1.0-beta.1, PostgreSQL | Schema 3 | `pg_dump` before | Automatic | The same | Dump restored, read by the earlier release |
| 0.1.0-beta.1, container with a volume | Sprint 35 | Copy of the volume | None | The same, also after `kill -9` | Copy unpacked into a new volume |
| Sprint 34, files and PostgreSQL | Sprint 35 | As above | None | As from Sprint 33 | Restored, read by the earlier release |
| Newer schema than the release knows | None | Not applicable | Refused: 503 `schema_too_new` | Nothing is changed | Run the newer release |

The database user needs the right to create tables. The migration only adds tables, columns and rows.

## Go back

**Restore the backup.** The earlier release would start on the upgraded store, but:

- with files, it does not find runs whose ids contain capital letters and that were written since;
- it ignores attributions, deletions of other servers and quarantine.

What was recorded after the backup is lost by going back.

## Damaged evidence

A run whose record or payload does not match its hash, or cannot be read, answers 409 `evidence_corrupted`. It cannot be replayed, evaluated, used in an investigation or pass a gate. Reeprov does not repair it silently and does not fall back to an older record.

1. `reeprov storage verify` lists every damaged record and payload.
2. Best: restore the backup.
3. Otherwise: `reeprov storage quarantine --run <id>`. The damaged record is set aside and kept. The run shows what its plain record still has and is not replayable.
4. Or delete the run.

## Deletion

Deleting a run or a project removes its records, credentials, keys, quarantined records and the payloads that no other run uses, from the live store, on every server. It does **not** reach:

| Where | What to do |
| --- | --- |
| Backups and database dumps | Delete them by your own retention rule |
| PostgreSQL write-ahead logs, replicas, freed pages | Ends with your archive retention and `VACUUM` |
| Copies that earlier releases left on server disks | `reeprov storage gc --apply` on each server |
| Exports, and recordings that a runner downloaded | Delete them where they are |
| Freed disk blocks | Use an encrypted disk |

A large project is deleted in steps of 500 runs. If the server dies meanwhile, repeat the request.

`reeprov storage gc` shows payloads that nothing refers to. It deletes only with `--apply`, and never what is younger than an hour, referenced by a damaged or quarantined run, or not known to the database.

## Several servers

Several servers on one PostgreSQL database are supported. Several servers on one store **directory** are not, except on one machine.
