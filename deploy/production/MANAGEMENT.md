# Studio management API and monitoring

## Rollout

Drain the previous services. Apply migrations through [0014](../../migrations/0014_headless.sql) and rerun [grants.sql](grants.sql) using the [production procedure](README.md), including on Core-only installations. Schedule time for index creation on existing tables. Start the matching Core replicas and workers, check their reports, then optionally start [Studio](STUDIO.md). Keep its gateway private. Public ingress must return 404 for these routes.

The Studio login has privileged access through restricted database functions. It cannot read application tables directly, issue operator tickets or decrypt Core mail or MFA secrets. Protect its database credentials as administrator credentials. The private listener checks the owner session under lock in the same transaction as each operation. A concurrent revocation or recovery serializes with it. Writes require a password and TOTP verification within five minutes.

## Private HTTP contract

Use the [Studio session and origin rules](STUDIO.md) for every request below. Paths are relative to `/api/admin`. POST requires JSON and the exact Studio Origin. Successful management responses wrap the result in `data` and include a sibling `session` object with the same fields as `GET /me`. Clear private state on 401. On 403 `recent_auth_required`, reauthenticate and review the action again. On 409, reload the record before deciding whether to try again. On a timeout or 503, check the current state and audit history before resubmitting. Never cache responses or log raw requests.

| Request | Result |
| --- | --- |
| GET `/dashboard` | One snapshot with `overview`, health status, alerts and backup time in `health`, and up to four recent events in `audit.items`. |
| GET `/profiles/{id}` | Returns `user` and the corresponding active `sessions` page together. Pass the exclusive session UUID cursor as `after`. Page size is 25. |
| POST `/profiles/search` | Exact email lookup with JSON body `{"email":"user@example.test"}`. Returns the same profile and first session page. |
| GET `/overview` | Counts of application users (including disabled accounts), unexpired sessions and confirmed MFA factors. Returns 24 hourly buckets with `at`, `success` and `denied`. |
| GET `/users` | Page of users ordered by UUID. Fields are `id`, `email`, `createdAt`, `verifiedAt`, `disabledAt`, `revision` and `mfa` (confirmed factor). |
| GET `/users/{id}` | One user or 404. |
| POST `/users/search` | Read-only exact lookup with `{"email":"person@example.test"}` in the body. Uses Core address normalization. Returns one user or 404. |
| GET `/sessions` | Active application sessions ordered by UUID, optionally filtered by `userId`. Fields are `id`, `userId`, `createdAt`, `expiresAt` and `mfa`. Session IDs cannot authenticate. |
| GET `/policy` | Current [authentication policy](POLICIES.md), including its revision. |
| POST `/policy` | Current revision plus one or more settings. Returns the resulting policy. |
| GET `/email` | Saved templates, approved paths, delivery status and aggregate mail counters. |
| POST `/email` | Publish a validated template and destination against its current revision. |
| POST `/email/test` | Request one synthetic delivery of the selected saved revision. |
| GET `/audit` | Up to 50 newest [audit events](POLICIES.md), with the Studio owner in `actorId` for Studio operations. Deleted user subjects become null. |
| GET `/health` | Operational report described below. |
| GET `/mail` | Aggregate queue, per-kind counters, relay evidence and mail alerts. |

The dashboard counts recorded application `login` events as successful sign-ins and `login_failed`, `factor_failed` and `login_limited` as denials. The series covers the current partial UTC hour and 23 preceding hours, oldest first. Empty buckets contain zeros. Administrator sign-ins are excluded. Times are displayed in local time. Short audit retention can reduce historical counts. The dashboard uses one authorized transaction and one SQL statement for all three panels.

Pages contain `items` and `next`. For users and sessions, `limit` defaults to 25 and accepts 1–50. Pass `next` as the exclusive UUID `after` on the next request. Preserve filters. For history, pass `next` as the exclusive decimal string `before`. Stop at null or an empty page. Pages reflect live data. Refresh the first page to pick up new activity.

Policy edits accept `revision` plus `mfa_mode` (required, optional or disabled), `registration_open` (boolean), `password_min_chars` (15–64), `session_seconds` (300–7200) or `login_limit` (4–12). Omitted or null settings remain unchanged. For example, `{"revision":3,"registration_open":false}` closes registration and invalidates outstanding signup links if revision 3 is current. Changes and audit events commit together.

### Studio monitoring

`GET /audit` applies filters before pagination. Combine `actor` (core, studio, operator), `outcome` (success, denied), `action` (exact event name, up to 64 lowercase letters, hyphens or underscores), `subject` (UUID), `id` (positive decimal event ID) and `hours` (1, 24, 168 or 720). For example, `/api/admin/audit?hours=24&actor=core&outcome=denied` lists recent Core denials. Omit `hours` for all retained history. Times are relative to each query. Pass IDs as strings to preserve precision. Keep query strings out of access logs.

`GET /health` includes the [Core report](#monitoring-with-studio-offline) and a `delivery` snapshot of the latest SMTP attempt and synthetic test. Studio adds `relay_failed` and reports degraded status when the latest attempt in the last 24 hours was a permanent or transient rejection. A newer acceptance clears this warning. With older evidence Studio displays no recent result. This signal includes synthetic probes and is independent of historical outbox failures.

`GET /mail` preserves the aggregate queue counters and adds `observedAt`, `delivery`, mail-specific `alerts` and `byKind` for retained signup, reset and security jobs. Empty groups are omitted. `retry` includes previously claimed pending jobs without an active lease. `due` is the subset already due and `nextRetry` is the earliest future scheduled retry. `maxAttempts` is the highest attempt count among pending jobs. Counts exclude diagnostic sends. Only aggregate data crosses the mail reporting boundary. Never log recipients, job payloads, SMTP responses or tokens.

### Email settings

The `templates` object contains `signup` and `reset`. Each has its own integer `revision`, `subject`, `body` and `path`. An empty stored path follows the first entry in that purpose’s `paths` list. Submit the explicit selected path, including when switching back to the default.

~~~json
{"kind":"signup","revision":1,"path":"/account/activate","template":{"subject":"Welcome","body":"Please verify your email.\n\n{{link}}"}}
~~~

A successful save returns the resulting revision. A no-op preserves it. Both writes require recent authentication. A malformed template or unapproved path returns 400. A stale revision returns 409. For `POST /email/test`, send only `{"kind":"signup","revision":2}` using the saved revision. Success returns `{"queued":true}`. A disabled or unavailable probe returns 409, and the shared cooldown returns 429 with `Retry-After`. The worker selects the recipient. Audit events record the administrator and operation, excluding message content, credentials and destination. See [delivery operations](MAIL.md#templates-and-test-delivery).

### Account actions

POST to `/users/{id}/{action}` with the user's current lifecycle revision, for example `{"revision":0}`. The result contains `changed` and a decimal string `eventId` (null for a no-op). Record the receipt in the protected operations record. Review [account consequences and recovery](ACCOUNTS.md) first.

- `disable`, `reactivate`, `revoke-sessions`, `revoke-credentials` and `delete` use the operator transitions. Each change cancels pending resets, links, enrollment grants and sessions. Surviving accounts advance their lifecycle revision. For permanent deletion also supply `confirm` equal to the target UUID.
- `revoke-session` also requires `sessionId`. Only an active session belonging to the specified user can be revoked. A missing or mismatched session returns 404.
- `request-reset` queues the enabled user's ID and time. Duplicate pending requests coalesce. Core has five minutes to consume the request and commit a fresh link and encrypted job together. Failed transactions leave the request available for retry. Password changes cancel outstanding requests. The response confirms queuing only. Studio never receives a link or changes a password. Confirmed MFA remains required.

## Monitoring with Studio offline

Core emits a JSON `service_health` event about every 30 seconds. Collect stderr from every replica. Alert on missing reports, `unavailable`, `reset_dispatch_failed`, sustained delivery failures and the alerts below. Check the same aggregate without a Studio session using the protected operator service.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator health-status
~~~

Inspect `status` and `alerts` even on exit code zero. The database report is `ok` or `degraded`. If Core cannot check the policy, keys or database it logs `unavailable` with `health_check_failed`. A failed database connection also prevents the operator command and Studio from reading the report. Monitor reachability and the private readiness probes independently. The database holds only the latest sample per component, so a healthy replica can hide a stopped peer.

| Alert | Meaning and response |
| --- | --- |
| `core_stale`, `worker_stale` | No heartbeat or older than 90 seconds. Check processes, database connectivity and permissions. |
| `mail_backlog`, `reset_backlog` | Oldest pending job or reset request is at least 60 seconds old. Check the worker, relay or Core dispatcher. |
| `mail_unreadable` | The reporting worker lacks a required key. Follow [mail recovery](MAIL.md). |
| `cleanup_late` | An expired session, grant, limit or link remains after ten minutes. Check database contention and throughput. Each Core pass targets up to 500 expired rows per table every 30 seconds. |
| `clock_drift` | Core and database timestamps differ by over five seconds. Check clock synchronization and network delays. |
| `password_saturated`, `pool_slow` | No password slot was available at sampling time or pool acquisition exceeded one second. Check repeated samples against capacity. |
| `backup_unknown`, `backup_stale` | No successful backup was reported or the last one is over 24 hours old. Check the external backup job and recovery evidence. |

The mail report splits pending jobs into queued, leased and retry counts. It includes the oldest age in seconds, unreadable job count, worker timestamp, reset queue count and age. Accepted and failed totals cover retained rows. Workers remove terminal rows seven days after creation. Acceptance means the relay accepted the message. Check `mail_delivery` events for individual attempt outcomes. HTTP events use generated `X-Request-Id` values, route templates, status classes and elapsed milliseconds. Keep logs private and apply a retention schedule.

### Maintenance jobs

Assign a separately controlled login to `authrook_maintenance`. After a successful external backup, pass its actual completion timestamp as a bound parameter to `select auth.backup_completed($1::timestamptz)`. Future times are rejected and older reports cannot replace newer ones. This records a signal only. Schedule and verify encrypted backups, restore drills, expiry of old backups and external notifications independently.

For audit retention, approve a cutoff based on your requirements and preserve required recovery records first. Run `select auth.prune_events($1::timestamptz)` with that fixed past cutoff in short, separately committed batches. Each call removes at most 1,000 older events and returns the count. Stop on zero and retry locked rows on a later run. There is no automatic event deletion. During restore keep Core and workers stopped until restored reset requests and other outstanding proofs have been invalidated and the [restore checklist](ACCOUNTS.md#deletion-and-restore) is complete.
