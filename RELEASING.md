# AuthRook release process

The evaluation releases v0.2.0-alpha.1 and v0.2.0-alpha.2 require fresh installations. Each has a separate exception for short synthetic checks without the extended soak test or independent release review. Their tagged workflows differ from main. Neither exception grants production approval or applies to future releases. For alpha.2 the CLI uses both npm tags `next` and `latest` so first-time users can run `npx authrook init`.

## Standard release requirements

Document installation and upgrade requirements in the release notes. Before tagging, verify control of the GitHub repository, GHCR package and npm destinations, provision the `authrook-qualification` runner and review publishing permissions. A branch build does not publish anything.

The release workflow runs on a pushed v-prefixed version tag. Push a tag only after reviewing the commit and verifying main. The Rust manifest, lockfile and three JavaScript packages share one version. Use x.y.z for stable versions and x.y.z-alpha.n for prereleases.

1. Update Cargo.toml, Cargo.lock, package manifests, package-lock.json and example URLs. Update the CLI and deployment templates if Compose changed. Keep the Docker image compatibility labels, migration level and CLI checks aligned. An incompatible rollback boundary requires a new compatibility level.
2. Run npm ci, npm test and npm run packaging. Inspect dist, build the matching authrook:local image, run `node tests/cli.mjs` and run the service integration test with TEST_SDK=1. Keep local deployment secrets outside the packages.
3. Configure the protections below, complete the [qualification review](deploy/production/QUALIFICATION.md) and push the reviewed main commit and matching new v-prefixed tag. Never reuse the published alpha version. Verification exports the tested Linux amd64 image and four archives. The extended job loads that export for the full workload. After approval the publisher pushes a candidate, checks the pulled digest and verifies provenance before promoting the image and publishing the archives. Stable releases update latest after download verification.
4. The repository owner must set the GHCR package to public once for anonymous pulls. Treat the visibility change as permanent. Check a fresh pull before announcing.
5. The npm job only runs after the one-time bootstrap below. Prereleases go to next, stable versions to latest. To retry a failed job use Actions on the original tag. Do not move published tags.

## Required repository settings

Protect main, v-prefixed tags and workflow changes. Require review for changes to CI, pin updates, release scripts and Dockerfiles. Restrict the `synthetic-qualification` environment and runner group to trusted protected refs and this workflow. Provision a fresh isolated Linux x64 runner labeled `authrook-qualification` with Docker Compose, npm, Git and tar. Never run pull requests on it. Destroy its storage after each job. Set repository variable `QUALIFY_RPS` to the approved peak. Monthly and manual main runs require this variable. Release tags require the extended job and fail without a peak.

Configure `release-review` to require independent reviewers, prohibit self-approval and restrict it to protected release tags. These settings require repository administration. A workflow environment name alone cannot enforce review. Require the signed-off private decision record and the short and extended results before approving. Archive the reports promptly. The distribution expires after seven days. Inspect weekly dependency updates, including scanner and image pins in scripts, and repeat the rehearsal after any change.

## Verify a release

In a clean directory with authenticated GitHub CLI, Docker, Node and GNU checksum tools, set `TAG` and `COMMIT` from the independently reviewed release record. Use the full commit hash. For the published alpha, the tag points to `da2946c2cee28d168c2a58994bdb3ae0ca178d86`. Set `TAG=v0.2.0-alpha.1` and confirm that commit independently before setting `COMMIT`. Verify both attestations and all files before extraction.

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
if [[ "$TAG" != v0.2.0-alpha.1 && "$TAG" != v0.2.0-alpha.2 ]]; then
  node scripts/check-image.mjs "$(cat IMAGE)" extended.json
fi
~~~

Inspect each required report for the approved commit, image layers, schema and passing profiles. The release includes the registry reference in `IMAGE`, the CycloneDX dependency inventory and the short report alongside the archives. Standard releases also require the full report (`extended.json`). Stop on any mismatch. Local test archives have no release attestations.

## npm bootstrap

Use an npm account with publishing rights to authrook and the @authrook organization. Authenticate locally with npm login and use 2FA. Review package contents and SHA256SUMS against the intended release. From the directory containing those downloaded tarballs run these for the first alpha only.

~~~sh
npm publish ./authrook-0.2.0-alpha.1.tgz --access public --tag next
npm publish ./authrook-client-0.2.0-alpha.1.tgz --access public --tag next
npm publish ./authrook-server-0.2.0-alpha.1.tgz --access public --tag next
~~~

In each package's npm settings add a [trusted publisher](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, owner jerineacebes, repository authrook, workflow release.yml, no environment. Permit direct npm publish. Set the GitHub Actions repository variable NPM_PUBLISH_ENABLED to true once all three relationships exist. The publish job uses short-lived OIDC credentials and provenance. No npm token is stored in this project.

Never approve publication of an unexpected package, version or repository. Protect release tags and workflow changes.
