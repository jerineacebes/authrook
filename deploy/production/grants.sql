-- Run with psql as authrook_migrator after each successful migrate.
\set ON_ERROR_STOP on
begin;
revoke all on schema auth from public, authrook_runtime, authrook_maintenance, authrook_worker;
revoke all on all tables in schema auth from public, authrook_runtime, authrook_maintenance, authrook_worker;
revoke all on all sequences in schema auth from public, authrook_runtime, authrook_maintenance, authrook_worker;
revoke all on schema auth from authrook_rotator;
revoke all on all tables in schema auth from authrook_rotator;
revoke all on all sequences in schema auth from authrook_rotator;
revoke all on schema auth from authrook_operator;
revoke all on all tables in schema auth from authrook_operator;
revoke all on all sequences in schema auth from authrook_operator;
revoke all on function auth.manage_account(uuid,text) from public, authrook_runtime,
    authrook_rotator, authrook_worker, authrook_maintenance;
revoke all on all functions in schema auth from public, authrook_runtime, authrook_worker,
    authrook_rotator, authrook_operator, authrook_maintenance;
grant execute on function auth.read_policy() to authrook_operator, authrook_runtime;
grant execute on function auth.update_policy(bigint,boolean,integer,integer,integer),
    auth.audit_history(bigint) to authrook_operator;
grant usage on schema auth to authrook_operator;
grant execute on function auth.manage_account(uuid,text) to authrook_operator;
grant usage on schema auth to authrook_runtime, authrook_maintenance, authrook_rotator;
grant select, insert on auth.factor_key_checks to authrook_runtime;
grant select on auth.factor_writer to authrook_runtime;
grant select on auth.factor_key_checks to authrook_rotator;
grant select, update(key_id) on auth.factor_writer to authrook_rotator;
grant select(user_id,key_id,sealed), update(sealed,key_id) on auth.factors to authrook_rotator;
grant select(id,email,verified_at,disabled_at,auth_epoch), insert(email,verified_at), update(verified_at)
    on auth.users to authrook_runtime;
grant insert on auth.identities to authrook_runtime;
grant select(user_id,phc), insert(user_id,phc), update(phc,changed_at)
    on auth.passwords to authrook_runtime;
grant select, insert, delete on auth.login_challenges to authrook_runtime;
grant select, insert(token,user_id,expires,mfa), delete on auth.sessions to authrook_runtime;
grant select, insert(digest,email,purpose), delete on auth.links to authrook_runtime;
grant select, insert, update(last_step), delete on auth.factors to authrook_runtime;
grant select, insert, delete on auth.mfa_grants to authrook_runtime;
grant select(key_id,expires) on auth.mfa_grants to authrook_rotator;
grant select, insert, delete on auth.recovery_codes to authrook_runtime;
grant select, insert, update(attempts,expires), delete on auth.limits to authrook_runtime;
-- Upgrades must also retire the old direct audit insert grant.
revoke insert(user_id,event) on auth.events from authrook_runtime;
grant execute on function auth.record_event(uuid,text) to authrook_runtime;
grant execute on function auth.prune_events(timestamptz),auth.backup_completed(timestamptz) to authrook_maintenance;
grant execute on function auth.service_health() to authrook_operator;
grant execute on function auth.core_heartbeat(integer,integer,bigint) to authrook_runtime;
grant execute on function auth.worker_heartbeat(bigint) to authrook_worker;
grant select on auth.email_settings to authrook_runtime;
grant execute on function auth.take_test(), auth.observe_relay(boolean), auth.report_relay(uuid,text) to authrook_worker;
grant select,delete on auth.reset_requests to authrook_runtime;
grant insert on auth.mail_outbox to authrook_runtime;
grant usage on schema auth to authrook_worker;
grant select on auth.deliverable_links to authrook_worker;
grant select, delete, update(lease,lease_until,attempts,next_attempt,sealed,link_digest,recipient_id,outcome)
    on auth.mail_outbox to authrook_worker;
-- The private listener has no application table access. The operator can
-- issue tickets and revoke administrator access, but cannot read Studio data.
revoke all on schema auth from authrook_admin;
revoke all on all tables in schema auth from authrook_admin;
revoke all on all functions in schema auth from authrook_admin;
revoke all on schema studio from public, authrook_runtime, authrook_worker,
    authrook_rotator, authrook_operator, authrook_maintenance, authrook_admin;
revoke all on all tables in schema studio from public, authrook_runtime, authrook_worker,
    authrook_rotator, authrook_operator, authrook_maintenance, authrook_admin;
revoke all on all functions in schema studio from public, authrook_runtime, authrook_worker,
    authrook_rotator, authrook_operator, authrook_maintenance, authrook_admin;
grant usage on schema studio to authrook_operator, authrook_admin;
grant execute on function studio.control(text,text) to authrook_operator;
grant execute on function studio.email_settings(),studio.save_email(text,bigint,text,text,text),
    studio.request_test(text,bigint) to authrook_admin;
grant execute on function studio.record_event(text), studio.users_page(uuid,integer,uuid,text),
    studio.sessions_page(uuid,integer,uuid), studio.change_account(uuid,bigint,text,uuid),
    studio.change_policy(bigint,boolean,integer,integer,integer,text), studio.view_policy(),
    studio.filtered_history(bigint,bigint,text,text,text,uuid,integer),
    studio.mail_report(), studio.health(), studio.overview(), studio.dashboard() to authrook_admin;
grant select,update(phc,sealed,last_step,recovering,epoch) on studio.owner to authrook_admin;
grant select,delete on studio.tickets to authrook_admin;
grant select,insert,delete on studio.codes,studio.pending to authrook_admin;
grant select,insert(digest,epoch),update(seen),delete on studio.sessions to authrook_admin;
grant select,insert,update(attempts,expires) on studio.limits to authrook_admin;
commit;
