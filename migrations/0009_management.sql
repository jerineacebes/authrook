-- Studio can request a reset but never receives the link or mail encryption key.
create table auth.reset_requests(
    user_id uuid primary key references auth.users on delete cascade,
    requested timestamptz not null default clock_timestamp()
);
create index reset_requested on auth.reset_requests(requested);
create index sessions_user_page on auth.sessions(user_id,id);
create index sessions_expiry on auth.sessions(expires);
create index links_expiry on auth.links(expires);
create index limits_expiry on auth.limits(expires);

-- Share the existing operator transitions. The public signatures below fix
-- the actor server-side. Only the migration owner can call apply_* directly.
create function auth.apply_account(target uuid, operation text, actor uuid, expected bigint, session_id uuid) returns bigint
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
    address text;
    disabled boolean;
    revision bigint;
    receipt bigint;
begin
    if current_setting('transaction_isolation') <> 'read committed' then
        raise exception 'Account operations require read committed isolation';
    end if;
    if operation is null or operation not in
        ('disable-user','reactivate-user','revoke-sessions','revoke-credentials','delete-user','revoke-session','request-reset') then
        raise exception 'Unknown account operation';
    end if;

    select email into address from auth.users where id=target;
    if not found then return null; end if;

    -- Match issue_link's advisory lock, then serialize with login, redemption,
    -- MFA and other account changes. Recheck the exact identity after waiting.
    perform pg_advisory_xact_lock(647523,hashtext(address));
    select disabled_at is not null,auth_epoch into disabled,revision from auth.users
        where id=target and email=address for update;
    if not found then return null; end if;
    if expected is not null and revision<>expected then return -1; end if;
    if operation in ('revoke-session','request-reset') then
        if actor is null then raise exception 'Studio operation only'; end if;
        if operation='revoke-session' then
            delete from auth.sessions where user_id=target and id=session_id and expires>clock_timestamp();
            if not found then return null; end if;
        else
            if disabled then return -1; end if;
            insert into auth.reset_requests(user_id) values(target)
                on conflict(user_id) do nothing;
            if not found then return 0; end if;
        end if;
        insert into auth.events(user_id,event,admin_id) values(target,operation,actor)
            returning id into receipt;
        return receipt;
    end if;
    if (operation='disable-user' and disabled) or
       (operation='reactivate-user' and not disabled) then
        return 0;
    end if;

    delete from auth.reset_requests where user_id=target;
    delete from auth.mfa_grants where user_id=target;
    delete from auth.sessions where user_id=target;
    delete from auth.links where email=address;

    if operation in ('revoke-credentials','delete-user') then
        delete from auth.passwords where user_id=target;
        delete from auth.recovery_codes where user_id=target;
    end if;

    insert into auth.events(user_id,event,operator_login,admin_id,created_at)
        values(target,operation,case when actor is null then session_user end,actor,clock_timestamp()) returning id into receipt;

    if operation='delete-user' then
        delete from auth.factors where user_id=target;
        delete from auth.identities where user_id=target;
        delete from auth.users where id=target;
    else
        -- Never remove a confirmed factor as a side effect of revocation.
        update auth.users set auth_epoch=auth_epoch+1,
            disabled_at=case operation
                when 'disable-user' then clock_timestamp()
                when 'reactivate-user' then null
                else disabled_at end
            where id=target;
    end if;
    return receipt;
end;
$$;

create or replace function auth.manage_account(target uuid, operation text) returns bigint
language sql security definer set search_path=pg_catalog,pg_temp as $$
    select auth.apply_account(target,operation,null,null,null)
$$;

create function studio.change_account(target uuid, expected bigint, operation text, session_id uuid)
returns bigint language sql security definer set search_path=pg_catalog,pg_temp as $$
    select auth.apply_account(target,operation,id,expected,session_id)
    from studio.owner where singleton and not recovering and phc is not null and expected>=0
$$;

create function auth.apply_policy(expected bigint, registration boolean, minimum integer,
                                   lifetime integer, attempts integer, actor uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
    prior auth.policy;
    updated auth.policy;
begin
    if current_setting('transaction_isolation') <> 'read committed' then
        raise exception 'Policy updates require read committed isolation';
    end if;
    select * into strict prior from auth.policy where singleton for update;
    if expected is distinct from prior.revision then return null; end if;
    update auth.policy set
        registration_open=coalesce(registration,prior.registration_open),
        password_min_chars=coalesce(minimum,prior.password_min_chars),
        session_seconds=coalesce(lifetime,prior.session_seconds),
        login_limit=coalesce(attempts,prior.login_limit),
        revision=prior.revision+1
    where singleton and (
        (registration is not null and registration<>prior.registration_open) or
        (minimum is not null and minimum<>prior.password_min_chars) or
        (lifetime is not null and lifetime<>prior.session_seconds) or
        (attempts is not null and attempts<>prior.login_limit)
    ) returning * into updated;
    if not found then return auth.policy_fields(prior); end if;
    if prior.registration_open and not updated.registration_open then
        -- Cascades to leased and pending jobs. Reopening cannot revive a link.
        delete from auth.links where purpose='signup';
    end if;
    insert into auth.events(event,operator_login,admin_id,policy_before,policy_after)
        values('policy_updated',case when actor is null then session_user end,actor,auth.policy_fields(prior),auth.policy_fields(updated));
    return auth.policy_fields(updated);
end;
$$;


create or replace function auth.update_policy(expected bigint, registration boolean, minimum integer,
    lifetime integer, attempts integer) returns jsonb
language sql security definer set search_path=pg_catalog,pg_temp as $$
    select auth.apply_policy(expected,registration,minimum,lifetime,attempts,null)
$$;

create function studio.change_policy(expected bigint, registration boolean, minimum integer,
    lifetime integer, attempts integer) returns jsonb
language sql security definer set search_path=pg_catalog,pg_temp as $$
    select auth.apply_policy(expected,registration,minimum,lifetime,attempts,id)
    from studio.owner where singleton and not recovering and phc is not null
$$;

create function studio.view_policy() returns jsonb
language sql security definer set search_path=pg_catalog,pg_temp as $$
    select auth.policy_fields(auth.read_policy())
$$;

create or replace function auth.audit_history(before_id bigint) returns setof jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object(
        'id',id::text, 'at',created_at, 'subject',case when left(event,6) in ('admin_','admin-') then admin_id else user_id end,
        'actorId',case when operator_login is null then admin_id end,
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

create function studio.history(before_id bigint) returns setof jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select * from auth.audit_history(before_id)
$$;

-- Only these fields cross the schema boundary. Fetch at most one extra row
-- to determine the next exclusive cursor without counting the whole table.
create function studio.users_page(cursor_id uuid, page_size integer, target uuid, address text)
returns setof jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object('id',u.id,'email',u.email,'createdAt',u.created_at,
        'verifiedAt',u.verified_at,'disabledAt',u.disabled_at,'revision',u.auth_epoch,
        'mfa',exists(select from auth.factors f where f.user_id=u.id and f.confirmed))
    from auth.users u where (cursor_id is null or u.id>cursor_id)
        and (target is null or u.id=target) and (address is null or u.email=address)
    order by u.id limit least(greatest(page_size,1),50)+1
$$;

create function studio.sessions_page(cursor_id uuid, page_size integer, target uuid)
returns setof jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object('id',s.id,'userId',s.user_id,'createdAt',s.created_at,
        'expiresAt',s.expires,'mfa',s.mfa)
    from auth.sessions s where (cursor_id is null or s.id>cursor_id)
        and (target is null or s.user_id=target) and s.expires>statement_timestamp()
    order by s.id limit least(greatest(page_size,1),50)+1
$$;

revoke all on function auth.apply_account(uuid,text,uuid,bigint,uuid),
    auth.apply_policy(bigint,boolean,integer,integer,integer,uuid) from public;
revoke all on all functions in schema studio from public;

-- One latest observation per source. No service may write another's signal.
create table auth.observations(
    source text primary key check(source in ('core','worker','backup')),
    observed timestamptz not null,
    available integer, wait_ms integer, drift_ms bigint, missing bigint
);
create index mail_pending_age on auth.mail_outbox(created_at) where outcome is null;
create index event_retention on auth.events(created_at);

create function auth.worker_heartbeat(unreadable bigint) returns void
language sql security definer set search_path=pg_catalog,pg_temp as $$
    insert into auth.observations(source,observed,missing) values('worker',clock_timestamp(),unreadable)
    on conflict(source) do update set observed=excluded.observed,missing=excluded.missing
$$;

create function auth.backup_completed(completed timestamptz) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
    if not isfinite(completed) or completed>clock_timestamp() then raise exception 'Invalid backup timestamp'; end if;
    insert into auth.observations(source,observed) values('backup',completed)
    on conflict(source) do update set observed=greatest(excluded.observed,auth.observations.observed);
end;
$$;

create function auth.service_health() returns jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    with signals as (
        select max(observed) filter(where source='core') as core,
            max(observed) filter(where source='worker') as worker,
            max(observed) filter(where source='backup') as backup,
            max(available) as available,max(wait_ms) as wait_ms,max(abs(drift_ms)) as drift,
            max(missing) as missing from auth.observations
    ), queue as (
        select count(*) filter(where outcome is null) as pending,
            count(*) filter(where outcome is null and lease_until>now()) as leased,
            count(*) filter(where outcome is null and attempts>0 and (lease_until is null or lease_until<=now())) as retry,
            count(*) filter(where outcome='accepted') as accepted,
            count(*) filter(where outcome in ('permanent','invalid','exhausted','expired')) as failed,
            greatest(0,extract(epoch from now()-min(created_at) filter(where outcome is null))::bigint) as oldest
        from auth.mail_outbox
    ), expiry as (
        select greatest(0,extract(epoch from now()-least(
            (select min(expires) from auth.sessions),(select min(expires) from auth.links),
            (select min(expires) from auth.limits),(select min(expires) from auth.mfa_grants)
        ))::bigint) as lag
    ), resets as (
        select count(*) as waiting,greatest(0,extract(epoch from now()-min(requested))::bigint) as age
        from auth.reset_requests
    ), report as (
        select *,array_remove(array[
            case when core is null or core<now()-interval '90 seconds' then 'core_stale' end,
            case when worker is null or worker<now()-interval '90 seconds' then 'worker_stale' end,
            case when oldest>=60 then 'mail_backlog' end,
            case when age>=60 then 'reset_backlog' end,
            case when missing>0 then 'mail_unreadable' end,
            case when lag>600 then 'cleanup_late' end,
            case when drift>5000 then 'clock_drift' end,
            case when available=0 then 'password_saturated' end,
            case when wait_ms>1000 then 'pool_slow' end,
            case when backup is null then 'backup_unknown'
                 when backup<now()-interval '24 hours' then 'backup_stale' end
        ],null) as alerts from signals,queue,expiry,resets
    )
    select jsonb_build_object('observedAt',now(),'database','reachable','alerts',alerts,
        'status',case when cardinality(alerts)>0 then 'degraded' else 'ok' end,
        'coreLastSeen',core,'passwordSlotsAvailable',available,'poolWaitMs',wait_ms,
        'clockDriftMs',drift,'cleanupLagSeconds',lag,'backupAt',backup,
        'backupAgeSeconds',extract(epoch from now()-backup)::bigint,
        'mail',jsonb_build_object('workerLastSeen',worker,'pending',pending,'leased',leased,
            'queued',pending-leased-retry,'retry',retry,'accepted',accepted,'failed',failed,
            'oldestSeconds',oldest,'unreadable',missing,'resetRequests',waiting,'oldestResetSeconds',age))
    from report
$$;

create function auth.core_heartbeat(slots integer, wait_time integer, client_ms bigint) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
    insert into auth.observations(source,observed,available,wait_ms,drift_ms)
        values('core',clock_timestamp(),slots,wait_time,
            (extract(epoch from clock_timestamp())*1000)::bigint-client_ms)
        on conflict(source) do update set observed=excluded.observed,available=excluded.available,
            wait_ms=excluded.wait_ms,drift_ms=excluded.drift_ms;
    return auth.service_health();
end;
$$;

create function studio.health() returns jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select auth.service_health()
$$;

-- Retention is an explicit maintenance job. Never remove events on startup.
create function auth.prune_events(cutoff timestamptz) returns bigint
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare removed bigint;
begin
    if cutoff>=now() then raise exception 'Expected a past cutoff'; end if;
    delete from auth.events where id in
        (select id from auth.events where created_at<cutoff order by created_at limit 1000 for update skip locked);
    get diagnostics removed=row_count;
    return removed;
end;
$$;
revoke all on function auth.service_health(),studio.health(),auth.worker_heartbeat(bigint),
    auth.core_heartbeat(integer,integer,bigint),auth.backup_completed(timestamptz),
    auth.prune_events(timestamptz) from public;
