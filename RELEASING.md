# AuthRook releases

## Automatic releases from main

Merge a reviewed PR into `main`. [Prepare release](.github/workflows/prepare.yml) looks up the merged PR for that exact SHA. Direct pushes and maintenance merges stop after release eligibility is checked. Verify runs on PR updates, weekly and before publishing each release. The first qualifying merge publishes **0.2.0**. Historical prerelease tags stay intact and do not enter the regular version sequence.

| PR title | Release | Example |
| --- | --- | --- |
| `docs:`, `test:`, `ci:`, `style:`, `chore:` | PR checks only | No version change |
| `fix:`, `perf:`, `build:`, `refactor:` or unclassified | Patch | 0.2.0 → 0.2.1 |
| `feat:` | Minor | 0.2.1 → 0.3.0 |
| Breaking title such as `feat(api)!:` before 1.0 | Minor | 0.3.0 → 0.4.0 |
| Breaking title after 1.0 | Major, subject to review | 1.4.1 → 2.0.0 |

A release commit based on the merged SHA synchronizes Cargo, npm workspaces, lockfiles, installation examples and changelog. The bot pushes only a new tag and explicitly dispatches [Publish](.github/workflows/release.yml) for it. Main retains development manifests. The tag reserves a version before verification. Check the Publish run to confirm completion.

Every release runs full Verify on the tagged source, including Studio, Rust, PostgreSQL, CLI, SMTP, deployment rehearsal, security scanning and short synthetic qualification. After checksum, image and attestation checks, routine releases publish automatically without a release reviewer.

- GitHub marks the regular release as latest and attaches the tested archives, checksums, image digest, SBOM and qualification evidence.
- GHCR receives `ghcr.io/jerineacebes/authrook:<version>` and `:latest`.
- npm receives `authrook`, `@authrook/client` and `@authrook/server` with provenance on `latest`.

Use `npx authrook init` for evaluation. Pin a specific version and image digest for reproducible deployments. The default channel does not imply production readiness. Publication never upgrades a customer database.

## Major release approval

1. After publishing a 0.x release, request **1.0.0** from Actions → Prepare release on main with the confirmation box checked. The equivalent command is `gh workflow run prepare.yml --ref main -f confirm=true`. Subsequent breaking PRs request the next major automatically.
2. Check the [qualification requirements](deploy/production/QUALIFICATION.md). Preparation checks the peak workload and required reviewers before reserving a major tag. The tagged build runs the full qualification workload, including the 24-hour soak. Monthly extended checks remain separate.
3. Review the evidence, migration and rollback plans, and independent security decision before approving the pending `release-review` deployment. Failed or rejected gates block distribution. Resolve pending major tags before subsequent releases. Only major releases include `extended.json`.

## Repository settings

- Protect main, workflow changes and version tags. Allow the automation to create new tags. Prevent updates and deletions. Keep GitHub Actions enabled and GHCR public for anonymous pulls.
- Limit `routine-release` to version tags without required reviewers.
- Restrict `release-review` to version tags with required reviewers, administrator bypass disabled and self-review prohibited. The release dispatch comes from the GitHub Actions bot. Add independent maintainers before production sign-off.
- For major releases and scheduled qualification, configure `QUALIFY_RPS` as an approved integer from 1 to 500 and supply an isolated, disposable self-hosted Linux x64 runner labeled `authrook-qualification` with Docker Compose, Node, npm, Git and tar. Limit `synthetic-qualification` to main and release tags. Never expose this runner to PR jobs. Use a restricted runner group. Destroy its storage after each job.
- Configure each npm package under Settings → Trusted publishing. Select GitHub Actions, owner `jerineacebes`, repository `authrook`, workflow `release.yml`, direct publish enabled and no npm environment restriction. The npm job depends on successful distribution. It runs on a hosted runner with OIDC and no stored npm token. The new workflow always attempts publication.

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
if [[ "$TAG" =~ ^v[1-9][0-9]*\.0\.0$ ]]; then
  node scripts/check-image.mjs "$(cat IMAGE)" extended.json
fi
~~~

Inspect reports for the approved commit, layers, schema and passing profiles before installation. Local development packages have no release attestations.
