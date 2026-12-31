-- One-time breaking cutover. Stop legacy API replicas and workers first.
-- Deleting a link also deletes every linked pending/retry/leased mail job.
-- Keep independent security notices, terminal records and confirmed accounts.
delete from auth.links;
delete from auth.mfa_grants;
