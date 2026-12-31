# FerruLatch

Self-hosted email and authenticator sign-in for one application at a time. FerruLatch runs as a Rust HTTP service with PostgreSQL. Deploy the same image separately for each project, with its own origin, database and encryption key.

**Alpha** · MIT OR Apache-2.0 · [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md)

This is an experimental service for evaluation. It has not been independently audited. The included Compose project is for local development with synthetic accounts.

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

The initializer writes random credentials to a private .env once. Keep this file for subsequent starts. Compose runs the migration job before starting the API. The test creates a random account in this local database and exercises actual mail delivery to [Mailpit](http://localhost:8025), TOTP enrollment, replay protection, recovery, session revocation and rate limits. Expect a PASS line. Stop with `docker compose down` to retain PostgreSQL data.

The API listens at [localhost:8080](http://localhost:8080/health/ready). Set AUTH_PORT and MAIL_PORT in the shell for both Compose and the test process to change ports. If Docker has no available network pool, configure an unused subnet in a local compose.override.yaml.

## Try registration

~~~sh
curl -X POST http://localhost:8080/api/auth/signup \
  -H 'Origin: http://localhost:8080' \
  -H 'Content-Type: application/json' \
  -d '{"email":"demo@example.test"}'
~~~

Open the message in Mailpit. The link opens a built-in password form. Choose at least 15 characters (maximum 512 UTF-8 bytes). Links expire after 15 minutes. Registration creates a user only after mailbox verification. Password reset revokes existing sessions and outstanding links and retains confirmed MFA.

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

1. Call signIn with email and password. A response containing `mfa: true` is a challenge. No session exists yet. When secret is present, show the Base32 key privately for enrollment in an authenticator app using SHA-1, six digits and a 30-second period.
2. Call signIn again with the credentials and the current authenticator code. The first successful enrollment returns eight one-use recovery codes. Display them once for offline storage. A recovery code can replace a TOTP on subsequent logins.
3. On `signedIn: true`, the service sets an opaque HttpOnly, SameSite=Lax cookie valid for two hours. HTTPS uses the Secure, host-only `__Host-ferrulatch` cookie. Loopback HTTP uses `ferrulatch`.
4. On each protected request, have your backend forward only that cookie to the trusted FerruLatch service at `GET /api/auth/me`. Fail closed on errors. Use the returned UUID to load local permissions. Never trust a user ID supplied by the frontend.

## HTTP API

Routes below are relative to `/api/auth`. POST accepts JSON and requires an Origin exactly matching PUBLIC_ORIGIN. Send an empty JSON object for logout. Success responses wrap results in `data`. Errors have non-2xx status. Never log bodies or cookies.

| Method | Route | Request or result |
| --- | --- | --- |
| POST | /signup | email. Generic acknowledgment. Repeat to resend. |
| POST | /forgot-password | email. Generic acknowledgment. |
| GET | /verify, /reset-password | Built-in password forms. Email tokens arrive in the URL fragment. |
| POST | /verify, /reset-password | token and password. Single-use and purpose-bound. |
| POST | /login | email, password and optional code. Challenge or authenticated session. |
| GET | /me | id, email and mfa, or HTTP 401. |
| GET | /sessions | Session IDs, issue and expiry times, current flag. |
| POST | /revoke | id of a session belonging to this account. |
| POST | /logout, /logout-all | Revoke the current or all sessions. |

Unauthenticated probes are `GET /health/live` and `GET /health/ready`. Limits per ten-minute window are 150 POST requests per peer, 12 sign-in attempts per email, five combined mail requests per email and eight redemption attempts per token. A sign-in with MFA uses two requests.

## Deployment contract

Build with `docker build -t ferrulatch:local .`. The non-root image has two commands. Run `migrate` once per database before a new deployment. The default `serve` command listens on port 8080. Both use DATABASE_URL. Migrations are embedded in the image and expect a dedicated PostgreSQL database.

| Environment variable | Required value |
| --- | --- |
| DATABASE_URL | PostgreSQL connection URL. Use verified TLS for remote servers. |
| PUBLIC_ORIGIN | Exact HTTPS origin with no trailing slash. HTTP allowed only on localhost or 127.0.0.1. |
| FERRULATCH_KEY | Unique random 32-byte MFA key, base64url without padding. Preserve across upgrades. |
| SMTP_FROM, SMTP_HOST | Sender address and SMTP hostname. |
| SMTP_MODE | starttls for authenticated submission on port 587. capture on port 1025 is limited to loopback origins. |
| SMTP_USERNAME, SMTP_PASSWORD | Required for starttls. |

The library in [src/lib.rs](src/lib.rs) handles Argon2id credentials, hashed session and link tokens, PostgreSQL transactions and [encrypted TOTP factors](src/factor.rs). The [HTTP adapter](src/http.rs) sets cookie and MFA policy. The [schema](migrations/0001_auth.sql) contains no application roles. See [operating limits](SECURITY.md) before deploying.

## License

FerruLatch is available under either the [MIT License](LICENSE-MIT) or [Apache License 2.0](LICENSE-APACHE), at your option. Dependencies retain their own licenses. See [Cargo.lock](Cargo.lock) for exact versions.
