-- Empty path means the current operator default for this purpose.
create table auth.email_settings (
    kind text primary key check(kind in ('signup','reset')),
    revision bigint not null default 1,
    path text not null default '' check(octet_length(path)<=512),
    subject text not null default 'Set your password'
        check(octet_length(subject) between 1 and 100 and subject !~ '[[:cntrl:]]'),
    body text not null default E'Use this link to set your password. It expires 15 minutes after your request. If you did not request this, ignore this message.\n\n{{link}}'
        check(octet_length(body) between 8 and 1200)
);
insert into auth.email_settings(kind) values ('signup'),('reset');

-- A single diagnostic slot. Only the worker knows the fixed destination.
-- A probe carries no credential or real token. Never retry an uncertain send.
create table auth.relay (
    singleton boolean primary key default true check(singleton),
    observed timestamptz, enabled boolean not null default false,
    last_attempt timestamptz, last_result text check(last_result in ('accepted','permanent','transient')),
    probe uuid, requested timestamptz, purpose text, revision bigint,
    state text check(state in ('queued','sending','accepted','permanent','transient','invalid','cancelled'))
);
insert into auth.relay default values;

create function studio.email_settings() returns jsonb
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
    select jsonb_build_object(
        'templates',(select jsonb_object_agg(kind,to_jsonb(s)-'kind') from auth.email_settings s),
        'delivery',jsonb_build_object(
            'workerOnline',coalesce(observed>now()-interval '90 seconds',false),
            'testEnabled',enabled,'lastAttempt',last_attempt,'lastResult',last_result,
            'recent',coalesce(last_attempt>now()-interval '24 hours',false),
            'testAt',requested,'testKind',purpose,'testRevision',revision,
            'testState',case when state in ('queued','sending') and requested<=now()-interval '5 minutes'
                then 'unknown' else state end,
            'retryAfter',greatest(0,ceil(extract(epoch from requested+interval '60 seconds'-now()))::int)
        )
    ) from auth.relay
$$;

create function studio.save_email(purpose text, expected bigint, destination text, title text, content text)
returns bigint language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare prior auth.email_settings; actor uuid;
begin
    select id into strict actor from studio.owner where singleton and phc is not null and not recovering;
    select * into strict prior from auth.email_settings where kind=purpose for update;
    if expected is distinct from prior.revision then return null; end if;
    if (prior.path,prior.subject,prior.body)=(destination,title,content) then return prior.revision; end if;
    update auth.email_settings set path=destination,subject=title,body=content,revision=revision+1 where kind=purpose;
    update auth.relay r set state='cancelled' where r.purpose=save_email.purpose and state='queued';
    insert into auth.events(admin_id,event) values(actor,'email_'||purpose||'_updated');
    return prior.revision+1;
end;
$$;

create function studio.request_test(kind text, expected bigint) returns integer
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare r auth.relay; actor uuid;
begin
    select id into strict actor from studio.owner where singleton and phc is not null and not recovering;
    perform 1 from auth.email_settings s where s.kind=request_test.kind and s.revision=expected for share;
    if not found then return -1; end if;
    select * into strict r from auth.relay for update;
    if not r.enabled or r.observed is null or r.observed<=now()-interval '90 seconds' then return -1; end if;
    if r.requested>now()-interval '60 seconds' then
        return ceil(extract(epoch from r.requested+interval '60 seconds'-now()))::int;
    end if;
    if r.state in ('queued','sending') and r.requested>now()-interval '5 minutes' then return -1; end if;
    update auth.relay set probe=gen_random_uuid(),requested=clock_timestamp(),state='queued',
        purpose=kind,revision=expected;
    insert into auth.events(admin_id,event) values(actor,'email_'||kind||'_test');
    return 0;
end;
$$;

create function auth.take_test() returns table(id uuid, template jsonb)
language sql security definer set search_path=pg_catalog,pg_temp as $$
    update auth.relay r set state='sending' from auth.email_settings s
    where r.state='queued' and r.requested>now()-interval '5 minutes'
      and s.kind=r.purpose and s.revision=r.revision
    returning r.probe,to_jsonb(s)
$$;

create function auth.observe_relay(configured boolean) returns void
language sql security definer set search_path=pg_catalog,pg_temp as $$
    update auth.relay set enabled=configured,observed=clock_timestamp()
$$;

create function auth.report_relay(test_id uuid, result text) returns void
language sql security definer set search_path=pg_catalog,pg_temp as $$
    update auth.relay set
        last_attempt=case when result='invalid' then last_attempt else clock_timestamp() end,
        last_result=case when result='invalid' then last_result else result end,
        state=case when test_id is null then state else result end
    where test_id is null or (probe=test_id and state='sending')
$$;

revoke all on function studio.email_settings(), studio.save_email(text,bigint,text,text,text),
    studio.request_test(text,bigint), auth.take_test(), auth.observe_relay(boolean),
    auth.report_relay(uuid,text) from public;
