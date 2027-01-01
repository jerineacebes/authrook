# AuthRook agent guide

AuthRook is a self-hosted, single-project authentication service. Keep Core application-neutral. The demo and the private Studio are separate clients. Read the relevant sections of [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [docs/reference.md](docs/reference.md) before changing a public contract.

## Working rules

- Check `git status -sb` before editing. Preserve unrelated changes. Use descriptive branch names without a prefix unless the user specifies one.
- Do not perform browser validation for web development tasks. Use the Node DOM tests, type checking, builds and HTTP integration tests.
- Use synthetic identities and disposable databases. Never print keys, setup tickets, credentials, OTPs, cookies, recovery codes, database URLs, real email addresses or raw private responses in logs, issues or commits.
- Keep `.authrook/`, `.env`, local overrides, certificates, `.studio-build/`, `dist/` and `evidence/` out of Git. Avoid resetting a user's project or removing volumes. Use a fresh directory for destructive tests.
- Keep patches focused. Cover failure paths and update matching docs. Report checks actually run and any unverified behavior.

## Feature and bug fix workflow

Use GitHub Flow for every feature and bug fix. Keep `main` ready to release. Respect the user's requested stopping point and any authorization already given.

1. **Branch from current main.** Run `git fetch origin main` and `git switch --no-track -c <branch> origin/main` for new work. Use one short-lived branch per change, such as `google-oauth` or `smtp-retry-timeout`. Continue on the existing task branch for follow-ups. Never push directly to `main`.
2. **Implement and test.** For a bug, reproduce the failure and add a regression test where feasible. For a feature, cover expected behavior and failure cases. Update relevant docs and run the applicable [checks](#checks).
3. **Review and commit.** Inspect the diff, stage only task files, and review `git diff --cached` and `git diff --cached --check`. Use a descriptive Conventional Commit message.
4. **Push and open a PR** against `main` when authorized. Use `git push -u origin HEAD` and create or update one focused PR. Its title determines the release, so follow [Pull requests and publishing](#pull-requests-and-publishing). Describe the change, tests, compatibility, migrations and rollback.
5. **Check the latest commit.** Monitor Verify on the PR. Branch pushes have no separate Verify run. Investigate failures, push fixes to the same branch and recheck the new head. Resolve review feedback and satisfy branch protection before merging.
6. **Squash and merge** only with user authorization and passing checks. Use `gh pr merge <number> --squash --match-head-commit <verified-sha>` and preserve the PR title. Confirm the merge before cleaning up the task branch. Preserve any unmerged work.
7. **Verify delivery.** Follow Prepare release for the merge SHA. Publish invokes full Verify on the release tag. For a qualifying merge, follow Publish for the resulting tag. Confirm all three npm packages and the GHCR image point `latest` to the expected version and check the regular GitHub Release. Report links, failures and pending approvals. If only some destinations succeeded, follow [RELEASING.md](RELEASING.md) before retrying.

## Where to work

| Area | Files and boundaries |
| --- | --- |
| Rust service | `src/main.rs` dispatches commands. Public HTTP lives in `src/http.rs` and `src/http/`. See `src/policy.rs`, `src/factor.rs`, `src/keys/`, `src/mail.rs`, `src/templates.rs`, `src/monitor.rs` and `src/operator.rs` for domain logic. |
| Private Studio | `src/admin.rs`, `src/admin/management.rs` and `src/admin/dashboard.rs` implement the private listener. `src/admin/dashboard/*.tsx` is React with strict TypeScript, Vite and TanStack Query. Rust embeds the allowlisted assets. |
| Database | Append numbered SQLx migrations in `migrations/`. Never rewrite released migrations. Check restricted grants in `deploy/production/grants.sql` and `packages/cli/studio.sql`. |
| JavaScript packages | `packages/cli` is `authrook`, `packages/client` is the browser SDK and `packages/server` is the server SDK. Keep the public SDKs and API docs aligned. Use npm workspaces and commit lockfile changes. |
| Installation and deployment | `scripts/dev.mjs` starts a source demo. `packages/cli/` owns the generated local project. Root Compose is separate. `deploy/production/` contains deployment templates, SQL and operator guides. `scripts/pack.mjs` explicitly lists shipped files. |
| Delivery | `.github/workflows/`, `scripts/release.mjs`, `scripts/publish-npm.mjs`, `scripts/evidence.mjs` and [RELEASING.md](RELEASING.md) define release behavior. |

## Invariants to preserve

- Keep Studio off the public router. Authorize in the transaction that performs each privileged action. Preserve the owner lock, session expiry, recent MFA, origin validation, one-use proofs and audit redaction.
- Do not persist private Studio data or credentials. Cancel superseded reads, clear sensitive screens on sign-out and avoid background session renewal or automatic retries of writes. Retain cursor pagination and consolidated dashboard/profile reads.
- Maintain the Studio asset allowlist across Rust and both gateway configs. Update CSP deliberately. Keep browser SDK secrets out of bundles.
- When the schema advances, align the Docker schema label, CLI compatibility and rollback checks, migration packaging, evidence metadata, installation tests and deployment docs. Verify upgrades and reject incompatible rollback.
- Pin external GitHub Actions to full commit SHAs and container bases to digests. Never execute PR code on the privileged qualification runner. Keep publishing credentials short-lived and major releases behind review.

## Checks

Use Node 22.13+ on 22.x or Node 24, Rust 1.96 and Docker Compose v2 with Linux containers. On Windows use `npm.cmd` if PowerShell blocks npm scripts.

1. Install with `npm ci --ignore-scripts`. Run `npm run studio:build` before local Rust commands and after frontend edits. Docker builds Studio automatically.
2. Run `npm test` for Node, SDK, CLI, Studio and release tests. Run `node --test tests/release.test.mjs` for focused versioning tests. Run `actionlint` after workflow changes.
3. For Rust changes run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked`. Follow CONTRIBUTING.md for ignored tests on disposable PostgreSQL 17.
4. For release or deployment changes run `npm run packaging` and `node tests/deployment.mjs`. Build `docker build -t authrook:local .` before relevant `node tests/cli.mjs`, `node tests/mail/run.mjs` and `node tests/production/run.mjs` rehearsals. Set `TEST_IMAGE` to use a different build.
5. Use [docs/local.md](docs/local.md) for smoke tests and [deploy/production/QUALIFICATION.md](deploy/production/QUALIFICATION.md) for synthetic qualification. Run `tests/studio-performance.sql` only on a disposable migrated database.

## Pull requests and publishing

Use Conventional Commit PR titles. Qualifying merges to `main` publish the CLI, SDKs and GHCR image to `latest` and create a regular GitHub release. The first version is `0.2.0`. Use `fix:` or `perf:` for patches and `feat:` for minor releases. A breaking title such as `feat!:` bumps the minor version before 1.0 and the major version afterward. Use `docs:`, `test:`, `ci:`, `style:` or `chore:` for maintenance-only PRs. Include compatibility, migration and rollback notes.

Do not hand-bump release versions, move published tags or publish from a workstation. Versions are stamped on release commits. Only major releases require extended qualification and manual release approval. Request 1.0.0 through Prepare release on main. Do not dispatch or approve a release without authorization. Test changes using temporary repositories and synthetic registry metadata. Preserve the checks in [RELEASING.md](RELEASING.md).
