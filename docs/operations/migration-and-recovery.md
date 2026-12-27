# Upgrade, backup and recovery

For an operator. Tests: `tests/s29/upgrade.test.ts`, `tests/s29/recovery.test.ts`, with a store written by Sprint 28 (`tests/fixtures/s28-store`).

## Back up

| Storage | Do |
| --- | --- |
| Files | Stop the server. Copy the whole store directory |
| PostgreSQL | `pg_dump --no-owner "$DATABASE_URL" > reeprov.sql` |

A project export is not a backup: it has no import and leaves out large payloads.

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
| Newer schema than the release knows | None | Not applicable | Refused: 503 `schema_too_new` | Nothing is changed | Run the newer release |

The database user needs the right to create tables. The migration only adds tables and rows.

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
