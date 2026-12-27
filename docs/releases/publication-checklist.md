# Publication checklist: 0.2.0-beta.1

**Nothing here has been done.** Each step needs the owner's approval. Publishing to npm and PyPI cannot be undone: a version number is used up for good, also after a removal.

## What would be published

| Registry | Package | Version | File in `dist/release` | There now |
| --- | --- | --- | --- | --- |
| npm | `@reeprov/client` | 0.2.0-beta.1 | `reeprov-client-0.2.0-beta.1.tgz` | 0.1.0-beta.1 |
| npm | `reeprov` (server, Studio, command) | 0.2.0-beta.1 | `reeprov-0.2.0-beta.1.tgz` | Nothing. The name was free on 27 December 2026 |
| PyPI | `reeprov-client` | 0.2.0b1 | `reeprov_client-0.2.0b1-py3-none-any.whl` and `.tar.gz` | 0.1.0b1 |
| GitHub | Release `v0.2.0-beta.1` | | All files, `manifest.json`, `SHA256SUMS` | `v0.1.0-beta.1` |
| GitHub Container Registry | `ghcr.io/raulmermans/reeprov` | 0.2.0-beta.1 | Built from `Dockerfile` | Nothing |

## Before

- [ ] The owner has read the open points of the [Sprint 35 report](../sprints/S35-v1-qualification.md)
- [ ] `CHANGELOG.md`: "Unreleased" has the version and date. Merge that to `main` **(this also deploys the public demo)**
- [ ] The CI run of that push to `main` passed completely. Write down its number: the last part of its address
- [ ] The owner has decided whether `reeprov` and the image are published now, or only the SDKs. The guide, the sample repository and the outside testers need the server

| Permission | For | Who |
| --- | --- | --- |
| npm trusted publisher for `@reeprov/client`, workflow `release.yml`, environment `production` | The SDK | Check it on npmjs.com |
| An npm account that may create `reeprov` | The first version. npm sets up a trusted publisher only for a package that exists | Owner, by hand |
| PyPI trusted publisher for `reeprov-client`, same workflow and environment | The Python SDK | Check it on pypi.org |
| Reviewer of the environment `production` | Approving the run | Owner |
| `packages: write` | The image | No workflow does this yet |

## Publish

The workflow builds nothing. It takes the files of the CI run, so **what was tested is what is published**. It refuses a run that did not pass, is not of `main`, or whose files differ from their checksums.

1. **Actions → Release Publish → Run workflow** on `main`, with the version, the number of the CI run, and `dry_run` on.
2. If the server is to be published for the first time, from the files of that CI run (artifact `release-candidate`):

   ```bash
   sha256sum --check SHA256SUMS
   npm publish ./reeprov-0.2.0-beta.1.tgz --access public --tag latest
   ```

   Later versions: `publish_server` on, after npm knows the workflow as trusted publisher.
3. The same workflow with `dry_run` off. It publishes both SDKs and creates the GitHub release.
4. Its last job, `verify-published`, downloads the packages from npm and PyPI, compares every byte with the tested files, and runs the whole lifecycle with them. **D21 is closed by this job, not by the publication.** It takes the server from npm only with `publish_server`. Otherwise run `SERVER=true node scripts/verify-published.mjs` next to the files.
5. If the image is to be published:

   ```bash
   docker build -t ghcr.io/raulmermans/reeprov:0.2.0-beta.1 .
   docker push ghcr.io/raulmermans/reeprov:0.2.0-beta.1
   ```

## After

- [ ] In an empty directory: `npm install @reeprov/client reeprov` and `pip install --pre reeprov-client`
- [ ] `verify-published` passed
- [ ] Replace section 1 of the [developer guide](../developer-guide.md), the notes in both SDK READMEs and `lib/studio/connectMethods.ts`, and the version in `examples/release-gate/package.json`
- [ ] Close D21 and D23 in the [debt list](../TECHNICAL_DEBT.md)

## Compatibility

- The 0.1.0 SDKs go on working with this server. The 0.2.0 SDKs keep every method of 0.1.0.
- `failOpen` is still the default. With `failOpen: false`, the new SDKs also raise an error if a record was refused, not only if the server was unreachable.
- The packages need Node.js 20 and Python 3.10. [Tested versions](../operations/support-and-limits.md#platforms)
- `npm install @reeprov/client` follows the tag `latest`, which a beta would take, as 0.1.0-beta.1 did.

## If something is wrong

| Where | Do |
| --- | --- |
| npm | `npm dist-tag add @reeprov/client@0.1.0-beta.1 latest`, then `npm deprecate @reeprov/client@0.2.0-beta.1 "<reason>"` |
| PyPI | Yank 0.2.0b1 on pypi.org. Pinned installs go on working |
| GitHub | Mark the release and say why. Leave the tag |
| Image | Remove the tag. Running containers go on |
| All | Fix it in 0.2.0-beta.2. A version is never replaced |

If only one registry got its package, do not repeat the whole run. Publish the missing file from the same run, after checking its hash.

## The sample as a repository of its own

`reeprov-release-gate-sample.tgz` is ready: own `package.json`, licence, README and workflows, no path into this repository. Its `check.yml` starts the published server in the job and expects the regression to be refused, so **publish `reeprov` first**. Creating `reeprov-release-gate-sample` as a public repository needs approval (D35). Until 0.2.0-beta.1 is published, it installs the SDK 0.1.0-beta.1, which is enough for it and is tested in CI.

## Version 1.0.0

Not before every condition of the [final gate](../sprints/S35-v1-qualification.md#final-gate) holds. Then the same steps with 1.0.0. Only the version changes against the last qualified candidate; any other change is a new candidate and starts again.
