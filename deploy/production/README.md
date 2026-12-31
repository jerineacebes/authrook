# FerruLatch production profile

This is a reference deployment for staging with synthetic users. The service is still alpha. Complete the remaining [release gates](../../PRODUCTION_READINESS.md) before accepting real accounts. Do not point the rehearsal script at live credentials.

**Breaking upgrade.** Release the MFA and headless email contracts together. Follow the [headless cutover](#headless-cutover) before migrating an existing database.

## Release artifacts

Follow the [release verification procedure](../../RELEASING.md#verify-a-release) and [qualification checklist](QUALIFICATION.md). Pin the verified Linux amd64 image by digest and extract `ferrulatch-deployment-<version>.tgz` into a new directory. Run the deployment commands from its root. The archive contains both Compose profiles, gateway configurations, a page probe, database role and grant scripts, reference migrations and runbooks. The image runs its embedded migrations. Never apply the reference files independently of SQLx. Keep a copy of the previous matching bundle and image digest.

For a fresh install, provision the database, configure secrets, then run migration and grants before starting Core. For an upgrade, complete the [headless cutover](#headless-cutover) and drain all old writers first. The optional [Studio overlay](STUDIO.md#install-or-upgrade) can be added and removed independently. The npm CLI manages development projects only.

## Topology

Use one private, trusted Docker host per trust boundary, one application origin and a dedicated PostgreSQL 17 database. The [Compose profile](compose.yaml) starts two non-root API replicas, a private email worker and a TLS [NGINX gateway](nginx.conf). Only the gateway publishes a port. No database or mailbox is bundled. The gateway and API use a private Docker bridge. Use authenticated encrypted transport if that hop crosses a trust boundary. Two replicas on one host do not protect against host failure.

The gateway sends `/api/auth/*` to Core and serves the application's public build from a read-only mount. An extensionless path such as `/account/activate` can use `account/activate.html` or `account/activate/index.html`. For a dynamic application, replace the static location with a trusted upstream and remove the build mount. Keep probes and metrics private. The application must serve both email pages without authentication or redirects. Use a dedicated hostname with HTTPS throughout. The gateway sends HSTS for one year. Use a throwaway test hostname for staging.

The gateway must terminate the original client connection. Verify actual source IP preservation on the deployment host. If a CDN, NAT or another gateway hides client addresses, enforce client limits at the outer trusted edge and adapt this configuration before launch. Do not enable arbitrary forwarding headers. FerruLatch always uses its socket peer. The gateway strips Forwarded, X-Real-IP and the common X-Forwarded headers. It preserves Origin and Set-Cookie.

## Provision the database

1. Prepare a **new dedicated database** on a cluster where the seven role names below are unused. As its administrator run `psql -X -f deploy/production/bootstrap.sql` using verified TLS and the intended database. This one-time script revokes public database and public-schema access in that database. PostgreSQL role names are cluster-wide. Review those changes before running it. For an existing installation, rehearse ownership transfer or a restore into a new dedicated database first.
2. Set independent, random login passwords with the administrator's secret-management system or the interactive psql commands `\password ferrulatch_migrator`, `\password ferrulatch_runtime`, `\password ferrulatch_worker`, `\password ferrulatch_operator` and `\password ferrulatch_rotator`. Require certificate-verified TLS and SCRAM authentication at the database. Keep the administrative credential off the Docker host.
3. For installations upgrading from PR 7, create the new role with [operator-role.sql](operator-role.sql) as administrator and provision its password and `operator_url` before applying grants. Follow the [account runbook](ACCOUNTS.md) for legacy mail, revocation and restore.
4. Stop previous API replicas before [migration 0007](../../migrations/0007_policies.sql). Review the [policy upgrade steps](POLICIES.md) and decide whether to keep registration open.
5. Existing deployments need [admin-role.sql](admin-role.sql) once as administrator before the updated grants, including Core-only installations. Leave the new login without a password until you enable the [optional Studio listener](STUDIO.md). New installations already have this role. Keep the private gateway off public ingress.
6. Apply migrations through [0012](../../migrations/0012_monitoring.sql) and refresh the grants before starting matching services. Follow the [management and monitoring runbook](MANAGEMENT.md) for health checks, backup reporting and event retention.
7. Run the migration job, then [grants.sql](grants.sql) as the migrator before starting the API and worker. Repeat both after each schema upgrade. New tables receive no automatic runtime grants. Update the grant script and denial tests with each migration.

| Role | Intended access |
| --- | --- |
| `ferrulatch_migrator` | Owns the schema and SQLx migration history. Use for migration and grants only. |
| `ferrulatch_runtime` | Authentication operations, cleanup of expired rows, policy reads and allowlisted audit inserts through functions. No schema creation, temporary tables or direct sequence grants. |
| `ferrulatch_rotator` | Reads encrypted factors and key checks, plus key IDs and expirations of pending grants. Can switch the writer and update factor ciphertext and version only. Keep separate from API and migration logins. |
| `ferrulatch_admin` | Authenticates a Studio owner in a separate schema. Uses restricted management functions without direct application table access or permission to issue operator tickets. |
| `ferrulatch_operator` | Executes restricted [account](ACCOUNTS.md), [policy and audit](POLICIES.md) and [Studio ticket and revocation](STUDIO.md) functions without direct table access. Keep this login off the API and worker. |
| `ferrulatch_maintenance` | Non-login group for bounded event retention and successful backup reporting. Assign only to a separately controlled maintenance login with database connection rights. |
| `ferrulatch_worker` | Login for email delivery only. Can read the eligibility view, claim and finish jobs, and purge the queue. No direct access to users, links, factors or sessions. |

The application checks selected database privileges and TLS at startup. Keep the runtime login free of inherited roles. Review the full effective privileges after any administrative change. The reference runtime defaults to a four-second SQL statement timeout, two-second lock timeout and ten-second idle transaction timeout. Allow for 12 connections per API replica and worker plus migrations, rollout overlap and administration.

## Configure secrets

Use an absolute directory outside the checkout, populated by your secret manager. Restrict the parent directory and give only the consuming container UID read access to each mounted file. Compose file-backed secrets can retain host permissions. Verify access as UID 65532 for the application and 101 for NGINX. Never make the production keys world-readable.

| File | Contents |
| --- | --- |
| `migration_url` | URL for the migration role, mounted only on the migration job |
| `rotation_url` | URL for the rotation role, mounted only on the rotation job |
| `operator_url` | URL for the account operator, mounted only on the one-shot operator job |
| `runtime_url` | URL for the runtime role, mounted only on API replicas |
| `db_ca` | PEM trust anchor for the PostgreSQL certificate, mounted on all PostgreSQL clients |
| `mfa_key` | Legacy version 1 key or a [versioned keyring](KEY_ROTATION.md). Back it up separately. |
| `worker_url` | URL for the worker role, mounted only on the mail worker |
| `mail_key` | Independent random 32-byte unpadded base64url key shared by API and worker. See [mail operations](MAIL.md). |
| `smtp_user`, `smtp_password` | Worker only. Authenticated STARTTLS submission credentials for port 587. Use a random password of at least 16 bytes. |
| `tls_chain`, `tls_key` | Full PEM certificate chain and matching private key for the gateway only |

Use `postgres://ROLE:PASSWORD@HOST:5432/DATABASE` with a DNS name on the server certificate and a URL-encoded password of at least 16 bytes. Only the optional query `?sslmode=verify-full` is accepted. The service forces hostname and issuer verification for every database connection. The reference profile sets `FERRULATCH_ENV=production` explicitly. Docker supplies only secret file paths in environment variables. Outside Compose, supplying a secret directly and via its `_FILE` variable together is an error.

## AuthRook compatibility

Existing deployments can continue with the same Compose commands, project name, database, logins, mounted key files and `FERRULATCH_` variables. Set `FERRULATCH_COOKIE_PROFILE=ferrulatch` explicitly before upgrading. Keep the original key versions, mail keys, templates and public routes. Existing encrypted factors and queued jobs use their historical storage format. No schema change or re-encryption is required for this rename.

Core and the installer accept either prefix per option. Set each option once, even when values agree. Ambiguous settings fail validation. The available suffixes are `ENV`, `KEY`, `ADMIN_KEY`, `MAIL_KEY`, the three key `_FILE` forms, `COOKIE_PROFILE`, `VERIFY_PATH`, `RESET_PATH`, `VERIFY_ALTERNATES`, `RESET_ALTERNATES`, `IMAGE`, `APP_DIR` and `SECRET_DIR`. Use exactly one source per key. The production Compose files fix production mode and mount secrets from the secret directory. Never put key material in a settings file or command line.

Raw Compose templates interpolate the historical prefix. To use `AUTHROOK_` settings or a mix of prefixes, run the adapter from the extracted bundle root for every Compose command. It validates and translates exported settings before invoking Compose. Use Node 22.13+ with a non-secret settings file or export the variables in a clean shell. It disables implicit Compose dotenv loading. Keep your existing project name and include the Studio overlay only if enabled.

~~~sh
node --env-file=settings.env deploy/production/compose.mjs -p original-project -f deploy/production/compose.yaml -f deploy/production/studio.yaml config --quiet
~~~

For a fresh AuthRook profile, set `AUTHROOK_COOKIE_PROFILE=authrook` for Core and Studio and set the server SDK's `cookieProfile` to `'authrook'`. The HTTPS user and owner cookies become `__Host-authrook` and `__Host-authrook-admin`. The local HTTP user cookie is `authrook`. The profile is independent of the environment prefix. Keep the selected profile through upgrades and rollback. Changing it requires a scheduled sign-in cutover, revoking user and administrator sessions, expiring the old cookies on each host and updating every issuer and verifier together.

## Headless cutover

1. Back up the database and keys separately. Install the matching [SDK and application handlers](../../packages/client/README.md). Publish both pages under `PUBLIC_ORIGIN`. The application must strip the fragment before any analytics or third-party code, then require a user action to submit credentials. Do not record URLs with fragments.
2. With the settings below exported, run `node deploy/production/check-pages.mjs` against the application on staging before switching. For an upgrade, verify the new routes on the target origin before retiring the old handlers. The probe makes one token-free HTTPS GET for each default and alternate path. A missing page, redirect or non-HTML response blocks deployment. A generic single-page application shell can still return 200 for an unknown route, so confirm that each route calls its intended SDK method in application tests.
3. Announce the need to request fresh email links. Block legacy issuance, redemption and enrollment, drain requests, and stop every old API and worker. Run the migration and grants below. Migration 0004 removes unconfirmed legacy seeds. [Migration 0005](../../migrations/0005_headless.sql) invalidates old signup and reset tokens, their queued deliveries and pending setup grants exactly once. Even a message already handed to SMTP becomes unusable. Existing confirmed users, sessions and unrelated security notifications are preserved.
4. Start compatible workers and API replicas. Keep public traffic closed until the checks below succeed. Test the new signup and reset paths with synthetic accounts. A failed check after migration requires a compatible repair or rollback. Never re-enable password-only seed disclosure or restore invalidated proofs. Do not mix pre-cutover versions with current replicas.

## Deploy and verify

Run these commands from the repository root. Export the following non-secret settings for Compose. Keep a fixed project name per deployment.

| Variable | Example or meaning |
| --- | --- |
| `FERRULATCH_IMAGE` | Reviewed build from this revision pinned by digest. Older alpha images do not implement this profile. |
| `FERRULATCH_SECRET_DIR` | Absolute path to the secret directory |
| `PUBLIC_ORIGIN` | `https://app.example.org` with no trailing slash. Must match the frontend origin exactly. |
| `FERRULATCH_VERIFY_PATH` | `/account/activate` for signup. Required on migration and API. |
| `FERRULATCH_RESET_PATH` | `/account/reset` for password reset. Use a distinct [application path](../../README.md#application-email-pages). |
| `FERRULATCH_VERIFY_ALTERNATES`, `FERRULATCH_RESET_ALTERNATES` | Optional comma-separated approved paths per purpose, e.g. `/welcome,/account/verify`. Up to nine additional paths per list. No spaces. All paths must be distinct across both lists and defaults. |
| `SMTP_TEST_TO` | Optional fixed synthetic inbox on workers only. Leave unset to disable Studio test sends. |
| `FERRULATCH_APP_DIR` | Absolute directory containing **only** public frontend artifacts readable by UID 101. Never mount the project, its secrets or private configuration here. |
| `HTTPS_BIND` | Defaults to port 443. Set an explicit bind address and port when required. |
| `SMTP_HOST`, `SMTP_FROM` | SMTP server and verified sender |
| `PEER_POST_LIMIT` | Positive aggregate POST ceiling per proxy IP over ten minutes. Size for all clients combined, including both login steps. |

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml config --quiet
# On upgrade, run node deploy/production/check-pages.mjs against the prepared application first.
# Stop legacy API and worker processes before running the migration.
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm migrate
# Use an authenticated psql service definition with sslmode=verify-full.
psql -X "service=ferrulatch_migrator" -f deploy/production/grants.sql
docker compose -p myapp-auth -f deploy/production/compose.yaml up -d worker
docker compose -p myapp-auth -f deploy/production/compose.yaml up -d auth proxy
docker compose -p myapp-auth -f deploy/production/compose.yaml ps
node deploy/production/check-pages.mjs
~~~

Check `/health/ready` on each private replica before admitting traffic. From outside, expect 404 on probes and 401 with `sign_in_required` on an anonymous `GET /api/auth/me`. Verify SMTP acceptance and inbox delivery with a controlled account, verify signup and sign-in, then revoke the session. Recreate consumers after secret or certificate changes. For upgrades, follow the [outbox runbook](MAIL.md) before starting the new image and the [MFA key rotation runbook](KEY_ROTATION.md) before changing keys.

The ingress uses a per-address POST rate of 15 per minute with a burst allowance of 80. The service adds the configured aggregate ceiling and shared per-account and per-token limits. Tune with measured traffic and monitor 429s. A deployment with 100 login attempts in ten minutes already needs room for 200 POSTs plus other actions. Review the [NGINX rate limiter](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html), [proxy settings](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) and [PostgreSQL grants](https://www.postgresql.org/docs/17/sql-grant.html) when adapting the profile.

## Release compatibility and rollback

Use the CLI, SDKs, Core, worker, deployment bundle and optional Studio from the same tested release. This revision uses schema 0012 and CLI compatibility level 1. The image labels `io.ferrulatch.schema=12` and `io.ferrulatch.cli=1` identify these contracts. Verify release provenance separately. Record the image digest, configuration revision, enabled services and successful SQLx versions and checksums before each rollout.

1. If preflight fails, keep the previous deployment serving and correct the candidate. After a failed cutover, close both ingresses, drain requests and stop the API, workers and any Studio services. Preserve logs, the live database and current secret versions.
2. Compare `SELECT version, success, checksum FROM public._sqlx_migrations ORDER BY version` as the migrator with the previous evidence. Permit an image rollback only when the schema and checksums are unchanged and the previous release can read all current factor versions, encrypted jobs, administrator state and application paths. Otherwise deploy a compatible forward fix. Never start a pre-cutover issuer or worker after the headless migration.
3. With the same project name and current secrets, restore the previous reviewed image digest and its matching gateway and Compose files. Recreate the worker and Core using `up -d --force-recreate worker auth proxy` with the base file. Recreate the private services with both files only if Studio was enabled. Do not run older migrations or restore stale grants.
4. Verify readiness, both application pages, a synthetic confirmed login, revoked-session denial and SMTP recovery before reopening traffic. Check the private host and public isolation separately. Database recovery requires [offline reconciliation](ACCOUNTS.md#deletion-and-restore) to prevent deleted accounts or revoked credentials from reappearing.

The [isolated rehearsal](../../CONTRIBUTING.md#production-rehearsal) tests both database certificate names and access boundaries without exposing ports or sending real mail.
