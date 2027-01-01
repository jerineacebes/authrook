// Synthetic state only. Neither cookies nor encrypted records belong in evidence.
import assert from 'node:assert/strict';
import { hash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { totp } from './totp.mjs';

const migrations=readdirSync('migrations').filter(name=>name.endsWith('.sql')).sort();

export async function checkpoint({docker,compose,sql,api,link,verify,settings,revoked,spent}) {
  const email='pending@example.test',password=randomUUID();
  await api('signup',{email});
  const {enrollment}=(await api('verify',{token:await link(email,verify),password})).data;
  assert.ok(enrollment.secret && enrollment.grant);
  assert.equal(sql("select count(*) from auth.mfa_grants where purpose='enroll'"),'1');
  assert.equal(sql('select count(*) from auth.factors where confirmed'),'1');
  assert.equal(sql('select count(*) from auth.recovery_codes'),'6');
  assert.equal(sql("select studio.save_email('signup',1,'','Welcome back',E'Custom invitation\\n{{link}}')"),'2');

  // A real transport failure leaves one encrypted retry. Stop the worker
  // before adding a second, never-attempted message. Keep both for upgrade.
  docker(compose('stop','mail'));
  await api('signup',{email:'retry@example.test'});
  let retry;
  for(let i=0;i<40 && !retry;i++) {
    retry=sql("update auth.mail_outbox set next_attempt=now()+interval '1 hour' " +
      "where kind='signup' and attempts>0 and outcome is null and lease is null and sealed is not null returning id");
    if(!retry) await sleep(350);
  }
  assert.match(retry,/^[a-f0-9-]{36}$/,'Missing encrypted retry');
  docker(compose('stop','worker'));
  await api('signup',{email:'queued@example.test'});
  const queued=sql("select id from auth.mail_outbox where kind='signup' and attempts=0 and sealed is not null");
  assert.match(queued,/^[a-f0-9-]{36}$/,'Missing encrypted queued job');
  sql("update auth.mail_outbox set next_attempt=now() where outcome is null");

  const container=service=>docker(compose('ps','-q',service));
  const volume=()=>docker(['inspect','--format','{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}',container('db')]);
  const identity=()=>({
    project:settings().COMPOSE_PROJECT_NAME,volume:volume(),
    database:sql('select current_database(),current_user,system_identifier::text from pg_control_system()'),
    users:sql('select id from auth.users where verified_at is not null order by id').split(/\r?\n/),
    owner:sql('select id from studio.owner where sealed is not null'),
    schema:sql("select version,encode(checksum,'hex') from public._sqlx_migrations where success order by version").split(/\r?\n/),
  });
  const before=identity();
  assert.match(before.project,/^authrook-[a-f0-9]{16}$/);
  assert.equal(before.volume,before.project+'_database');
  assert.match(before.database,/^authrook\|authrook\|\d+$/);
  assert.equal(before.users.length,2);
  for(const id of [...before.users,before.owner]) assert.match(id,/^[a-f0-9-]{36}$/);
  assert.equal(migrations.length,13);
  assert.deepEqual(before.schema,migrations.map((file,i)=>
    (i+1)+'|'+hash('sha384',readFileSync('migrations/'+file))));
  const image=docker(['inspect','--format','{{.Image}}',container('auth')]);
  assert.match(image,/^sha256:[0-9a-f]{64}$/);
  mkdirSync('evidence',{recursive:true});
  writeFileSync('evidence/installation.json',JSON.stringify({image,...before},null,2)+'\n');
  const check=async()=>{
    assert.deepEqual(identity(),before);
    await api('me',undefined,401,revoked);
    await api('login',spent,401);
    assert.equal(sql("select revision,subject from auth.email_settings where kind='signup'"),'2|Welcome back');
  };
  return {
    check,
    async redeem() {
      for(const name of ['retry','queued']) {
        const token=await link(name+'@example.test',verify,undefined,'Custom invitation');
        assert.ok(token);
      }
      // Mailpit can expose DATA just before the worker commits its acknowledgement.
      const delivered=()=>sql("select count(*) from auth.mail_outbox where outcome='accepted' and sealed is null "+
        "and ((id='"+retry+"' and attempts>1) or id='"+queued+"')")==='2';
      for(let i=0;i<20 && !delivered();i++) await sleep(250);
      assert.ok(delivered(),'Both original jobs must finish and purge their ciphertext');
      const {grant,secret}=enrollment;
      const confirmed=await api('mfa/confirm',{grant,code:totp(secret)});
      assert.ok(confirmed.cookie && confirmed.data.codes.length===8);
      assert.equal(sql('select count(*) from auth.factors where confirmed'),'2');
      return {email,password,secret,cookie:confirmed.cookie};
    }
  };
}
