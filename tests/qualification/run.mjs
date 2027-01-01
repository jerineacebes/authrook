// Only disposable Docker resources. No URL, external credentials or live targets.
import assert from 'node:assert/strict';
import { spawnSync, execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { phases, meetsTargets } from './metrics.mjs';

const full=process.argv[2]==='--full';
if(process.argv.length!==(full?3:2)) throw Error('Expected no arguments or --full');
const schedule=phases(full,Number(process.env.QUALIFY_RPS??(full?0:10)));
const project='arqual'+randomBytes(6).toString('hex');
const random=()=>randomBytes(32).toString('base64url');
const env={...process.env,KEY_DB:random(),KEY_USER:random(),KEY_MAIL:random(),KEY_ADMIN:random(),
  DB_HOST:'db',DB_NAME:'postgres',TEST_SUBNET:'10.241.'+randomInt(1,255)+'.0/24',
  TEST_IMAGE:process.env.TEST_IMAGE||'authrook:local'};
const compose=['compose','-p',project,'-f','tests/qualification/compose.yaml'];
function docker(args,input,optional=false) {
  const r=spawnSync('docker',args,{env,input,encoding:'utf8',timeout:120000});
  if(r.status===0) return r.stdout.trim();
  if(optional) return null;
  // Exclude credentials, fixture bodies and raw SQL from errors.
  const reason=(r.stderr||'').match(/(?:HTTP \d+|ERROR: [^\n]+|Error: [\w -]+|unhealthy|permission denied|address pools)/)?.[0]||'command failed';
  throw Error((args[5]||args[0])+' '+reason.replace(/[\w-]{32,}/g,'[redacted]'));
}
const run=(...args)=>docker([...compose,...args]);
const up=(...services)=>run('up','-d','--wait','--no-deps',...services);
const query=(text,db=env.DB_NAME,host=env.DB_HOST,optional=false)=>docker([...compose,
  'exec','-T',host,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',db],text,optional);
const client=(...args)=>run('exec','-T','client','node','/client.mjs',...args);
const read=name=>readFileSync('deploy/production/'+name+'.sql','utf8');
async function until(check,name) {
  for(let i=0;i<60;i++) {
    if(check()) return;
    await sleep(400);
  }
  throw Error('Deadline exceeded for '+name);
}
const ready=()=>until(()=>docker([...compose,'exec','-T','client','node','-e',
  "Promise.all(['core','peer'].map(async h=>{if(!(await fetch('http://'+h+':8080/health/ready',{signal:AbortSignal.timeout(2000)})).ok)process.exit(1)}))"],undefined,true)!==null,'Core readiness');
const started=Date.now();
const image=docker(['image','inspect','--format','{{.Id}}',env.TEST_IMAGE]);
const report={profile:full?'full':'short',image,started:new Date().toISOString(),
  hardware:docker(['info','--format','{{.NCPU}} CPUs, {{.MemTotal}} bytes available to Docker']),
  initialUsers:28,replicas:2,drills:{},phases:[],passed:false};
function record() {
  mkdirSync('evidence',{recursive:true});
  writeFileSync('evidence/qualification.json',JSON.stringify(report,null,2)+'\n');
}
async function drill(name,fn) {
  const t=Date.now();
  const data=await fn();
  report.drills[name]={elapsedMs:Date.now()-t,...data};
  console.log('PASS '+name,report.drills[name]);
  record();
}

async function provision() {
  up('db','client');
  query(read('bootstrap'));
  for(const role of ['runtime','worker','admin']) query("alter role authrook_"+role+" password '"+env.KEY_DB+"'");
  run('run','--rm','--no-deps','migrate');
  query(read('grants'));
  query(`insert into auth.links(digest,email,purpose)
    select translate(encode(sha256(convert_to('fixture-'||n,'UTF8')),'base64'),'+/=','-_'),
      'fixture'||n||'@example.test','signup' from generate_series(0,27) n;
    select studio.control('admin-bootstrap',translate(encode(sha256(convert_to('fixture-ticket','UTF8')),'base64'),'+/=','-_'));`);
  up('core','peer','admin');
  await ready();
  client('seed');
  report.loginPaths=JSON.parse(client('headless'));
  client('healthy');
}

async function failures() {
  await drill('replicaLoss',async()=>{
    run('kill','core');
    client('peer');
    up('core');
    await ready();
    client('healthy');
  });
  await drill('connectionExhaustion',async()=>{
    // Deny new runtime slots only in this throwaway cluster.
    query("alter role authrook_runtime connection limit 0; select pg_terminate_backend(pid) from pg_stat_activity where usename='authrook_runtime'");
    try { client('outage'); }
    finally { query('alter role authrook_runtime connection limit -1'); }
    await ready();
    client('healthy');
  });
  await drill('postgresPromotion',async()=>{
    run('exec','-T','db','sh','-ec',`echo 'host replication postgres ${env.TEST_SUBNET} scram-sha-256' >> "$PGDATA/pg_hba.conf"`);
    query('select pg_reload_conf()');
    run('up','-d','standby');
    await until(()=>query("select count(*) from pg_stat_replication where state='streaming'")==='1','replication');
    query("insert into auth.events(event) values('login')");
    const fence=query('select pg_current_wal_lsn()');
    await until(()=>query("select pg_last_wal_replay_lsn()>='"+fence+"'",'postgres','standby',true)==='t','WAL replay');
    run('kill','db');
    const lost=Date.now();
    assert.equal(query('select pg_promote(true,30)','postgres','standby'),'t');
    env.DB_HOST='standby';
    up('core','peer','admin');
    await ready();
    client('healthy');
    return {recoveryMs:Date.now()-lost,replayFenceVerified:true};
  });
}

async function restore() {
  // Capture a live session in both realms, pending proofs and undelivered mail.
  query(`insert into auth.links(digest,email,purpose) values
    (translate(encode(sha256(convert_to('fixture-reset','UTF8')),'base64'),'+/=','-_'),'fixture0@example.test','reset');
    insert into auth.mfa_grants(user_id,digest,purpose,sealed,key_id)
      select id,'old-grant','enroll','fixture',1 from auth.users where email='fixture0@example.test';
    select studio.control('admin-recovery',translate(encode(sha256(convert_to('stale-ticket','UTF8')),'base64'),'+/=','-_'));
    insert into studio.pending(digest,sealed,recovery) values ('stale','fixture',true);`);
  assert.equal(query("select exists(select from studio.sessions) and exists(select from auth.mail_outbox where sealed is not null)"),'t');
  const snapshot=Date.now();
  run('exec','-T','standby','pg_dump','-U','postgres','-Fc','-f','/tmp/isolated.dump','postgres');
  // Independent record kept outside the backup. Only immutable synthetic IDs.
  const ids=[1,2,27].map(n=>query("select id from auth.users where email='fixture"+n+"@example.test'"));
  for(const id of ids) assert.match(id,/^[a-f0-9-]{36}$/);
  const reconcile=`select auth.manage_account('${ids[0]}','disable-user');
    select auth.manage_account('${ids[1]}','delete-user');`;
  client('changes');
  query(reconcile);
  assert.equal(query(`select not exists(select from auth.users where id='${ids[1]}')
    and exists(select from auth.users where id='${ids[0]}' and disabled_at is not null)
    and not exists(select from studio.sessions)`),'t');
  run('stop','core','peer','admin');
  const start=Date.now();
  query('create database recovered');
  query('revoke all on database recovered from public; grant connect on database recovered to authrook_runtime,authrook_admin');
  env.DB_NAME='recovered';
  run('exec','-T','standby','pg_restore','--exit-on-error','-U','postgres','-d','recovered','/tmp/isolated.dump');
  // No services pointed at this copy until the invalidation transaction commits.
  query(`begin;
    select studio.control('admin-revoke',null);
    delete from studio.codes;
    delete from auth.login_challenges;
    delete from auth.mfa_grants;
    delete from auth.sessions;
    delete from auth.reset_requests;
    delete from auth.mail_outbox;
    delete from auth.links;
    delete from auth.recovery_codes;
    update auth.relay set state='cancelled' where state in ('queued','sending');
    update auth.users set auth_epoch=auth_epoch+1;
    ${reconcile}
    select auth.manage_account('${ids[2]}','disable-user');
    commit;`);
  assert.equal(query(`select not exists(select from auth.users where id='${ids[1]}')
    and (select count(*) from auth.users where disabled_at is not null)=2
    and not exists(select from auth.sessions) and not exists(select from auth.links)
    and not exists(select from auth.mail_outbox) and not exists(select from auth.reset_requests)
    and not exists(select from auth.login_challenges) and not exists(select from auth.mfa_grants) and not exists(select from studio.tickets)
    and not exists(select from studio.pending) and not exists(select from studio.sessions)
    and not exists(select from studio.codes) and not exists(select from auth.recovery_codes)`),'t');
  up('core','peer','admin');
  await ready();
  client('restored');
  const result={restoreMs:Date.now()-start,backupAgeAtStopMs:start-snapshot,
    disabled:1,deleted:1,quarantined:1,userAndAdminVerified:true};
  // Workload runs on the promoted primary, never on the restored copy.
  env.DB_NAME='postgres';
  up('core','peer','admin');
  await ready();
  return result;
}

async function load() {
  query(`create table public.timings(ms bigint);
    create function public.capture_acceptance() returns trigger language plpgsql security definer
      set search_path=pg_catalog,pg_temp as $$
      begin
        insert into public.timings values(ceil(extract(epoch from clock_timestamp()-new.created_at)*1000));
        return new;
      end$$;
    create trigger measure after update on auth.mail_outbox for each row
      when (old.outcome is null and new.outcome='accepted' and new.kind='reset')
      execute function public.capture_acceptance();
    insert into auth.limits values('cleanup-fixture',1,now()-interval '5 minutes');`);
  up('mail','worker');
  const services=run('ps','--quiet','core','peer','standby','worker').split(/\s+/);
  let resetCount=0;
  for(const phase of schedule) {
    const readings=[];
    const work=promisify(execFile)('docker',[...compose,'exec','-T','client','node','/client.mjs','load',
      String(phase.seconds),String(phase.rate),String(phase.loginInterval)],{env,timeout:(phase.seconds+60)*1000});
    let running=true;
    const finished=work.then(()=>{},()=>{}).finally(()=>{running=false;});
    do {
      const stats=docker(['stats','--no-stream','--format','{{.CPUPerc}} {{.MemUsage}}',...services]);
      const wait=Number(query("select wait_ms from auth.observations where source='core' and observed>now()-interval '90 seconds'")||'NaN');
      assert.ok(Number.isFinite(wait),'Missing Core pool observation');
      readings.push({wait,stats});
      if(running) await Promise.race([finished,sleep(full?30000:1500,undefined,{ref:false})]);
    } while(running);
    const result=JSON.parse((await work).stdout);
    resetCount+=result.requests;
    const samples=readings.flatMap(r=>r.stats.split('\n'));
    const bytes=s=>{const [,n,u]=s.match(/% ([\d.]+)([KMG]?i?B)/);return Number(n)*1024**['B','KiB','MiB','GiB'].indexOf(u);};
    const evidence={...phase,...result,samples:readings.length,
      maxContainerCpuPercent:Math.max(...samples.map(s=>parseFloat(s))),
      maxContainerMiB:Math.ceil(Math.max(...samples.map(bytes))/1048576),
      maxCorePoolWaitMs:Math.max(...readings.map(r=>r.wait)),met:meetsTargets(result)};
    console.log(JSON.stringify(evidence));
    report.phases.push(evidence);
    record();
  }
  await until(()=>query("select count(*) from auth.mail_outbox where outcome is null")==='0','mail drain');
  const [accepted,late,maxMs]=query('select count(*),count(*) filter(where ms>60000),max(ms) from public.timings').split('|').map(Number);
  report.mail={requested:resetCount,accepted,late,maxMs};
  assert.ok(resetCount>0 && accepted===resetCount && (accepted-late)/resetCount>=.99);
  assert.equal(query("select count(*) from auth.limits where bucket='cleanup-fixture'"),'0');
  assert.ok(report.phases.every(p=>p.met),'One or more workload phases missed targets');
}

try {
  record();
  await drill('provision',provision);
  await failures();
  await drill('restore',restore);
  await load();
  report.passed=true;
} finally {
  report.elapsedMs=Date.now()-started;
  record();
  run('down','--volumes','--remove-orphans');
}
