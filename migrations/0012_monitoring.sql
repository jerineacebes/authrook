-- Filter the same redacted projection that the operator CLI reads. In
-- particular, neither the action nor subject filter may match hidden data.
create view auth.audit_entries as
    select id, created_at, policy_before, policy_after, operator_login,
        case when left(event,6) in ('admin_','admin-') then admin_id else user_id end as subject,
        case when operator_login is null then admin_id end as actor_id,
        case when admin_id is not null or auth.runtime_action(event) or
            (operator_login is not null and event in ('policy_updated','disable-user',
            'reactivate-user','revoke-sessions','revoke-credentials','delete-user'))
            then event else 'legacy' end as action,
        case when operator_login is not null then 'operator' when admin_id is not null then 'studio' else 'core' end as actor,
        case when event in ('login_failed','factor_failed','signup_closed',
            'password_rejected','login_limited','admin_denied','admin_limited') then 'denied' else 'success' end as outcome
    from auth.events;
revoke all on auth.audit_entries from public;

create function studio.filtered_history(before_id bigint, receipt bigint, source_actor text,
    result text, verb text, target uuid, hours integer) returns setof jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object('id',id::text,'at',created_at,'subject',subject,
        'actorId',actor_id,'action',action,'actor',actor,'operator',operator_login,
        'outcome',outcome,'before',policy_before,'after',policy_after)
    from auth.audit_entries
    where (before_id is null or id<before_id) and (receipt is null or id=receipt)
        and (source_actor is null or actor=source_actor) and (result is null or outcome=result)
        and (verb is null or action=verb) and (target is null or subject=target)
        and (hours is null or created_at>=statement_timestamp()-make_interval(hours=>hours))
    order by id desc limit 51
$$;

create or replace function auth.audit_history(before_id bigint) returns setof jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select * from studio.filtered_history(before_id,null,null,null,null,null,null) limit 50
$$;

-- A recent SMTP rejection is actionable even when the queue has drained.
-- Keep historical failures visible without holding a recovered service down.
create or replace function studio.health() returns jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    with snapshot as materialized (
        select auth.service_health() as report, studio.email_settings()->'delivery' as delivery
    )
    select report || jsonb_build_object('delivery',delivery) ||
        case when (delivery->>'recent')::boolean and delivery->>'lastResult' in ('permanent','transient')
            then jsonb_build_object('alerts',(report->'alerts') || '["relay_failed"]'::jsonb,'status','degraded')
            else '{}'::jsonb end
    from snapshot
$$;

-- Return only aggregates. A lost lease becomes retryable after its deadline.
create function studio.mail_report() returns jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    with snapshot as materialized (select studio.health() as h), groups_by_kind as (
        select kind, jsonb_build_object(
            'queued', count(*) filter(where outcome is null and not busy and attempts=0),
            'leased', count(*) filter(where outcome is null and busy),
            'retry', count(*) filter(where outcome is null and not busy and attempts>0),
            'due', count(*) filter(where outcome is null and not busy and attempts>0 and next_attempt<=now()),
            'nextRetry', min(next_attempt) filter(where outcome is null and not busy and attempts>0 and next_attempt>now()),
            'maxAttempts', max(attempts) filter(where outcome is null),
            'oldestSeconds', greatest(0,extract(epoch from now()-min(created_at) filter(where outcome is null))::bigint),
            'accepted', count(*) filter(where outcome='accepted'),
            'permanent', count(*) filter(where outcome='permanent'),
            'expired', count(*) filter(where outcome='expired'),
            'exhausted', count(*) filter(where outcome='exhausted'),
            'invalid', count(*) filter(where outcome='invalid'),
            'cancelled', count(*) filter(where outcome='cancelled')
        ) as counts
        from (select kind,outcome,attempts,next_attempt,created_at,coalesce(lease_until>now(),false) as busy
            from auth.mail_outbox) jobs group by kind
    )
    select (h->'mail') || jsonb_build_object('observedAt',h->'observedAt','delivery',h->'delivery',
        'alerts',(select coalesce(jsonb_agg(alert),'[]') from jsonb_array_elements_text(h->'alerts') as a(alert)
            where alert in ('worker_stale','mail_unreadable','mail_backlog','reset_backlog','relay_failed')),
        'byKind',coalesce((select jsonb_object_agg(kind,counts) from groups_by_kind),'{}'))
    from snapshot
$$;
revoke all on function studio.filtered_history(bigint,bigint,text,text,text,uuid,integer),
    studio.mail_report() from public;
