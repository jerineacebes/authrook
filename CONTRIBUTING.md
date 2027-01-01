# Contributing

Please discuss API or schema changes in an issue first. Follow [SECURITY.md](SECURITY.md) for security reports.

1. Work from a fresh checkout with Rust 1.96, Node 22.13+ on the 22.x line or Node 24+ and Docker Compose.
2. Keep the service application-neutral. Add new numbered SQL migrations instead of editing a released migration.
3. Run `npm ci --ignore-scripts` and `npm run studio:build` before compiling Rust locally. Repeat the Studio build after frontend edits. Docker performs both steps automatically. Run `cargo fmt --check` and `cargo test --locked`. Run the disposable integration test in the [Core smoke test guide](docs/local.md#core-smoke-test).
4. Include tests for failure paths and update the API documentation. Keep credentials and personal records out of fixtures.

For a repeatable Studio comparison, run `psql -X -f tests/studio-performance.sql` as the migration owner on a disposable PostgreSQL database after migrations. The script rolls back its synthetic rows. It compares the original data reads with the dashboard snapshot over ten measured iterations after warmup. It excludes authorization, transport and rendering.

## Continuous integration

Verify runs once per pull request update and cancels superseded runs on that PR. The required `test` check validates package contents and deployment profiles on every PR, including documentation changes. There is no separate push run. See [the selector](scripts/ci-checks.mjs) for the path rules.

- Code changes add dependency auditing and the Node suite. Studio and Rust changes also build Studio. Rust checks include the disposable PostgreSQL tests.
- Smoke, CLI upgrade and rollback, SMTP, production and security checks share a single image when selected. Changes to multiple areas combine their checks. Shared inputs such as migrations, lockfiles and unfamiliar paths trigger all PR checks.
- Only weekly verification and Publish on the exact release tag run the complete suite, including synthetic load, promotion, restore and evidence validation. These runs do not restore PR caches. Prepare release still runs on main.

Run `node --test tests/ci.test.mjs` and actionlint when changing CI selection. A new path should keep the broad fallback until its dependencies are covered.

## Session concurrency and key rotation tests

The database tests run separately in CI. To run them locally, set `TEST_DATABASE_URL` to a disposable PostgreSQL 17 database. The suite runs migrations and leaves synthetic accounts in that database. It does not use `DATABASE_URL`. The rotation and headless migration suites need CREATEDB on the disposable test cluster. Each creates a randomly named database to exercise upgrades and removes it on successful completion.

Use the loopback configuration below for the HTTP handlers. The keys below are public and only for these tests. No SMTP server is required.

```sh
PUBLIC_ORIGIN=http://localhost:8080 AUTHROOK_MAIL_KEY=BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA \
AUTHROOK_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA \
cargo test --locked -- --ignored
```

## CLI release rehearsal

Build `docker build -t authrook:local .`, run `npm run packaging`, then `node tests/deployment.mjs` and `node tests/cli.mjs`. The archive checks compare the packaged migrations and deployment files with the tested checkout and render both profiles. The CLI test unpacks the release into a temporary directory and starts disposable projects with private loopback ports, a synthetic application and a throwaway TLS certificate. It checks SQLx checksums, queued mail, revocation, restart, MFA, Studio removal and re-enablement, page preflight, repeat upgrade and rollback. Its second compatible image uses the same binary with a distinct test label. Use `TEST_IMAGE` to select another matching local build.

## Production rehearsal

The [Studio frontend](src/admin/dashboard) is embedded only in the private listener's routes. Vite bundles the React and TypeScript UI into `.studio-build/`. TanStack Query coordinates reads without retaining private data between screens. Run `npm test` for the SDK and [Studio component tests](tests/studio.test.mjs). The tests use a Node DOM fixture and simulated HTTP responses. The [account controls](src/admin/dashboard/accounts.tsx) use the private management contracts. Exercise normal and stale revisions, MFA renewal, mismatched sessions, typed deletion and unresolved write outcomes when changing them. Keep secrets and private data out of the initial HTML, page URLs, storage and logs. Rebuild the image after frontend changes. The bundled Geist Latin variable font comes from `@fontsource-variable/geist@6.0.2` under its [SIL license](src/admin/dashboard/Geist-LICENSE.txt).

Build `docker build -t authrook:local .` and run `node tests/production/run.mjs` from the repository root. Set `TEST_IMAGE` to test another locally available image. The test requires Docker Compose 2.24.4 or newer and uses a new isolated project with synthetic secrets, TLS PostgreSQL, NGINX and Node clients. It serves two synthetic application pages through the private gateway, checks the retired form routes and rejects a missing page. It also checks policy revisions, closed signup, password rejection, session expiry, redacted audit output and operator isolation. It exercises account commands by UUID and reconciles a deletion against a separate restored database. After Core checks, it starts the private Studio overlay, tests bootstrap, TOTP replay, cross-cookie denial, recent proof, expiry and recovery. It exercises the [management API](deploy/production/MANAGEMENT.md), including paging, account changes, rollback on audit failure, policy races, telemetry redaction and health reporting. It then stops Studio before further Core checks. It publishes no ports and uses an unreachable SMTP host for the worker retry test. Do not pass live credentials. Run the normal SDK smoke test separately to cover Mailpit.

## Mail failure tests

With the same local image run `node tests/mail/run.mjs`. This creates an isolated PostgreSQL database, synthetic SMTP server and two workers. It forces rollback, interrupts delivery before and after acceptance, advances lease expiry, and checks retry timing, duplicate redemption, permanent rejection and cleanup. It uses no external relay.

By submitting code, you agree to license your contributions under MIT OR Apache-2.0.

## Release qualification

Use the [short rehearsal](deploy/production/QUALIFICATION.md) for changes to Core, Studio, dependencies or deployment. `npm run qualify` exercises internal disposable containers. `npm run security` refreshes Trivy and scans selected sources, lockfiles and the exported image. `npm run evidence` verifies both reports against the current build after packaging. Never commit the local evidence directory. Keep the full run on a dedicated host.
