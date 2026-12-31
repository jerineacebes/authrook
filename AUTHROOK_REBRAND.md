# FerruLatch to AuthRook

**Implementation plan for PRs 19–24** · Baseline `core-studio` at `1cb9774` · Proposed first release `v0.2.0-alpha.1`

Adopt **AuthRook** everywhere a developer discovers, installs or uses the project. Keep Core headless, Studio optional and private, and the demo separate. Existing operators must be able to upgrade without losing data, resetting MFA, changing origins or silently creating a second database.

This document proposes a migration. It does not change the repository name, publish packages, reserve domains or authorize a production rollout.

## Scope and naming

The baseline has 139 tracked files. A case-insensitive search for `ferrulatch` finds 694 matching lines across 95 files. Some identify the product. Others identify persistent data. Review each group separately.

| Surface | AuthRook target | Compatibility decision |
|---|---|---|
| Product | AuthRook, AuthRook Core, AuthRook Studio, AuthRook CLI, AuthRook Demo | Use “formerly FerruLatch” in transition material only. |
| GitHub | `jerineacebes/authrook` | Rename the existing repository after rehearsal. Retain history, issues, tags and prior release assets. |
| Rust | Package, crate and binary `authrook` | Keep Cargo publishing disabled. Preserve service subcommands and arguments. |
| npm | `authrook`, `@authrook/client`, `@authrook/server` | Keep the public JavaScript exports and TypeScript interfaces. Rename the private root to `authrook-workspace`. |
| Developer commands | `npx authrook start --studio`, `npx authrook samples` | Keep `npm run dev`, `npm run samples`, `npm run studio:bootstrap` and `npm run stop`. |
| Docker | `ghcr.io/jerineacebes/authrook`, `authrook:local`, `authrook:dev` | Keep old digests available. Production pins a verified digest. |
| Config and files | `AUTHROOK_*`, `.authrook/`, `authrook-<id>` | New installations use new defaults. Existing installations retain their resource identifiers. |
| Deployment | `authrook-deployment-<version>.tgz` | Ship the matching runbooks, migrations, profiles and verifier. |
| HTTP | `/api/auth/*`, `/api/admin/*`, `/health/*`, `studio.localhost` | Preserve routes, status codes, JSON, audit event identifiers, ports and application-owned email paths. |

### Delivery order

Start with PR 19 on top of the verified baseline. Merge PR 20 before PR 21 changes defaults. PR 22 and the documentation work in PR 23 can proceed together once names and compatibility settings are stable. PR 24 begins only after both are integrated. Keep the repository URL and published artifacts unchanged during the code review stages.

Use one reviewable branch per PR, such as `rebrand-baseline`, `identity-compatibility`, `authrook-packages`, `authrook-studio`, `authrook-distribution` and `authrook-cutover`. Each PR should include its regression tests, migration notes and an explicit rollback point.

### Two upgrade paths

1. **Current source installations at schema 12.** Treat the rename as a packaging and configuration change. No data migration, re-encryption, forced sign-out, replacement keys or cancellation of queued mail. A compatible rollback to the recorded previous image must work.
2. **Published alpha and older installations.** The `v0.1.0-alpha.1` tag contains only migration 0001. Detect the actual migration history and manifest checksums rather than inferring compatibility from a version string. Follow the [headless cutover](deploy/production/README.md#headless-cutover), including application page checks and stopping old writers. Explain the existing migration 0005 invalidations before proceeding. Never promise a schema downgrade.

## PR 19 · Establish a passing baseline and protect the old formats

**Owner** — Core and release maintainers. Complete before changing identifiers. See the [baseline rehearsal](tests/compatibility/README.md), [identifier inventory](tests/compatibility/INVENTORY.md) and [protected literals](tests/compatibility/allowlist.json).

- [x] Resolve the existing [Verify failure](https://github.com/jerineacebes/ferrulatch/actions/runs/52973137703) in [tests/mail/run.mjs](tests/mail/run.mjs#L165). A Studio delivery test observed two links after recording three. Determine whether cleanup or another actor changed the count. Check the identities and purpose of affected links, retain the assertion that a test email issues no usable proof, and repeat the run on Linux.
- [x] Record SHA-256 checksums of migrations 0001–0012, the current CLI Compose template with and without a custom subnet, and existing compatibility fingerprints. Preserve the current template as a frozen fixture alongside [legacy](tests/legacy-cli.yaml) and [outbox](tests/outbox-cli.yaml) examples.
- [x] Build a disposable old installation from the baseline commit. Capture the image ID, project and volume IDs, schema checksums and synthetic account IDs. Exercise a confirmed user, an owner, a revoked session, a spent recovery code, pending MFA, queued mail, a retry and a custom template. Keep secrets and database contents out of Git and logs.
- [x] Inventory literals, generated filenames and external resources. Classify each as rename, preserve, or transition-only. Start an explicit allowlist keyed by path and literal with a reason, owner and removal condition.
- [ ] Recheck GitHub repository ownership, npm package and organization control, GHCR access, domains and trademark review in intended markets. Initial registry and trademark screening is recorded in the baseline. Ownership and formal clearance remain open. No public release until the maintainer controls the selected destinations.

**Exit** — Green baseline CI, reproducible fixtures and an approved compatibility matrix. Keep the old binary and deployment bundle available for the final rehearsal.

## PR 20 · Make the runtime and installer understand both generations

**Owner** — Core, SDK and CLI maintainers. Keep existing defaults in this preparatory change.

The [installer](packages/cli/README.md#compatibility-profiles) supports opt-in fresh AuthRook projects. The default stays FerruLatch until PR 21. See [manual deployments](deploy/production/README.md#authrook-compatibility) and the [cross-version rehearsal](tests/compatibility/README.md#reproduce-the-baseline).

### Encrypted state and mail

- [x] Preserve the exact legacy binding bytes and check values in [keys.rs](src/keys.rs), [factor.rs](src/factor.rs), [studio.rs](src/studio.rs) and [mail.rs](src/mail.rs). Cover user TOTP, enrollment and replacement grants, owner pending and active factors, key checks and encrypted outbox jobs. Keep the original version-one UUID binding, key IDs, writer state and advisory lock unchanged. Document the historical strings as data format constants.
- [x] Leave migration files byte-for-byte intact, including the branded comment in [0001](migrations/0001_auth.sql). Retain the `auth` and `studio` schemas. No new migration is needed for branding alone.
- [x] Keep the current deterministic `Message-ID` domain for the existing mail format so retries after an upgrade or rollback remain identifiable. Change visible Studio test copy. Preserve user-authored templates, sender settings and pending email links.
- [x] Retain old weak password entries in [the password list](src/common-passwords-v1.txt). Add policy-relevant AuthRook variants and test both.

### Configuration, cookies and storage

- [x] Implement one validated alias policy in Rust and one matching CLI translation layer. Cover `ENV`, `KEY`, `ADMIN_KEY`, `MAIL_KEY`, the three secret `_FILE` forms, `VERIFY_PATH`, `RESET_PATH`, both `_ALTERNATES`, `IMAGE`, `APP_DIR` and `SECRET_DIR`. Reject ambiguous assignments across prefixes, including direct-plus-file collisions. Never print values or silently fall back to development. Strip conflicting ambient overrides for both prefixes in [stack.js](packages/cli/stack.js).
- [x] Choose a single cookie naming profile per deployment. Existing projects keep `ferrulatch`, `__Host-ferrulatch` and `__Host-ferrulatch-admin`. Fresh projects use the corresponding `authrook` names. Generate an explicit setting for upgrades and document it for manually managed deployments. Configure Core, Studio and the server SDK together. The browser SDK continues using same-origin cookies.
- [x] Read only the configured cookie family. Reject duplicates and malformed credentials. Never fall back to a different family after a failed check. Preserve host-only scope, HTTPS protections, expiry, logout and revocation. Treat any later cookie-family switch as a separately announced sign-in cutover with explicit invalidation and cleanup.
- [x] Discover `.authrook` and `.ferrulatch` before initialization or locking. If both exist or the only directory is incomplete, stop with recovery instructions. Use the existing directory and its operation lock in place. Ignore both directories in Git and exclude both from Docker contexts, npm archives, scans and release artifacts.
- [x] Preserve the exact Compose project name, volume, network, PostgreSQL database and login for existing projects. Accept both validated project prefixes. Handle the root Compose example separately because renaming a checkout directory can change its default project name. Record the old project and volume before any stop. Require an explicit selection if ambiguous.
- [x] Extend [upgrade.js](packages/cli/upgrade.js) to recognize the frozen templates while refusing unknown customizations. Journal configuration, template, Studio overlay and image changes together. Preserve TLS files, keyrings, ports, sample state, user choices and previous rollback metadata. Verify recovery after interruption at each write. A failed launch must never initialize replacement credentials.

**Exit** — Test old-only, new-only, mixed, missing and ambiguous settings. Verify old synthetic ciphertext with the new reader and new writes with the compatible prior reader. Rehearse rollback on the same database and preserve revoked access.

## PR 21 · Switch Core, Docker, CLI and SDK identities together

**Owner** — Runtime and packaging maintainers. Land as one buildable change after PR 20.

- [ ] Rename the Cargo package, crate references, executable, Docker copy paths, documentation directory, OCI source URL and entrypoint. Regenerate both lockfiles with minimal dependency churn. Keep the non-root user, static target, health probes and pinned dependencies.
- [ ] Make `io.authrook.cli=1` and `io.authrook.schema=12` canonical. Update the CLI compatibility reader and [image verifier](scripts/check-image.mjs) together. Allow the old label pair only for inspected legacy candidates. Reject mismatched or contradictory labels. New release verification must require the new entrypoint and labels.
- [ ] Update root and CLI Compose files, `init.mjs`, `scripts/dev.mjs`, project validation, template rendering, logs, command help, error messages and generated examples. Preserve root and CLI development workflows. A first launch on an existing project should point to preflight and upgrade when needed.
- [ ] Use `authrook` as the fresh local database and user. Make SQL helpers and health checks use the selected project profile. For new production installations use `authrook_{migrator,runtime,worker,rotator,operator,admin,maintenance}`. For upgrades retain existing role names and ownership through reviewed, explicit SQL profiles. Update bootstrap, grants, standalone role scripts, private Studio SQL, proxy upstreams and documentation together. Never grant both role families by default.
- [ ] Update all package names, bin mappings, repository metadata, imports, SDK examples, declaration references, release assertions and archive naming. Preserve `createClient`, `createAuth`, `AuthError`, `AuthUnavailable` and `takeEmailToken`. Install the packed packages into an empty project and type-check a consumer.
- [ ] Change the coupled build and test references in the same PR, including CI smoke commands, image export/import, CLI test images, package fixtures, `scripts/pack.mjs`, `scripts/evidence.mjs` and workflow artifact paths. Do not leave a commit requiring unpublished npm packages to build from source.

**Exit** — Build a clean checkout, pack four archives, run Core alone and with Studio, exercise both role families and upgrade an old project twice with identical IDs and no second database.

## PR 22 · Rebrand Studio, demo and user-facing messages

**Owner** — Studio and SDK maintainers.

- [ ] Replace the F-shaped [Studio mark](src/admin/dashboard/mark.svg) and demo CSS mark with an original, legible rook symbol. Keep the existing layout and appearance modes. Update page titles, sign-in and setup screens, navigation, accessibility labels, no-script text, terminal examples, sample commands and test emails.
- [ ] Review [Studio's cross-tab channel](src/admin/dashboard/studio.mjs). During transition, send sign-out notifications on both names and listen on both without echoing events. Transmit no session data. Verify a tab running the previous UI is cleared.
- [ ] Update local onboarding and demo pages without putting forms or admin endpoints on public Core. Preserve the private gateway allowlist, CSP, no-store behavior, Geist font license and the application's email page URLs. Do not change existing authenticator seeds or require rescanning.
- [ ] Update DOM tests, HTTP asset tests and mail assertions. Verify the packed SDK is the one served by the demo and that credential files and setup routes stay inaccessible from the demo host.

**Exit** — All visible surfaces say AuthRook. Old and new tabs respect logout. New and upgraded owners can sign in, manage users and recover access.

## PR 23 · Prepare documentation and distribution

**Owner** — Release maintainer and repository administrator.

- [ ] Rewrite the root README, three package READMEs, contributing, security, readiness and release guides, every production runbook and all copyable commands. Add a short migration guide covering both upgrade paths, expected downtime, cookie profile, database identity, backups, verification and rollback. Include a direct import mapping and a sample diff without live secrets.
- [ ] Preserve historical copyright and third-party notices, including [MIT attribution](LICENSE-MIT) and [Geist](src/admin/dashboard/Geist-LICENSE.txt). Review any additional attribution with the rights holder. Keep the existing dual license. Document mark usage separately if desired.
- [ ] Review repository URLs, issue and private advisory links, package publisher identities, image source metadata, provenance signer paths, GitHub environments, branch and tag protection, runner labels, actionlint, Dependabot and scanner caches. Provision a matching `authrook-qualification` runner before changing the required label. Keep publication gated.
- [ ] Verify exact `authrook`, `authrook-client`, `authrook-server` and `authrook-deployment` tarball prefixes. Check archive contents, hashes, component inventory, image layers, version and schema. Reject accidental inclusion of old archives or private project state.
- [ ] Add a CI check for old spellings and identifiers in tracked files and generated assets. Permit only documented legacy fixtures, protected formats, historical attribution, security blocklist entries, compatibility code and migration guidance. Review abbreviated `fl*` test project names separately. Do not mechanically rewrite dependency names, hashes or unrelated words.

**Exit** — A developer can follow the new installation and migration guides from a clean directory. Every retained legacy reference is explained. A rehearsal builds the distribution without pushing images or publishing packages.

## PR 24 · Rehearse, cut over and verify

**Owner** — Maintainer and release reviewer. External changes require a separate go-ahead.

1. Freeze the candidate, record the old repository URL, working image digest, package versions, project identity, schema checksums and recovery instructions. Verify namespace ownership and an isolated backup restore. Resolve every failing CI job.
2. Run the matrix below against the candidate. Reuse the [qualification process](deploy/production/QUALIFICATION.md) and approved peak. Require the full 60-minute peak, 15-minute burst and 24-hour soak for a release. Record independent review separately.
3. With publishing paused, rename the existing GitHub repository and update remotes, integrations, GHCR permissions, npm trusted publishers and environment rules. Verify old release downloads and the new clone URL. Confirm the release workflow derives the intended image namespace from the renamed repository. Recheck the final commit under the new identity.
4. Use a new version and tag after review. Never move an old tag. Promote only the qualified digest. Verify attestations, checksums and downloaded archives on a clean machine before enabling npm publication. Use the prerelease channel for the first AuthRook release. Verify each package's repository, tarball integrity and provenance.
5. Test the published CLI and SDKs end to end. Keep legacy packages, images and signed artifacts accessible. Add migration pointers to old packages only after the replacement works. Avoid automatic cross-package installation or credential transfer. Update public links and announcements last.

### Verification matrix

| Scenario | Required evidence |
|---|---|
| Source and package builds | Locked Rust tests including PostgreSQL, formatting, Clippy, clean npm install, audit, unit tests, SDK smoke, deployment archive, packed CLI and workflow lint all pass. |
| Fresh installs | Root Compose, CLI Core-only, Studio enable/disable, demo, custom ports, both certificate paths, onboarding and sample MFA work on isolated loopback services. |
| Schema 12 upgrade | Same database, volume, UUIDs, confirmed factors, owner, policies, templates, sessions and history. Pending grants and encrypted jobs still work. Deleted and disabled identities stay blocked. |
| Older upgrade | Apply migrations once in order. Verify cutover warnings, approved app pages, retained eligible users and rejection of stale links. Block incompatible rollback. |
| Authentication boundaries | Test issuer and server SDK with both profiles. Reject mixed or duplicate credentials, cross-realm cookies, wrong origins and unauthorized admin access. Verify logout-all and concurrent revocation. |
| Failure and recovery | Interrupt upgrade, retry with the same keys, restore old configuration, simulate relay errors, verify stable message IDs and repeat key rotation, failover and restore drills. |
| Supply chain | Run scans, validate evidence against the clean commit and verify checksums, SBOM, provenance, image entrypoint and downloaded content. No secrets in source, packages, demo assets or logs. |

### Stop and rollback rules

- **Before publication**, stop on missing keys, invalid grants, unexpected new volumes, changed migration checksums, lost access, duplicate issuance or failed provenance. Preserve redacted diagnostics. Keep writers and outbound delivery paused if state is uncertain.
- **For a compatible deployment**, restore the exact previous configuration, template, cookie profile and image digest using the recorded project identity. Verify grants, user and owner sign-in, revocation and pending mail before reopening. Retain the current database.
- **For an incompatible deployment**, keep the affected flow closed and ship a reviewed forward fix. Follow the existing isolated restore procedure only for actual data recovery. Reconcile security changes before allowing traffic.
- **After publication**, pause further promotion and point operators to the last verified compatible version. Publish a corrected version when ready. Keep historical artifacts and the old namespace under maintainer control.

The rebrand is complete when fresh installs use AuthRook throughout, both upgrade paths have recorded results, and the only remaining old names have a documented compatibility or attribution purpose. Removal of old interfaces requires a separately announced support window and evidence that active deployments can migrate safely.
