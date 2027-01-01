# Release qualification

**Current decision — synthetic evaluation only.** This checkout includes a short rehearsal and gates for extended testing. A passing local report cannot approve a pilot. Keep the [rollout checklist](../../PRODUCTION_READINESS.md#h-gono-go-checklist) and a private review record for each candidate.

## Reproduce the short rehearsal

From a clean repository checkout on an isolated Linux amd64 Docker host with Compose v2, Git, Node 24, npm and tar, run the following commands. Use a disposable Docker context. The harness generates its own credentials and network and has no external target option. A scanner database refresh requires outbound access.

~~~sh
npm ci --ignore-scripts
npm audit --audit-level=high
npm test
npm run packaging
node tests/deployment.mjs
docker build -t authrook:local .
node tests/cli.mjs
node tests/mail/run.mjs
node tests/production/run.mjs
npm run security
npm run qualify
npm run evidence
node scripts/check-image.mjs authrook:local dist/qualification.json
(cd dist && sha256sum -c TESTED_SHA256SUMS)
~~~

Also run the Rust, PostgreSQL and SDK checks in the verification workflow. Run the suite with no production credentials or mounted production data. Use a new checkout for each candidate. An interrupted run may leave a Docker project beginning with `arqual`. Identify the exact project by Docker labels before removing its disposable containers, network and volumes. Do not share a Docker daemon with an application.

## Capacity and failure recovery

For the extended run set `QUALIFY_RPS` to the approved peak session checks per second (integer 1–500). Run `npm run qualify -- --full`, refresh `npm run security`, then `npm run evidence -- --full`. Allow over 25 hours for this sequence. Review the expected login volume, mail rate, dataset and hardware before assigning the peak. The workload assumes one small application.

| Profile | Peak | Burst at double peak | Soak at peak | Two-request login interval at peak |
|---|---:|---:|---:|---:|
| Short, default 10 checks/s | 12 s | 8 s | 12 s | 12 s |
| Full, explicit peak required | 60 min | 15 min | 24 h | 24 s |

A separate preflight records twelve samples each for password-only, combined and two-screen login, plus direct and server SDK identity checks. It checks policy changes across replicas, confirms on a different replica and resets application MFA to Required. These small samples are diagnostic. Under load, endToEnd measures both steps together, excluding user input.

The generator alternates between two Core replicas and rotates 25 of 28 synthetic users. It checks identity and MFA on each session, uses a recovery code on the first login per user and TOTP thereafter, and requests a reset every second login interval. Burst halves the login interval. A worker sends to Mailpit and the run checks cleanup. The workload reaches Core on the isolated network. Repeat through the target ingress with representative traffic and record resource headroom, backlog, saturation and time to recover. Check clock skew and alert delivery on the intended infrastructure. Short results do not establish capacity, monthly availability or inbox delivery.

Each phase requires all scheduled requests, zero missed arrivals or errors, session p95 below 100 ms and each login step p95 below 750 ms. Every reset must reach SMTP and at least 99% must be accepted within 60 s of job creation. The report includes p50/p95/p99 in milliseconds (15001 means overflow), container CPU and memory maxima and sampled Core pool waits. Inspect trends separately for sustained growth. These thresholds remain provisional pending app owner approval.

1. Kill one Core replica, prove the other accepts a known session, restart and verify both. Exhaust the runtime role's database connections, require 503 without a new session and check service after capacity returns.
2. Seed a streaming PostgreSQL 17 standby, wait for a known WAL position, stop the primary, promote the standby and recheck both replicas. This measures a coordinated failover with a replay fence. Test the actual provider's fencing, routing, unplanned loss and reconnect behavior separately.
3. Make a logical snapshot with live user and administrator credentials. Spend a recovery code, revoke sessions, disable an account and delete another. Stop services, restore to an isolated database and invalidate sessions, codes, tickets, pending proofs (including auth.login_challenges), links and queued jobs before attaching readers. Replay changes from independently retained fixture IDs and quarantine an uncertain identity. Reject stale credentials, then check fresh MFA sign-in for the known user and owner with the original IDs.
4. Require a snapshot age at simulated stop of at most five minutes and safe service within one hour. The logical drill shares the cluster's roles and keys. Before pilot and quarterly, repeat with encrypted backups, archived WAL, separately recovered keys, the real reconciliation journal and isolated infrastructure. Measure actual lost writes and time through reopening. Keep traffic and SMTP closed until every change is accounted for. Follow [G1](../../PRODUCTION_READINESS.md#g1-restore-without-restoring-revoked-access).
5. Review the separate SMTP outage, retry, worker crash, wrong key, pre-rotation restore, clock health and rollback tests. Conduct a timed incident exercise with the on-call team. Inject a synthetic alert, acknowledge it, contain the affected flow, preserve redacted evidence, restore or roll forward, verify revocation and record who approved reopening. Escalate unexpected access or exposed credentials immediately.

## Security review record

This is a first-party review of controls and automated tests. Keep independent review, findings and retest evidence in restricted storage. No pilot approval or exception is granted here.

| Boundary | Checks reviewed | Remaining evidence and responsible role |
|---|---|---|
| Public authentication | SDK smoke, exact origin and cookies, concurrent MFA, logout and lifecycle revocation | App owner reviews proxy, application pages, logging, cookie isolation and authorization |
| Private Studio | Production overlay, separate owner session, MFA, operator revocation, runtime grant denials | Platform verifies real network isolation, bootstrap custody and emergency access |
| Recovery and mail | Wrong keys, encrypted queue, duplicate delivery, stale proofs and restored access | Incident lead times actual backup recovery and verifies alert routing and reconciliation |
| Distribution | Locked builds, pinned images and actions, npm audit, Trivy checks, checksum and image identity checks | Maintainer verifies signed downloads and inspects all dependency changes before release |
| Independent review | Pending | Independent reviewer records scope, applicable ASVS controls, exclusions, severity, fixes and retests for Core and Studio |

The initial Debian runtime scan reported high-severity package advisories. The Linux amd64 build now ships the static binary, CA roots and licenses in a non-root scratch image. The local rescan reported no high or critical findings. The lockfile still includes `rsa 0.9.10` (medium, CVE-2023-49092). Cargo's normal/build graph for the release target excludes it. CI checks that conclusion. The dependency maintainer must recheck every dependency change and resolve or renew this disposition before the next candidate or within 30 days, whichever comes first. No high or critical finding can be waived. The CycloneDX inventory describes lockfile dependencies, including optional packages. A scanner cannot establish absence of runtime vulnerabilities.

## Record and decision

Collect `dist/qualification.json`, `dist/components.cdx.json`, `dist/TESTED_SHA256SUMS` and links to the exact verification and long runs. Reports identify the local image, layers, Git revision, dirty status, common package version, schema, hardware, timing, scanner database date and counters. Keep local `evidence/*-advisories.json` private. Do not attach secrets, payloads, dumps or personal data. Before approving a release, retain this record beyond CI artifact expiry.

- Candidate tag, clean commit, registry digest, package hashes, compatibility range and rollback digest
- Environment, region, approved traffic mix, data size, thresholds, actual observations, dates and report links
- Named backend, platform, security, application and incident owners with dated decisions
- Restricted review and incident links, each lower risk's owner, deadline, exception expiry and retest result
- Backup point, lost writes, safe recovery time, access reconciliation, alert receipt and rollback results

Block on missing evidence, failed checks, unauthorized access, failed revocation, unreviewed findings or expired exceptions. Require independent sign-off before an opt-in pilot. Require at least seven stable pilot days before widening access. Follow the [release procedure](../../RELEASING.md) for tag protections and provenance.
