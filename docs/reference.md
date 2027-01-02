# Integration and operations reference

[Local setup](local.md) · [Email pages](#application-email-pages) · [Sign-in flow](#connect-an-application) · [HTTP API](#http-api) · [Configuration](#deployment-contract) · [Key rotation](#mfa-key-rotation)

## Application email pages

The local stack runs the API, worker, database and Mailpit. To open the links interactively, serve both pages in your application and proxy `/api/auth/*` to Core. The smoke test reads the messages and calls the API directly.

| Setting | Example local value | Purpose |
|---|---|---|
| `PUBLIC_ORIGIN` | `http://localhost:3000` | Exact frontend origin, shared by API and worker. Defaults to the local API origin in the demo. |
| `AUTHROOK_VERIFY_PATH` | `/verify-email` | Signup page. This is the development default. |
| `AUTHROOK_RESET_PATH` | `/reset-password` | Recovery page. This is the development default. |

Set both paths explicitly in production. Use distinct absolute paths up to 512 ASCII bytes with slash-separated segments containing letters, digits, dots, hyphens, underscores or tildes. Empty and dot-only navigation segments, encoded characters, query strings, fragments, full URLs and the reserved prefixes `/api/auth`, `/health` and `/metrics` are rejected. Request fields cannot override these destinations.

A signup email opens `http://localhost:3000/verify-email#<token>` with these settings. The application calls [captureEmailLink](../packages/client/README.md) immediately, asks for a password and posts the proof to Core only after the user submits. Opening the page does not spend the link. Old form GET routes return JSON 405 and the retired form script returns JSON 404.

## Connect an application

Route `/api/auth/*` under your application's origin to AuthRook. Your application supplies the login screen. It owns profiles, roles and permissions. The example below uses the browser's same-origin cookie handling.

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

1. Use the [headless client guide](../packages/client/README.md) to capture email proofs and confirm enrollment. Required signup returns a setup key and a one-use grant. Other modes return null enrollment and the user signs in. Keep grants in memory. Only confirmation returns eight recovery codes.
2. Submit email and password once. For an MFA challenge submit its token and code to login/confirm. A combined login can submit all three values together. For enrollmentRequired, request a dedicated link and verify with the existing password. Its fragment starts with `enroll.` on the configured primary verification page. Strip that prefix before submitting the token. Confirm setup before granting access.
3. On `signedIn: true`, the service sets an opaque HttpOnly, SameSite=Lax cookie valid for the configured session lifetime (two hours by default). HTTPS uses the Secure, host-only `__Host-authrook` cookie. Loopback HTTP uses `authrook`.
4. On each protected request, have your backend forward only that cookie to the trusted AuthRook service at `GET /api/auth/me`. Fail closed on errors. Use the returned UUID to load local permissions. Never trust a user ID supplied by the frontend.

## HTTP API

Routes below are relative to `/api/auth`. POST accepts JSON and requires an Origin exactly matching PUBLIC_ORIGIN. Send an empty JSON object for logout. Success responses wrap results in `data`. Errors have non-2xx status. Never log bodies or cookies.

| Method | Route | Request or result |
| --- | --- | --- |
| GET | /policy | Public form settings only. Returns registrationOpen, passwordMinChars and passwordMaxBytes. |
| POST | /signup | email. Generic acknowledgment even when closed. Repeat to resend when open. |
| POST | /forgot-password | email. Generic acknowledgment. |
| POST | /verify, /reset-password | token and password. Returns updated and enrollment (grant and secret), or null if first enrollment is unnecessary. |
| POST | /mfa/request | email. Generic acknowledgment for first enrollment. |
| POST | /mfa/verify | Dedicated token and current password. Returns updated and enrollment. |
| POST | /login/confirm | Challenge token as token and authenticator or recovery code. Returns signedIn, user and empty codes. |
| POST | /mfa/confirm | grant and new code. Sets a session cookie and returns signedIn, user and eight recovery codes. |
| POST | /login | email, password and optional code. Returns enrollmentRequired, mfa with challenge, or signedIn with user and empty codes. |
| POST | /mfa/replace | Session, password and current TOTP or unused recovery code. Returns a replacement grant and secret. |
| POST | /mfa/replace/confirm | Same session, grant and new code. Replaces the authenticator and recovery codes, revokes all sessions and returns replaced and eight codes. Sign in again. |
| POST | /mfa/recovery-codes | Session, password and fresh TOTP. Invalidates previous recovery codes and pending replacement. Returns eight new codes. |
| GET | /me | id, email and session mfa boolean, or HTTP 401. |
| GET | /sessions | Session IDs, issue and expiry times, current flag. |
| POST | /revoke | id of a session belonging to this account. |
| POST | /logout, /logout-all | Revoke the current or all sessions. |

Signup, first enrollment and password reset acknowledge the request without revealing eligibility or confirming delivery. For eligible requests the API commits a one-use link and an encrypted PostgreSQL job together. Only the newest link for that address and purpose works, for up to 15 minutes. Avoid automatic resends.

Unauthenticated probes are `GET /health/live` and `GET /health/ready`. Default limits per ten-minute window are 150 POST requests per peer, 12 sign-in attempts per email, five combined mail requests per email and eight redemption attempts per token. Combined login uses one request. Separate screens use two. A challenge expires after five minutes and permits five attempts. MFA confirmation allows eight attempts per grant and changes allow eight attempts per account per ten minutes.

**MFA recovery.** A replacement keeps the original factor active until confirmation. A recovery code used to start replacement is spent immediately. Starting another replacement invalidates the first grant. Ending the initiating session cancels the grant. A password reset invalidates pending setup and all sessions, preserves confirmed factors and only restarts setup for an unfinished account when MFA is required.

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

The root Compose project and CLI are for loopback development. Use the [production profile and deployment guide](../deploy/production/README.md) for an isolated staging rehearsal. Use synthetic accounts while production readiness remains under review. External HTTPS deployments must now set `AUTHROOK_ENV=production` for all commands and provision separate roles before upgrading.

Build with `docker build -t authrook:local .`. Run `migrate` once per database before a new deployment. The default `serve` command listens on port 8080. Run `worker` continuously for email. Each command uses its own DATABASE_URL in production. See the [mail runbook](../deploy/production/MAIL.md) for upgrades, retries and `mail-status`. Migrations are embedded in the image and expect a dedicated PostgreSQL database.

| Environment variable | Required value |
| --- | --- |
| AUTHROOK_ENV | `development` (default, loopback web origins only) or `production` (external HTTPS and authenticated SMTP). |
| DATABASE_URL | PostgreSQL connection URL. Production enforces verified TLS with hostname verification. |
| DATABASE_CA_FILE | PostgreSQL CA certificate path for private issuers. The production profile mounts this file. |
| PEER_POST_LIMIT | Positive POST limit per socket peer per ten minutes. Defaults to 150. Raise only behind a private, rate-limiting gateway in production. |
| AUTHROOK_DB_MAX_CONNECTIONS | Core database pool per replica, 1–256, default 12. Other commands retain their own pools. |
| AUTHROOK_PASSWORD_CONCURRENCY | Concurrent password jobs per Core replica, 1–64, default 4. Exhaustion returns HTTP 503 without queueing more hashes. |
| PUBLIC_ORIGIN | Exact HTTPS origin with no trailing slash. HTTP allowed only on localhost or 127.0.0.1. |
| AUTHROOK_VERIFY_PATH, AUTHROOK_RESET_PATH | Required for production API and migration. See [application email pages](#application-email-pages). |
| AUTHROOK_KEY | Existing unpadded base64url 32-byte MFA key (version 1), or a single-line JSON array of versioned keys. |
| AUTHROOK_MAIL_KEY | Independent random 32-byte key in unpadded base64url, shared by API and worker. The first in a comma-separated list encrypts new jobs. |
| AUTHROOK_VERIFY_ALTERNATES, AUTHROOK_RESET_ALTERNATES | Optional lists of approved paths in the [production profile](../deploy/production/README.md). |
| SMTP_TEST_TO | Optional fixed diagnostic inbox for the production worker. |
| SMTP_FROM, SMTP_HOST | Sender address and SMTP hostname. Only the worker uses SMTP settings. |
| SMTP_MODE | starttls for authenticated submission on port 587. capture on port 1025 is limited to loopback origins. |
| SMTP_USERNAME, SMTP_PASSWORD | Required for starttls. |

For DATABASE_URL, AUTHROOK_KEY, AUTHROOK_MAIL_KEY, SMTP_USERNAME and SMTP_PASSWORD, set either the variable or its `_FILE` companion. The production profile mounts separate secret files. Restart after changing credentials.

### Core capacity

Set these optional limits on the Core process before startup. Budget connections across all replicas, including overlapping deployments, workers, Studio and maintenance. Allow up to 64 MiB of password working memory per active slot for supported legacy hashes, plus process overhead. Measure CPU and memory under load before increasing concurrency. Changing these limits does not change password hashing parameters or sign-in rate limits.

Core allows one second to acquire a database connection. The session lookup for `GET /api/auth/me` has a 2.5-second overall deadline including queue and pool waits, inside the default three-second server SDK timeout. Treat HTTP 503 as temporary unavailability. Deny protected access until a fresh lookup succeeds. Do not reuse a cached identity or automatically repeat writes.

Each Core replica runs one `/me` lookup directly at a time. A separate reader groups overlapping requests into PostgreSQL statements of up to 32 lookups without waiting to fill a group. It borrows a pool connection for up to eight consecutive statements, releasing it when the queue empties. A slow query can delay other queued reads. When all 128 waiting slots are full, additional queued requests receive HTTP 503.

Every lookup uses a fresh statement snapshot. A request received after revocation commits cannot join an earlier query or reuse its result. Writes continue to authorize inside their own transactions.

The library in [src/lib.rs](../src/lib.rs) handles Argon2id credentials, hashed session and link tokens, PostgreSQL transactions and [encrypted TOTP factors](../src/factor.rs). The [HTTP adapter](../src/http.rs) sets cookie and MFA policy. The [schema](../migrations/0001_auth.sql) contains no application roles. See [operating limits](../SECURITY.md) before deploying.

## MFA key rotation

The [rotation runbook](../deploy/production/KEY_ROTATION.md) covers the reader-first upgrade, writer activation, resumable batches, verification, rollback and backup recovery. The database stores the active version number and encrypted check records. Keep actual key material in a separate secret store.

| Operator command | Purpose |
| --- | --- |
| `key-status` | Report factor counts, active version and remaining rows. |
| `activate-key ID` | Switch new enrollments to a version already loaded by readers. |
| `rotate-keys [BATCH_SIZE]` | Commit one batch of 1–1000 factors, default 100. Repeat until status reports zero remaining. |
| `verify-keys` | Verify all factors in a read-only snapshot and report counts by version. |
