import {spawnSync} from 'node:child_process';
import {randomBytes,randomInt} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

const secret = () => randomBytes(32).toString('base64url');
const env = {...process.env,TEST_IMAGE:process.env.TEST_IMAGE || 'authrook:local',
  TEST_VERIFY_PATH:'/account/activate',TEST_MAIL_KEY:secret(),TEST_MFA_KEY:secret(),TEST_SUBNET:'10.244.'+randomInt(1,255)+'.0/24'};
const project = 'armail'+randomBytes(5).toString('hex');
function run(...args) {
  const r=spawnSync('docker',['compose','-f','tests/mail/compose.yaml','-p',project,...args],
    {encoding:'utf8',timeout:120000,env});
  if(r.error) throw r.error;
  if(r.status!==0) throw Error(r.stderr);
  return r.stdout.trim();
}
const sql = query => run('exec','-T','db','psql','-X','-U','postgres','-qAt','-v','ON_ERROR_STOP=1','-c',query);
const fixture = (...args) => run('exec','-T','smtp','node','/fixture.mjs',...args);
const send = (name,status='200',route='signup') => fixture('request',route,name,status);
const mode = value => fixture('mode',value);
const workers = () => run('up','-d','--scale','worker=2','worker');
const count = () => Number(run('exec','-T','smtp','cat','/tmp/count'));
async function until(check,label,timeoutMs=20000) {
  const deadline=performance.now()+timeoutMs;
  while(true){
    if(check()) return;
    const remaining=deadline-performance.now();
    if(remaining<=0) throw Error('Timed out waiting for '+label+' after '+timeoutMs+'ms');
    await sleep(Math.min(400,remaining));
  }
}
const has = condition => sql('select exists(select from auth.mail_outbox where '+condition+')')==='t';
const expireLease = () => sql("update auth.mail_outbox set lease_until=now()-interval '1 second' where lease is not null");
try {
  run('up','-d','--wait','db','smtp');
  run('run','--rm','migrate');
  run('up','-d','auth');
  await until(()=>run('exec','-T','smtp','node','-e',
    "fetch('http://auth:8080/health/ready').then(r=>console.log(r.ok)).catch(()=>{})")==='true','API');
  send('unknown','200','forgot-password');
  assert.equal(has('true'),false);
  // Fail the enqueue after issuing the link. Neither record may commit.
  sql("alter table auth.mail_outbox add constraint refuse check(false)");
  send('rollback','503');
  assert.equal(sql('select count(*) from auth.links'),'0');
  sql("alter table auth.mail_outbox drop constraint refuse");
  send('interrupted');
  // No Studio or mail worker is running. Core must emit a useful sanitized alert.
  sql("update auth.mail_outbox set created_at=now()-interval '2 minutes'");
  // An upgrade or a path change must not invalidate a new-format job,
  // or retarget the already issued token to another application path.
  run('run','--rm','migrate');
  env.TEST_VERIFY_PATH='/new/verify';
  run('up','-d','--force-recreate','auth');
  await until(()=>run('exec','-T','smtp','node','-e',
    "fetch('http://auth:8080/health/ready').then(r=>console.log(r.ok)).catch(()=>{})")==='true','restarted API');
  await until(()=>run('logs','auth').includes('mail_backlog'),'independent backlog alert');
  const diagnostics=run('logs','auth');
  assert.ok(diagnostics.includes('worker_stale') && diagnostics.includes('service_health'));
  assert.ok(!/example\.test|digest|sealed|private_marker|authorization/i.test(diagnostics));
  const snapshot=()=>JSON.parse(sql('select auth.service_health()'));
  const studio=()=>{
    const result=sql('select studio.mail_report()');
    assert.ok(!/example\.test|digest|sealed|recipient|key_id|synthetic-probe|Custom welcome|Hello friend|templates|token/i.test(result));
    return JSON.parse(result);
  };
  const stalled=studio();
  assert.ok(stalled.alerts.includes('worker_stale') && stalled.alerts.includes('mail_backlog'));
  assert.equal(stalled.byKind.signup.queued,1);
  assert.ok(stalled.oldestSeconds>=120);
  assert.equal(snapshot().mail.pending,1);
  assert.ok(snapshot().alerts.includes('mail_backlog'));
  console.log('PASS Core reports a mail backlog without Studio or workers');
  send('expired');
  send('resend');
  send('resend');
  assert.equal(sql('select count(*) from auth.mail_outbox'),'3');
  sql("delete from auth.links where email='resend@example.test'");
  assert.ok(has("sealed is not null and position(convert_to('interrupted@example.test','UTF8') in sealed)=0"));
  // Core's periodic sweep would cascade-delete the job before a worker can
  // record its cancellation. Isolate the worker's expiry check from the sweep.
  run('stop','auth');
  sql("update auth.links set expires=now()-interval '1 second' where email='expired@example.test'");
  mode('hold');
  workers();
  await until(()=>has("lease is not null and attempts=1 and expires>now()") &&
    run('exec','-T','smtp','sh','-c','cat /tmp/seen 2>/dev/null || true')==='hold','pending SMTP');
  await until(()=>has("outcome='cancelled' and sealed is null"),'expiry cancellation');
  run('kill','worker');
  run('start','auth');
  await until(()=>sql("select count(*) from auth.links where email='expired@example.test' and purpose='signup'")==='0','Core expiry sweep');
  assert.equal(studio().byKind.signup.leased,1);
  assert.equal(count(),0);
  mode('temporary');
  expireLease();
  assert.equal(studio().byKind.signup.due,1);
  workers();
  await until(()=>has("attempts=2 and lease is null and next_attempt>now() and sealed is not null"),'451 retry');
  await until(()=>studio().alerts.includes('relay_failed'),'Studio reports 451');
  const retry=studio();
  assert.equal(retry.delivery.lastResult,'transient');
  assert.ok(retry.byKind.signup.nextRetry && retry.byKind.signup.retry===1 && retry.byKind.signup.maxAttempts===2);
  assert.equal(retry.byKind.signup.due,0);
  mode('original');
  // Attempt two schedules a 10–14s backoff. Allow worker polling and SMTP
  // completion without relying on Docker exec overhead to extend the wait.
  await until(()=>has("attempts=3 and outcome='accepted' and sealed is null"),'automatic recovery',30000);
  assert.equal(count(),1);
  assert.ok(!snapshot().alerts.includes('mail_backlog') && !snapshot().alerts.includes('worker_stale'));
  assert.equal(snapshot().mail.accepted,1);
  await until(()=>studio().delivery.lastResult==='accepted','Studio reports recovery');
  assert.deepEqual(studio().alerts,[]);
  assert.equal(studio().byKind.signup.retry,0);
  console.log('PASS rollback, generic responses, resend, expiry, restart before SMTP, 451 backoff and two-worker recovery');

  mode('permanent');
  send('permanent');
  await until(()=>has("outcome='permanent' and attempts=1 and sealed is null"),'550 terminal');
  assert.equal(count(),1);
  await until(()=>studio().delivery.lastResult==='permanent','Studio reports 550');
  assert.equal(studio().byKind.signup.permanent,1);
  assert.ok(studio().alerts.includes('relay_failed'));
  console.log('PASS permanent rejection stops retries and clears ciphertext');

  // Force a crash window after the peer accepts DATA but before completion commits.
  sql("create function block_ack() returns trigger language plpgsql as $$ begin raise exception 'simulated outage'; end $$; " +
      "create trigger no_ack before update on auth.mail_outbox for each row when(new.outcome='accepted') execute function block_ack()");
  mode('accept');
  send('duplicate');
  await until(()=>count()===2,'SMTP acceptance');
  run('kill','worker');
  assert.ok(has("attempts=1 and lease is not null and sealed is not null"));
  sql("drop trigger no_ack on auth.mail_outbox");
  mode('duplicate');
  expireLease();
  workers();
  await until(()=>has("attempts=2 and outcome='accepted'"),'duplicate recovery');
  assert.equal(count(),3);
  send('duplicate','200','verify');
  send('duplicate','400','verify');
  assert.equal(has('sealed is not null or link_digest is not null'),false);
  const report = run('exec','-T','--index','1','worker','authrook','mail-status');
  assert.match(report,/state=permanent jobs=1/);
  assert.match(report,/state=accepted jobs=2/);
  assert.ok(!report.includes('@example.test'));
  console.log('PASS crash after acceptance, stable Message-ID and token, single redemption and terminal purge');

  // A failed enqueue rolls back the factor and proof. SMTP trouble after
  // commit must leave a usable session and a retryable notification.
  sql("alter table auth.mail_outbox add constraint no_notice check(kind<>'security')");
  fixture('confirm','503');
  assert.equal(sql('select count(*) from auth.mfa_grants'),'1');
  assert.equal(sql('select count(*) from auth.factors'),'0');
  assert.equal(sql('select count(*) from auth.sessions'),'0');
  sql('alter table auth.mail_outbox drop constraint no_notice');
  mode('temporary');
  fixture('confirm','200');
  await until(()=>has("kind='security' and recipient_id is not null and attempts=1 and lease is null and sealed is not null and link_digest is null"),'security notice retry');
  assert.equal(sql('select count(*) from auth.sessions'),'1');
  assert.equal(sql('select count(*) from auth.mfa_grants'),'0');
  assert.equal(sql('select count(*) from auth.recovery_codes'),'8');
  fixture('confirm','401');
  mode('notice');
  await until(()=>has("kind='security' and outcome='accepted' and sealed is null and recipient_id is null"),'security notice accepted');
  assert.equal(count(),4);
  console.log('PASS atomic MFA notification enqueue, SMTP outage and notification recovery');

  // A synthetic Studio request runs through the real worker with no bearer link.
  mode('probe');
  sql("update studio.owner set phc='fixture',sealed='fixture'");
  assert.equal(sql("select studio.save_email('signup',1,'/approved','Custom welcome',E'Hello friend\\n{{link}}')"),'2');
  // Check the actual surviving signup proofs. Record writes across connections
  // so even a short-lived insertion or a same-count replacement fails the test.
  const liveLinks=()=>sql("select email,purpose,digest from auth.links where expires>now() order by email");
  const before=liveLinks();
  assert.deepEqual(before.split(/\r?\n/).map(row=>row.split('|').slice(0,2)),[
    ['interrupted@example.test','signup'],['permanent@example.test','signup'],
  ]);
  sql(`create table probe_writes(op text);
       create function record_write() returns trigger language plpgsql as $$
       begin
         if tg_op <> 'DELETE' or old.expires > now() then
           insert into public.probe_writes values(tg_op);
         end if;
         return null;
       end $$;
       create trigger monitor_probe after insert or update or delete on auth.links
       for each row execute function record_write()`);
  assert.equal(sql("select studio.request_test('signup',2)"),'0');
  await until(()=>sql('select state from auth.relay')==='accepted','synthetic inbox delivery');
  assert.equal(count(),5);
  assert.equal(sql('select count(*) from probe_writes'),'0');
  assert.ok(liveLinks()===before,'Studio test changed a live proof');
  sql('drop trigger monitor_probe on auth.links');
  const readiness=JSON.parse(sql('select studio.email_settings()'));
  assert.equal(readiness.delivery.testState,'accepted');
  assert.equal(readiness.delivery.lastResult,'accepted');
  assert.ok(!JSON.stringify(readiness).includes('synthetic-probe'));
  assert.equal(studio().byKind.security.accepted,1);
  assert.equal(studio().delivery.testState,'accepted');
  run('stop','worker');
  sql("update auth.observations set observed=now()-interval '2 minutes' where source='worker'; update auth.relay set observed=now()-interval '2 minutes'");
  assert.deepEqual(studio().alerts,['worker_stale']);
  mode('snapshot');
  send('snapshot');
  assert.ok(has("kind='signup' and outcome is null and position(convert_to('Custom welcome','UTF8') in sealed)=0"));
  assert.equal(sql("select studio.save_email('signup',2,'','Changed after enqueue','{{link}}')"),'3');
  workers();
  await until(()=>count()===6,'encrypted snapshot across restart');
  assert.ok(!/synthetic-probe|Custom welcome|Hello friend|snapshot@example.test/.test(run('logs','auth','worker')));
  await until(()=>studio().pending===0,'queue drained');
  assert.deepEqual(studio().alerts,[]);
  console.log('PASS Studio queue, lease, retry, rejection, recovery, stale worker and redaction');
  console.log('PASS fixed synthetic destination, no real token, saved template and approved path across restart');
} catch(error) {
  console.error(run('logs','--tail','5','worker','auth','smtp'));
  throw error;
} finally {
  run('down','--volumes','--remove-orphans');
}
