# Local development

## Try Core, Studio and the demo locally

From this checkout, use Node.js 22.13+ on the 22.x line or Node.js 24+ and Docker Compose v2 on Linux amd64 containers.

~~~sh
npm run dev
~~~

The command builds the current source, creates a private `.authrook` project, applies migrations and starts Core, PostgreSQL, Mailpit, a mail worker, Studio and a separate example application. It creates two synthetic accounts with real MFA. On first use the launcher selects available loopback ports. Read the actual addresses in the terminal. An existing root Compose stack and its database stay separate.

1. Open the demo (normally [localhost:3000](http://localhost:3000)). Run `npm run samples` in a private terminal for the sample email addresses, passwords and current authenticator codes. Use one code per sign-in. For your own synthetic account, select **Create account**, open the verification email in the linked Mailpit inbox and complete MFA. Try sign-out and password reset.
2. Open the printed Studio setup URL (normally [studio.localhost:9443/setup](https://studio.localhost:9443/setup)). Use the terminal ticket, or run `npm run studio:bootstrap` for a new one. Enter the setup key in an authenticator, set a 20+ character password, confirm a code and store the eight recovery codes offline. Sign in with the next code.
3. Inspect users, revoke a demo session or change signup policy. Run `npm run stop` to stop this project and retain its data. Rerun `npm run dev` to resume. To keep Studio off after disabling it, use `node packages/cli/bin.js start` instead.

See the [CLI guide](../packages/cli/README.md#one-command-local-setup) for TLS trust, standalone CLI commands and custom ports. Keep `.authrook` private. Only use synthetic identities in the demo. Development cookies are shared across ports on the same host, so use a dedicated browser profile and avoid unrelated localhost apps. The demo runs as an optional client and never adds forms to Core or the production bundle.

## Core smoke test

Install Docker with Compose and Node.js 22.13+ on the 22.x line or Node.js 24+ for the local setup and test scripts. No host Rust installation is required.

~~~sh
node init.mjs
docker compose build auth
docker compose up --no-build --wait
node tests/smoke.mjs
~~~

The initializer writes random credentials to a private .env once. Keep this file for subsequent starts. Compose runs the migration job before starting the API and email worker. The test creates a random account in this local database and exercises actual mail delivery to [Mailpit](http://localhost:8025), TOTP enrollment, replay protection, recovery, session revocation and rate limits. Expect a PASS line. Stop with `docker compose down` to retain PostgreSQL data.

Root Compose and CLI projects use separate databases. The initializer pins an independent project name in the root `.env`. Before moving the checkout, back up that file and the database, then verify the recorded project and its volume with `node init.mjs --pin-project`.

The API listens at [localhost:8080](http://localhost:8080/health/ready). Set AUTH_PORT and MAIL_PORT in the shell for both Compose and the test process to change ports. If Docker has no available network pool, configure an unused subnet in a local compose.override.yaml.

## Try registration

~~~sh
curl -X POST http://localhost:8080/api/auth/signup \
  -H 'Origin: http://localhost:8080' \
  -H 'Content-Type: application/json' \
  -d '{"email":"demo@example.test"}'
~~~

For local API testing, use the token after `#` in the Mailpit message with `verify` or `resetPassword` in the [client example](../packages/client/README.md). Use the matching SDK from this checkout. Use `getPolicy()` to check the current minimum (15 characters by default). New passwords must fit within 512 UTF-8 bytes and pass the local common-password check. Links expire after 15 minutes. Registration creates a user only after mailbox verification. Password reset revokes existing sessions and outstanding links and retains confirmed MFA.
