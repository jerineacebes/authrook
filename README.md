# FerruLatch

Self-hosted email and authenticator sign-in for one application at a time. FerruLatch runs as a Rust HTTP service with PostgreSQL. Deploy the same image separately for each project, with its own origin, database and encryption keys.

**Alpha** · MIT OR Apache-2.0 · [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Release qualification](deploy/production/QUALIFICATION.md)

This is an experimental service for evaluation. It has not been independently audited. The included Compose project is for local development with synthetic accounts.

**Breaking headless upgrade.** This checkout requires application-owned verification and password reset pages and the matching SDK. The older published alpha packages below predate the change. Stop old API and worker processes before migrating. [Migration 0005](migrations/0005_headless.sql) invalidates outstanding signup and reset links, cancels related jobs and clears pending MFA grants once. Ask affected users to request a new email. Confirmed accounts and existing sessions are preserved. See the [cutover instructions](deploy/production/README.md#headless-cutover).

**Account management.** Operators can [disable, reactivate, revoke access or delete an account](deploy/production/ACCOUNTS.md) by UUID from the service image. Install the dedicated operator role and [migration 0006](migrations/0006_account_lifecycle.sql) before applying production grants. The public API and SDKs expose no administrative commands.

**Policies and history.** Apply [migration 0007](migrations/0007_policies.sql) and the matching grants with older API replicas stopped. [Operator instructions](deploy/production/POLICIES.md) cover registration, password rules, session lifetime, login limits and audit history. Registration starts open. Closing it cancels pending signup links. Existing users can still sign in and recover their passwords.

**FerruLatch Studio.** The optional [private dashboard](deploy/production/STUDIO.md#use-the-dashboard) supports one owner with mandatory password and TOTP, separate sessions, offline recovery and recent authentication. The [private API](deploy/production/MANAGEMENT.md) manages users, sessions and policies and exposes audit history, mail status and health. Apply migrations through [0012](migrations/0012_monitoring.sql) and the updated production grants. Core continues reporting health with Studio offline. The dashboard shows project totals and hourly sign-ins. Use [Users and Sessions](deploy/production/STUDIO.md#manage-users-and-sessions) to inspect accounts, request password resets, revoke access and manage account status. Open [Policies and Email](deploy/production/STUDIO.md#manage-policies-and-email) to change signup, password and session rules, publish verification and reset messages and check delivery. Use [Monitoring](deploy/production/STUDIO.md#monitor-and-troubleshoot) to find an audit receipt, investigate email retries and check health alerts.

## Try Core, Studio and the demo locally

From this checkout, use Node 22.13+ or 24+ and Docker Compose v2 on Linux amd64 containers.

~~~sh
npm run dev
~~~

The command builds the current source, creates a private `.ferrulatch` project, applies migrations and starts Core, PostgreSQL, Mailpit, a mail worker, Studio and a separate example application. It creates two synthetic accounts with real MFA. On first use the launcher selects available loopback ports. Read the actual addresses in the terminal. An existing root Compose stack and its database stay separate.

1. Open the demo (normally [localhost:3000](http://localhost:3000)). Run `npm run samples` in a private terminal for the sample email addresses, passwords and current authenticator codes. Use one code per sign-in. For your own synthetic account, select **Create account**, open the verification email in the linked Mailpit inbox and complete MFA. Try sign-out and password reset.
2. Open the printed Studio setup URL (normally [studio.localhost:9443/setup](https://studio.localhost:9443/setup)). Use the terminal ticket, or run `npm run studio:bootstrap` for a new one. Enter the setup key in an authenticator, set a 20+ character password, confirm a code and store the eight recovery codes offline. Sign in with the next code.
3. Inspect users, revoke a demo session or change signup policy. Run `npm run stop` to stop this project and retain its data. Rerun `npm run dev` to resume. To keep Studio off after disabling it, use `node packages/cli/bin.js start` instead.

See the [CLI guide](packages/cli/README.md#one-command-local-setup) for TLS trust, standalone CLI commands and custom ports. Keep `.ferrulatch` private. Only use synthetic identities in the demo. Development cookies are shared across ports on the same host, so use a dedicated browser profile and avoid unrelated localhost apps. The demo runs as an optional client and never adds forms to Core or the production bundle.

## Run the current CLI from source

Build `docker build -t ferrulatch:local .` and run `npm run packaging` in this checkout. Install the resulting `dist/ferrulatch-<version>.tgz` in your application. Then run the following commands from the application root.

~~~sh
npx ferrulatch init --image ferrulatch:local --origin http://localhost:3000
npx ferrulatch start
npx ferrulatch status
~~~

Core starts independently. The [CLI guide](packages/cli/README.md) covers private Studio enablement with a development TLS certificate, preflight, headless cutover and compatible rollback. For external infrastructure use the matching `ferrulatch-deployment-<version>.tgz` and [production runbook](deploy/production/README.md). Never mix an older image with a newer cutover.

## Use from another project

Each [release](https://github.com/jerineacebes/ferrulatch/releases) distributes a Linux amd64 container, a [CLI](packages/cli/README.md), a [browser SDK](packages/client/README.md) and a [Node SDK](packages/server/README.md). Both SDKs include TypeScript declarations. The following examples use GitHub archives directly, independent of npm registry publication. Use Node 22+ and Docker Compose. The CLI requires pull access to the GHCR package.

~~~sh
docker pull ghcr.io/jerineacebes/ferrulatch:0.1.0-alpha.1
npm install -D https://github.com/jerineacebes/ferrulatch/releases/download/v0.1.0-alpha.1/ferrulatch-0.1.0-alpha.1.tgz
npx ferrulatch init --origin http://localhost:3000
npx ferrulatch start
npm install https://github.com/jerineacebes/ferrulatch/releases/download/v0.1.0-alpha.1/ferrulatch-client-0.1.0-alpha.1.tgz
npm install https://github.com/jerineacebes/ferrulatch/releases/download/v0.1.0-alpha.1/ferrulatch-server-0.1.0-alpha.1.tgz
~~~

Choose the SDK that belongs in each application. Route /api/auth/* from localhost:3000 to the service on port 8080. The CLI keeps project secrets and the pinned image in .ferrulatch. Use status, logs and stop to manage the environment. The example below builds from source instead. See [release instructions](RELEASING.md) for automation and npm setup.

## Keeping an existing deployment through the AuthRook transition

This version still uses the FerruLatch package and image names. Existing CLI installations stay in their original directory. See the [CLI upgrade instructions](packages/cli/README.md#compatibility-profiles) and [production settings](deploy/production/README.md#authrook-compatibility).

For the **root Compose example**, back up the database and the private root `.env` before moving or renaming your checkout. Docker Compose may derive its project name from the directory. Check the original name with `docker compose ls -a` and inspect the database volume. From the original checkout run the following with your actual project name.

~~~sh
node init.mjs --pin-project original-project
~~~

This verifies the Compose label on `original-project_database` and pins the project name in the existing `.env`. With multiple volumes, specify the name explicitly. Keep the same Docker context, volume and settings, including any external secrets. Remove conflicting shell overrides or `-p` flags. Verify the original mount before starting the moved checkout. If anything is missing, restore it before starting. Never use `down -v` for an upgrade. New root installs pin the name during initialization.

## Quick start

Install Docker with Compose and Node.js 22 or newer for the local setup and test scripts. No host Rust installation is required.

~~~sh
git clone https://github.com/jerineacebes/ferrulatch.git
cd ferrulatch
node init.mjs
docker compose build auth
docker compose up --no-build --wait
node tests/smoke.mjs
~~~

The initializer writes random credentials to a private .env once. Keep this file for subsequent starts. Compose runs the migration job before starting the API and email worker. The test creates a random account in this local database and exercises actual mail delivery to [Mailpit](http://localhost:8025), TOTP enrollment, replay protection, recovery, session revocation and rate limits. Expect a PASS line. Stop with `docker compose down` to retain PostgreSQL data.

For an existing checkout, stop the old stack with `docker compose down` before updating. With a private .env, run `node init.mjs --add-mail-key` once before rebuilding and starting Compose. This preserves existing values. Keep the database volume. For CLI projects see the [upgrade instructions](packages/cli/README.md).

The API listens at [localhost:8080](http://localhost:8080/health/ready). Set AUTH_PORT and MAIL_PORT in the shell for both Compose and the test process to change ports. If Docker has no available network pool, configure an unused subnet in a local compose.override.yaml.

## Try registration

~~~sh
curl -X POST http://localhost:8080/api/auth/signup \
  -H 'Origin: http://localhost:8080' \
  -H 'Content-Type: application/json' \
  -d '{"email":"demo@example.test"}'
~~~

For local API testing, use the token after `#` in the Mailpit message with `verify` or `resetPassword` in the [client example](packages/client/README.md). Use the matching SDK from this checkout. Use `getPolicy()` to check the current minimum (15 characters by default). New passwords must fit within 512 UTF-8 bytes and pass the local common-password check. Links expire after 15 minutes. Registration creates a user only after mailbox verification. Password reset revokes existing sessions and outstanding links and retains confirmed MFA.

## Application email pages

The local stack runs the API, worker, database and Mailpit. To open the links interactively, serve both pages in your application and proxy `/api/auth/*` to Core. The smoke test reads the messages and calls the API directly.

| Setting | Example local value | Purpose |
|---|---|---|
| `PUBLIC_ORIGIN` | `http://localhost:3000` | Exact frontend origin, shared by API and worker. Defaults to the local API origin in the demo. |
| `FERRULATCH_VERIFY_PATH` | `/verify-email` | Signup page. This is the development default. |
| `FERRULATCH_RESET_PATH` | `/reset-password` | Recovery page. This is the development default. |

Set both paths explicitly in production. Use distinct absolute paths up to 512 ASCII bytes with slash-separated segments containing letters, digits, dots, hyphens, underscores or tildes. Empty and dot-only navigation segments, encoded characters, query strings, fragments, full URLs and the reserved prefixes `/api/auth`, `/health` and `/metrics` are rejected. Request fields cannot override these destinations.

A signup email opens `http://localhost:3000/verify-email#<token>` with these settings. The application calls [takeEmailToken](packages/client/README.md) immediately, asks for a password and posts the proof to Core only after the user submits. Opening the page does not spend the link. Old form GET routes return JSON 405 and the retired form script returns JSON 404.

## Connect an application

Route `/api/auth/*` under your application's origin to FerruLatch. Your application supplies the login screen. It owns profiles, roles and permissions. The example below uses the browser's same-origin cookie handling.

~~~js
async function signIn(email, password, code = '') {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, code }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  return result.data;
}
~~~

1. Pass the one-use email token and chosen password to `verify`. Show the returned Base32 `enrollment.secret` privately for setup with SHA-1, six digits and a 30-second period. Keep `enrollment.grant` in memory. Confirm with the grant and the new authenticator code within ten minutes. Only confirmation creates a session and returns eight one-use recovery codes for offline storage.
2. On later visits call `signIn` with email and password. For `mfa: true`, call again with those credentials and a fresh TOTP or recovery code. For `enrollmentRequired: true`, request a fresh password reset email to restart interrupted setup. No login response contains an authenticator seed.
3. On `signedIn: true`, the service sets an opaque HttpOnly, SameSite=Lax cookie valid for the configured session lifetime (two hours by default). HTTPS uses the Secure, host-only `__Host-ferrulatch` cookie. Loopback HTTP uses `ferrulatch`.
4. On each protected request, have your backend forward only that cookie to the trusted FerruLatch service at `GET /api/auth/me`. Fail closed on errors. Use the returned UUID to load local permissions. Never trust a user ID supplied by the frontend.

## HTTP API

Routes below are relative to `/api/auth`. POST accepts JSON and requires an Origin exactly matching PUBLIC_ORIGIN. Send an empty JSON object for logout. Success responses wrap results in `data`. Errors have non-2xx status. Never log bodies or cookies.

| Method | Route | Request or result |
| --- | --- | --- |
| GET | /policy | Public form settings only. Returns registrationOpen, passwordMinChars and passwordMaxBytes. |
| POST | /signup | email. Generic acknowledgment even when closed. Repeat to resend when open. |
| POST | /forgot-password | email. Generic acknowledgment. |
| POST | /verify, /reset-password | token and password. Returns updated and enrollment (grant and secret), or null enrollment on reset with confirmed MFA. |
| POST | /mfa/confirm | grant and new code. Sets a session cookie and returns signedIn and eight recovery codes. |
| POST | /login | email, password and optional code. Returns enrollmentRequired, mfa challenge or signedIn. |
| POST | /mfa/replace | Session, password and current TOTP or unused recovery code. Returns a replacement grant and secret. |
| POST | /mfa/replace/confirm | Same session, grant and new code. Replaces the authenticator and recovery codes, revokes all sessions and returns replaced and eight codes. Sign in again. |
| POST | /mfa/recovery-codes | Session, password and fresh TOTP. Invalidates previous recovery codes and pending replacement. Returns eight new codes. |
| GET | /me | id, email and mfa, or HTTP 401. |
| GET | /sessions | Session IDs, issue and expiry times, current flag. |
| POST | /revoke | id of a session belonging to this account. |
| POST | /logout, /logout-all | Revoke the current or all sessions. |

Signup and password reset acknowledge the request without revealing eligibility or confirming delivery. For eligible requests the API commits a one-use link and an encrypted PostgreSQL job together. Only the newest link for that address and purpose works, for up to 15 minutes. Avoid automatic resends.

Unauthenticated probes are `GET /health/live` and `GET /health/ready`. Default limits per ten-minute window are 150 POST requests per peer, 12 sign-in attempts per email, five combined mail requests per email and eight redemption attempts per token. A sign-in with MFA uses two requests. MFA confirmation allows eight attempts per grant and changes allow eight attempts per account per ten minutes.

**MFA recovery.** A replacement keeps the original factor active until confirmation. A recovery code used to start replacement is spent immediately. Starting another replacement invalidates the first grant. Ending the initiating session cancels the grant. A password reset invalidates pending setup and all sessions, preserves confirmed factors and only restarts setup for an unfinished account.

If the confirmation response is lost, try signing in with the newly configured authenticator. Regenerate codes with the password and a fresh TOTP after sign-in. If all factors and recovery codes are lost, access remains closed. There is no email-only bypass. Enrollment, replacement, recovery-code use, regeneration and password reset each queue an encrypted security notice.

### Authentication failures

API failures return JSON such as `{"code":"sign_in_required","message":"Sign in required"}`. Branch on the HTTP status and `code`. The human-readable `message` may change. Responses use `Cache-Control: no-store`, including requests rejected before the handler runs.

| HTTP | Code | Application behavior |
| --- | --- | --- |
| 400 | `invalid_request`, `invalid_email`, `invalid_password` | Correct the JSON, session ID or form input. |
| 400 | `invalid_link` | Request another verification or reset email. |
| 401 | `invalid_credentials` | Prompt for credentials again. The same response covers password and MFA failures. |
| 401 | `sign_in_required` | Treat the session as unauthenticated. |
| 403 | `invalid_origin` | Check the single Origin header and proxy configuration. |
| 404, 405 | `not_found`, `method_not_allowed` | Check the API path and method. |
| 413, 415 | `payload_too_large`, `unsupported_media_type` | Limit JSON to 4096 bytes and send `Content-Type: application/json`. |
| 429 | `rate_limited` | Wait at least the number of seconds in `Retry-After`. |
| 503 | `unavailable` | Deny protected access and report temporary unavailability. Preserve the cookie. |

Session validation requires exactly one cookie with the configured name and 43 unpadded base64url characters. Duplicate or malformed session values and comma-folded Cookie fields are rejected. Preserve separate cookie pairs with semicolons. Logout with no session cookie still clears the cookie. A timeout can occur after a write commits, so avoid automatically replaying POST requests.

## Deployment contract

The root Compose project and CLI are for loopback development. Use the [production profile and deployment guide](deploy/production/README.md) for an isolated staging rehearsal. The service remains alpha. External HTTPS deployments must now set `FERRULATCH_ENV=production` for all commands and provision separate roles before upgrading.

Build with `docker build -t ferrulatch:local .`. Run `migrate` once per database before a new deployment. The default `serve` command listens on port 8080. Run `worker` continuously for email. Each command uses its own DATABASE_URL in production. See the [mail runbook](deploy/production/MAIL.md) for upgrades, retries and `mail-status`. Migrations are embedded in the image and expect a dedicated PostgreSQL database.

| Environment variable | Required value |
| --- | --- |
| FERRULATCH_ENV | `development` (default, loopback web origins only) or `production` (external HTTPS and authenticated SMTP). |
| DATABASE_URL | PostgreSQL connection URL. Production enforces verified TLS with hostname verification. |
| DATABASE_CA_FILE | PostgreSQL CA certificate path for private issuers. The production profile mounts this file. |
| PEER_POST_LIMIT | Positive POST limit per socket peer per ten minutes. Defaults to 150. Raise only behind a private, rate-limiting gateway in production. |
| PUBLIC_ORIGIN | Exact HTTPS origin with no trailing slash. HTTP allowed only on localhost or 127.0.0.1. |
| FERRULATCH_VERIFY_PATH, FERRULATCH_RESET_PATH | Required for production API and migration. See [application email pages](#application-email-pages). |
| FERRULATCH_KEY | Existing unpadded base64url 32-byte MFA key (version 1), or a single-line JSON array of versioned keys. |
| FERRULATCH_MAIL_KEY | Independent random 32-byte key in unpadded base64url, shared by API and worker. The first in a comma-separated list encrypts new jobs. |
| FERRULATCH_VERIFY_ALTERNATES, FERRULATCH_RESET_ALTERNATES | Optional lists of approved paths in the [production profile](deploy/production/README.md). |
| SMTP_TEST_TO | Optional fixed diagnostic inbox for the production worker. |
| SMTP_FROM, SMTP_HOST | Sender address and SMTP hostname. Only the worker uses SMTP settings. |
| SMTP_MODE | starttls for authenticated submission on port 587. capture on port 1025 is limited to loopback origins. |
| SMTP_USERNAME, SMTP_PASSWORD | Required for starttls. |

For DATABASE_URL, FERRULATCH_KEY, FERRULATCH_MAIL_KEY, SMTP_USERNAME and SMTP_PASSWORD, set either the variable or its `_FILE` companion. The production profile mounts separate secret files. Restart after changing credentials.

The library in [src/lib.rs](src/lib.rs) handles Argon2id credentials, hashed session and link tokens, PostgreSQL transactions and [encrypted TOTP factors](src/factor.rs). The [HTTP adapter](src/http.rs) sets cookie and MFA policy. The [schema](migrations/0001_auth.sql) contains no application roles. See [operating limits](SECURITY.md) before deploying.

## MFA key rotation

The [rotation runbook](deploy/production/KEY_ROTATION.md) covers the reader-first upgrade, writer activation, resumable batches, verification, rollback and backup recovery. Existing installations must run the new migration with the original key still available to the API. Migration labels legacy factors as version 1 without rewriting ciphertext. The database stores the active version number and encrypted check records. Keep actual key material in a separate secret store.

| Operator command | Purpose |
| --- | --- |
| `key-status` | Report factor counts, active version and remaining rows. |
| `activate-key ID` | Switch new enrollments to a version already loaded by readers. |
| `rotate-keys [BATCH_SIZE]` | Commit one batch of 1–1000 factors, default 100. Repeat until status reports zero remaining. |
| `verify-keys` | Verify all factors in a read-only snapshot and report counts by version. |

## License

FerruLatch is available under either the [MIT License](LICENSE-MIT) or [Apache License 2.0](LICENSE-APACHE), at your option. Dependencies retain their own licenses. See [Cargo.lock](Cargo.lock) for exact versions.
