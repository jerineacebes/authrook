# AuthRook releases

## Automatic alpha releases

Merge a reviewed pull request into `main`. [Prepare release](.github/workflows/prepare.yml) checks the GitHub association of the exact main SHA with a merged PR. Direct pushes only run verification. Fork PRs run with ordinary PR permissions before merge. Preparation runs on the trusted base branch.

| PR title | Result |
| --- | --- |
| `docs:`, `test:`, `ci:`, `style:`, `chore:` | Verify only |
| `fix:`, `perf:`, `build:`, `refactor:` or an unclassified title | Patch series |
| `feat:` | Minor series |
| Breaking title such as `feat(api)!:` | Major series |

While an alpha series is open, qualifying merges increment its numeric suffix. For example, `0.2.0-alpha.1` becomes `0.2.0-alpha.2`. After a stable release the next qualifying PR opens a new series according to the table. Use PR titles deliberately. Scope is optional.

The preparer stamps Cargo, npm workspaces, lockfiles, examples and changelog on a new commit whose parent is the main SHA. Only a new version tag is pushed. This keeps bot commits out of main. Use release tags for shipped versions. Main's manifests are development inputs. Preparation explicitly dispatches [Publish](.github/workflows/release.yml) against the new tag. The tag reserves a version before verification. Only a completed release indicates publication.

Publish reruns Verify on the tagged source, including Studio, Rust, PostgreSQL, CLI, SMTP, production rehearsal, security scanning and short synthetic qualification. It exports the exact tested packages and image. Distribution verifies checksums, image layers and attestations before promotion. The automatic path publishes:

- A GitHub prerelease with deployment and package archives, checksums, image digest, SBOM and short qualification evidence.
- `ghcr.io/jerineacebes/authrook:<version>` and `:next`.
- `authrook`, `@authrook/client` and `@authrook/server` through npm trusted publishing with provenance and the `next` tag.

Use `npx authrook@next init` to evaluate a prerelease. Use only disposable data and synthetic accounts. Publishing does not deploy or migrate customer systems.

## Stable promotion

1. Confirm the latest alpha from the current main revision has completed publication. Review compatibility, migrations, rollback and the [qualification requirements](deploy/production/QUALIFICATION.md).
2. From Actions, run **Prepare release** on `main`, selecting the confirmation checkbox. The equivalent command is `gh workflow run prepare.yml --ref main -f confirm=true`. This reserves the stable version by removing the alpha suffix.
3. Check the new tag's Publish run. The stable source is rebuilt and verified. The isolated qualification runner tests the exact exported image under the full workload, including the 24-hour soak. Allow over 25 hours. Monthly extended checks remain separate.
4. Review the reports, image, tag, deployment notes and independent security decision. Approve the pending `release-review` deployment only when ready. A rejection or failed gate blocks distribution. Approved stable releases include `extended.json`, publish a regular GitHub release and update npm and GHCR `latest`.

## Repository settings

- Protect main, workflow changes and version tags. Allow the automation to create new tags. Prevent updates and deletions. Keep GitHub Actions enabled and GHCR public for anonymous pulls.
- Restrict `release-review` to version tags with required reviewers, administrator bypass disabled and self-review prohibited. The regular dispatch comes from the GitHub Actions bot. Add independent maintainers before production sign-off.
- Configure `QUALIFY_RPS` as an approved integer from 1 to 500 and supply an isolated, disposable self-hosted Linux x64 runner labeled `authrook-qualification` with Docker Compose, Node, npm, Git and tar. Limit `synthetic-qualification` to main and release tags. Never expose this runner to PR jobs. Use a restricted runner group. Destroy its storage after each job.
- Configure each npm package under Settings → Trusted publishing. Select GitHub Actions, owner `jerineacebes`, repository `authrook`, workflow `release.yml`, direct publish enabled and no npm environment restriction. The npm job depends on successful distribution. It runs on a hosted runner with OIDC and no stored npm token. The new workflow always attempts publication. The old `NPM_PUBLISH_ENABLED` switch is unused.

Inspect trust from an authenticated terminal with npm 11.21 or newer. Complete npm's interactive two-factor challenge locally. For missing relationships only, run the second command with the matching package name. Repeat for `@authrook/client` and `@authrook/server`.

~~~sh
npm trust list authrook
npm trust github authrook --repo jerineacebes/authrook --file release.yml --allow-publish
~~~

## Failures and retries

Open the failing job first. If preparation pushed a tag but failed to dispatch, run Publish on that exact tag. Rerun failed jobs on the original Publish run while the seven-day distribution artifact is available. Never move or reuse tags. If a newer tag superseded the candidate, review the newer release. Correct source defects in a new PR.

GitHub, GHCR and npm publish independently. A failed npm job can leave the other two public. Verify all three package versions and channels. Retries skip an existing npm version only when its integrity and channel match. Stop on an archive mismatch. Preserve the original reports and investigate before publishing again.

## Verify a release

In a clean directory set `TAG` to the release tag and `COMMIT` to the full reviewed **tag commit** SHA. Use authenticated GitHub CLI, Docker, Node and GNU checksum tools.

~~~bash
set -euo pipefail
repo=jerineacebes/authrook
gh release download "$TAG" --repo "$repo"
verify=(--repo "$repo" --source-digest "$COMMIT" --signer-workflow "$repo/.github/workflows/release.yml")
gh attestation verify SHA256SUMS "${verify[@]}"
sha256sum -c SHA256SUMS
gh attestation verify "oci://$(cat IMAGE)" "${verify[@]}"
docker pull "$(cat IMAGE)"
tar -xzf "authrook-deployment-${TAG#v}.tgz"
node scripts/check-image.mjs "$(cat IMAGE)" qualification.json
if [[ "$TAG" != *-alpha.* ]]; then
  node scripts/check-image.mjs "$(cat IMAGE)" extended.json
fi
~~~

Inspect reports for the approved commit, layers, schema and passing profiles before installation. Local development packages have no release attestations.
