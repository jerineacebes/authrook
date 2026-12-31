# Account operations

Use the private, one-shot `operator` service from the repository root with the [production settings](README.md). No Studio process, public management endpoint, MFA key or mail key is required. Control access to Docker, the operator database login and its secret file. Anyone with that login can invoke the database function directly, including deletion. The CLI confirmation prevents mistakes and is not an authorization check.

## Before the first operation

- For a new installation use [bootstrap.sql](bootstrap.sql). For an existing installation without this role run [operator-role.sql](operator-role.sql) once as the database administrator. Provision a separate password for `ferrulatch_operator` and a verified TLS connection URL in `operator_url`. Do not grant membership to the API, worker or application.
- Stop legacy processes, apply [migration 0006](../../migrations/0006_account_lifecycle.sql) and [policy migration 0007](POLICIES.md) with the migration job, then apply [grants.sql](grants.sql) as the migrator. Deploy matching API and worker versions. Older API versions cannot check the version of a password proof. Drain pre-upgrade security notices before deletion if required by your retention policy. See [mail retention](MAIL.md#security-notifications).
- Verify the deployment and immutable Core user UUID against the application's account record. Check the identity of the requester independently. Record the human operator, approved action, reason, UUID and time in a protected log independent of database recovery. The database records the login, which can be shared by multiple operators. Keep secrets and personal details out of command lines and support logs.

## Choose one operation

Replace `UUID` with the verified target. Run only the chosen command.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator disable-user UUID
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator reactivate-user UUID
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator revoke-sessions UUID
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator revoke-credentials UUID
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm --no-deps operator delete-user UUID --confirm-delete
~~~

Every change invalidates existing sessions, pending MFA enrollment and replacement, outstanding email links and their queued deliveries, and password proofs captured before the change. Revalidate sessions on every protected request. Already authorized application work and externally issued credentials require separate cancellation.

| Command | Effect after commit |
| --- | --- |
| `disable-user` | Blocks login and new reset links. Keeps the address reserved, password, confirmed authenticator and unused recovery codes. |
| `reactivate-user` | Enables fresh authentication. Nothing revoked is restored. An unfinished enrollment requires a fresh password reset. |
| `revoke-sessions` | Signs out all devices. Preserves account status and long-lived credentials. A fresh login is possible for an active account. |
| `revoke-credentials` | Also removes the password and all recovery codes. Preserves disabled status and the confirmed authenticator. An active user must request a new password reset, then use the existing authenticator and regenerate codes. |
| `delete-user` | Permanently removes the Core account and releases the address. A later signup gets a different UUID. Use disablement to block re-registration. |

If the authenticator may be compromised, disable the account first and keep it disabled pending a safe resolution. Revoking credentials without a working authenticator can lock the owner out. There is no support bypass for lost MFA.

Save the returned audit event number with the protected record. A repeated disable or reactivation of an account already in that state reports `unchanged`. A missing UUID fails. A timeout or lost connection can leave the outcome unknown. Check audit history with an authorized database administrator before retrying, especially after a user may have signed in again.

## Deletion and restore

1. Disable access and coordinate the deletion with the application owner. Revoke application sessions, tokens and permissions. Delete or anonymize profile data and associated resources according to the application's retention obligations. If an application foreign key blocks deletion, resolve it with the owner. Core rolls the entire operation back on failure.
2. Delete the Core UUID. The transaction removes identity mappings, password, MFA material, recovery codes, sessions, links, grants, and pending linked mail including new security notices. Already transmitted mail cannot be recalled. Authentication events retain timestamps and action names but lose the user reference, including the deletion receipt. Never associate old data with a new account by matching email.
3. Apply the deployment's event and backup retention schedule. Keep access to independent deletion records limited through the last recoverable backup that could contain the account. Hashed throttling buckets age out on the normal cleanup cycle. Completed mail metadata is purged after seven days. Deletion from the live database does not rewrite backups or provider records.
4. Restore with traffic and SMTP **off**. Before starting Core or workers, invalidate restored sessions, links, grants, queued jobs and pending Studio reset requests (`auth.reset_requests`). Reconcile the independent record by UUID, replay deletions against the isolated restore, and reconcile disabled accounts, revoked credentials, factor changes and used codes with the application owner. Verify deleted identities are absent from both databases and revoked access still fails. Keep unresolved accounts quarantined. Follow the [recovery checklist](../../PRODUCTION_READINESS.md) before reopening traffic.
