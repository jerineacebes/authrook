-- Only settings with bounded, non-secret values belong in the policy.
create table auth.policy(
    singleton boolean primary key default true check(singleton),
    revision bigint not null default 1 check(revision>0),
    registration_open boolean not null default true,
    password_min_chars integer not null default 15 check(password_min_chars between 15 and 64),
    session_seconds integer not null default 7200 check(session_seconds between 300 and 7200),
    login_limit integer not null default 12 check(login_limit between 4 and 12)
);
insert into auth.policy default values;

-- Hold the policy stable through issuance/redemption without granting UPDATE
-- to the runtime. A missing row is a deployment failure, never a default.
create function auth.read_policy() returns auth.policy
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
    settings auth.policy;
begin
    select * into strict settings from auth.policy where singleton for share;
    return settings;
end;
$$;

alter table auth.events
    add column policy_before jsonb,
    add column policy_after jsonb,
    alter column created_at set default clock_timestamp();

-- Only accept known actions from the API. Historical custom labels are
-- withheld by the reader, and runtime cannot write operator identity or diffs.
create function auth.runtime_action(action text) returns boolean
language sql immutable set search_path=pg_catalog,pg_temp as $$
    select action in (
        'signup','reset','password_set','password_rehashed','login','login_failed',
        'factor_failed','session_revoked','logout','logout_all','recovery_code_used',
        'enrollment_started','replacement_started','factor_enrolled','factor_replaced',
        'recovery_codes_regenerated','signup_closed','password_rejected','login_limited'
    )
$$;

create function auth.record_event(subject uuid, action text) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
    if auth.runtime_action(action) is not true then
        raise exception 'Invalid audit action';
    end if;
    insert into auth.events(user_id,event) values(subject,action);
end;
$$;

create function auth.policy_fields(p auth.policy) returns jsonb
language sql immutable set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object(
        'revision',p.revision,'registration_open',p.registration_open,
        'password_min_chars',p.password_min_chars,'session_seconds',p.session_seconds,
        'login_limit',p.login_limit)
$$;

-- NULL means leave this field unchanged. A stale writer receives no result.
create function auth.update_policy(expected bigint, registration boolean, minimum integer,
                                   lifetime integer, attempts integer) returns jsonb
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
    insert into auth.events(event,operator_login,policy_before,policy_after)
        values('policy_updated',session_user,auth.policy_fields(prior),auth.policy_fields(updated));
    return auth.policy_fields(updated);
end;
$$;

-- Bound the result even when invoked outside the CLI. ID is an exclusive cursor.
create function auth.audit_history(before_id bigint) returns setof jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object(
        'id',id::text, 'at',created_at, 'subject',user_id,
        'action',case when auth.runtime_action(event) or
            (operator_login is not null and event in ('policy_updated','disable-user',
            'reactivate-user','revoke-sessions','revoke-credentials','delete-user'))
            then event else 'legacy' end,
        'actor',case when operator_login is not null then 'operator' else 'core' end,
        'operator',operator_login,
        'outcome',case when event in ('login_failed','factor_failed','signup_closed',
            'password_rejected','login_limited') then 'denied' else 'success' end,
        'before',policy_before, 'after',policy_after)
    from auth.events where id < coalesce(before_id,9223372036854775807)
    order by id desc limit 50
$$;

revoke all on function auth.read_policy(),auth.runtime_action(text),auth.record_event(uuid,text),
    auth.policy_fields(auth.policy),auth.update_policy(bigint,boolean,integer,integer,integer),
    auth.audit_history(bigint) from public;
