# Evaluation datasets

A dataset is a list of cases with stable ids. A **released** version never changes, so two evaluations of `refund-cases@1` always measured the same thing.

## States

| State | Can change | Can decide a release |
| --- | --- | --- |
| `DRAFT` | Yes, within its version | No |
| `RELEASED` | Never. Other content needs a new version | Yes |
| `HISTORICAL`: stored before Sprint 32, when a version could still change | No | No, until the owner releases it |

Nothing turns a historical dataset into a released one by itself. Reeprov cannot know whether it changed earlier, so it does not claim that it did not.

## Identity

- `dataset_id` and `version` name it. Both are unique on a server, across projects. Choose ids that carry your project's name on a shared server.
- `content_hash` is computed by the server from the cases, sorted by `case_id`. A hash that a caller sends is checked, not trusted.
- `case_id` is unique within a version and stays the same between versions. Results are paired by it.
- `project_id` is the owner. A project key sees only the datasets of its project. A dataset without one belongs to the operator.

## Use

```bash
curl -X POST "$REEPROV_URL/api/evals/datasets" -H "x-reeprov-key: $REEPROV_ACCESS_KEY" \
  -H "content-type: application/json" -d @dataset.json
```

| Request | Does | Who |
| --- | --- | --- |
| `POST /api/evals/datasets` | Stores a draft, or a released version with `"state": "RELEASED"` | Owner |
| `reeprov dataset release <id>@<version>` | Makes a draft or historical version permanent | Owner |
| `GET /api/evals/datasets?id=…&version=…` | One exact version | Owner, gate key |
| `reeprov dataset show <id>@<version>` | Same, on the command line | Owner |

| Answer | Meaning |
| --- | --- |
| 200, unchanged | The same content was sent again |
| 409 `dataset_version_conflict` | That version is released and has other content. Send a new version |
| 409 `evidence_corrupted` | The stored content does not match its fingerprint |

A failure that you curate from a run goes to a draft. The source run and why it was curated stay with the case.

## What refers to a dataset

An evaluation run stores the id, version and fingerprint of its suite and dataset, and the fingerprint of each run that it graded. A baseline does the same. The gate compares them, and stored results are never recalculated against another version.
