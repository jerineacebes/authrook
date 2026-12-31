-- Studio has one installation owner, independent of application identities.
create schema studio;
revoke all on schema studio from public;
create table studio.owner(
    singleton boolean primary key default true check(singleton),
    id uuid unique not null default gen_random_uuid(),
    phc text, sealed bytea, last_step bigint not null default -1,
    epoch bigint not null default 0,
    recovering boolean not null default false,
    check ((phc is null)=(sealed is null))
);
insert into studio.owner default values;
create table studio.tickets(
    singleton boolean primary key default true check(singleton),
    digest text not null, recovery boolean not null,
    expires timestamptz not null default clock_timestamp()+interval '10 minutes'
);
create table studio.pending(
    singleton boolean primary key default true check(singleton),
    digest text not null, sealed bytea not null, recovery boolean not null,
    expires timestamptz not null default clock_timestamp()+interval '5 minutes'
);
create table studio.codes(digest text primary key);
create table studio.sessions(
    digest text primary key, epoch bigint not null,
    issued timestamptz not null default clock_timestamp(),
    seen timestamptz not null default clock_timestamp(),
    verified timestamptz not null default clock_timestamp()
);
create table studio.limits(
    scope text primary key, attempts integer not null, expires timestamptz not null
);

alter table auth.events add column admin_id uuid;
create function studio.record_event(action text) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
    if action is null or action not in ('admin_setup_started','admin_activated','admin_recovery_started',
        'admin_recovered','admin_login','admin_reauthenticated','admin_logout','admin_logout_all',
        'admin_denied','admin_limited','admin_codes_replaced') then
        raise exception 'Invalid administrator action';
    end if;
    insert into auth.events(admin_id,event) select id,action from studio.owner;
end;
$$;

-- The operator can issue a one-use ticket or revoke access. It cannot read
-- authentication material, sign in or replace the active owner by bootstrap.
create function studio.control(action text, proof text) returns boolean
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
    account studio.owner;
begin
    select * into strict account from studio.owner where singleton for update;
    if action='admin-revoke' then
        delete from studio.sessions;
        update studio.owner set epoch=epoch+1;
    elsif action in ('admin-bootstrap','admin-recovery') and proof ~ '^[A-Za-z0-9_-]{43}$' then
        if (account.phc is null)<>(action='admin-bootstrap') then return false; end if;
    else
        raise exception 'Invalid operator command';
    end if;
    delete from studio.tickets;
    delete from studio.pending;
    if action<>'admin-revoke' then
        insert into studio.tickets(digest,recovery) values(proof,action='admin-recovery');
    end if;
    insert into auth.events(admin_id,event,operator_login) values(account.id,action,session_user);
    return true;
end;
$$;
revoke all on function studio.control(text,text),studio.record_event(text) from public;

-- Keep the existing bounded operator feed. The runtime cannot set admin_id.
create or replace function auth.audit_history(before_id bigint) returns setof jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object(
        'id',id::text, 'at',created_at, 'subject',coalesce(admin_id,user_id),
        'action',case when admin_id is not null or auth.runtime_action(event) or
            (operator_login is not null and event in ('policy_updated','disable-user',
            'reactivate-user','revoke-sessions','revoke-credentials','delete-user'))
            then event else 'legacy' end,
        'actor',case when operator_login is not null then 'operator' when admin_id is not null then 'studio' else 'core' end,
        'operator',operator_login,
        'outcome',case when event in ('login_failed','factor_failed','signup_closed',
            'password_rejected','login_limited','admin_denied','admin_limited') then 'denied' else 'success' end,
        'before',policy_before, 'after',policy_after)
    from auth.events where id < coalesce(before_id,9223372036854775807)
    order by id desc limit 50
$$;
