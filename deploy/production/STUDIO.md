# Private administrator access

Studio supports **one owner per deployment**. It runs independently of application sign-in. After sign-in use the [private management API](MANAGEMENT.md). The [operator commands](ACCOUNTS.md) remain available with Studio offline.

## Install or upgrade

1. Run the [production setup](README.md). For an existing installation, a database administrator runs [admin-role.sql](admin-role.sql) once before grants. New installations receive the role in [bootstrap.sql](bootstrap.sql). Apply migrations through [0013](../../migrations/0013_dashboard.sql) and rerun [grants.sql](grants.sql). Core-only deployments also need the role for grants. Leave its password unset and omit the overlay until enabling administrator access.
2. For Studio, provision an independent password with the database administrator and put the certificate-verified database URL for `authrook_admin` in `admin_url`. The listener can manage the Studio identity, proofs and sessions and append allowlisted events. It can access application data through restricted management functions. It cannot read application tables directly or mint bootstrap tickets. The operator can issue tickets and revoke sessions but has no direct access to Studio tables.
3. Generate an independent random 32-byte key in unpadded base64url format for `admin_key`. Store it separately from database backups. Do not reuse application MFA or mail keys. The listener checks an enrolled authenticator at startup. An incorrect key stops startup. This version has one administrator key. Core key rotation does not rotate it. Preserve the correct key through backup retention.
4. Provide a separate TLS certificate chain in `admin_chain` and private key in `admin_tls_key`. Keep these files under the same secret manager and permissions model as the [production secrets](README.md#configure-secrets). Use a dedicated HTTPS host such as `https://studio.example.net:9443`. Never put other applications on that host, including other ports. Keep access private via an authenticated tunnel or a restricted management network. Do not publish the API container or forward the public ingress to it.
5. From the repository root, export the production settings and start the optional overlay.

~~~sh
export ADMIN_ORIGIN=https://studio.example.net:9443
docker compose -p myapp-auth -f deploy/production/compose.yaml -f deploy/production/studio.yaml up -d admin-api studio
~~~

The gateway listens on host loopback port 9443. Keep the exact authority and Origin through the tunnel and verify the certificate. The private API listens on port 8081 on a separate container network and needs verified TLS connectivity to PostgreSQL. The public gateway rejects `/api/admin`. Verify a private anonymous `GET /api/admin/me` returns 401 and the same path on public ingress returns 404. To remove Studio, close its gateway and listener, then revoke all outstanding sessions, pending proofs and tickets with the operator job. Keep Core running and preserve the owner record and encryption key.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml -f deploy/production/studio.yaml rm --stop --force studio admin-api
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator admin-revoke
~~~

Confirm revocation succeeded and the private port is closed. Disable the database login with `ALTER ROLE authrook_admin NOLOGIN` while the overlay is absent. To re-enable, restore `LOGIN` and the same key, start the matching overlay and verify that old cookies fail. Do not issue a new bootstrap ticket for an existing owner.

## Use the dashboard

Open the root of `ADMIN_ORIGIN` through the private connection, for example `https://studio.example.net:9443/`. The same private service serves the dashboard and its API. Deploy the current [gateway configuration](studio.conf) with the matching image. Recreate the gateway after configuration changes. The dashboard files are compiled into the Rust executable and served with no caching. The image build bundles Studio with Vite. No Node.js runtime, CDN or additional container is required.

1. For a new installation, [enroll the owner](#enroll-the-first-owner) first. Setup and recovery still use the protected operator and API procedures. Sign in with the owner password and a fresh six-digit authenticator code. Application credentials have no access.
2. Confirm the project in the header matches your application's public host. The overview shows total accounts, current application sessions, confirmed MFA enrollments and sign-in activity. Hover over an hourly bar or focus it with the keyboard for details. Use **Refresh** for a new snapshot. [Metric definitions](MANAGEMENT.md#private-http-contract) explain the reporting window.
3. Use the sidebar or the mobile navigation button to [manage accounts and sessions](#manage-users-and-sessions). Use [Policies and Email](#manage-policies-and-email) to review and apply settings. The appearance switcher follows the system by default and applies to the current tab.
4. Select **Sign out** beside Administrator before leaving a trusted workstation. The dashboard removes private content immediately and signals other same-origin tabs where supported. If revocation cannot be confirmed, reconnect and retry. Use `admin-revoke` if necessary. Closing a tab alone leaves the session valid until revocation or expiry.

Studio clears the dashboard on page exit, hides records in background tabs and rechecks the session on return. It never saves project data or credentials in web storage. It does not poll to keep the session alive. A new sign-in is required after expiry. If the session or service cannot be verified, the dashboard offers sign-in or retry without displaying old records.

## Monitor and troubleshoot

Use **Refresh** to request a new snapshot. Studio avoids background polling so inactive sessions can expire. Monitoring does not change accounts, retry messages or mark alerts resolved.

- **Audit log** searches retained events. Combine a time range, actor, outcome, exact action, subject UUID or decimal event ID. Paste the event ID from an account operation to confirm its result. Expand a row for the UTC timestamp, actor identity, subject and changed policy values. Deleted accounts lose their subject ID. Apply filters again after leaving the page.
- **Email delivery** groups retained jobs by message type. Expand a group to distinguish fresh jobs, active leases, retries due now, scheduled retries, cancellations and terminal failures. Check whether the oldest pending age and queue depth fall after recovery. Reset requests awaiting Core have yet to reach the outbox.
- **System health** shows service heartbeats, pool wait, clock drift, password capacity, cleanup lag and backup reports. Expand an alert for next steps. A healthy sample can come from one replica. Check every instance and verify restores separately. If Studio or PostgreSQL is unreachable, use the [independent checks](MANAGEMENT.md#monitoring-with-studio-offline).

### Investigate a missing email

1. Check the worker heartbeat and missing keys. Recover any required previous keys before retiring them. If a worker stopped mid-send, let its lease expire and check for automatic recovery.
2. Check the latest SMTP result. Temporary failures back off automatically. Permanent rejection, expiry, an invalid payload or exhausted attempts end that job. Correct the underlying problem before requesting a fresh link.
3. From **Email**, run a saved-template test to the operator’s configured inbox and refresh the report. A later successful SMTP attempt clears the relay warning. Check the retained failure counts separately. SMTP acceptance cannot confirm inbox delivery. Check the controlled inbox and provider records for downstream issues.

See the [mail runbook](MAIL.md) and [report definitions](MANAGEMENT.md#studio-monitoring) for retention, thresholds and recovery details.

## Manage policies and email

Open **Policies** for registration, minimum password length, sign-in limit and application session lifetime. The [policy guide](POLICIES.md) explains the ranges and when they take effect. Select **Review changes**, check each old and new value, then **Save changes**. Closing signup invalidates outstanding signup links immediately. Reopening registration requires fresh links.

Open **Email** to inspect the last SMTP result, worker availability and queue. Edit one **Email verification** or **Password reset** message at a time. Choose an approved application path and enter a plain-text subject and message. Put `{{link}}` on a line by itself exactly once. Review the preview before saving. The example uses a nonfunctional fragment. New messages use the saved version. Already queued mail keeps its original destination and copy. Security notices remain fixed.

**Send test** uses the saved version and the worker's configured synthetic inbox. Confirm the preview, then **Refresh** to see the outcome. A queued request only confirms scheduling. A relay acceptance does not establish inbox delivery. See [worker configuration and test states](MAIL.md#templates-and-test-delivery) if testing is disabled or delivery fails.

These changes require recent MFA. If prompted, verify your identity and review the current revision again. Edits live only on the current screen. Navigation, hiding the tab, cancellation or a stale revision can discard unsaved edits. After an uncertain result, check the revision and audit log before making another change. Studio never automatically retries a settings submission.

## Manage users and sessions

Deploy the updated image and [private gateway configuration](studio.conf) together. The gateway serves the embedded `/studio.mjs` and `/studio.css` bundle with gzip support.

Open **Users** or **Sessions** and search for the exact email address or user UUID. Email searches ignore case and surrounding spaces. Studio submits addresses in a POST body and keeps the selection out of the page URL. Select the email or **View** in Users, or the user ID in Sessions. Check the project host, email and immutable user ID before continuing. Verification time, confirmed MFA status and active sessions belong to this user only. **Back to list** returns to the previous list page.

| Action | Effect |
| --- | --- |
| Send password reset | Queue a reset through Core for an active account. The receipt confirms the request. Delivery can still fail. Studio never receives the link or sets a password. |
| Revoke | End one active session after reviewing its user, session ID and times. |
| Revoke all sessions | Sign out all devices and invalidate pending links, reset requests and MFA setup. Existing credentials still work on an active account. |
| Revoke credentials | Also remove the password and recovery codes. The confirmed authenticator remains required. Verify access to that device first. |
| Disable account | Block sign-in and reset requests, revoke outstanding access and reserve the email. |
| Reactivate account | Allow fresh sign-ins and resets. Previously revoked access stays revoked. |
| Delete account | Permanently delete the authentication account and release its email. Type the exact displayed email and select **Delete account**. Re-registration creates a different UUID. Follow the [deletion and restore procedure](ACCOUNTS.md#deletion-and-restore) for backups and application data. |

Every action requires confirmation and recent administrator MFA. If prompted, enter the administrator password and a fresh authenticator code. Studio reloads the original UUID. Review the account and select the action again. Neither an expired proof nor a stale record automatically resubmits a change.

After a change, keep its audit event ID with the protected operations record. Match it to the ID in **Audit log**. Deletion clears the affected user ID from history. If a request is interrupted or the result is uncertain, inspect the account and audit history before attempting any further change. Never assume a timeout rolled back an operation.

## Enroll the first owner

Use a private, unrecorded terminal. Run the job interactively and never forward its output to logs or tickets. The supplied operator container disables Docker log persistence. Terminal history, session recording and automation output still require protection.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator admin-bootstrap
~~~

The job prints one 256-bit ticket valid for ten minutes. A new ticket cancels earlier tickets and unfinished setup. Bootstrap is refused once the owner is activated. There is no default password or public registration route.

1. From a trusted local HTTPS client, send the ticket in the JSON body of `POST /api/admin/setup`. Capture `data.grant` and the base32 `data.secret` only in memory. Never put a proof into a URL or a command argument.
2. Add the secret to an authenticator using six digits, SHA-1 and a 30-second period. Within five minutes submit `grant`, a unique `password` and the current authenticator `code` to `POST /api/admin/confirm`. Use at least 20 Unicode scalar values and at most 512 UTF-8 bytes. Core's local common-password check also applies. Application policy edits cannot relax these limits.
3. Save all eight returned recovery codes offline, separate from the authenticator and operator login. They are displayed once. Confirmation spends the TOTP step. Wait for a fresh code and call `POST /api/admin/login` to obtain an administrator session. If confirmation succeeded but the codes were lost, sign in and replace the codes with another fresh proof.

## Private HTTP contract

All routes below are relative to `/api/admin` on the **private origin only**. Send JSON bodies and the exact `Origin` header for POST. GET accepts an absent Origin or the exact Studio origin. The Host header must match the configured authority. Responses use the Core JSON envelope and error codes with no caching. Do not persist response bodies, passwords, setup secrets, grants or codes in logs or browser storage.

| Route | Input | Effect |
| --- | --- | --- |
| POST /setup | ticket | Starts first enrollment and returns grant and secret. |
| POST /recover | ticket, code | Requires an operator recovery ticket and an unused offline code. Suspends sign-in, revokes all sessions and returns grant and secret. |
| POST /confirm | grant, password, code | Installs the new password and confirmed authenticator atomically. Returns codes without a session. |
| POST /login | password, code | Requires the password and a fresh TOTP. Returns id, role and recent, and sets the private cookie. |
| GET /me | Session | Returns the owner UUID, role `owner`, recent status, `project` (public origin) and `expiresIn` (remaining seconds to idle or absolute expiry, rounded down). |
| POST /reauthenticate | Session, password, code | Requires a fresh TOTP. Rotates the session and renews recent authorization. |
| POST /recovery-codes | Session, password, code | Requires a fresh TOTP. Replaces all recovery codes and cancels outstanding recovery tickets. Returns the new codes once. |
| POST /logout | Session | Revokes the current session and clears the cookie. |
| POST /revoke-all | Recent session | Revokes every administrator session, including the caller, and clears the cookie. |

Only the opaque `__Host-authrook-admin` cookie is accepted. It is Secure, HttpOnly, SameSite=Strict, host-only and scoped to path `/`. Sessions expire after 30 minutes or ten minutes of inactivity. Recent proof lasts five minutes. Expired or revoked sessions return 401. A valid session missing recent proof returns 403 with `recent_auth_required` on a sensitive action. Require reauthentication and a new explicit confirmation before retrying. Clear private client state on logout or session failure. Do not continuously poll to keep an idle session alive.

The database shares an eight-request budget per ten-minute window for each of three groups — setup and recovery, confirmation, and password plus TOTP checks. Successful attempts count. Honor Retry-After on 429. Ingress also limits requests by client address. Keep clocks synchronized. A TOTP step can be accepted only once across administrator sessions.

## Recovery, revocation and restore

Verify the requester's identity independently. Use the same one-shot operator job with the appropriate action.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator admin-recovery
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator admin-revoke
~~~

- **Recovery** issues a ten-minute ticket. An offline code alone cannot sign in. Submit both proofs to `/recover`, enroll a new authenticator and confirm with a new password. The old codes are invalidated on confirmation. If setup is interrupted after recovery begins, sign-in stays suspended. Start again with a fresh ticket and another unused code. Losing all codes and the authenticator can permanently lock out the owner. There is no email or operator-only MFA bypass.
- **Revocation** invalidates all Studio sessions, tickets, pending grants and in-flight sign-in proofs. It does not change the owner's credentials or lift a recovery suspension. For suspected credential compromise keep the private ingress closed except for controlled recovery.
- **Audit** uses the [operator history](POLICIES.md#read-audit-history). Look for `admin` actions, the owner UUID, and the operator login where applicable. Keep a separate record of the individual operating the CLI.
- **Restore** with both ingresses and SMTP closed. Revoke restored Studio sessions, tickets and grants using `admin-revoke`. Reconcile owner state, credentials and lost or spent codes against independent records. Never reactivate a restored bootstrap opportunity or unknown credentials. Keep Studio offline if state cannot be verified. Rehearse recovery on synthetic data before production use.

For each [management action](../../src/admin/management.rs), the handler must call [authorize](../../src/admin.rs) in the same database transaction as the protected operation, with `Access::Recent` for sensitive changes. Hold the owner lock until commit. A role or recent flag sent by the client never authorizes a request.
