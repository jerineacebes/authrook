# Release process

The release workflow runs on a pushed v-prefixed version tag. Push a tag only after reviewing the commit and verifying main. The Rust manifest, lockfile and three JavaScript packages share one version. Use x.y.z for stable versions and x.y.z-alpha.n for prereleases.

1. Update Cargo.toml, Cargo.lock, package manifests, package-lock.json and example URLs. Update the CLI template if Compose changed.
2. Run npm ci, npm test and npm run packaging. Inspect dist and run the service integration test with TEST_SDK=1. Keep local deployment secrets outside the packages.
3. Push main and the matching v-prefixed tag. Verify runs Rust and JavaScript checks and tests the container on a disposable database. Publish pushes that image to GHCR, then attaches the three installable archives and SHA256SUMS to a GitHub Release. The current target is Linux amd64. Stable tags also update latest.
4. The repository owner must set the GHCR package to public once for anonymous pulls. Treat the visibility change as permanent. Check a fresh pull before announcing.
5. The npm job only runs after the one-time bootstrap below. Prereleases go to next, stable versions to latest. To retry a failed job use Actions on the original tag. Do not move published tags.

## npm bootstrap

Use an npm account with publishing rights to ferrulatch and the @ferrulatch organization. Authenticate locally with npm login and use 2FA. Review package contents and SHA256SUMS against the intended release. From the directory containing those downloaded tarballs run these for the first alpha only.

~~~sh
npm publish ./ferrulatch-0.1.0-alpha.1.tgz --access public --tag next
npm publish ./ferrulatch-client-0.1.0-alpha.1.tgz --access public --tag next
npm publish ./ferrulatch-server-0.1.0-alpha.1.tgz --access public --tag next
~~~

In each package's npm settings add a [trusted publisher](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, owner jerineacebes, repository ferrulatch, workflow release.yml, no environment. Permit direct npm publish. Set the GitHub Actions repository variable NPM_PUBLISH_ENABLED to true once all three relationships exist. The publish job uses short-lived OIDC credentials and provenance. No npm token is stored in this project.

Never approve publication of an unexpected package, version or repository. Protect release tags and workflow changes.
