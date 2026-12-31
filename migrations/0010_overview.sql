-- Current hour plus 23 previous UTC hours. Include empty hours and never
-- return application identities, addresses, or raw events in this aggregate.
create function studio.overview() returns jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    with bounds as (
        select date_trunc('hour',statement_timestamp(),'UTC') as latest
    ), counts as (
        select date_trunc('hour',created_at,'UTC') as hour,
            count(*) filter(where event='login') as success,
            count(*) filter(where event<>'login') as denied
        from auth.events,bounds
        where created_at >= latest-interval '23 hours' and created_at <= statement_timestamp()
          and event in ('login','login_failed','factor_failed','login_limited')
        group by 1
    ), hours as (
        select generate_series(latest-interval '23 hours',latest,interval '1 hour') as hour from bounds
    )
    select jsonb_build_object(
        'users',(select count(*) from auth.users),
        'sessions',(select count(*) from auth.sessions where expires>statement_timestamp()),
        'mfa',(select count(*) from auth.factors where confirmed),
        'hours',jsonb_agg(jsonb_build_object('at',hours.hour,
            'success',coalesce(success,0),'denied',coalesce(denied,0)) order by hours.hour)
    ) from hours left join counts using(hour)
$$;
revoke all on function studio.overview() from public;
