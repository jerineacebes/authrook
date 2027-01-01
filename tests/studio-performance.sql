-- Run with psql on a disposable, migrated database as the migration owner.
-- No HTTP, session locks or client rendering are included in these timings.
\set ON_ERROR_STOP on
begin;
insert into auth.users(email)
    select 'studio-perf-'||i||'@example.test' from generate_series(1,100000) i;
insert into auth.sessions(token,user_id,expires)
    select id::text,id,now()+interval '1 hour' from auth.users where email like 'studio-perf-%';
insert into auth.events(event,created_at)
    select 'login',now()-i*interval '5 seconds' from generate_series(1,500000) i;
analyze auth.users;
analyze auth.sessions;
analyze auth.events;

-- Compare the original three data reads to the summary on the same snapshot.
-- Measure JSON text only, excluding response wrappers and session metadata.
create temporary table samples (iteration int, variant text, ms numeric, bytes int);
do $$
declare
    started timestamptz;
    size int;
begin
    for i in 0..10 loop
        started := clock_timestamp();
        select octet_length(studio.overview()::text) + octet_length(studio.health()::text)
            + (select octet_length(jsonb_agg(e)::text) from
                (select e from studio.filtered_history(null,null,null,null,null,null,null) e limit 50) events)
            into size;
        insert into samples values(i,'original',1000*extract(epoch from clock_timestamp()-started),size);

        started := clock_timestamp();
        select octet_length(studio.dashboard()::text) into size;
        insert into samples values(i,'dashboard',1000*extract(epoch from clock_timestamp()-started),size);
    end loop;
end
$$;
select variant, percentile_cont(0.5) within group(order by ms) as median_ms,
       min(ms) as min_ms, max(ms) as max_ms, max(bytes) as json_bytes
from samples where iteration>0 group by variant;
rollback;
