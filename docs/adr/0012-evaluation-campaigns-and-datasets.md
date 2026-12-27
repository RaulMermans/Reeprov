# 0012: Evaluation campaigns, and versions that do not change

**Status:** accepted, Sprint 32

## Decision

1. "Experiment" now means one thing: a change that is tested inside an **investigation**, to verify a fix.
2. The runner that measures several variants over many cases is an **evaluation campaign**.
3. A released dataset version never changes, as a suite version already did not.
4. There is one function that decides a release, and every surface calls it.

| | Investigation experiment | Evaluation campaign |
| --- | --- | --- |
| Question | Does this change fix this failure? | Which variant does better on these cases? |
| Owned by | An investigation | A project |
| API | `/api/investigations/{id}` | `/api/evaluation-campaigns` |
| Command | None | `reeprov campaign` |
| Studio | Investigations | Evaluation campaigns |
| Ends in | A verification that the server derives | A recommendation. **It never releases anything** |

## Old names

`/api/experiments/*` and `reeprov experiment` still work and call the same code. The HTTP answers carry a `Deprecation` and a `Link` header. They can go after V1.0, not before.

Stored records keep their form, table and ids (`experiments/`, `ap_experiments`, `experiment_id`). Renaming them would be a migration of evidence that gains nothing.

## Why

| Question | Answer |
| --- | --- |
| Why rename the runner, not the investigation part? | A reader expects "experiment" to be a hypothesis and a test. The runner compares, without a hypothesis |
| Why not merge them? | They answer different questions and share the engines below already |
| Why are old datasets not released automatically? | They could change within a version. Calling them immutable would invent a history |
| Why does the server compute fingerprints? | A caller's hash proves nothing |
| Why bind old results instead of recalculating? | A result that changes later is not a record |
| Why is missing evidence not a failure? | It says nothing about the agent. It must not release it either, so it has its own exit code |

## Consequences

- Datasets and baselines from before Sprint 32 need one deliberate step before they can gate again.
- Ids of suites and datasets are unique on a server, not in a project.
