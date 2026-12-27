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

- [ ] The `distribution` job passed on the exact commit
- [ ] `CHANGELOG.md`: "Unreleased" has the version and date
- [ ] `node scripts/validate-release-version.mjs --version 0.2.0-beta.1`
- [ ] The owner has decided whether `reeprov` and the image are published now, or only the SDKs. D21 needs only the SDKs

| Permission | For | Who |
| --- | --- | --- |
| npm trusted publisher for `@reeprov/client`, workflow `release.yml`, environment `production` | The SDK | Check it on npmjs.com |
| An npm account that may create `reeprov` | The first version. npm sets up a trusted publisher only for a package that exists | Owner, by hand |
| PyPI trusted publisher for `reeprov-client`, same workflow and environment | The Python SDK | Check it on pypi.org |
| Reviewer of the environment `production` | Approving the run | Owner |
| `packages: write` | The image | No workflow does this yet |

## Publish

1. **Actions → Release Publish → Run workflow** on `main`, version `0.2.0-beta.1`, `dry_run` on. It builds, qualifies and lists the files.
2. The same with `dry_run` off. It publishes both SDKs and creates the GitHub release from the files that were tested.
3. If the server is to be published, from the files of that run:

   ```bash
   sha256sum --check SHA256SUMS
   npm publish ./reeprov-0.2.0-beta.1.tgz --access public --tag latest
   ```

4. If the image is to be published:

   ```bash
   docker build -t ghcr.io/raulmermans/reeprov:0.2.0-beta.1 .
   docker push ghcr.io/raulmermans/reeprov:0.2.0-beta.1
   ```

## After

- [ ] In an empty directory: `npm install @reeprov/client reeprov` and `pip install --pre reeprov-client`
- [ ] The published files have the hashes in `SHA256SUMS`
- [ ] Replace section 1 of the [developer guide](../developer-guide.md), the notes in both SDK READMEs and `lib/studio/connectMethods.ts`, and the version in `examples/release-gate/package.json`
- [ ] Close D21 and D23 in the [debt list](../TECHNICAL_DEBT.md)

## Compatibility

- The 0.1.0 SDKs go on working with this server. The 0.2.0 SDKs keep every method of 0.1.0.
- `failOpen` is still the default. With `failOpen: false`, the new SDKs also raise an error if a record was refused, not only if the server was unreachable.
- The SDKs need Node.js 20 and Python 3.10. Only Node.js 22 is tested.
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

`reeprov-release-gate-sample.tgz` is ready: own `package.json`, workflow and README, no path into this repository. Creating `reeprov-release-gate-sample` as a public repository needs approval (D35). Until 0.2.0-beta.1 is published, it installs the SDK 0.1.0-beta.1, which is enough for it and is tested in CI.
