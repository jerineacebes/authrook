# FerruLatch production readiness plan

Build reusable authentication for personal projects. Each application owns its sign-in experience. Its operator can manage users and troubleshoot delivery in a private dashboard.

## In scope

- **Core** runs independently. The public API and SDKs support signup, verification, login, MFA, recovery and sessions. The application owns its screens, permissions and resource access.
- **Studio** is an optional dashboard for one deployment. It uses a private administrative API. Application sessions grant no administrative access. Core must work with Studio stopped.
- **Deployment** keeps the CLI and Compose workflow. Qualify both Core alone and Core with Studio. Each operator must also verify their environment.

## Deferred

Defer prebuilt end-user authentication pages, component packages, themes and generators. Revisit them if repeated work across projects justifies a separate package. Studio remains in scope.

## Decision · Immediate headless transition

At the upgrade, remove the built-in verification and password reset forms. Invalidate all outstanding signup and reset links and cancel their pending email jobs. There is no grace period, redirect or fallback form. Anyone with a previous email must request a fresh link from the application.

New emails open application pages on the configured origin. Core keeps the verification and reset POST endpoints. The cutover preserves existing accounts, passwords, confirmed authenticators, unused recovery codes and valid sessions. Unfinished enrollment requires fresh mailbox proof.

## Starting point after PR 5

PRs 1–5 describe changes in the working tree relative to `65cb08b` (`0.1.0-alpha.1`). Local regression results do not qualify a published release. Preserve these checks on every candidate.

| Work | Evidence to rerun |
|---|---|
| PR 1 · Session transactions | [Single-connection and concurrent revocation tests](src/http/tests.rs) |
| PR 2 · Error and cookie contract | [SDK failure handling](tests/packages.test.mjs) and HTTP rejection tests |
| PR 3 · Deployment | [Ingress, TLS and restricted roles](tests/production/run.mjs) |
| PR 4 · MFA keys | [Versioned decryption, rotation, resume and restore](src/keys/tests.rs) |
| PR 5 · Mail | [Durable delivery, restart, retry and duplicate redemption](tests/mail/run.mjs) |

## Release decision

Keep the alpha limited to synthetic accounts. First qualify a single application with one HTTPS origin, mandatory TOTP, a private Rust service, PostgreSQL 17 and authenticated SMTP. Keep the two-hour default for the opaque cookie and server-side validation on every protected request. The application owns permissions and resource access. Keep the existing CLI and Compose templates for local development.

The first milestone is a recoverable authentication service. An operator must be able to restart it during signup, rotate secrets, revoke access and restore a backup without silently restoring revoked credentials. Prove these behaviors before inviting users.

## Proposed implementation roadmap

Start with PR 6. Each PR includes its own regression tests, documentation and upgrade notes. Coordinate contract changes across Core, the SDKs and affected applications. Schedule independent review early. Sections A–H give the release checks. Checked items describe local implementation, with staging evidence still required.

### Core

| PR | Work and dependencies | How to verify |
|---|---|---|
| **6 · Secure MFA enrollment and recovery** (implemented locally) | Use PR 4 keys and PR 5 delivery. Replace password-only seed disclosure with the enrollment grant in F. Include the application handoff, interrupted setup, factor replacement, recovery code regeneration and security notices. | Run signup through confirmation without Studio. Race confirmations. Only one issues a session and codes. A password reset preserves confirmed MFA. |
| **7 · Complete headless flows** (implemented locally) | Build on PR 6. Configure same-origin verification and reset paths, retire the built-in forms and invalidate legacy links at cutover. Document each HTTP response, next action, error and SDK type. | Exercise signup, reset, login, recovery and revocation through raw HTTP and the SDKs with Studio disabled. Reject unsafe destinations, pre-upgrade tokens, expired proofs and reused links. |
| **8 · Account lifecycle** (implemented locally) | Use PR 6 proof invalidation and PR 7 contracts. Add restricted operations to disable, reactivate, revoke and delete accounts. Define retention and deletion across application records and backups. | A disable racing login leaves no usable session, link or grant. Reactivation restores no revoked access. Recheck deletion during the restore drill. |
| **9 · Policies and audit events** (implemented locally) | Build on PR 8. Define registration controls, password rules in B4, secure defaults and a record of security changes. Keep secrets outside editable settings. | Closing signup blocks creation while existing users can sign in and recover. Check concurrent policy edits, redaction and rollback. |

#### PRs 6–7 · Release sequence

Release PRs 6 and 7 together as a breaking alpha update. The [client](packages/client/README.md) hands enrollment to the application. Run the [page checks](deploy/production/check-pages.mjs) and follow the [deployment instructions](deploy/production/README.md#headless-cutover).

1. **Prepare the application.** Ship the [client](packages/client/index.js), types and a documented example of verification through MFA confirmation. Provision both application paths before switching. Verify that the [gateway](deploy/production/nginx.conf) routes them to the application. Fail deployment checks if either path is missing, points outside the origin or loops back to a retired API page.
2. **Pause old traffic and mail.** Announce the resend requirement. Stop legacy issuance, redemption and enrollment across all replicas. Drain in-flight requests and stop old workers before invalidation. Record the affected counts without recording tokens or addresses.
3. **Invalidate once.** In [migration 0005](migrations/0005_headless.sql), delete outstanding signup and reset links. The [existing foreign key](migrations/0003_mail_outbox.sql) removes linked jobs, including retries and leased rows. Clear unfinished enrollment proofs and pending seeds. Verify that rerunning deployment cannot invalidate newly issued links. A message already accepted by SMTP may still arrive, but its token must fail.
4. **Switch all consumers.** Deploy the [API-only routes](src/http.rs). Keep POST `/api/auth/verify` and `/api/auth/reset-password`. Start compatible workers before enabling new producers. [The worker](src/mail.rs) must use the approved application destination consistently on retries. No legacy handler may serve traffic after activation.
5. **Verify and reopen.** Test both email types with synthetic accounts before admitting requests. If checks fail, keep affected flows closed until a compatible build passes. Rollback must never restore invalidated links, old enrollment seeds or password-only seed disclosure.

| Case | Required behavior |
|---|---|
| Old signup or reset email | The former GET route serves no form. Submitting its token directly to the POST API also fails. The application offers a fresh request with a generic acknowledgment and existing rate limits. |
| New email | The application removes the URL fragment immediately. GET and mail prefetch consume nothing. Only one POST can redeem the proof. Verification continues into scoped enrollment. Reset preserves confirmed MFA. |
| Interrupted setup | A user who already set a password can restart with new mailbox and password proof. No duplicate account or password-only access to a seed is required. |
| Existing confirmed account | Sign-in, unused recovery codes and valid sessions still work. The upgrade grants no new access. |

Update the [SDK smoke flow](tests/smoke.mjs), [SMTP fixture](tests/mail/fixture.mjs) and [production client](tests/production/client.mjs). Cover the table above, missing routes, external redirects, expiry, concurrent redemption and a failed upgrade. Run with Studio disabled.

**Security notices.** [Migration 0004](migrations/0004_mfa_grants.sql) separates independent notifications from link jobs. The [cutover test](src/cutover.rs) checks that invalidating proofs preserves those notices and existing confirmed accounts.

### Private administration

| PR | Work and dependencies | How to verify |
|---|---|---|
| **10 · Administrator access** (implemented locally) | After PR 9, define operator bootstrap, MFA, recovery, separate sessions, expiry and recent authentication for sensitive actions. Isolate the admin listener, cookie, origin and database permissions. | Public ingress cannot reach admin routes. User cookies and expired admin sessions grant no access. Exercise bootstrap, revocation and recovery. |
| **11 · Admin API and monitoring** (implemented locally) | Protect PRs 8–9 operations with PR 10 authorization. Add paginated user and session queries, policy updates, audit history, sanitized mail status and health signals from C5. | Test denied actions, partial failures, bounded queries and audit attribution. Exclude hashes, seeds, tokens, keys and raw mail. Trigger backlog alerts with Studio offline. |

The [private access runbook](deploy/production/STUDIO.md) covers the one-owner model, setup, recovery and revocation. The [private API rehearsal](tests/production/studio.mjs) exercises separation, one-use proofs and recent access. The [management API](deploy/production/MANAGEMENT.md) uses [transactional authorization](src/admin.rs) and restricted database functions. The Studio role has no direct access to application tables.

### Studio

| PR | Work and dependencies | How to verify |
|---|---|---|
| **12 · Dashboard foundation** (implemented locally) | Connect Studio to PR 11. Add administrator sign-in, navigation, project identity and overview. Include loading, unavailable and expired-session states. | Component and API tests show private data clears on logout. Stopping Studio leaves Core working. |
| **13 · Users and sessions** (implemented locally) | Add search, account details, verification and MFA status, reset requests, revocation, disablement, reactivation and confirmed deletion. | Check target identity, handle stale results, require recent proof for destructive changes and verify the audit record. |
| **14 · Authentication and email settings** (implemented locally) | Use PRs 9, 11 and 12 to manage registration, approved link paths and email settings. Show relay readiness without reading credentials. Validate editable templates before activation. | Invalid changes leave working settings active. Send a synthetic test message and check its destination and redaction. |
| **15 · Logs, delivery and health** (implemented locally) | Surface PR 11 events, queue counts, retry state, oldest pending age and dependency health. Distinguish relay acceptance from inbox delivery. | Stop a worker, simulate relay failure and restore service. Check dashboard states, alerts and recovery without exposing recipients or tokens. |

The [monitoring guide](deploy/production/STUDIO.md#monitor-and-troubleshoot) covers filtered audit history, delivery diagnostics and health alerts. The [SMTP rehearsal](tests/mail/run.mjs) exercises worker outages, relay failures and recovery against the Studio report. The [settings guide](deploy/production/STUDIO.md#manage-policies-and-email) covers policy review, template publishing and test delivery. The [dashboard guide](deploy/production/STUDIO.md#use-the-dashboard) covers sign-in, navigation, refresh and sign-out. The [account guide](deploy/production/STUDIO.md#manage-users-and-sessions) explains identity checks, recent MFA, confirmation and audit receipts. [Component tests](tests/studio.test.mjs) exercise the client with synthetic API responses. The [private HTTPS rehearsal](tests/production/studio.mjs) checks asset isolation and the authenticated overview.

### Packaging and qualification

| PR | Work and dependencies | How to verify |
|---|---|---|
| **16 · CLI and deployment** (implemented locally) | Package PRs 6–15 for Core alone and optional Studio. Add a PR 5 upgrade preflight for both application paths, a resend notice and the PR 6–7 cutover procedure. Document private access, version compatibility and rollback. | Rehearse fresh install, upgrade, repeat deployment, Studio enablement and removal. Verify old links fail, new links survive restart and confirmed users can still sign in with either profile. |
| **17 · Release qualification** (short drills implemented, approval pending) | Run G and H against the PR 16 candidate. Record load, failover, restore, mail and incident drills, supply-chain checks, independent review and retests. Cover user and admin access after restore. | Produce the release evidence record. Block real users until the pilot gate passes. Rehearse rollback and prove revoked access stays revoked. |
| **18 · Local developer experience** (implemented locally) | Launch Studio, a separate SDK demo and optional synthetic users with project-local TLS and guided owner enrollment. | Test the packaged CLI on fresh and existing projects, preserve identity on restart and verify that the demo cannot reach private routes. |

The [CLI guide](packages/cli/README.md) covers local installation and compatible rollback. The [packaged CLI rehearsal](tests/cli.mjs) and [deployment bundle checks](tests/deployment.mjs) exercise the release artifacts. Use the [production procedure](deploy/production/README.md#release-compatibility-and-rollback) for external infrastructure. The [release qualification procedure](deploy/production/QUALIFICATION.md) describes the synthetic results, open security review and pilot gates.

## A. Define what the deployment must support

- [ ] Record the full path from browser through the TLS proxy to `/api/auth/*`, and from the application backend to private `/api/auth/me`. Identify who can read cookies, mail, database backups and keys. Require a dedicated cookie host per deployment. Document what happens when any dependency is unavailable.
- [ ] Map authentication, session, recovery, logging and deployment controls to applicable [OWASP ASVS](https://asvs.owasp.org/) requirements. Record the version, control ID, owner, test, evidence and any justified exclusions. Use [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) as guidance. Manual TOTP is phishable. If the application requires phishing resistance, add WebAuthn and its recovery policy before pilot. Make no assurance-level claim based on this plan.
- [ ] Decide whether the app accepts permanent lockout after loss of all factors. Default to no support override. If unacceptable, require an independently reviewed identity verification process before launch. Decide account deletion, audit retention, incident notification and support responsibilities.
- [ ] Capture expected peak session checks, login requests, mail volume, user count and region. Measure an unmodified build with synthetic data. Replace the proposed thresholds below with approved targets before sizing infrastructure.

### Proposed acceptance targets

| Measure | Initial target | How to verify |
|---|---|---|
| Session validation | 99.9% monthly availability, p95 under 100 ms | Measure from app backend, count timeouts, unexpected throttling and 5xx against availability. Probe a known valid session to catch false denials. |
| Sign-in | p95 under 750 ms per login request | Measure through ingress at forecast peak, include password verification, separate two requests from human entry time |
| Email | 99% of eligible messages accepted by SMTP within 60 seconds | Measure from database commit, count expired undelivered jobs as misses. Track inbox delivery separately with a controlled mailbox. |
| Recovery | At most 5 minutes of lost writes and 60 minutes to safe service | Time a full isolated restore including credential reconciliation and validation. Require shorter objectives if the app cannot tolerate that loss. |

Short load tests check for regressions. Use representative extended runs to establish capacity. Report monthly availability only after a full window. Any unauthorized session, exposed secret or failure to enforce revocation blocks launch regardless of averages.

## B. Fix request handling and session consistency

PRs 1–2 addressed transaction and error handling in [the HTTP service](src/http.rs). Preserve these invariants when adding enrollment and admin operations.

- [x] **B1 — Single-connection mutations.** Make actor lookup accept an existing connection. For logout-all and session revocation, authorize and mutate in one transaction. Establish a consistent user-first locking order with login and password reset, then recheck the initiating session under the lock. Record revocation events in that transaction. Define the ordering guarantee for concurrent sign-ins. Sessions committed before logout-all must be invalid afterward.
- [x] **B2 — Stable failures.** Introduce typed errors across [src/lib.rs](src/lib.rs), HTTP and both SDKs. Reserve 401 for unauthenticated requests, 403 for disallowed origins, 429 for policy limits with retry guidance and 503 for unavailable dependencies or exhausted capacity. Preserve generic invalid-link and credential responses. Keep SDK middleware closed on timeouts and malformed results. Document the JSON error contract, including extractor errors.
- [x] **B3 — One HTTP contract.** Reject ambiguous Origin and session cookie headers. Match the [Node SDK](packages/server/index.js) rule of exactly one well-formed session. Apply no-store and form security headers to early errors as well. Preserve the 4 KiB body limit, exact origin comparison, URL fragment handling and HTTPS cookie attributes.
- [x] **B4 — Password lifecycle implementation.** Enforce the 15-character floor and 512-byte ceiling, check a [versioned local list](src/common-passwords-v1.txt) and expose public form requirements through the SDK. Upgrade supported legacy hashes conditionally after MFA. [Policy tests](src/policy.rs) cover concurrency, rollback and audit pagination. [Authentication tests](src/http/tests.rs) cover MFA and reset races.
- [ ] **B4 deployment verification.** Review local blocklist coverage and run the [Argon2id benchmark and load checks](deploy/production/POLICIES.md#password-maintenance) on the target instance. Never send candidate passwords to external services.

**Pass criteria.** Add isolated integration tests under `tests/` with a one-connection pool and a strict timeout for logout-all. Repeat concurrent mutations with two service instances. Verify exactly one success per one-use link, recovery code and TOTP time step. Verify cross-account revocation has no effect, disabled accounts fail validation, and password reset invalidates old sessions and outstanding links. Simulate database failure at lookup and commit. No failed commit may return a cookie. Test both SDKs against the resulting responses.

## C. Build a production deployment profile

Keep [compose.yaml](compose.yaml) and Mailpit local. Extend the [production profile](deploy/production/README.md) and startup validation for optional Studio. Use two replicas for the reference rollout and a PostgreSQL deployment with tested failover. Avoid adding a second datastore until measurements justify it.

- [x] **C1 — Network and credentials.** Terminate HTTPS at a controlled proxy, preserve Origin and Set-Cookie, disable caching and restrict direct access to the API, probes, metrics and database. Require authenticated, encrypted transport across trust boundaries. Enforce verified server identity for remote PostgreSQL, including migrations. Inject secrets from an operator-controlled secret store. Reject HTTP public origins, mail capture, missing keys and development credentials in production mode. Test certificate validation inside the final image.
- [x] **C2 — Database permissions.** Provide a grant script for separate migration, runtime and worker roles. Grant only required schema, table and sequence operations, including for new migrations. Verify runtime cannot alter schema or edit audit history. Use a separate maintenance identity for retention. Preserve non-root execution, read-only filesystem and dropped capabilities.
- [x] **C3 — Proxy-aware limits.** The [peer limit](src/main.rs) defaults to 150 POSTs per ten minutes in development. Size the production ceiling for all clients sharing a proxy. Enforce per-client limits at ingress, strip untrusted forwarding headers and make the service peer ceiling an explicit aggregate safety limit for private proxy deployments. Keep per-account and per-token counters shared in PostgreSQL. Preserve direct-peer protection in local mode.
- [ ] **C4 — Bound work.** Configure request, statement, lock and pool acquisition deadlines within the SDK timeout. Budget total connections across replicas, rolling updates, workers and maintenance. Tune the current four password slots per process using measured CPU and memory. Remove readiness on shutdown, drain bounded in-flight work, then close the pool. Check schema compatibility and key availability at readiness. Keep liveness independent of SMTP and database health.
- [x] **C5 — Observability implementation.** Emit structured request IDs, route templates, status classes, latency, pool waits, password capacity, SMTP results, queue age, cleanup lag, clock drift and backup age. Keep secrets, cookies, URLs with tokens, email addresses and request bodies out of telemetry. Restrict audit access. Define retention and deletion jobs for events, expired records and backups. Index expiry columns where query plans justify it and batch cleanup across replicas.
- [ ] **C5 deployment verification.** Connect [health reports and maintenance jobs](deploy/production/MANAGEMENT.md) to the deployment’s monitoring, retention and backup systems. Verify per-replica alerts, test paging with Studio offline and rehearse restore and backup expiry.

**Pass criteria.** Through the target proxy, independent synthetic clients can exceed the old shared budget while a single over-limit client receives 429. Test origin rejection, HTTPS cookie issuance and clearing, invalid database certificates, runtime grants, graceful restart and schema mismatch. Check logs for synthetic secret markers. Trigger a database outage and a mail backlog separately. Verify the on-call route receives actionable alerts and session checks continue during mail failure.

## D. Make encryption keys replaceable

PR 4 added [versioned factor keys](src/keys.rs). Follow the [rotation runbook](deploy/production/KEY_ROTATION.md) and verify the procedure on the target deployment. Mail uses a [separate key lifecycle](deploy/production/MAIL.md).

- [x] Add a numbered migration with a key ID for existing and new factors. Map legacy rows to the original key explicitly. Never edit [0001_auth.sql](migrations/0001_auth.sql). Store key material outside PostgreSQL, version it separately from backups and provide independent access controls for factor and mail keys.
- [x] Add a key provider with one active writer and multiple read versions per purpose. Preserve authenticated encryption and user binding. Check configured key IDs and verify a protected test record at startup so a wrong key under a valid ID fails readiness. Keep key material out of command arguments, diagnostics and images.
- [x] Deploy readers everywhere first. Activate the new write version, then run a resumable, bounded re-encryption job with conditional updates to avoid clobbering factor changes. Count outstanding rows and verification failures by version. Stop on integrity errors and alert. Keep older keys available for retained backups under controlled access.
- [ ] Document planned rotation separately from compromise response. If seed exposure is suspected, quarantine affected accounts, revoke sessions, invalidate affected recovery material and require secure re-enrollment. Re-encryption alone cannot resolve disclosed seeds.

**Pass criteria.** Upgrade an alpha fixture, rotate during normal sign-in, stop and resume the job, then restore a pre-rotation backup with its matching keys. Verify confirmed factors, replay state and recovery codes survive routine rotation. Prove rollback works with a compatible reader and that missing or incorrect keys block readiness.

## E. Deliver authentication email reliably

[The link handler](src/http.rs) and [mail worker](src/mail.rs) now use the [encrypted outbox](migrations/0003_mail_outbox.sql). See the [operator runbook](deploy/production/MAIL.md). Provider and inbox verification remain staging gates.

- [x] Add an `auth.mail_outbox` migration with job ID, message kind, link reference where applicable, encrypted payload, key ID, expiry, attempt count, next attempt, lease and sanitized result. Persist the eligible link and job in one transaction. Return the same acknowledgment for ineligible addresses. Never persist raw link tokens, mail bodies or codes in plaintext jobs or failure reports.
- [x] Add a bounded worker command. Claim jobs using short transactions and expiring leases, release the database connection before SMTP, and recheck link eligibility before each attempt. Use authenticated STARTTLS, a verified sender, bounded retries with jitter and a deadline inside the existing 15-minute link lifetime. Stop retrying permanent failures. Alert on backlog age and discard expired payloads.
- [x] Use a stable message ID and the same one-use link on retry. SMTP acceptance followed by a crash can cause duplicate delivery. Invalidate pending link jobs when links are consumed or superseded. Purge sensitive payloads promptly on terminal states. Give operators sanitized delivery counts and a safe resend procedure.

**Pass criteria.** With a controlled SMTP test server, interrupt the worker before delivery and after acceptance, simulate temporary and permanent failures and restart two workers. Confirm eventual delivery within the test deadline after recovery, one successful redemption across duplicates, no new attempts for expired links and no account-specific public responses. Test staging sender authentication, bounce handling and inbox receipt separately.

## F. Close enrollment and recovery gaps

PR 6 moves setup out of password login into [scoped enrollment and replacement](src/http/mfa.rs). The [MFA migration](migrations/0004_mfa_grants.sql) removes old unconfirmed seeds. The SDK uses [the new handoff](packages/client/README.md). Release with PR 7 and rehearse the application routes and link cutover. Keep confirmed MFA through password resets. Use the [OWASP MFA guidance](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) when reviewing replacement and recovery.

| Proposed transition | Required proof | Atomic result |
|---|---|---|
| Verified signup to pending enrollment | One-use email link and accepted password | Create a short-lived, enrollment-only grant. No application session. |
| Pending to confirmed | Valid grant and fresh code from pending seed | Consume grant, confirm seed, issue eight recovery codes once and rotate into a new session |
| Interrupted enrollment | New mailbox verification and password proof | Invalidate previous grant and unconfirmed seed before restarting |
| Replace authenticator | Session plus fresh password and current TOTP or unused recovery code, then new TOTP | Keep old factor active until confirmation. Swap, replace recovery codes, revoke sessions and notify owner. |
| Regenerate recovery codes | Session plus fresh password and current TOTP | Invalidate all previous codes, display replacements once, audit and notify |
| All factors lost | No accepted self-service proof | Deny access, provide a documented support response, never remove MFA on email reset alone |

- [x] Store only grant digests, bind them to user, purpose and expiry, rate-limit attempts and consume proofs exactly once. Use a narrowly scoped flow with no authority at `/me`. Require new proof after expiry or credential changes. Prevent replacement races with the same locking rules as B1.
- [x] Update HTTP contracts, client methods, TypeScript declarations, SDK examples and integration tests together. Applications render the screens. Verification and reset must work without a FerruLatch page. Explain recovery-code storage and what to do if the initial response is lost. Add security notifications for factor changes, recovery-code use and password reset. Never include credentials in notifications.
- [ ] Treat the changed first-login response as a breaking alpha contract. Ship a coordinated version with migration instructions. Invalidate unfinished alpha enrollments and require fresh mailbox proof. Retain confirmed accounts. Route enrollment only to compatible replicas during cutover and prevent legacy handlers from serving the old flow after activation.
- [x] Add [restricted account commands](deploy/production/ACCOUNTS.md) with transactional audit, disablement, reactivation, revocation and deletion. [Concurrency tests](src/http/tests.rs) cover login and reset issuance. The [production rehearsal](tests/production/run.mjs) replays a deletion against an isolated backup. Application records, retention periods and the full deployment restore drill remain operator responsibilities.

**Pass criteria.** Exercise every transition, expiry and cancellation with synthetic accounts over HTTP. Verify password alone cannot retrieve an enrollment seed, old grants and codes fail after replacement, concurrent confirmations have a single winner, and lost-factor support cannot issue a session. Confirm a failed notification delivery remains queued without undoing the security change.

## G. Rehearse recovery, capacity and delivery

The [synthetic rehearsal](tests/qualification/run.mjs) covers replica loss, connection exhaustion, streaming standby promotion and logical restore. The [extended workflow](.github/workflows/qualification.yml) requires a dedicated runner and approved peak. The [security review record](deploy/production/QUALIFICATION.md#security-review-record) tracks remaining evidence. Keep these infrastructure and review gates open until validated on a release candidate.

### G1. Restore without restoring revoked access

1. Configure encrypted base backups and continuous log archiving or equivalent managed recovery. Monitor the latest recoverable point. Follow [PostgreSQL 17 point-in-time recovery guidance](https://www.postgresql.org/docs/17/continuous-archiving.html). Preserve a separately protected record of security changes and deletions for reconciliation.
2. Restore into an isolated environment with traffic and SMTP disabled. Match schema, compatible image and key versions. Validate data integrity and a synthetic factor before enabling any jobs.
3. Invalidate restored user and administrator sessions, links, pending grants, bootstrap credentials and stale outbound jobs. Reconcile password resets, account disables, deletions, factor replacements and spent recovery codes since the restore point against independent records. Quarantine identities whose state cannot be verified. If the affected population is unknown, keep access closed until safe recovery is established.
4. Verify a previously revoked session, used code and disabled identity remain unusable. Validate a known-good account and matching application UUID. Record data loss and elapsed recovery time. Rehearse quarterly and after key or schema changes.

### G2. Exercise capacity and dependency failure

- [ ] Run a 60-minute mixed workload at approved peak, a 15-minute burst at twice peak and a 24-hour soak. Include session validation, two-step logins, resets, mail processing and cleanup. Use synthetic identities and controlled mail. Record image digest, hardware, dataset, request mix, p50/p95/p99, errors, memory, CPU and database waits.
- [ ] Rehearse loss of one replica, PostgreSQL failover, connection exhaustion, SMTP outage, wrong key version, clock drift and worker interruption. Require bounded resource use, no false successful logins, recovery without manual data edits and measured return to target after load subsides.

### G3. Promote only a reviewed build

- [x] Extend [CI](.github/workflows/ci.yml) with the new regression suites, Rust linting, dependency advisory checks, image and secret scanning, and fresh-install plus upgrade tests. Keep the existing locked build, package tests and `TEST_SDK=1` smoke test. Configure scheduled and release-candidate runs.
- [ ] Provision an isolated runner, set the approved peak and verify a scheduled and release-candidate run.
- [ ] Pin actions and base images by immutable revision with monitored updates. Protect release tags and workflow changes. Extend [publishing](.github/workflows/release.yml) to attach a component inventory, provenance and verifiable image digest alongside package checksums. Verify the downloaded image and archives in a clean environment. Promote the tested digest without rebuilding.
- [ ] Add migrations in release order. Expand the schema, deploy readers, backfill, switch writes, then remove obsolete columns only in a later release. Rehearse the PR 6–7 cutover with legacy handlers offline. Test rolling upgrades only between compatible versions. Record the oldest compatible image, SDK and key versions and prove safe rollback.

## H. Go/no-go checklist

Create a release evidence record with commit, image digest, SDK versions, migration level, environment, owners, drill dates, report links, exceptions and expiry dates. Keep sensitive findings and logs private. Update [SECURITY.md](SECURITY.md), [RELEASING.md](RELEASING.md) and the deployment guide before changing the support statement.

| Gate | Approval required | Minimum evidence |
|---|---|---|
| Synthetic staging | Backend + platform | B–F and private admin isolation tests pass on the release candidate in both profiles, production configuration checks and alert routing verified |
| First real-user pilot | Security reviewer + app owner + incident lead | G drills meet targets, independent assessment and retest complete, no open critical/high findings, lower risks assigned with deadlines, support and rollback rehearsed |
| Wider rollout | Incident lead + app owner | At least seven days of stable opt-in pilot with representative traffic, no unresolved authentication integrity events, support cases reviewed and targets met |
| Stable release | Maintainer + platform | Staged rollout complete, release artifacts verified, documented upgrade path, support window and security response owners published |

**Rollout.** Start with one opt-in application cohort. Gate new enrollment by cohort while keeping session validation consistent for all replicas. Expand to 10%, 50% and 100% of eligible accounts with at least 24 hours and representative traffic at each step. Pause if approved latency or availability thresholds fail for two consecutive five-minute windows, or if the oldest eligible mail job exceeds five minutes.

**Stop immediately** for public admin exposure, secret disclosure, unexpected access, failed revocation or credential integrity errors. Restrict affected traffic, stop conflicting writers, preserve redacted evidence and page the incident lead. Roll back only to a tested compatible digest. Otherwise keep the affected flow closed and deploy a reviewed forward fix. Revoke affected credentials as needed. Reopen after repeat tests and incident-lead approval.
