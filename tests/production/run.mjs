// Isolated, synthetic production rehearsal. No published ports or external mail.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ferrulatch-test-'));
const app=join(dir,'public');
mkdirSync(app);
mkdirSync(join(app,'account'));
const project = 'flprod' + randomBytes(6).toString('hex');
const random = () => randomBytes(32).toString('base64url');
const runtime = random(), migration = random(), rotation = random(), operator = random(), worker = random(), mailKey = random();
const admin = random(), adminKey = random();
const firstKey = random(), nextKey = random();
const ring = JSON.stringify([{id:1,key:firstKey},{id:2,key:nextKey}]);
const url = (role, password, host='db') => 'postgres://ferrulatch_' + role + ':' + password + '@' + host + '/postgres';
const env = {...process.env,
  FERRULATCH_APP_DIR: app.replaceAll('\\','/'),
  FERRULATCH_VERIFY_PATH:'/account/activate', FERRULATCH_RESET_PATH:'/account/reset',
  FERRULATCH_VERIFY_ALTERNATES:'/account/welcome',FERRULATCH_RESET_ALTERNATES:'',
  SMTP_TEST_TO:'synthetic-probe@example.test',
  FERRULATCH_IMAGE: process.env.TEST_IMAGE || 'ferrulatch:local',
  FERRULATCH_SECRET_DIR: dir.replaceAll('\\','/'),
  ADMIN_ORIGIN:'https://studio:8443', PUBLIC_ORIGIN:'https://proxy:8443', SMTP_HOST:'mail.invalid', SMTP_FROM:'test@example.test',
  TEST_FRONT:'10.243.'+randomInt(1,255)+'.0/24', TEST_BACKEND:'10.242.'+randomInt(1,255)+'.0/24',
  PEER_POST_LIMIT:'220', TEST_SUBNET:'10.245.' + randomInt(1,255) + '.0/24',
};
const compose = ['compose','--env-file',join(dir,'empty.env'),'-p',project,
  '-f','deploy/production/compose.yaml','-f','deploy/production/studio.yaml','-f','tests/production/compose.yaml'];
function docker(args, input, failure) {
  const r = spawnSync('docker', args, {env, input, encoding:'utf8', timeout:120000});
  if (r.error) throw r.error;
  const output = [runtime,migration,rotation,operator,admin,adminKey,worker,mailKey,firstKey,nextKey].reduce(
    (message, secret) => message.replaceAll(secret,'[redacted]'), r.stdout + r.stderr);
  if (failure) {
    assert.notEqual(r.status, 0, 'unexpected success');
    assert.match(output, failure);
  } else if (r.status !== 0) throw Error(output);
  return r.stdout.trim();
}
const run = (...args) => docker([...compose,...args]);
const refuse = (service, overrides, expected) => docker([...compose,'run','--rm','--no-deps',
  ...overrides.flatMap(value => ['-e',value]),service], undefined, expected);
const sql = (input, role='postgres', denied=false) => docker([...compose,'exec','-T','db',
  'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U',role,'-d','postgres'], input, denied ? /permission denied/ : undefined);
const file = (name, value) => writeFileSync(join(dir,name), value+'\n',{mode:0o644});
const script = name => readFileSync('deploy/production/'+name+'.sql','utf8');
const fixture = (purpose, email='user@example.test') => sql("insert into auth.links values(translate(encode(sha256(convert_to('" +
  purpose + "-fixture','UTF8')),'base64'),'+/=','-_'),'"+email+"','" +
  (purpose === 'verify' ? 'signup' : 'reset') + "',default)");
const client = (name, mode) => console.log(run('exec','-T',name,'node','/client.mjs',mode));

file('empty.env','');
try {
  // This private temporary directory contains only throwaway test certificates and credentials.
  docker(['run','--rm','--network','none','-v',dir+':/out','-w','/out',
    ...(process.getuid ? ['--user',process.getuid()+':'+process.getgid()] : []),
    'rust:1.96-bookworm@sha256:a339861ae23e9abb272cea45dfafde21760d2ce6577a70f8a926153677902663','sh','-ec',`
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=Fixture -keyout ca.key -out db_ca
    for host in proxy db studio; do
      openssl req -newkey rsa:2048 -nodes -subj /CN=$host -keyout $host.key -out $host.csr
      echo "subjectAltName=DNS:$host" > ext
      openssl x509 -req -in $host.csr -CA db_ca -CAkey ca.key -CAcreateserial -days 1 -extfile ext -out $host.crt
    done
    cp proxy.crt tls_chain
    cp proxy.key tls_key
    cp studio.crt admin_chain
    cp studio.key admin_tls_key
    chmod 644 tls_key db_ca tls_chain admin_chain admin_tls_key
  `]);
  file('public/account/welcome.html','<!doctype html><title>Alternate verification</title>');
  file('public/account/activate.html','<!doctype html><title>Application verification fixture</title>');
  file('public/account/reset.html','<!doctype html><title>Application reset fixture</title>');
  file('admin_url',url('admin',admin));
  file('admin_key',adminKey);
  file('runtime_url',url('runtime',runtime));
  file('migration_url',url('migrator',migration));
  file('rotation_url',url('rotator',rotation));
  file('operator_url',url('operator',operator));
  file('worker_url',url('worker',worker));
  file('mail_key',mailKey);
  file('smtp_user','fixture');
  file('smtp_password',random());
  file('mfa_key',random());
  run('up','-d','--wait','db','client','second','third');
  sql(script('bootstrap'));
  sql('drop owned by ferrulatch_admin; drop role ferrulatch_admin');
  sql(script('admin-role'));
  sql("alter role ferrulatch_admin password '"+admin+"';");
  // Also exercise upgrading a database without an operator.
  sql('drop owned by ferrulatch_operator; drop role ferrulatch_operator');
  sql(script('operator-role'));
  sql("alter role ferrulatch_operator password '"+operator+"';");
  assert.equal(sql("select rolcanlogin and has_database_privilege(rolname,current_database(),'CONNECT') from pg_roles where rolname='ferrulatch_worker'"),'t');
  // Exercise the migration path from the previous non-login role as well.
  sql('alter role ferrulatch_worker nologin; revoke connect on database postgres from ferrulatch_worker');
  sql(script('worker-role'));
  sql("alter role ferrulatch_worker password '"+worker+"';");
  sql("alter role ferrulatch_rotator password '"+rotation+"';");
  sql("alter role ferrulatch_runtime password '"+runtime+"'; alter role ferrulatch_migrator password '"+migration+"';");
  file('migration_url',url('migrator',migration,'wrong-host'));
  refuse('migrate', [], /certificate|NotValidForName/i);
  file('migration_url',url('migrator',migration));
  refuse('migrate',['FERRULATCH_VERIFY_PATH=https://other.test/redirect'],/absolute application path/);
  run('run','--rm','--no-deps','migrate');
  sql(script('grants'),'ferrulatch_migrator');
  sql(script('grants'),'ferrulatch_migrator');
  for (const denied of ['create table auth.unwanted(id int)', 'create table public.unwanted(id int)',
    'create temp table unwanted(id int)', 'delete from auth.events', 'select * from auth.events',
    "update auth.events set event='bad'", 'update auth.users set disabled_at=now()',
    'select * from public._sqlx_migrations', 'truncate auth.sessions']) {
    sql(denied,'ferrulatch_runtime',true);
  }
  for (const role of ['runtime','rotator','worker']) {
    sql("select auth.manage_account(gen_random_uuid(),'disable-user')",'ferrulatch_'+role,true);
    sql('select auth.update_policy(1,false,null,null,null)','ferrulatch_'+role,true);
    sql('select * from auth.audit_history(null)','ferrulatch_'+role,true);
    sql('update auth.policy set registration_open=false','ferrulatch_'+role,true);
  }
  for (const table of ['users','passwords','sessions','factors','events','mail_outbox']) {
    sql('select * from auth.'+table,'ferrulatch_operator',true);
  }
  for(const role of ['runtime','rotator','worker','operator']) {
    sql('select * from studio.users_page(null,1,null,null)','ferrulatch_'+role,true);
    sql('select studio.mail_report()','ferrulatch_'+role,true);
    sql('select * from studio.filtered_history(null,null,null,null,null,null,null)','ferrulatch_'+role,true);
    sql('select studio.health()','ferrulatch_'+role,true);
    sql('select studio.overview()','ferrulatch_'+role,true);
    sql('select studio.email_settings()','ferrulatch_'+role,true);
    sql("update auth.email_settings set subject='bad'",'ferrulatch_'+role,true);
    sql('select * from studio.owner','ferrulatch_'+role,true);
    sql('select * from studio.sessions','ferrulatch_'+role,true);
  }
  for(const q of ['select * from auth.mail_outbox','select * from auth.events','select * from auth.reset_requests',
      "select auth.manage_account(gen_random_uuid(),'disable-user')",'select * from auth.users','select * from auth.sessions','select * from auth.passwords',
      "select studio.control('admin-revoke',null)",'insert into studio.tickets default values',
      'update studio.sessions set verified=now()', 'delete from studio.owner']) {
    sql(q,'ferrulatch_admin',true);
  }
  sql('select * from auth.relay','ferrulatch_admin',true);
  sql('select * from auth.audit_entries','ferrulatch_admin',true);
  sql('select * from auth.email_settings','ferrulatch_admin',true);
  sql('select * from auth.take_test()','ferrulatch_runtime',true);
  sql('delete from auth.users','ferrulatch_operator',true);
  sql('select * from auth.policy','ferrulatch_operator',true);
  sql("insert into auth.events(event) values('login')",'ferrulatch_runtime',true);
  sql("select auth.record_event(null,'login')",'ferrulatch_operator',true);
  sql('update auth.users set disabled_at=now()','ferrulatch_runtime',true);
  sql('select * from auth.mail_outbox','ferrulatch_runtime',true);
  sql('select sealed from auth.mfa_grants','ferrulatch_rotator',true);
  for (const denied of ['select * from auth.mfa_grants','select * from auth.links','select * from auth.users','select * from auth.factors',
      'select * from auth.sessions','select * from auth.passwords','insert into auth.mail_outbox default values']) {
    sql(denied,'ferrulatch_worker',true);
  }
  sql('update auth.factor_writer set key_id=2','ferrulatch_runtime',true);
  sql('update auth.factors set sealed=null','ferrulatch_runtime',true);
  sql('select * from auth.passwords','ferrulatch_rotator',true);
  sql('update auth.factors set last_step=-1','ferrulatch_rotator',true);
  console.log('PASS migration, repeatable grants and runtime restrictions');
  file('runtime_url',url('runtime',runtime,'wrong-host'));
  refuse('auth', [], /certificate|NotValidForName/i);
  file('runtime_url',url('migrator',migration));
  refuse('auth', [], /Invalid account operator permissions/);
  file('runtime_url',url('operator',operator));
  refuse('auth', [], /Invalid account operator permissions/);
  file('runtime_url',url('runtime',runtime));
  refuse('auth', ['PUBLIC_ORIGIN=http://localhost:8080'], /external HTTPS origin/);
  refuse('auth', ['FERRULATCH_RESET_PATH=/api/auth/reset-password'], /reserved/);
  refuse('auth', ['FERRULATCH_RESET_PATH=/account/activate'], /distinct/);
  refuse('auth', ['FERRULATCH_VERIFY_PATH='], /absolute application path/);
  refuse('worker', ['SMTP_MODE=capture'], /SMTP_MODE/);
  refuse('admin-api',['ADMIN_ORIGIN=https://proxy:9443'],/distinct HTTPS host/);
  file('admin_url',url('runtime',runtime));
  refuse('admin-api',[],/Invalid Studio permissions|permission denied/);
  file('admin_url',url('admin',admin));
  file('mail_key',firstKey);
  file('mfa_key',ring);
  refuse('auth', [], /independent of MFA keys/);
  file('mail_key',mailKey);
  refuse('auth', ['PEER_POST_LIMIT=0'], /PEER_POST_LIMIT/);
  refuse('auth', ['FERRULATCH_KEY=duplicate'], /exactly one/);
  for(const key of ['ENV','KEY','KEY_FILE','MAIL_KEY','VERIFY_PATH','RESET_ALTERNATES','COOKIE_PROFILE'])
    refuse('auth',['AUTHROOK_'+key+'=duplicate'],/exactly one/);
  refuse('admin-api',['AUTHROOK_ADMIN_KEY=duplicate'],/exactly one/);
  refuse('worker',['AUTHROOK_MAIL_KEY_FILE=duplicate'],/exactly one/);
  file('mfa_key','A'.repeat(43));
  refuse('auth', [], /Replace the test MFA key/);
  file('mfa_key',ring);
  console.log('PASS invalid TLS names, role separation, origin, SMTP, limits and key validation');
  fixture('verify');
  run('up','-d','auth','proxy','worker');
  try {
    client('client','flow');
    const probe=['exec','-T','-e','NODE_EXTRA_CA_CERTS=/ca.crt','-e','PUBLIC_ORIGIN='+env.PUBLIC_ORIGIN,
      '-e','FERRULATCH_VERIFY_PATH='+env.FERRULATCH_VERIFY_PATH,
      '-e','FERRULATCH_VERIFY_ALTERNATES='+env.FERRULATCH_VERIFY_ALTERNATES,'-e'];
    console.log(run(...probe,'FERRULATCH_RESET_PATH='+env.FERRULATCH_RESET_PATH,'client','node','/check-pages.mjs'));
    docker([...compose,...probe,'FERRULATCH_RESET_PATH=/missing','client','node','/check-pages.mjs'],undefined,/got HTTP 404/);
    // Two security notices precede the signup. Observe its complete retry
    // state in a single snapshot before another worker lease can begin.
    const signupRetry=()=>sql(`select count(*)=1 and bool_and(
        l.email='queue@example.test' and l.purpose='signup' and m.attempts>0
        and m.outcome is null and m.sealed is not null and m.lease is null
        and m.next_attempt>now())
      from auth.mail_outbox m left join auth.links l on l.digest=m.link_digest
      where m.kind='signup'`)==='t';
    const deadline=Date.now()+30000;
    while(!signupRetry()) {
      assert.ok(Date.now()<deadline,'Expected one encrypted signup retry with a future delivery time');
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    const operatorJob = (...args) => JSON.parse(run('run','--rm','--no-deps','operator',...args));
    const defaults = {revision:1,registration_open:true,password_min_chars:15,session_seconds:7200,login_limit:12};
    assert.deepEqual(operatorJob('policy-show'),defaults);
    fixture('verify','pending@example.test');
    const closed = operatorJob('policy-set','1','registration_open=false','password_min_chars=22',
      'session_seconds=900','login_limit=4');
    assert.deepEqual(closed,{revision:2,registration_open:false,password_min_chars:22,session_seconds:900,login_limit:4});
    docker([...compose,'run','--rm','--no-deps','operator','policy-set','1','registration_open=true'],undefined,/Stale revision/);
    assert.deepEqual(operatorJob('policy-show'),closed);
    assert.equal(sql("select count(*) from auth.mail_outbox where kind<>'security'"),'0');
    assert.equal(sql("select count(*) from auth.mail_outbox where kind='security' and link_digest is null and sealed is not null"),'2');
    console.log('PASS restricted worker claims, retries and cancels an encrypted job');
    client('client','closed');
    assert.equal(sql("select count(*) from auth.links where purpose='signup'"),'0');
    assert.equal(sql("select count(*) from auth.links where purpose='reset'"),'1');
    sql("delete from auth.links where purpose='reset'");
    fixture('reset');
    client('client','reset');
    const job = (...args) => run('run','--rm','--no-deps','rotation',...args);
    assert.match(job('key-status'),/active=1 remaining=0/);
    run('exec','-T','db','pg_dump','-U','postgres','-Fc','-f','/tmp/before.dump','postgres');
    assert.match(job('activate-key','2'),/active=2 remaining=1/);
    client('client','existing');
    assert.equal(sql("select count(*) from auth.sessions where expires-created_at=interval '900 seconds'"),'1');
    const restored = operatorJob('policy-set','2','registration_open=true','password_min_chars=15',
      'session_seconds=7200','login_limit=12');
    assert.deepEqual(restored,{...defaults,revision:3});
    const history = operatorJob('audit-history');
    const edits = history.filter(e=>e.action==='policy_updated');
    assert.equal(edits.length,2);
    assert.deepEqual(edits[1].before,defaults);
    assert.deepEqual(edits[1].after,closed);
    assert.deepEqual(edits[0].after,restored);
    assert.equal(edits[0].operator,'ferrulatch_operator');
    for (const name of ['signup_closed','password_rejected','login_limited']) {
      assert.ok(history.some(e=>e.action===name && e.outcome==='denied' && e.subject===null));
    }
    assert.ok(!/example\.test|fixture|passphrase|private_marker|argon2|phc|sealed|digest|token/i.test(JSON.stringify(history)));
    assert.equal(operatorJob('audit-history',history[0].id)[0].id,history[1].id);
    console.log('PASS policy revisions, registration closure, password rules, limits, TTL and redacted history');
    fixture('verify','new@example.test');
    client('client','mixed');
    assert.equal(sql("select count(*) from auth.factors where key_id=2"),'1');
    assert.match(job('rotate-keys','1'),/rotated=1/);
    assert.match(job('rotate-keys','1'),/rotated=0/);
    assert.match(job('key-status'),/active=2 remaining=0/);
    assert.match(job('verify-keys'),/version=2 checked=2 failures=0/);
    client('client','rotated');
    // The application has already completed signup, rotation and recovery with Studio stopped.
    run('up','-d','admin-api','studio');
    const control = command=>run('run','--rm','--no-deps','operator',command);
    const studio = (phase,secret='')=>console.log(docker([...compose,'exec','-T','client','node','/studio.mjs',phase],secret));
    const expired = control('admin-bootstrap');
    sql("update studio.tickets set expires=now()");
    studio('expired',expired);
    const bootstrap = control('admin-bootstrap');
    assert.ok(bootstrap.length===43);
    assert.ok(!sql("select digest from studio.tickets").includes(bootstrap));
    studio('setup',bootstrap);
    // Give management and authentication separate gateway budgets. Even
    // with no refill, each stays below the 40 POST burst. Reserve the second
    // address for explicit throttling tests. Pass the session only on stdin.
    const session=run('exec','-T','client','node','-e',"process.stdout.write(require('/tmp/owner.json').cookie)");
    const management=phase=>console.log(docker([...compose,'exec','-T','third','node','/studio.mjs',phase],session));
    management('settings');
    sql(`insert into auth.users(email,verified_at) values ('manage@example.test',now());
      insert into auth.passwords(user_id,phc) select id,'private_marker' from auth.users where email='manage@example.test';
      insert into auth.sessions(token,user_id,expires,mfa)
        select 'private_marker_'||n,id,now()+interval '1 hour',true from auth.users,generate_series(1,2) n
        where email='manage@example.test';
      alter table auth.events add constraint blocked_action check(event<>'disable-user') not valid;`);
    management('rollback');
    sql('alter table auth.events drop constraint blocked_action');
    assert.equal(sql("select count(*) from auth.sessions where token like 'private_marker_%'"),'2');
    assert.equal(operatorJob('health-status').database,'reachable');
    sql("set role ferrulatch_maintenance; select auth.backup_completed(now()-interval '1 hour')");
    management('manage');
    for(let n=0;n<20;n++) {
      if(sql("select count(*) from auth.links where email='manage@example.test'")==='1') break;
      await new Promise(resolve=>setTimeout(resolve,400));
    }
    assert.equal(sql("select count(*) from auth.links l join auth.mail_outbox m on l.digest=m.link_digest where l.email='manage@example.test' and m.sealed is not null"),'1');
    management('lifecycle');
    assert.equal(sql("select count(*) from auth.users where email='manage@example.test'"),'0');
    docker([...compose,'run','--rm','--no-deps','operator','admin-bootstrap'],undefined,/state does not allow/);
    assert.equal(sql('select count(*) from studio.codes'),'8');
    sql("update studio.sessions set verified=now()-interval '6 minutes'");
    studio('refresh');
    const recovery=control('admin-recovery');
    studio('recovery',recovery);
    assert.equal(sql('select count(*) from studio.codes'),'8');
    assert.equal(sql('select count(*) from studio.sessions'),'0');
    sql("update studio.limits set expires=now()");
    studio('recovered');
    sql("update studio.sessions set seen=now()-interval '11 minutes'");
    studio('idle');
    sql("update studio.sessions set seen=now(),issued=now()-interval '31 minutes'");
    studio('idle');
    sql("update studio.sessions set issued=now()");
    studio('before-revoke');
    assert.equal(control('admin-revoke'),'revoked');
    studio('revoked');
    // A fresh address isolates the shared database budget from the gateway's per-IP limit.
    console.log(run('exec','-T','second','node','/studio.mjs','limits'));
    const actions=operatorJob('audit-history').filter(e=>e.action.startsWith('admin'));
    for(const action of ['admin-bootstrap','admin_activated','admin_login','admin_reauthenticated',
        'admin_recovered','admin-revoke','admin_limited']) assert.ok(actions.some(e=>e.action===action),action);
    const recorded=JSON.stringify(actions)+run('logs','admin-api','studio');
    assert.ok(recorded.includes('/api/admin/users/{id}/{action}') && recorded.includes('latencyMs'));
    assert.ok(!/private_marker|manage@example.test|synthetic-probe|Fixture welcome/.test(recorded));
    assert.ok(!recorded.includes(bootstrap) && !recorded.includes(recovery) && !recorded.includes('synthetic studio'));
    run('stop','studio','admin-api');
    console.log('PASS isolated administrator listener, sessions, recovery, audit and operator revocation');
    file('mfa_key',firstKey);
    refuse('auth', [], /Missing MFA key version 2/);
    file('mfa_key',JSON.stringify([{id:2,key:random()}]));
    refuse('auth', [], /MFA integrity check failed for version 2/);
    file('mfa_key',JSON.stringify([{id:2,key:nextKey}]));
    assert.match(job('verify-keys'),/version=2 checked=2 failures=0/);
    // Restore to an isolated database. Never serve requests from the backup.
    sql('create database restored');
    sql('revoke all on database restored from public; grant connect on database restored to ferrulatch_rotator, ferrulatch_operator');
    run('exec','-T','db','pg_restore','-U','postgres','--exit-on-error','-d','restored','/tmp/before.dump');
    file('rotation_url',url('rotator',rotation).replace('/postgres','/restored'));
    file('mfa_key',firstKey);
    assert.match(job('verify-keys'),/version=1 checked=1 failures=0/);
    console.log('PASS key retirement, wrong and missing keys, and pre-rotation backup restore');
    const id = sql("select id from auth.users where email='user@example.test'");
    const operate = (action,...args) => run('run','--rm','--no-deps','operator',action,id,...args);
    const failed = (args,expected) => docker([...compose,'run','--rm','--no-deps','operator',...args],undefined,expected);
    failed(['delete-user',id],/confirm-delete/);
    file('operator_url',url('runtime',runtime));
    failed(['disable-user',id],/Invalid account operator permissions/);
    file('operator_url',url('operator',operator));
    fixture('reset');
    assert.match(operate('disable-user'),/event=\d+/);
    assert.match(operate('disable-user'),/unchanged/);
    client('client','disabled');
    assert.equal(sql("select count(*) from auth.links where email='user@example.test'"),'0');
    assert.match(operate('reactivate-user'),/event=\d+/);
    assert.match(operate('reactivate-user'),/unchanged/);
    client('client','reactivated');
    assert.match(operate('revoke-sessions'),/event=\d+/);
    client('client','signed-out');
    assert.match(operate('revoke-credentials'),/event=\d+/);
    assert.equal(sql("select count(*) from auth.passwords where user_id='"+id+"'"),'0');
    fixture('reset');
    client('client','revoked');
    assert.equal(sql("select count(*) from auth.events where operator_login='ferrulatch_operator' and user_id='"+id+"'"),'4');
    const deleted = operate('delete-user','--confirm-delete');
    assert.match(deleted,/^operation=delete-user event=\d+$/);
    failed(['reactivate-user',id],/Account not found/);
    const erased = `select not exists(select from auth.users where id='${id}')
      and not exists(select from auth.events where user_id='${id}')
      and not exists(select from auth.mail_outbox where recipient_id='${id}')
      and exists(select from auth.events where operator_login='ferrulatch_operator'
        and event='delete-user' and user_id is null)`;
    assert.equal(sql(erased),'t');
    assert.equal(sql("select count(*) from auth.users where email='new@example.test'"),'1');
    // Replay the independently recorded deletion against the offline backup.
    file('operator_url',url('operator',operator).replace('/postgres','/restored'));
    assert.match(operate('delete-user','--confirm-delete'),/event=\d+/);
    assert.equal(run('exec','-T','db','psql','-X','-qAt','-U','postgres','-d','restored','-c',erased),'t');
    console.log('PASS restricted account operations, deletion and offline restore reconciliation');
    client('second','traffic');
    client('third','traffic');
    client('client','aggregate');
  } catch(e) {
    console.error(run('logs','--tail','8','auth','proxy','worker'));
    throw e;
  }
  assert.equal(sql("select count(*) from auth.limits where bucket like 'peer:%' and attempts=221"),'1');
  console.log('PASS independent clients exceed 150 POSTs through one proxy');
} finally {
  run('down','--volumes','--remove-orphans');
  rmSync(dir,{recursive:true,force:true});
}
