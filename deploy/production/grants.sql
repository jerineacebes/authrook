-- Run with psql as ferrulatch_migrator after each successful migrate.
\set ON_ERROR_STOP on
begin;
revoke all on schema auth from public, ferrulatch_runtime, ferrulatch_maintenance, ferrulatch_worker;
revoke all on all tables in schema auth from public, ferrulatch_runtime, ferrulatch_maintenance, ferrulatch_worker;
revoke all on all sequences in schema auth from public, ferrulatch_runtime, ferrulatch_maintenance, ferrulatch_worker;
revoke all on schema auth from ferrulatch_rotator;
revoke all on all tables in schema auth from ferrulatch_rotator;
revoke all on all sequences in schema auth from ferrulatch_rotator;
revoke all on schema auth from ferrulatch_operator;
revoke all on all tables in schema auth from ferrulatch_operator;
revoke all on all sequences in schema auth from ferrulatch_operator;
revoke all on function auth.manage_account(uuid,text) from public, ferrulatch_runtime,
    ferrulatch_rotator, ferrulatch_worker, ferrulatch_maintenance;
revoke all on all functions in schema auth from public, ferrulatch_runtime, ferrulatch_worker,
    ferrulatch_rotator, ferrulatch_operator, ferrulatch_maintenance;
grant execute on function auth.read_policy() to ferrulatch_operator, ferrulatch_runtime;
grant execute on function auth.update_policy(bigint,boolean,integer,integer,integer),
    auth.audit_history(bigint) to ferrulatch_operator;
grant usage on schema auth to ferrulatch_operator;
grant execute on function auth.manage_account(uuid,text) to ferrulatch_operator;
grant usage on schema auth to ferrulatch_runtime, ferrulatch_maintenance, ferrulatch_rotator;
grant select, insert on auth.factor_key_checks to ferrulatch_runtime;
grant select on auth.factor_writer to ferrulatch_runtime;
grant select on auth.factor_key_checks to ferrulatch_rotator;
grant select, update(key_id) on auth.factor_writer to ferrulatch_rotator;
grant select(user_id,key_id,sealed), update(sealed,key_id) on auth.factors to ferrulatch_rotator;
grant select(id,email,verified_at,disabled_at,auth_epoch), insert(email,verified_at), update(verified_at)
    on auth.users to ferrulatch_runtime;
grant insert on auth.identities to ferrulatch_runtime;
grant select(user_id,phc), insert(user_id,phc), update(phc,changed_at)
    on auth.passwords to ferrulatch_runtime;
grant select, insert(token,user_id,expires,mfa), delete on auth.sessions to ferrulatch_runtime;
grant select, insert(digest,email,purpose), delete on auth.links to ferrulatch_runtime;
grant select, insert, update(last_step), delete on auth.factors to ferrulatch_runtime;
grant select, insert, delete on auth.mfa_grants to ferrulatch_runtime;
grant select(key_id,expires) on auth.mfa_grants to ferrulatch_rotator;
grant select, insert, delete on auth.recovery_codes to ferrulatch_runtime;
grant select, insert, update(attempts,expires), delete on auth.limits to ferrulatch_runtime;
-- Upgrades must also retire the old direct audit insert grant.
revoke insert(user_id,event) on auth.events from ferrulatch_runtime;
grant execute on function auth.record_event(uuid,text) to ferrulatch_runtime;
grant execute on function auth.prune_events(timestamptz),auth.backup_completed(timestamptz) to ferrulatch_maintenance;
grant execute on function auth.service_health() to ferrulatch_operator;
grant execute on function auth.core_heartbeat(integer,integer,bigint) to ferrulatch_runtime;
grant execute on function auth.worker_heartbeat(bigint) to ferrulatch_worker;
grant select on auth.email_settings to ferrulatch_runtime;
grant execute on function auth.take_test(), auth.observe_relay(boolean), auth.report_relay(uuid,text) to ferrulatch_worker;
grant select,delete on auth.reset_requests to ferrulatch_runtime;
grant insert on auth.mail_outbox to ferrulatch_runtime;
grant usage on schema auth to ferrulatch_worker;
grant select on auth.deliverable_links to ferrulatch_worker;
grant select, delete, update(lease,lease_until,attempts,next_attempt,sealed,link_digest,recipient_id,outcome)
    on auth.mail_outbox to ferrulatch_worker;
-- The private listener has no application table access. The operator can
-- issue tickets and revoke administrator access, but cannot read Studio data.
revoke all on schema auth from ferrulatch_admin;
revoke all on all tables in schema auth from ferrulatch_admin;
revoke all on all functions in schema auth from ferrulatch_admin;
revoke all on schema studio from public, ferrulatch_runtime, ferrulatch_worker,
    ferrulatch_rotator, ferrulatch_operator, ferrulatch_maintenance, ferrulatch_admin;
revoke all on all tables in schema studio from public, ferrulatch_runtime, ferrulatch_worker,
    ferrulatch_rotator, ferrulatch_operator, ferrulatch_maintenance, ferrulatch_admin;
revoke all on all functions in schema studio from public, ferrulatch_runtime, ferrulatch_worker,
    ferrulatch_rotator, ferrulatch_operator, ferrulatch_maintenance, ferrulatch_admin;
grant usage on schema studio to ferrulatch_operator, ferrulatch_admin;
grant execute on function studio.control(text,text) to ferrulatch_operator;
grant execute on function studio.email_settings(),studio.save_email(text,bigint,text,text,text),
    studio.request_test(text,bigint) to ferrulatch_admin;
grant execute on function studio.record_event(text), studio.users_page(uuid,integer,uuid,text),
    studio.sessions_page(uuid,integer,uuid), studio.change_account(uuid,bigint,text,uuid),
    studio.change_policy(bigint,boolean,integer,integer,integer), studio.view_policy(),
    studio.filtered_history(bigint,bigint,text,text,text,uuid,integer),
    studio.mail_report(), studio.health(), studio.overview() to ferrulatch_admin;
grant select,update(phc,sealed,last_step,recovering,epoch) on studio.owner to ferrulatch_admin;
grant select,delete on studio.tickets to ferrulatch_admin;
grant select,insert,delete on studio.codes,studio.pending to ferrulatch_admin;
grant select,insert(digest,epoch),update(seen),delete on studio.sessions to ferrulatch_admin;
grant select,insert,update(attempts,expires) on studio.limits to ferrulatch_admin;
commit;
