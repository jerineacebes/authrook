# Rotate FerruLatch authenticator keys

This procedure changes the encryption protecting stored TOTP seeds. Users keep their existing authenticator, recovery codes and sessions. Start with a staging restore and synthetic accounts. For suspected compromise, use the incident procedure below.

## Prepare the deployment

1. Back up the database and separately escrow the existing key with the backup identifier. Test restoring both. Keep an inventory of which key IDs each retained backup needs. Use a secret manager with separate permissions for MFA, database and SMTP credentials.
2. On an installation that already has the previous production roles, run [rotation-role.sql](rotation-role.sql) once as administrator in the dedicated database. New installations get the role from [bootstrap.sql](bootstrap.sql). Set an independent login password with `\password ferrulatch_rotator`. Provide the corresponding verified PostgreSQL URL in `rotation_url`. The rotation container receives that file, the database CA and the MFA keyring. It has no SMTP or application login secrets.
3. Keep the original key in place. Run the [migration and grant steps](README.md#deploy-and-verify) before starting new binaries. Schedule the index build for an appropriate maintenance window on large tables. Migration 0002 labels every previous factor as version 1 and preserves its ciphertext. The initial writer is version 1. The original raw `FERRULATCH_KEY` or `FERRULATCH_KEY_FILE` continues to work.
4. Replace **all** legacy binaries before activating another version. Confirm readiness and successful TOTP login on each replica. During initial registration the service verifies an existing legacy sample, if present, before storing an encrypted check record. Use the full verification command below to check every row.

## Stage readers, then switch writers

Generate a fresh, independent 32-byte random key in the secret manager. Encode each key as unpadded base64url. Replace the `mfa_key` secret with a single-line JSON array in this form. The values below are placeholders.

~~~json
[{"id":1,"key":"ORIGINAL_KEY"},{"id":2,"key":"NEW_KEY"}]
~~~

IDs are positive signed 32-bit integers. Always allocate a new ID. Array order has no effect. Duplicate IDs, duplicate key bytes and invalid encodings fail startup. Keep the ID in the JSON even after retiring version 1. A bare key always means version 1.

Roll out the combined secret to every replica and the rotation job. Restart each API process to reload it, draining one replica at a time. A running process does not reload the file. Check the deployment's secret revision and private readiness endpoint for **each** replica. Registration proves that at least one reader loaded the new key. It cannot confirm fleet-wide rollout. Do not activate while a stale reader can receive traffic.

Run these commands from the checkout root using the same project name and image digest as the API.

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm rotation key-status
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm rotation verify-keys
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm rotation activate-key 2
~~~

Check for zero failures before activating. The writer ID is stored once per database. New enrollments read it under a transaction lock. Existing factors continue to select their own version. Verify a synthetic existing login and a new enrollment. A missing required version or a mismatched check record fails startup or readiness. Restore the correct secret revision and restart affected replicas if either fails.

## Re-encrypt and resume

~~~sh
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm rotation rotate-keys 100
docker compose -p myapp-auth -f deploy/production/compose.yaml run --rm rotation key-status
~~~

Each invocation commits one batch of up to 100 rows by default. Use 1–1000 and keep batches small enough for your latency budget. Each successful row records its new key ID, so rerunning after a crash skips committed work. Busy rows are skipped. A result of `rotated=0` can mean rows are temporarily locked. Repeat with a delay until `key-status` shows the intended active version and `remaining=0`. Wait for `pending_old_grants=0` as well. Setup grants keep their original encryption version until confirmation, cancellation or expiry (at most ten minutes). Confirmation encrypts the active seed with the current writer. Removing a reader early will fail readiness. Monitor sign-in failures and database waits throughout.

Stop on any nonzero exit. Send failures to the on-call operator. An integrity failure rolls back the affected batch. Retain all keys, check the secret versions and compare an isolated backup before attempting repair. Never delete an affected factor to bypass an error.

Run `verify-keys` again. It reads a consistent snapshot in pages and reports checked and failed counts by version. Schedule the full scan outside peak load. Confirm a previously enrolled user can authenticate and a previously consumed code stays unusable. Once counts and verification pass, remove unused keys from live secrets and roll all readers again. Keep the retired versions in restricted escrow until all corresponding backups expire. Do not delete the encrypted key checks or reuse an ID.

## Rollback and recovery

- **Routine rollback.** Stop jobs, restore the combined keyring to every reader and verify readiness. Activate the previous version by ID and repeat the batches and verification in reverse. Stay on a version-aware binary and preserve the expanded schema. A single-key binary cannot read mixed ciphertext.
- **Backup restore.** Restore in isolation with outgoing mail and application traffic blocked. Supply the key versions matching that backup, including its active writer. Run the migrations and grants if needed. For a legacy backup, initialize a private reader with the original key first. Run `key-status` and `verify-keys`. Follow the [recovery plan](../../PRODUCTION_READINESS.md) to reconcile revoked credentials and account changes before admitting traffic.
- **Suspected key or seed disclosure.** Restrict affected access, preserve evidence, revoke sessions, invalidate recovery material and arrange verified re-enrollment. Re-encrypting a copied seed cannot revoke a copy. Do not switch back to a compromised key. Do not bypass MFA through an email-only reset.
