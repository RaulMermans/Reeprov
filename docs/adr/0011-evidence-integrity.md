# 0011: Transactions for evidence, and signatures for runner results

**Status:** accepted, Sprint 29

## Decision

1. Every change to stored evidence goes through `withStoreTransaction`. On PostgreSQL it is one database transaction. On files it is one journal file, written before the change is applied.
2. Runners sign results with Ed25519 keys that they create themselves. The server stores public keys only.
3. Credentials and signing keys are different things.

## Why

| Question | Answer |
| --- | --- |
| Why not replace files with SQLite? | It would be a new dependency and a migration for every local user. The journal needs neither, and gives the guarantee that was missing |
| Why not merge `RunRecord` and `RunArtifact`? | Every list, page and published SDK reads the first. The risk was two separate writes, and those are gone |
| Why a redo log? | The commit is one atomic rename. A process that dies afterwards leaves work that anyone can finish; before it, nothing happened |
| Why Ed25519? | In Node's standard library, short keys, no parameters to get wrong |
| Why not HMAC with a shared secret? | The server could then sign for the runner. Attribution would mean nothing |
| Why a challenge as well as a digest? | The digest binds the content. The challenge makes the signature fresh, and one-time |
| Why may the owner upload unsigned? | Existing scripts keep working, and the result says "unsigned" |
| Why keep unread child tables? | Dropping them cannot be undone and gains little |

## Consequences

- File storage stays limited to one machine.
- A new store must use `withStoreTransaction` or `recordCollection`, or its writes are outside the guarantee.
- A lost signing key is replaced, not recovered.
