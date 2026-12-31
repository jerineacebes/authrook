# Operating authentication email

## Roll out the worker

1. Back up the database and secrets separately and rehearse the upgrade in isolation. For the previous production profile, review the reserved role and its memberships, then run [worker-role.sql](worker-role.sql) once as administrator in the dedicated database. Set a fresh password with `\password ferrulatch_worker`. Fresh installations use [bootstrap.sql](bootstrap.sql) instead.
2. Provision `worker_url` for that login and `mail_key` with 32 independently generated random bytes encoded as unpadded base64url. Never reuse an MFA key. Give both API and worker the same mail keys and exact `PUBLIC_ORIGIN`. The origin is authenticated as part of the job. A mismatch invalidates jobs. Keep SMTP submission credentials on the worker alone. Restrict outbound mail to the approved relay.
3. Follow the [headless cutover and deployment commands](README.md#headless-cutover) through migration 0012. See [operational monitoring](MANAGEMENT.md) for queue alerts and Studio reset requests. Only the legacy headless cutover invalidates pre-0005 links. Migration 0011 preserves existing jobs. New jobs encrypt the saved template and application path alongside the address and token. The worker authenticates the origin and keeps the original destination on retries. For later path changes, keep the previous page working until outstanding links expire (up to 15 minutes from issuance).
4. Verify both signup and password reset with a controlled mailbox. Check sender authorization, STARTTLS, SPF, DKIM, DMARC, inbox placement and provider bounce handling in staging. SMTP acceptance only confirms relay handoff. FerruLatch has no bounce consumer.

## Security notifications

Migration 0004 adds encrypted security notices independent of verification and reset links. Stop older workers before enabling producers that write these jobs. A notice is queued in the same transaction as enrollment, authenticator replacement, recovery-code use, code regeneration or password reset. A failure to enqueue rolls back that change. A later SMTP outage leaves the committed change intact.

Migration 0006 records the account UUID on new pending security notices. The worker clears it with the encrypted payload on a terminal outcome. Deleting an account cancels these notices. Disablement and credential revocation preserve security alerts. Earlier encrypted notices lack the UUID and can still arrive until their 24-hour expiry. To avoid delivery after deletion, stop old producers, drain the queue and verify there are no pending security notices before switching. A job already handed to SMTP can still arrive. Deleted links cannot be redeemed.

Notices contain the event description and site origin. Never include a seed, grant, password, recovery code or session value. They use the same bounded retry schedule as link mail with a 24-hour expiry, so allow up to 24 hours for pending jobs during a mail key rotation. Eight attempts may exhaust the budget sooner. Investigate missed notices through the operator's incident process. Never trigger another security change just to resend a notice.

## Monitor and recover

Run from the checkout with the deployment environment loaded. Use the same project name as the deployment.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml ps worker
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps worker mail-status
~~~

Poll independently of the worker. API readiness does not check mail. Alert on a stopped worker, repeated failures, unknown keys or pending age over 60 seconds. Pause rollout at five minutes. Each worker also checks every 30 seconds and logs aggregate backlog warnings. Keep addresses, tokens, keys, message bodies and raw SMTP errors out of logs and tickets.

| State | Interpretation and response |
| --- | --- |
| queued, leased, retry | Pending work. Check worker health, database and relay connectivity, credentials, key coverage and time synchronization. Oldest age starts at enqueue. |
| accepted | Relay accepted the message. Check provider reports for later delivery issues. |
| permanent | SMTP 5xx. Check sender policy, credentials and provider errors before requesting new mail. |
| invalid | Decryption or message construction failed. Check deployment origin and key configuration, then investigate integrity. |
| exhausted, expired, cancelled | Retry budget, deadline or eligibility ended delivery. Fix any backlog before requesting new mail. |

Each worker sends one job at a time. Scale workers within the PostgreSQL and provider limits. Claims have a 90-second lease. After a restart another worker can reclaim abandoned jobs without operator intervention. A temporary failure schedules another attempt after 5, 10, 20, 40, 80, 160 or 320 seconds plus 0–4 seconds of jitter. Each claim consumes an attempt, including interruptions. At most eight sends are attempted. Workers skip links with 30 seconds or less remaining in the original 15-minute lifetime.

An interruption after SMTP acceptance can produce duplicates. Retries reuse the same Message-ID and one-use link. A request already in flight can still arrive after cancellation. For a resend, ask the user to repeat signup or password reset once and use the newest link. Respect rate limits. Never requeue stored ciphertext or disclose account eligibility.

Terminal updates clear ciphertext and the link reference. Cleanup drops terminal records seven days after creation. Deleting a link also removes its pending job, so aggregate counts are operational snapshots and cannot reconstruct a delivery history. Keep workers and SMTP disabled during database restoration. Invalidate restored links and discard restored pending notices before reopening traffic to prevent replay.

## Rotate mail keys

Use one line of comma-separated unpadded keys without spaces. The API encrypts with the first. Workers select a loaded key by fingerprint and leave unknown jobs pending until a compatible reader is available or they expire.

1. Deploy `old,new` to every worker and API. Recreate containers after changing mounted secrets. Verify workers are processing a synthetic request.
2. Switch writers to `new,old`. Keep both keys on readers through the rollback window. Test delivery from each API replica. Roll back the writer order if needed.
3. After the last old writer has been gone for at least 24 hours, allow cleanup to run. Check for pending work and missing-key warnings. Remove the previous key only after old jobs have drained. Keep escrowed keys according to backup policy. Never roll back to a reader missing a key for a live job.

## Templates and test delivery

For the 0011 upgrade, drain old producers and workers before migration and reapply [grants](grants.sql). Start the upgraded workers before Core resumes issuance. The new worker accepts old three-field encrypted payloads and the new template snapshots. Older workers cannot read new jobs. Keep compatible workers for any rollback. Update the private gateway and Studio image together. Refresh the dashboard after upgrading.

### Approved pages and content

Set the two default paths and optional `FERRULATCH_VERIFY_ALTERNATES` and `FERRULATCH_RESET_ALTERNATES` lists identically for migration, Core, Studio and workers. Run [check-pages.mjs](check-pages.mjs) with the same settings before offering destinations. Check every page against its intended SDK method. An explicit alternate must remain approved until Studio switches away from it. Core readiness fails if a selected path disappears. Restore the missing configuration or select another approved path through Studio. Keep previously issued destinations operational for at least the full link lifetime after the last issuance.

Use [Studio](STUDIO.md#manage-policies-and-email) to publish a message. Plain-text subjects allow up to 100 UTF-8 bytes and bodies up to 1,200. Use letters, numbers, ordinary spaces, commas, exclamation and question marks, parentheses, hyphens, apostrophes and sentence-ending periods. Line breaks are allowed in the body. Include exactly one standalone `{{link}}` line. The service supplies the full same-origin link, including the fragment. HTML, extra placeholders and custom URLs are rejected. Templates are project configuration visible to the owner. Keep secrets, user information and credentials out of them. Security notifications have fixed wording.

### Relay diagnostics

Set `SMTP_TEST_TO` on every worker to the same controlled synthetic address to enable diagnostics. Omit it to disable tests. Keep SMTP credentials, sender and recipient configuration outside Studio. Worker configuration changes require recreating all workers. The readiness display uses the latest worker heartbeat and the most recently reported SMTP attempt across normal and test mail. A heartbeat older than 90 seconds is stale. A result older than 24 hours is historical. Check queue age, retries and missing keys even when the latest attempt succeeded.

Studio can queue one test per minute per deployment. A worker claims the saved revision and sends the subject with a test prefix and a non-redeemable `#studio-test` fragment. No user lookup, live token or authentication link record is involved. A newer template cancels queued tests for that purpose. In-flight sends may still complete. The latest test status is kept separately from normal mail counters.

- **queued** or **sending** means the worker has yet to report a final result.
- **accepted** means the SMTP peer accepted the message. Verify receipt separately in the controlled inbox.
- **transient** or **permanent** indicates a transport problem or rejection. Inspect the relay and worker configuration.
- **invalid** or **cancelled** means the worker could not render the selected version or it was replaced while pending.
- **unknown** means no result was confirmed within five minutes. Check the inbox before requesting another test. Diagnostics do not automatically resend after an ambiguous result. Normal encrypted jobs retain their existing retries.

Before starting workers on a restored database, cancel old queued or in-flight test requests and clear stale readiness evidence under the migration owner. Recheck all path approvals, active template revisions and the controlled test address.
