// Exercise the actual npm archive with isolated, synthetic projects and no external relay.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkpoint } from './compatibility/installation.mjs';
import { totp } from './totp.mjs';

const baseline=process.env.TEST_BASELINE_CLI;
let binary='package/bin.js',directory='.ferrulatch';
const image=process.env.TEST_IMAGE||'ferrulatch:local';
const tag='ferrulatch-cli-test:'+randomBytes(8).toString('hex');
const version=JSON.parse(readFileSync('packages/cli/package.json')).version;
const cwd=mkdtempSync(join(tmpdir(),'fl-cli-'));
const read=name=>readFileSync(join(cwd,name.replace(/^\.ferrulatch\//,directory+'/')),'utf8');
const env=()=>read('.ferrulatch/.env');
const settings=()=>Object.fromEntries(env().trim().split(/\r?\n/).filter(Boolean).map(s=>s.split('=')));
const docker=(args,input)=>execFileSync('docker',args,{cwd,input,encoding:'utf8',stdio:'pipe',timeout:120000,
  env:directory==='.authrook' && args[0]==='compose'?
    {...process.env,...Object.fromEntries(Object.entries(settings()).map(([k,v])=>[k.replace(/^AUTHROOK_/,'FERRULATCH_'),v]))}:process.env}).trim();
const compose=(...args)=>['compose','-p',settings().COMPOSE_PROJECT_NAME,'--env-file',directory+'/.env','-f',directory+'/compose.yaml',...args];
const sql=input=>docker(compose('exec','-T','db','psql','-XqAt','-U','ferrulatch','-d','ferrulatch','-v','ON_ERROR_STOP=1'),input);
const subnet='10.242.'+randomInt(1,255)+'.0/24';
const port=randomInt(22000,37000), mailPort=port+1, studioPort=port+2;
const endpoint='http://127.0.0.1:'+port;
const verify='/account/activate', reset='/account/reset';
let failPage=false;
const hits=[];
const server=createServer((req,res)=>{
  hits.push(req.url);
  assert.equal(req.headers.cookie,undefined);
  res.writeHead(failPage && req.url===reset?302:200,{'content-type':'text/html'});
  res.end('<!doctype html>');
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const origin='http://127.0.0.1:'+server.address().port;
const pages=['--origin',origin,'--verify-path',verify,'--reset-path',reset];
function cli(...args) {
  return new Promise((resolve,reject)=>execFile(process.execPath,[binary,...args],{
    cwd,timeout:150000,env:{...process.env,CAROOT:join(cwd,'unused-ca'),AUTH_PORT:'1',STUDIO_PORT:'1',FERRULATCH_IMAGE:'untrusted:wrong',AUTHROOK_IMAGE:'untrusted:wrong',AUTHROOK_COOKIE_PROFILE:'invalid'},
  },(err,out,stderr)=>err?reject(Error('CLI '+args[0]+' failed. '+stderr)):resolve(out.trim())));
}
async function api(name,body,status=200,cookie='') {
  const res=await fetch(endpoint+'/api/auth/'+name,{method:body?'POST':'GET',
    headers:{'content-type':'application/json',origin,cookie},body:JSON.stringify(body)});
  assert.equal(res.status,status,name+' got HTTP '+res.status);
  return {...await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};
}
async function link(email,page,base=origin,expectedText='') {
  const mail='http://127.0.0.1:'+mailPort+'/api/v1/';
  for(let i=0;i<60;i++) {
    const {messages}=await (await fetch(mail+'messages')).json();
    for(const m of messages.filter(m=>m.To[0].Address===email)) {
      const {Text}=await (await fetch(mail+'message/'+m.ID)).json();
      const token=Text.split(base+page+'#')[1]?.trim();
      if(token && /^[\w-]{43}$/.test(token)) {
        assert.ok(Text.includes(expectedText),'Expected saved email template');
        return token;
      }
    }
    await sleep(250);
  }
  throw Error('No matching headless message');
}
function admin(name,body,cookie='',expected=200) {
  return new Promise((resolve,reject)=>{
    const host='studio.localhost:'+studioPort;
    const req=request({hostname:'127.0.0.1',servername:'studio.localhost',port:studioPort,
      ca:read('cert.pem'),method:body?'POST':'GET',path:'/api/admin/'+name,
      headers:{host,origin:'https://'+host,cookie,'content-type':'application/json'}},res=>{
      let data='';
      res.on('data',s=>data+=s);
      res.on('end',()=>{
        if(res.statusCode!==expected) return reject(Error(name+' returned '+res.statusCode));
        resolve({...JSON.parse(data),cookie:res.headers['set-cookie']?.[0].split(';')[0]});
      });
    });
    req.on('error',reject);
    req.end(JSON.stringify(body));
  });
}
async function demoFlow(demo) {
  const {createClient}=await import(pathToFileURL(join(cwd,'package/local/sdk.mjs')));
  let cookie='';
  const client=createClient({fetch:async(path,options)=>{
    const response=await fetch(demo+path,{...options,headers:{...options.headers,origin:demo,cookie}});
    cookie=response.headers.get('set-cookie')?.split(';')[0]??cookie;
    return response;
  }});
  const email='demo-'+randomUUID()+'@example.test';
  await client.signUp({email});
  const {enrollment}=await client.verify({token:await link(email,'/verify-email',demo),password:randomUUID()});
  const {codes}=await client.confirmEnrollment({grant:enrollment.grant,code:totp(enrollment.secret)});
  assert.equal((await client.getUser()).email,email);
  await client.requestPasswordReset({email});
  const password=randomUUID();
  const result=await client.resetPassword({token:await link(email,'/reset-password',demo),password});
  assert.equal(result.enrollment,null);
  assert.equal(await client.getUser(),null);
  assert.equal((await client.signIn({email,password})).mfa,true);
  assert.ok((await client.signIn({email,password,code:codes[0]})).signedIn);
  await client.signOut();
  assert.equal(await client.getUser(),null);
  console.log('PASS packaged demo SDK signup, Mailpit, verification, enrollment, reset, revocation and logout');
}
async function local() {
  const demoPort=port+3;
  const demo='http://localhost:'+demoPort;
  directory='.authrook';
  const args=['start','--profile','authrook','--studio','--demo','--samples','--subnet',subnet,'--image',image,
    '--port',String(port),'--mail-port',String(mailPort),'--studio-port',String(studioPort),'--demo-port',String(demoPort)];
  const logs=await cli(...args);
  assert.doesNotMatch(logs,/[\w-]{43}/);
  assert.equal(settings().STUDIO_TLS,'self-signed');
  assert.equal(settings().PUBLIC_ORIGIN,demo);
  assert.equal(settings().AUTHROOK_COOKIE_PROFILE,'authrook');
  assert.ok(!existsSync(join(cwd,'.ferrulatch')));
  const cert=read('.ferrulatch/tls/cert.pem');
  writeFileSync(join(cwd,'cert.pem'),cert);
  const state=read('.ferrulatch/samples.json');
  const users=Object.entries(JSON.parse(state).users);
  assert.equal(users.length,2);
  assert.equal(sql('select count(*) from auth.factors where confirmed'),'2');
  const [email,user]=users[0];
  assert.ok(user.done && user.secret && user.password);
  for(const path of ['/','/verify-email','/reset-password','/sdk.mjs','/app.mjs','/style.css']) {
    const response=await fetch(demo+path);
    assert.equal(response.status,200,path);
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    const body=await response.text();
    assert.ok(!body.includes(user.password) && !body.includes(user.secret));
    if(path==='/sdk.mjs') assert.equal(body,readFileSync('packages/client/index.js','utf8'));
    if(path==='/') assert.ok(body.includes('studio.localhost:'+studioPort));
    if(path==='/verify-email') assert.match(response.headers.get('content-type'),/text\/html/);
  }
  for(const path of ['/setup','/api/admin/me','/samples.json','/.env','/tls/key.pem'])
    assert.equal((await fetch(demo+path)).status,404);
  assert.equal((await fetch('http://127.0.0.1:'+demoPort)).status,421);
  for(const path of ['/setup','/setup.js','/style.css']) {
    await new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:studioPort,servername:'studio.localhost',ca:cert,path,
        headers:{host:'studio.localhost:'+studioPort}},res=>{
        res.resume();
        if(res.statusCode!==200 || !/no-store/.test(res.headers['cache-control'])) return reject(Error('Setup asset '+path));
        resolve();
      });
      req.on('error',reject);
      req.end();
    });
  }
  const ticket=await cli('studio','bootstrap');
  const setup=(await admin('setup',{ticket})).data;
  await admin('setup',{ticket},'',401);
  const owner=randomUUID();
  if(Date.now()%30000>26000) await sleep(4200);
  const codes=(await admin('confirm',{grant:setup.grant,code:totp(setup.secret,-1),password:owner})).data.codes;
  assert.equal(codes.length,8);
  const session=await admin('login',{password:owner,code:totp(setup.secret)});
  assert.ok(session.cookie.startsWith('__Host-authrook-admin='));
  await admin('me',undefined,session.cookie+'; '+session.cookie.replace('authrook','ferrulatch'),401);
  const samples=await cli('samples');
  const code=samples.split('\n').find(line=>line.startsWith(email+' ')).trim().split(/\s+/).at(-1);
  const login=await fetch(demo+'/api/auth/login',{method:'POST',headers:{origin:demo,'content-type':'application/json'},
    body:JSON.stringify({email,password:user.password,code})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  assert.ok(cookie.startsWith('authrook='));
  assert.equal((await fetch(demo+'/api/auth/me',{headers:{cookie:cookie+'; '+cookie.replace('authrook','ferrulatch')}})).status,401);
  assert.equal((await (await fetch(demo+'/api/auth/me',{headers:{cookie}})).json()).data.email,email);
  await cli('stop');
  await cli(...args);
  assert.equal(read('.ferrulatch/tls/cert.pem'),cert);
  assert.equal(read('.ferrulatch/samples.json'),state);
  assert.equal(sql('select count(*) from auth.users'),'2');
  assert.equal((await admin('me',undefined,session.cookie)).data.role,'owner');
  await assert.rejects(cli('studio','bootstrap'));
  await cli('studio','disable');
  assert.ok(!(await (await fetch(demo)).text()).includes('studio.localhost:'));
  assert.equal((await fetch(demo+'/api/auth/policy')).status,200);
  await demoFlow(demo);
  console.log('PASS one-command demo, fallback certificate, private onboarding, sample MFA, isolation, restart and disable');
}

async function fresh() {
  const prior=process.env.TEST_BASELINE_IMAGE??image;
  if(baseline) {
    mkdirSync(join(cwd,'baseline'));
    execFileSync('tar',['-xzf',resolve(baseline),'-C',join(cwd,'baseline')]);
    binary='baseline/package/bin.js';
  }
  await cli('init','--subnet',subnet,'--port',String(port),'--mail-port',String(mailPort),'--image',prior,...pages);
  const original=settings();
  await cli('start');
  assert.equal((await api('me',undefined,401)).code,'sign_in_required');
  assert.doesNotMatch(await cli('status'),/admin-api|nginx/);
  const email='test@example.test',password=randomUUID();
  await api('signup',{email});
  const token=await link(email,verify);
  await cli('stop');
  await cli('migrate');
  await cli('start');
  const {grant,secret}=(await api('verify',{token,password})).data.enrollment;
  const session=await api('mfa/confirm',{grant,code:totp(secret)});
  const login=code=>api('login',{email,password,code});
  await api('forgot-password',{email});
  const freshReset=await link(email,reset);
  console.log('PASS packed Core install, custom application pages, restart and MFA enrollment');
  docker(['run','--rm','--network','none','-v',cwd+':/out','-w','/out',
    ...(process.getuid?['--user',process.getuid()+':'+process.getgid()]:[]),
    'rust:1.96-bookworm@sha256:a339861ae23e9abb272cea45dfafde21760d2ce6577a70f8a926153677902663','openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=studio.localhost','-addext','subjectAltName=DNS:studio.localhost','-keyout','key.pem','-out','cert.pem']);
  await cli('studio','enable','--port',String(studioPort),'--cert','cert.pem','--key','key.pem');
  const adminKey=settings().FERRULATCH_ADMIN_KEY;
  assert.ok(adminKey && adminKey!==original.FERRULATCH_KEY);
  const ticket=await cli('studio','bootstrap');
  assert.ok(/^[\w-]{43}$/.test(ticket));
  const setup=(await admin('setup',{ticket})).data;
  const ownerPassword=randomUUID();
  if(Date.now()%30000>26000) await sleep(4200);
  await admin('confirm',{grant:setup.grant,code:totp(setup.secret,-1),password:ownerPassword});
  const adminSession=await admin('login',{password:ownerPassword,code:totp(setup.secret)});
  assert.equal((await admin('me',undefined,adminSession.cookie)).data.role,'owner');
  const revoked=(await login(session.data.codes[0])).cookie;
  assert.ok(revoked);
  await api('logout',{},200,revoked);
  await cli('studio','disable');
  await cli('studio','disable');
  await assert.rejects(admin('me',undefined,adminSession.cookie));
  assert.equal(sql('select count(*) from studio.sessions'),'0');
  assert.ok((await login(session.data.codes[1])).cookie);
  await cli('studio','enable');
  assert.equal(settings().FERRULATCH_ADMIN_KEY,adminKey);
  await admin('me',undefined,adminSession.cookie,401);
  await assert.rejects(cli('studio','bootstrap'));
  console.log('PASS private HTTPS Studio, MFA, disablement, revoked sessions and re-enablement');

  const ownerSession=await admin('login',{password:ownerPassword,code:totp(setup.secret,1)});
  const before=['.env','compose.yaml','studio.yaml','studio.conf','tls/cert.pem','tls/key.pem']
    .map(f=>[f,read('.ferrulatch/'+f)]);
  binary='package/bin.js';
  await assert.rejects(cli('upgrade','--image','postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'),/Image incompatible/);
  failPage=true;
  await assert.rejects(cli('upgrade','--image',tag),/HTML page/);
  assert.equal(settings().FERRULATCH_IMAGE,prior);
  await api('me',undefined,200,session.cookie);
  failPage=false;
  const installation=await checkpoint({docker,compose,sql,api,link,verify,settings,revoked,
    spent:{email,password,code:session.data.codes[0]}});
  await cli('upgrade','--image',tag);
  await installation.check();
  await admin('me',undefined,ownerSession.cookie);
  assert.equal(settings().FERRULATCH_COOKIE_PROFILE,'ferrulatch');
  const newFactor=await installation.redeem();
  assert.deepEqual(hits.slice(-2),[verify,reset]);
  assert.equal(settings().FERRULATCH_IMAGE,tag);
  await cli('upgrade','--image',tag);
  await installation.check();
  const runningImage=()=>docker(['inspect','--format','{{.Image}}',docker(compose('ps','-q','auth'))]);
  assert.equal(runningImage(),docker(['image','inspect','--format','{{.Id}}',tag]));
  await api('logout-all',{},200,session.cookie);
  sql("insert into public._sqlx_migrations(version,description,success,checksum,execution_time) values(9999,'fixture',true,'fixture',0)");
  await assert.rejects(cli('rollback'),/Database migrations changed/);
  sql('delete from public._sqlx_migrations where version=9999');
  await cli('rollback');
  assert.equal(settings().FERRULATCH_IMAGE,prior);
  assert.equal(runningImage(),docker(['image','inspect','--format','{{.Id}}',prior]));
  for(const [file,contents] of before) assert.ok(contents===read('.ferrulatch/'+file),file+' changed on rollback');
  await admin('me',undefined,ownerSession.cookie);
  await api('me',undefined,200,newFactor.cookie);
  await api('login',{email:newFactor.email,password:newFactor.password,code:totp(newFactor.secret,1)});
  await api('me',undefined,401,session.cookie);
  await admin('me',undefined,adminSession.cookie,401);
  await installation.check();
  console.log('PASS schema 12 identity, spent recovery, revocation, pending MFA, custom mail and encrypted retry across upgrade');
  await api('reset-password',{token:freshReset,password:randomUUID()});
  await assert.rejects(cli('rollback'),/No previous/);
  console.log('PASS blocked redirect, compatible upgrade, repeat deployment, retained reset link and rollback without session revival');
}

async function legacy() {
  // Reproduce the PR 5 CLI and its SQLx history without a historical image.
  await cli('init','--subnet',subnet,'--port',String(port),'--mail-port',String(mailPort),'--image',tag);
  const old=env().replace(/^FERRULATCH_(VERIFY|RESET)_PATH=.*\n/gm,'');
  writeFileSync(join(cwd,'.ferrulatch/.env'),old);
  const suffix=read('.ferrulatch/compose.yaml').slice(read('.ferrulatch/compose.yaml').indexOf('\nnetworks:'));
  writeFileSync(join(cwd,'.ferrulatch/compose.yaml'),readFileSync('tests/outbox-cli.yaml','utf8')+suffix);
  docker(compose('up','-d','--wait','db'));
  sql(`create table public._sqlx_migrations(version bigint primary key,description text not null,
    installed_on timestamptz not null default now(),success boolean not null,checksum bytea not null,execution_time bigint not null)`);
  for(const [i,name] of ['auth','factor_keys','mail_outbox'].entries()) {
    const source=readFileSync('migrations/000'+(i+1)+'_'+name+'.sql','utf8');
    const checksum=createHash('sha384').update(source).digest('hex');
    sql(source+`\ninsert into public._sqlx_migrations(version,description,success,checksum,execution_time)
      values(${i+1},'${name}',true,decode('${checksum}','hex'),1);`);
  }
  const tokens=[randomBytes(32).toString('base64url'),randomBytes(32).toString('base64url')];
  for(const [i,purpose] of ['signup','reset'].entries()) {
    const digest=createHash('sha256').update(tokens[i]).digest('base64url');
    sql(`insert into auth.links(digest,email,purpose) values ('${digest}','old@example.test','${purpose}');
      insert into auth.mail_outbox(id,kind,link_digest,key_id,sealed,expires)
      values(gen_random_uuid(),'${purpose}','${digest}','test','synthetic',now()+interval '10 minutes');`);
  }
  await assert.rejects(cli('start'),/Legacy/);
  await assert.rejects(cli('migrate'),/Legacy/);
  failPage=true;
  await assert.rejects(cli('upgrade','--image',image,...pages),/HTML page/);
  assert.ok(env()===old);
  assert.equal(sql('select count(*) from auth.links'),'2');
  failPage=false;
  assert.match(await cli('preflight','--image',image,...pages),/Request fresh links/);
  assert.ok(env()===old);
  await cli('upgrade','--image',image,...pages);
  assert.equal(sql('select count(*) from auth.links'),'0');
  assert.equal(sql('select count(*) from auth.mail_outbox'),'0');
  assert.ok(read('.ferrulatch/compose.yaml').includes(subnet));
  for(const [i,route] of ['verify','reset-password'].entries()) {
    assert.equal((await api(route,{token:tokens[i],password:randomUUID()},400)).code,'invalid_link');
  }
  await assert.rejects(cli('rollback'),/Incompatible/);
  assert.equal((await api('me',undefined,401)).code,'sign_in_required');
  console.log('PASS PR 5 preflight, preserved state on failure, legacy proof and queue invalidation, blocked schema downgrade');
}

function cleanup() {
  if(!existsSync(join(cwd,directory,'.env'))) return;
  docker(compose('down','--remove-orphans','--volumes'));
  rmSync(join(cwd,directory),{recursive:true});
  directory='.ferrulatch';
}

try {
  execFileSync('tar',['-xzf',resolve('dist/ferrulatch-'+version+'.tgz'),'-C',cwd]);
  docker(['build','--network','none','-t',tag,'-'], 'FROM '+image+'\nLABEL io.ferrulatch.fixture="compatible"\n');
  await local();
  cleanup();
  if(!process.argv.includes('--local-only')) {
    await fresh();
    cleanup();
    await legacy();
    cleanup();
  }
} finally {
  server.close();
  cleanup();
  docker(['image','rm',tag]);
  rmSync(cwd,{recursive:true,force:true});
}
