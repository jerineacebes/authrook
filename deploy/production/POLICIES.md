# Authentication policies and audit history

One PostgreSQL policy applies to all Core replicas for a deployment. Use the [restricted operator service](ACCOUNTS.md) on a trusted host. The public application can read only the registration flag and new-password length bounds. It cannot edit policy or read events.

## Upgrade

1. Drain every old API replica before switching. Keep traffic closed while applying migrations through [0014](../../migrations/0014_headless.sql) and [production grants](grants.sql) using the [deployment steps](README.md). The earlier API does not enforce these settings and writes audit events directly. Install the PR 8 operator role first if needed.
2. Deploy the matching API, check readiness and read the policy. Choose whether to keep signup open **before** admitting traffic. Defaults preserve existing registration, session and rate-limit behavior. Existing sign-ins are independent of new-password rules.
3. Verify the public response, test an allowed login and a rejected password with synthetic accounts, then inspect history. Keep private operator credentials, mail settings, keys, deployment origin and proxy configuration outside policy. Studio owner MFA remains mandatory.

## Application MFA

Choose the mode in private Studio with recent owner MFA. The operator can inspect mfa_mode. Changes use the same revision and audit transaction as other settings. All changes between modes cancel pending login challenges, setup grants and enrollment links.

- Required is the default. Existing employees without a factor request a dedicated enrollment email and verify their current password. Switching to Required permanently revokes password-only sessions.
- Optional permits password sign-in until enrollment. Enrolled users must complete MFA. Switching from Disabled revokes their password-only sessions.
- Disabled skips MFA even for enrolled accounts and retains their factors. Replacement and recovery-code generation are unavailable. Re-enabling protection requires access to retained factors or recovery codes.

Back up the database and keys separately before draining old replicas. Upgrade Core, worker, Studio, CLI and SDKs as a unit. Older SDKs reject the new identity and challenge responses. Test application permission checks with both session types. Block incompatible image rollback. If migration fails, keep ingress closed, repair forward or restore the matching backup and binaries in isolation. Invalidate sessions, login challenges, pending grants, recovery codes, links and queued mail and reconcile revocations before reopening traffic.

## Manage settings

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator policy-show
~~~

| Setting | Default | Accepted values and effect |
| --- | --- | --- |
| `mfa_mode` | required | Change through Studio. Optional protects enrolled accounts. Disabled pauses enforcement for everyone. |
| `registration_open` | `true` | `true` or `false`. Closing cancels all unconsumed signup links and linked outbox jobs in the edit transaction. It blocks new verification and issuance. The generic signup acknowledgment is unchanged. |
| `password_min_chars` | 15 | 15–64 Unicode scalar values. Applies to signup and reset at redemption. The 512 UTF-8 byte ceiling is fixed. |
| `session_seconds` | 7200 | 300–7200. New session expiry and cookie Max-Age use the same setting, including first enrollment. Use [revocation](ACCOUNTS.md) to end existing sessions early. |
| `login_limit` | 12 | 4–12 login requests per normalized email per ten-minute window, including successful password submissions. Separate MFA confirmation has a five-attempt limit per challenge. Applies at admission. Changing the limit preserves the current counters. Proxy and aggregate limits remain independent. |

Use the returned revision as the first argument to `policy-set`. Supply only fields you intend to change. For example, on a fresh installation at revision 1, the following command closes registration and shortens new sessions to 30 minutes.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator policy-set 1 registration_open=false session_seconds=1800
~~~

Only one concurrent edit to the same revision can change it. A stale write fails. Read the current policy and review intervening changes before retrying. A no-op preserves the revision. Each change, its audit event and any signup cancellations commit together. An audit failure rolls them all back. An earlier request that has already locked the policy can finish before the edit takes effect. Password writes recheck the minimum after hashing. Login and password recovery for existing accounts continue while registration is closed.

To roll back a setting, read the previous values from history and apply them as a **new** edit against the current revision. Cancelled links never revive. Ask the user to request a fresh email after reopening. A link handed to SMTP may still arrive. Do not start an older API against the updated database.

## Read audit history

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator audit-history
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator audit-history 125
~~~

Each page is a JSON array of up to 50 events ordered by descending event ID. For another page use the last ID as the exclusive cursor, replacing `125`. IDs are decimal strings. This is a bounded history view. Concurrent transactions may commit out of order, so refresh the newest page when reviewing recent activity.

- `at` records the database timestamp. `action` names the operation. `outcome` is `success` or `denied`. Unknown historical actions appear as `legacy`.
- `actor` is `core`, `studio` or `operator`. Studio actions include the owner UUID in `actorId`. Operator actions include the database login in `operator`. Keep separate records of the human using a shared login. `subject` is the affected UUID when available and becomes null on account deletion.
- `before` and `after` contain only the approved policy fields and revisions for policy edits. Runtime writes use an allowlist. Core cannot read or edit the history. There is no free-form details field for request data.
- Events cover account changes, sign-ins, factor and recovery actions, session revocation, password updates, policy edits, closed signup requests, password rejections and login throttling. This is not a request log. Some rejected requests, including malformed requests and invalid links, have no event. Restrict access and use the [maintenance job](MANAGEMENT.md#maintenance-jobs) for retention. Preserve an independent recovery record as described in [account operations](ACCOUNTS.md).

## Password maintenance

Core checks the entire candidate against a [versioned local starter list](../../src/common-passwords-v1.txt) using trimmed ASCII case-insensitive comparison. Hashing uses the original input. The list is deliberately small and does not cover all breached passwords. Review coverage for your application, keep the list in source control and ship new versions with the matching Core image. Never submit a candidate to an external lookup. See [NIST password guidance](https://pages.nist.gov/800-63-4/sp800-63b.html).

New passwords use Argon2id v19, 19 MiB, two passes and one lane. Supported stored Argon2id v19 hashes are bounded to 64 MiB, six passes and four lanes. Check imported hashes before rollout. Core rejects unsupported or malformed hashes as unavailable. After successful MFA it conditionally upgrades lower memory or pass counts while retaining higher costs, leaving the password change timestamp intact. A concurrent password reset invalidates the stale proof.

Run the release image on the target host with the deployment resource limits. No secrets or database connection are required for this synthetic timing check.

~~~sh
docker run --rm --network none --memory 512m "$AUTHROOK_IMAGE" benchmark-password
~~~

This reports the average over five hash and five verify operations. Separately measure peak memory, queue saturation and end-to-end sign-in latency under expected concurrency before launch. Each API replica permits four simultaneous password operations.
