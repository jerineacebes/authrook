# FerruLatch CLI

Use one project per trusted local development directory. Run with Node 22.13+ or 24+, Docker and Compose v2 with `--wait`. Use synthetic accounts. For staging with external PostgreSQL and SMTP use the matching [production bundle](https://github.com/jerineacebes/ferrulatch/releases).

## One-command local setup

Run `npm run dev` in the FerruLatch source checkout to build and launch the complete example. From another directory with the matching CLI archive installed and a matching locally built image, choose one of the following commands.

~~~sh
npx ferrulatch start --studio --image ferrulatch:local
npx ferrulatch start --studio --demo --samples --image ferrulatch:local
~~~

Either command can initialize a new project. Pick the demo option on the first run if you want to test the example application. Once initialized, `npx ferrulatch start` reuses the project's settings. The current published alpha predates this feature. The CLI accepts `--port`, `--mail-port`, `--studio-port`, `--demo-port` and `--subnet` on first launch. Defaults are 8080, 8025, 9443 and 3000. The source launcher searches for available ports when defaults are busy. Use `npm run dev -- --demo-port 3500` to choose one explicitly. The demo requires its own `http://localhost:<demo-port>` origin and default email paths. Use a fresh directory for an existing project with different settings.

**Demo.** The example uses the packaged browser SDK for signup, email verification, MFA, login, sign-out and password reset. It serves only static app assets and forwards `/api/auth/` to Core. Use the printed localhost URL and the linked Mailpit inbox. The Studio link appears only while enabled. Opening a verification or reset page removes the token from the address bar. Submit the form to redeem it. Do not share a cookie host with untrusted applications.

**Samples.** With the demo running, `npx ferrulatch samples` creates any initial samples and prints the credentials and current single-use codes. Use a private terminal. Rerun for a new code after 30 seconds. `--samples` requests initial seeding without printing credentials. Both users enroll via local email and TOTP. Enrollment requires open registration. Credentials and TOTP keys for these disposable identities live in `.ferrulatch/samples.json` outside the served files. Restarting does not restore a deleted user or undo a password or MFA change. The original sample credentials may then stop working. Use a new directory for an entirely fresh project.

## Install Core

Install the CLI archive from the same release as the image and SDKs. From a source checkout, build `docker build -t ferrulatch:local .` and run `npm run packaging`. In your application install the resulting `dist/ferrulatch-<version>.tgz` as a development dependency. Add `--image ferrulatch:local` to the init and upgrade commands for that local build.

~~~sh
npx ferrulatch init --origin http://localhost:3000 --verify-path /verify-email --reset-path /reset-password
npx ferrulatch start
npx ferrulatch status
~~~

Route `/api/auth/*` from your application origin to `http://127.0.0.1:8080`. Host both email pages yourself. Strip the fragment before loading third-party scripts and submit the one-use token only after user action. Open Mailpit at `http://127.0.0.1:8025`. Do not share the cookie host with other applications, even on other ports.

- `init` creates `.ferrulatch` once. Back up this private directory and the database separately. Keep the project name, database password, image reference and independent MFA and mail keys. The CLI ignores conflicting shell overrides. Keep generated assignments literal. For a rotated MFA keyring enclose compact JSON in single quotes. Mail keys are comma-separated, writer first.
- Optional flags include `--port 8080`, `--mail-port 8025`, `--subnet 10.234.10.0/24` and `--image` with a trusted versioned tag or digest. Use an unused subnet if Docker has exhausted its address pools. Without `--origin` the CLI uses localhost on the API port. Choose the actual frontend origin for headless email flows.
- `start` checks image compatibility, applies outstanding migrations, starts services and checks readiness. `stop` preserves the database. `migrate` stops services and leaves them stopped after migration. Use `start` to resume. `logs` shows recent service output. If a process was interrupted, verify its PID in `.ferrulatch/operation.lock` is no longer active before removing a stale lock.

## Compatibility profiles

The default remains `ferrulatch`. Use the matching CLI archive and local image from this checkout to try AuthRook in an empty directory.

~~~sh
npx ferrulatch start --profile authrook --studio --demo --image ferrulatch:local
~~~

`init --profile authrook` also works. It selects `.authrook/`, an `authrook-` project name and AuthRook cookies. Use that directory wherever these instructions mention `.ferrulatch/`. The CLI requires an image with profile support. On later runs omit the flag. Never rename or duplicate an installed directory. If both directories exist or settings are incomplete, restore a single complete project from backup.

Upgrade existing projects in place with their original settings, database, TLS files and Docker context. Keep the old image available under its original tag or digest. For a locally built candidate use a **different tag** from the running image.

~~~sh
npx ferrulatch preflight --image ferrulatch:candidate
npx ferrulatch upgrade --image ferrulatch:candidate
~~~

The CLI records the project, volume, network and cookie profile in `storage.json`. Existing installations keep FerruLatch cookies. Each supported setting can use either `AUTHROOK_` or `FERRULATCH_` once. Never set both spellings or combine a key and its `_FILE` form. Relative key files resolve inside the project directory. Local Compose receives the resulting key values. Keep file contents available and unchanged during an upgrade or rollback. Use the production bundle for mounted secrets.

Keep the entire project private. The temporary candidates, `transition.json` and `previous.json` can contain credentials. After an interruption check the PID in `operation.lock` and remove that lock only after the process has stopped. Run `npx ferrulatch start` to finish a pending file transition. Do not edit the journal, reinitialize or regenerate keys. If the CLI reports unexpected file changes, restore the original project files before retrying.

## Optional Studio

Use a dedicated `studio.localhost` host resolving to loopback. `start --studio` and `studio enable` reuse existing certificates. If none exist, the CLI uses an existing mkcert authority or generates a 30-day self-signed certificate in an isolated Docker container. Automatic certificates renew on start within one day of expiry. The CLI does not install a CA or alter system trust. Confirm trust before entering credentials. With the self-signed fallback, explicitly trust the project certificate `.ferrulatch/tls/cert.pem` in your dedicated test client or supply your own trusted pair as below. Never share a private key. Custom certificates need that exact DNS subject alternative name and an unencrypted matching PEM key.

For interactive onboarding open the printed `/setup` URL. A private interactive terminal can issue the initial ticket automatically when no owner or pending setup exists. Otherwise run `npx ferrulatch studio bootstrap`. Each new ticket supersedes any previous ticket and pending enrollment. Enter it within ten minutes. Add the displayed key to a TOTP authenticator and finish within five minutes. Keep the eight recovery codes offline and wait for a fresh code before signing in. The setup page is available only on the local Studio gateway. The following manual certificate and API workflow remains available.

~~~sh
npx ferrulatch studio enable --port 9443 --cert /private/studio.pem --key /private/studio-key.pem
npx ferrulatch studio bootstrap
~~~

Only the HTTPS gateway publishes a loopback port. The private listener has its own database login, encryption key and cookie. The CLI copies the TLS pair to `.ferrulatch/tls`. Run enable again with both files to replace them. The development relay captures synthetic tests at `studio-probe@example.test` in Mailpit.

1. Bootstrap prints a single ten-minute ticket to your terminal. Keep it private. Use a trusted HTTPS client to POST `{"ticket":"…"}` to `https://studio.localhost:9443/api/admin/setup`. Send JSON and the exact `Origin: https://studio.localhost:9443` header. Keep the returned grant and authenticator secret in memory.
2. Enroll a six-digit, 30-second SHA-1 authenticator. POST `grant`, `password` (at least 20 characters) and `code` to `/api/admin/confirm` on that origin. Store all eight recovery codes offline. Open the dashboard and sign in with a fresh code.
3. `studio recovery` issues a recovery ticket for use with an offline code. `studio revoke` invalidates all administrator sessions and pending proofs. See the [owner procedure](https://github.com/jerineacebes/ferrulatch/blob/main/deploy/production/STUDIO.md).
4. `studio disable` removes the gateway and API, revokes administrator access and disables the Studio database login. Core stays available. Keep the owner and keys for `studio enable`, which reuses the saved port and TLS files. Disabling Studio does not unenroll the owner.

## Upgrade

1. Back up the database and `.ferrulatch`. Install the matching CLI and SDKs. Keep the application running at its existing origin. For a pre-headless installation, specify its new application origin. Publish verification and reset pages before cutover.
2. Run the following commands with the same flags. Preflight validates the settings and makes token-free GET requests to both application pages. Each must return HTML with status 200 and no redirect. Test each page’s SDK behavior separately. Upgrade repeats the checks, verifies the candidate image and renders the Compose configuration before stopping services.

~~~sh
npx ferrulatch preflight --origin http://localhost:3000 --verify-path /verify-email --reset-path /reset-password
npx ferrulatch upgrade --origin http://localhost:3000 --verify-path /verify-email --reset-path /reset-password
~~~

3. Notify users before the first PR 5 cutover. Migrations 0004 and 0005 remove unconfirmed legacy factors, pending grants, older signup and reset links and linked deliveries. Request fresh emails afterward. Existing confirmed users keep their factors. Repeat upgrades preserve current links. Keep previous page handlers available until recent links expire.
4. Check `status`, `logs`, both email flows and a confirmed login. Original, outbox and headless stock templates retain their subnet. For installations already migrated to headless authentication, an origin change requires a separate mail queue cutover. A custom Compose file requires manual review. Restore a missing outbox key from backup. Only the original pre-outbox template receives a new mail key.

## Rollback

Run `npx ferrulatch rollback` for the previous compatible image. Retain its exact local image and tag. The checkpoint stores the previous running image ID and migration checksums. Each rollback restores the saved settings, stock templates and prior checkpoint. The project, active configuration, routing, cookie profile and migration level must still match the checkpoint. It preserves the current database, revocations, administrator state and keys. An incompatible schema, changed image or pre-headless release blocks rollback.

If deployment fails after the target settings are written, repair the dependency and run `start`. For an incompatible migration deploy a compatible forward fix. Never restart old issuers or blindly restore an older database. Follow the [restore procedure](https://github.com/jerineacebes/ferrulatch/blob/main/deploy/production/ACCOUNTS.md#deletion-and-restore) for disaster recovery.
