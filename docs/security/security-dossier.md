# Security dossier

For a reviewer who does not know Reeprov, and for anyone who decides whether to run it. As of Sprint 35, version 0.2.0-beta.1.

> **Status: not independently reviewed.** Everything here was written, tested and attacked by the people and coding agents who built it, together with automatic scans. That is a self-review. V1.0 needs a [review by somebody else](#independent-review).

## What there is to protect

| Asset | Why it matters |
| --- | --- |
| Recorded prompts, answers, tool arguments and state | They can hold personal data and business secrets |
| Release decisions | Someone who can change them can release a broken agent |
| The owner's key, project keys | They open the above |
| Signing keys of runners | They attribute results. **The server never has one** |
| The machine of a developer who replays | Agent code runs there |

## Who might attack, and what holds them

| Attacker | Can | Is held by |
| --- | --- | --- |
| Someone on the network without a key | Reach the health check, the session routes and the built-in example | One authorization function for every route, bodies read only up to a limit |
| An agent, or its stolen ingest key | Write to one project, also made-up runs (D31) | Scope checked on every write, limits on size, depth and count, redaction, escaped output, a content security policy |
| An application's stolen read key | Read one project. Recorded content only if it was issued with `--content` | Scope, expiry, revocation with the next request |
| A pull request that changes the pipeline | Use the gate key: evaluate and ask for decisions | The key cannot change suites, datasets, baselines or policies. The CI system must keep secrets from forks |
| A dishonest runner | Sign an invention that fits the recording | Not prevented. A signature says who, not that it is true: [trust model](evidence-trust-model.md) |
| A web page in the owner's browser | Send requests | Changes from another origin are refused; `SameSite` cookies; loopback checked on the socket, not on a header |
| The sender of a project archive | Offer damaged or invented records | Checked completely before anything is written, one transaction, nothing overwritten. Checksums show damage, not who wrote it |
| Someone who can write to the database or the store | Everything | Not prevented. Hashes find accidents |

## Area by area

| Area | How it works | Tests |
| --- | --- | --- |
| Authentication and authorization | [`authorizeRequest`](../../lib/auth/accessControl.ts) and one [inventory of routes](../../lib/auth/routeInventory.ts). Keys are compared in constant time | `tests/s29/scopedAccess.test.ts` tries every key at every route |
| Project isolation | A project key gets 404 for anything in another project | The same, on both stores |
| Life of a credential | Random, stored as a hash, shown once, expiry, revocation that also stops requests that are running | `tests/s29`, `tests/s32/gateCredential.test.ts` |
| Signatures and attribution | Ed25519 over the project, run, recording, result and a challenge that works once | `tests/s29/attribution.test.ts` |
| Replay boundary | The server never runs agent code. The developer's runner intercepts Node's network and process APIs. **That is not a sandbox** | `scripts/qualify-replay.mjs`, [execution boundaries](S13-execution-boundaries.md) |
| Untrusted input | Schemas, limits on bytes and depth, patterns that take linear time | `tests/s35/adversarial.test.ts`, `tests/s34/malformedRequests.test.ts` |
| Archives and ZIP files | Checked in memory; path traversal, size, nesting, reserved names | `tests/s34/portability.test.ts`, `lib/scanner/__tests__` |
| Concurrent writes | One transaction for each change of evidence, locks across servers | `scripts/qualify-crash.mjs`, `scripts/qualify-two-servers.mjs` |
| Migrations | Forward only, one transaction for each version, one server at a time, newer schemas refused | `tests/s29/upgrade.test.ts`, `scripts/qualify-upgrade.mjs` |
| Secrets | Known forms are removed before storing, also when the content is allowed. A secret without a known form is not recognized | [Capture and redaction](capture-and-redaction.md) |
| Dependencies | Lockfiles; `npm audit` fails the `distribution` job from "high" on; no install scripts of our own. Published files are the ones that CI tested, with provenance | `.github/workflows/ci.yml`, `release.yml` |
| Scanned repositories | Read as data. Nothing is run or installed | `lib/scanner/__tests__` |

**Assumptions about a deployment:** HTTPS in front of a server that others reach; an owner's key of at least 32 random characters; a private database and store directory; encrypted disks and backups where the recordings need it.

## Findings of Sprint 35

An internal campaign against the running routes, the browser, both stores and the CI script. Severity is our own estimate. Every fix in the code has a test that failed before it.

| # | Finding | Severity | State |
| --- | --- | --- | --- |
| 1 | A recorded `javascript:` address could become a link in Studio, so an ingest key could reach the owner's session with one click | High | Fixed: only `http` and `https` become links, and a content security policy was added |
| 2 | JSON bodies had no size limit, also at the unlock route, which needs no key. A few requests could use up the memory | High | Fixed: 32 MB, less on some routes, counted while reading |
| 3 | Some patterns that look for secrets took quadratic time: 200 KB of chosen text kept a server busy for 6 seconds | Medium | Fixed: linear |
| 4 | Text with U+0000 or half a character pair made PostgreSQL refuse a record forever, so the evidence was lost | Medium | Fixed: kept, with a mark |
| 5 | Another program on another port of the same host could change things through the owner's browser | Medium | Fixed: 403 `cross_origin_request` |
| 6 | JSON nested 50,000 levels deep ended in a server error, and `__proto__` could change the prototype of a stored object | Medium | Fixed: 400 |
| 7 | `redis://:password@host` was stored unredacted | Medium | Fixed |
| 8 | An owner's key that can be guessed was accepted without a word | Low | The launcher warns |
| 9 | The gate script for CI did nothing and ended with exit code 0, which means "release", if the path that started it had a symbolic link in it, as temporary directories on macOS have. No attacker is needed | High | Fixed. Found by running the lifecycle on macOS. **Replace copies of `reeprov-gate.mjs` made before Sprint 35** |
| 10 | Known vulnerabilities in development and build dependencies, one critical (`vite`) | Low here: not part of the running server | Updated. `npm audit` finds none, also in the OpenTelemetry example, which had two high ones and was not checked before |

**Tried without success:** writing to another project with any ingest route, ids that look like paths, making the server request an address, unpacking outside the target, using a challenge twice or on another run, moving a signature to another project, slow patterns against the repository scanner.

## Known and accepted

| What | Why, and what to do |
| --- | --- |
| No limit on attempts to guess a key | 32 random characters cannot be guessed. Limit requests in the proxy if the server is public |
| The key that signs sessions is derived from the owner's key | Changing the owner's key ends every session. That is intended |
| The content security policy allows inline scripts | Next.js needs them for pages that are built ahead. Nothing can be loaded from or sent to another host |
| One owner, no user accounts, no log per person | D20 |
| Captured records are not signed | D31 |
| Replay is not isolated by the operating system | Replay only code that you would run anyway |

**No critical or high finding is open that we know of.** That sentence is worth as much as a self-review.

## Independent review

**Status: no reviewer, no result.** The reviewer must not have worked on Reeprov and must not be a coding agent.

- **Scope:** the areas above. If time is short: `lib/auth`, `lib/api`, `lib/core/attestation`, `lib/projects/portability`, `lib/core/capture/redaction.ts`, `scripts/start-reeprov.ts`, `integrations/ci`.
- **Set up:** the [developer guide](../developer-guide.md), sections 1, 2 and 5, with synthetic data on a machine of the reviewer. Do not test the public demo.
- **Questions that we would ask:** Can an ingest key reach anything but its project? Can a gate key get a `PASS` that the evidence does not support? Can a recording attack the person who looks at it? What does the archive import believe that it should not?
- **Report** through a [private advisory](../../SECURITY.md#reporting-a-vulnerability), with severity, steps and version.
- **Done when** there is a written result with a name or organization and a date, and no critical or high finding is open. Then a line with both goes here.
