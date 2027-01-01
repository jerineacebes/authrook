-- Bound the indexed scan before computing the redacted audit projection.
-- The general history function supports filters and materializes up to 51 rows.
create function studio.dashboard() returns jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    with health as materialized (select studio.health() as h),
    recent as materialized (
        select id, created_at, action, actor, outcome
        from auth.audit_entries order by id desc limit 4
    )
    select jsonb_build_object(
        'overview', studio.overview(),
        'health', jsonb_build_object('status', h->'status', 'alerts', h->'alerts', 'backupAt', h->'backupAt'),
        'audit', jsonb_build_object('items', (
            select coalesce(jsonb_agg(jsonb_build_object(
                'at',created_at, 'action',action, 'actor',actor, 'outcome',outcome
            ) order by id desc),'[]') from recent
        ))
    ) from health
$$;
revoke all on function studio.dashboard() from public;
