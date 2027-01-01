-- Older versions never accepted a password-only session. Do not activate legacy rows.
delete from auth.sessions where not mfa;

alter table auth.policy add column mfa_mode text not null default 'required'
    check (mfa_mode in ('required','optional','disabled'));
alter table auth.links drop constraint links_purpose_check,
    add constraint links_purpose_check check (purpose in ('signup','reset','enroll'));
alter table auth.mail_outbox drop constraint mail_outbox_kind_check,
    add constraint mail_outbox_kind_check check (kind in ('signup','reset','security','enroll'));

create table auth.login_challenges(
    digest text primary key,
    user_id uuid not null references auth.users on delete cascade,
    epoch bigint not null,
    replacement text,
    expires timestamptz not null default clock_timestamp()+interval '5 minutes'
);
create index on auth.login_challenges(expires);
create index on auth.login_challenges(user_id);
revoke all on auth.login_challenges from public;

create or replace function auth.policy_fields(p auth.policy) returns jsonb
language sql immutable set search_path=pg_catalog,pg_temp as $$
    select to_jsonb(p) - 'singleton'
$$;

create function auth.apply_policy(expected bigint, registration boolean, minimum integer,
                                   lifetime integer, attempts integer, actor uuid, mode text) returns jsonb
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
        mfa_mode=coalesce(mode,prior.mfa_mode),
        registration_open=coalesce(registration,prior.registration_open),
        password_min_chars=coalesce(minimum,prior.password_min_chars),
        session_seconds=coalesce(lifetime,prior.session_seconds),
        login_limit=coalesce(attempts,prior.login_limit),
        revision=prior.revision+1
    where singleton and (
        (mode is not null and mode<>prior.mfa_mode) or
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
    if prior.mfa_mode <> updated.mfa_mode then
        -- read_policy holds a shared lock through session and grant issuance.
        delete from auth.login_challenges;
        delete from auth.mfa_grants;
        delete from auth.links where purpose='enroll';
        if updated.mfa_mode='required' then
            delete from auth.sessions where not mfa;
        elsif updated.mfa_mode='optional' then
            delete from auth.sessions s where not mfa
                and exists(select from auth.factors f where f.user_id=s.user_id);
        end if;
    end if;
    insert into auth.events(event,operator_login,admin_id,policy_before,policy_after)
        values('policy_updated',case when actor is null then session_user end,actor,auth.policy_fields(prior),auth.policy_fields(updated));
    return auth.policy_fields(updated);
end;
$$;


-- Existing operator calls leave the Studio mode unchanged.
create or replace function auth.apply_policy(expected bigint, registration boolean, minimum integer,
    lifetime integer, attempts integer, actor uuid) returns jsonb
language sql security definer set search_path=pg_catalog,pg_temp as $$
    select auth.apply_policy(expected,registration,minimum,lifetime,attempts,actor,null)
$$;

create function studio.change_policy(expected bigint, registration boolean, minimum integer,
    lifetime integer, attempts integer, mode text) returns jsonb
language sql security definer set search_path=pg_catalog,pg_temp as $$
    select auth.apply_policy(expected,registration,minimum,lifetime,attempts,id,mode)
    from studio.owner where singleton and not recovering and phc is not null
$$;
revoke all on function auth.apply_policy(bigint,boolean,integer,integer,integer,uuid,text),
    studio.change_policy(bigint,boolean,integer,integer,integer,text) from public;

create or replace view auth.deliverable_links as
    select l.digest, l.purpose from auth.links l
    where l.expires > statement_timestamp() + interval '30 seconds'
    and ((l.purpose='signup' and not exists(select from auth.users u where u.email=l.email))
      or (l.purpose in ('reset','enroll') and exists(select from auth.users u
          where u.email=l.email and u.disabled_at is null)));
