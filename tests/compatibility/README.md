# Schema 12 compatibility baseline

The [inventory](INVENTORY.md) covers the tracked tree at [1cb9774](https://github.com/jerineacebes/ferrulatch/commit/1cb977465521e8d95da559042721107d2b45dbd8). The rebrand plan and this directory are historical references added after that snapshot. The [allowlist](allowlist.json) starts with the exact literals that need special handling. It is a regression guard for specific contracts. It does not authorize other matches in the same file.

## Reproduce the baseline

Use a disposable checkout and Docker daemon. Start from this branch and run the following from its root. Fetch the pinned commit first if using a shallow clone. Only use local development images and a synthetic mail sink.

```sh
npm ci --ignore-scripts
npm test
npm run packaging
node tests/deployment.mjs
git worktree add --detach ../schema12-source 1cb977465521e8d95da559042721107d2b45dbd8
docker build -t ferrulatch:baseline-1cb9774 ../schema12-source
(cd ../schema12-source && npm run packaging)
export TEST_BASELINE_IMAGE=ferrulatch:baseline-1cb9774
export TEST_BASELINE_CLI="$PWD/../schema12-source/dist/ferrulatch-0.1.0-alpha.1.tgz"
export TEST_IMAGE=ferrulatch:candidate
docker build -t "$TEST_IMAGE" .
node tests/mail/run.mjs
node tests/cli.mjs
```

Keep both baseline variables set for the cross-version rehearsal. Verify builds the pinned commit from a Git archive and passes both variables to the test. The old CLI and image create the installation. The candidate imports its templates, upgrades twice and restores the previous image and files on the same database. The original binary must accept the new factor while revoked sessions and spent codes stay invalid. Without the baseline variables the test uses a relabeled candidate as its starting image, which checks same-version rollback only.

`npm test` also simulates interruption after each journaled write in both directions. [The recovery cases](journal.mjs) check that retries converge and that unexpected manual edits stop recovery.

- [baseline.json](baseline.json) records byte-level SHA-256 hashes from Git. The CLI's normalized hash uses LF and removes trailing whitespace after stripping the optional subnet block. The two generated file hashes include final line endings. The sample subnet is fixed only for the offline init tests. The two older CLI examples are checked against the original normalized fingerprints. Headless and Studio have importer fingerprints only.
- [installation.mjs](installation.mjs) runs inside the packed CLI test. It compares SQLx SHA-384 checksums to migration bytes in addition to the offline SHA-256 checks. It records only image, project, volume, database identity, schema checksums and synthetic account UUIDs in ignored `evidence/installation.json`. The CLI removes the disposable stack and project after the run. Never upload that record, credentials, private keys, cookies, setup grants, message bodies or database exports.
- The fixture checks confirmed MFA and a provisioned owner, consumes two recovery codes, revokes a session and creates a pending enrollment. It stops Mailpit for a real retry, pauses the worker to queue a separate job and makes both due before upgrading. Both original job IDs must finish, purge ciphertext and deliver the saved template. Repeating the upgrade and rolling back must preserve the project and SQLx history. Revoked sessions and spent recovery codes stay unusable.
- The [original failure](https://github.com/jerineacebes/ferrulatch/actions/runs/52973137703) is reproducible by letting the 30-second Core cleanup run between the old before and after counts. Only the expired signup row disappears. Earlier in the test the same sweep could cascade-delete a job before worker cancellation. The test now pauses Core for that cancellation and waits for cleanup after restart. It verifies the surviving signup proofs and observes all committed insertions, updates and live deletions during the Studio probe. The SMTP peer also checks the fixed destination, placeholder and absence of a bearer link.

## Generated and external identifiers

| Decision | Surface | Action |
|---|---|---|
| Rename | Cargo package, binary, CLI bin, npm workspace and SDKs | Switch `ferrulatch`, `ferrulatch-workspace`, `@ferrulatch/client`, `@ferrulatch/server` and the generated workspace links together. Retain old release assets. |
| Rename | Generated archives, binaries and marks | Replace the prefixes `ferrulatch-`, `ferrulatch-client-`, `ferrulatch-server-` and `ferrulatch-deployment-` before the version and `.tgz`. Update the executable, image docs, Studio SVG and demo F mark. Keep generic evidence and checksum filenames. |
| Rename | CI, registry and development | Coordinate GitHub repository, source, security and signer URLs, `ghcr.io/jerineacebes/ferrulatch`, `ferrulatch:dev`, `ferrulatch:local`, `ferrulatch-qualification`, `ferrulatch-trivy-data`, proxy upstreams, `io.ferrulatch.local-gateway` and `io.ferrulatch.fixture`. Review release-review environment and publisher trust before enabling publication. |
| Rename | Disposable resources | Review `ferrulatch-cli-test`, `ferrulatch-test-`, `ferrulatch-bundle-`, `ferrulatch-`, `fl-cli-`, `fl-scan-`, `flmail`, `flprod` and `flqual`. Keep unrelated dependency names. |
| Transition only | Configuration | Translate `FERRULATCH_` with suffixes `ENV`, `KEY`, `ADMIN_KEY`, `MAIL_KEY`, all three `_FILE` variants, `VERIFY_PATH`, `RESET_PATH`, `VERIFY_ALTERNATES`, `RESET_ALTERNATES`, `IMAGE`, `APP_DIR` and `SECRET_DIR`. Reject ambiguous settings. |
| Transition only | Browser, SDK, installer | Preserve the old deployment's chosen cookie family, cross-tab channel, CLI/schema label pair and image digest for rollback. Retain old package imports in migration examples. |
| Preserve | Installed state | Keep `.ferrulatch/` with its operation lock, settings, manifests, TLS, samples and rollback files. Keep the original `ferrulatch-<16 hex>` or root Compose project, its `_default` network and `_database` volume. Root Compose can derive the name from the checkout directory. Record it before moving. |
| Preserve | Database | Keep the installed database and login, schema names, SQLx checksums, grants, audit actor names and existing `ferrulatch_{admin,maintenance,migrator,operator,rotator,runtime,worker}` roles. Change only fresh defaults. |
| Preserve | Stored credentials and queued mail | Keep UUID-only version-one binding, key versions, writer state, lock pair, setup and factor bindings, owner bindings, mail envelope, retry Message-ID domain, application URLs and operator templates. See the literal list for locations. |

## Cutover gates checked on 2026-12-31

The current repository has administrator access and the existing public GHCR package links to it. The AuthRook repository and container package lookups returned 404. GitHub returned no exact handle or public repository name matches. The authenticated npm account could not find the proposed organization or packages. The crates.io lookup and [com](https://rdap.verisign.com/com/v1/domain/authrook.com) and [dev](https://pubapi.registry.google/rdap/domain/authrook.dev) registry lookups returned 404. These results establish no control over the new destinations.

Preliminary AuthRook searches on TrademarkElite reported zero similar marks in the [US](https://www.trademarkelite.com/trademark/trademark-search.aspx?sw=AUTHROOK), [EU](https://www.trademarkelite.com/europe/trademark/trademark-search.aspx?sw=AUTHROOK), [UK](https://www.trademarkelite.com/uk/trademark/trademark-search.aspx?sw=AUTHROOK) and [Canada](https://www.trademarkelite.com/canada/trademark/trademark-search.aspx?sw=AUTHROOK). Formal clearance, including review in the Philippines and other intended markets, remains open. Require verified domain control, publisher permissions, registry access, CI infrastructure and legal review before public cutover. No reservation, purchase or publication is part of this baseline.
