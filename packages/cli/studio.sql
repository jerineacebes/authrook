-- Development only. Keep the listener off Core tables and operator procedures.
begin;
select 'create role authrook_admin' where not exists
    (select from pg_roles where rolname='authrook_admin') \gexec
alter role authrook_admin login password :'password';
alter role authrook_admin set statement_timeout = '5s';
revoke all on schema auth from authrook_admin;
revoke all on all functions in schema studio from authrook_admin;
grant usage on schema studio to authrook_admin;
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
