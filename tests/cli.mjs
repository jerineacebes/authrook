// Exercise the actual npm archive with isolated, synthetic projects and no external relay.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkpoint } from './installation.mjs';
import { totp } from './totp.mjs';

const image=process.env.TEST_IMAGE||'authrook:local';
const tag='authrook-cli-test:'+randomBytes(8).toString('hex');
const version=JSON.parse(readFileSync('packages/cli/package.json')).version;
const cwd=mkdtempSync(join(tmpdir(),'ar-cli-'));
const read=name=>readFileSync(join(cwd,name),'utf8');
const env=()=>read('.authrook/.env');
const settings=()=>Object.fromEntries(env().trim().split(/\r?\n/).filter(Boolean).map(s=>s.split('=')));
const docker=(args,input)=>execFileSync('docker',args,{cwd,input,encoding:'utf8',stdio:'pipe',timeout:120000}).trim();
const compose=(...args)=>['compose','-p',settings().COMPOSE_PROJECT_NAME,'--env-file','.authrook/.env','-f','.authrook/compose.yaml',...args];
const sql=input=>docker(compose('exec','-T','db','psql','-XqAt','-U','authrook','-d','authrook','-v','ON_ERROR_STOP=1'),input);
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
  return new Promise((resolve,reject)=>execFile(process.execPath,['package/bin.js',...args],{
    cwd,timeout:150000,env:{...process.env,CAROOT:join(cwd,'unused-ca'),AUTH_PORT:'1',STUDIO_PORT:'1',AUTHROOK_IMAGE:'untrusted:wrong'},
  },(err,out,stderr)=>err?reject(Error('CLI '+args[0]+' failed. '+stderr)):resolve(out.trim())));
}
async function api(name,body,status=200,cookie='') {
  const res=await fetch(endpoint+'/api/auth/'+name,{method:body?'POST':'GET',
    headers:{'content-type':'application/json',origin,cookie},body:JSON.stringify(body)});
  assert.equal(res.status,status,name+' got HTTP '+res.status);
  return {...await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};
}
async function link(email,page,base=origin,expectedText='',enrollment=false) {
  const mail='http://127.0.0.1:'+mailPort+'/api/v1/';
  for(let i=0;i<60;i++) {
    const {messages}=await (await fetch(mail+'messages')).json();
    for(const m of messages.filter(m=>m.To[0].Address===email)) {
      const {Text}=await (await fetch(mail+'message/'+m.ID)).json();
      const token=Text.split(base+page+'#')[1]?.split(/\s/)[0];
      if(enrollment!==Boolean(token?.startsWith('enroll.'))) continue;
      if(token && /^(?:enroll\.)?[\w-]{43}$/.test(token)) {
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
  const {enrollment}=await client.verifyEmail({token:await link(email,'/verify-email',demo),password:randomUUID()});
  const {codes}=await client.confirmEnrollment({code:totp(enrollment.secret)});
  assert.equal((await client.getUser()).email,email);
  await client.requestPasswordReset({email});
  const password=randomUUID();
  const result=await client.resetPassword({token:await link(email,'/reset-password',demo),password});
  assert.equal(result.enrollment,null);
  assert.equal(await client.getUser(),null);
  assert.equal((await client.signIn({email,password})).nextStep,'VERIFY_MFA');
  assert.ok((await client.confirmSignIn({code:codes[0]})).signedIn);
  await client.signOut();
  assert.equal(await client.getUser(),null);
  console.log('PASS packaged demo SDK signup, Mailpit, verification, enrollment, reset, revocation and logout');
}
async function policyFlow(demo,owner) {
  const {createClient}=await import(pathToFileURL(join(cwd,'package/local/sdk.mjs')));
  let cookie='';
  const client=createClient({fetch:async(path,init)=>{
    const res=await fetch(demo+path,{...init,headers:{...init.headers,origin:demo,cookie}});
    cookie=res.headers.get('set-cookie')?.split(';')[0]??cookie;
    return res;
  }});
  const set=async mfa_mode=>{
    const {revision}=(await admin('policy',undefined,owner)).data;
    await admin('policy',{revision,mfa_mode},owner);
  };
  const email=randomUUID()+'@example.test',password=randomUUID();
  await set('disabled');
  await client.signUp({email});
  const verified=await client.verifyEmail({password,token:await link(email,'/verify-email',demo)});
  assert.equal(verified.nextStep,'SIGN_IN');
  assert.equal((await client.signIn({email,password})).user.mfa,false);
  const weak=cookie;
  await set('optional');
  assert.equal((await client.getUser()).mfa,false);
  await set('required');
  assert.equal(await client.getUser(),null);
  assert.equal((await client.signIn({email,password})).nextStep,'VERIFY_ENROLLMENT_EMAIL');
  await client.requestEnrollment({email});
  const token=await link(email,'/verify-email',demo,'existing password',true);
  const {enrollment}=await client.verifyEmail({password,token});
  const {codes}=await client.confirmEnrollment({code:totp(enrollment.secret)});
  const strong=cookie;
  await assert.rejects(client.verifyEmail({password,token}),e=>e.status===400);
  await set('disabled');
  cookie=weak;
  assert.equal(await client.getUser(),null);
  assert.equal((await client.signIn({email,password})).user.mfa,false);
  await set('optional');
  assert.equal(await client.getUser(),null);
  assert.equal((await client.signIn({email,password})).nextStep,'VERIFY_MFA');
  await assert.rejects(client.confirmSignIn({code:'invalid'}),e=>e.status===401);
  assert.ok((await client.confirmSignIn({code:codes[0]})).user.mfa);
  await set('required');
  cookie=strong;
  assert.ok((await client.getUser()).mfa);
  console.log('PASS Studio MFA transitions, dedicated enrollment, code retry and permanent revocation');
}
async function local() {
  const demoPort=port+3;
  const demo='http://localhost:'+demoPort;
  const args=['start','--studio','--demo','--samples','--subnet',subnet,'--image',image,
    '--port',String(port),'--mail-port',String(mailPort),'--studio-port',String(studioPort),'--demo-port',String(demoPort)];
  const logs=await cli(...args);
  assert.doesNotMatch(logs,/[\w-]{43}/);
  assert.equal(settings().STUDIO_TLS,'self-signed');
  assert.equal(settings().PUBLIC_ORIGIN,demo);
  assert.match(settings().COMPOSE_PROJECT_NAME,/^authrook-[a-f0-9]{16}$/);
  const cert=read('.authrook/tls/cert.pem');
  writeFileSync(join(cwd,'cert.pem'),cert);
  const state=read('.authrook/samples.json');
  const users=Object.entries(JSON.parse(state).users);
  assert.equal(users.length,2);
  assert.equal(sql('select count(*) from auth.factors where confirmed'),'2');
  const [email,user]=users[0];
  assert.ok(user.done && user.secret && user.password);
  for(const path of ['/','/verify-email','/reset-password','/sdk.mjs','/app.mjs','/style.css','/authrook-black.svg','/favicon.svg']) {
    const response=await fetch(demo+path);
    assert.equal(response.status,200,path);
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    const body=await response.text();
    assert.ok(!body.includes(user.password) && !body.includes(user.secret));
    if(path.endsWith('.svg')) {
      assert.equal(body,readFileSync('brand'+path,'utf8'));
      assert.equal(response.headers.get('content-type'),'image/svg+xml');
    }
    if(path==='/sdk.mjs') assert.equal(body,readFileSync('packages/client/index.js','utf8'));
    if(path==='/') assert.ok(body.includes('studio.localhost:'+studioPort));
    if(path==='/verify-email') assert.match(response.headers.get('content-type'),/text\/html/);
  }
  for(const path of ['/setup','/api/admin/me','/samples.json','/.env','/tls/key.pem'])
    assert.equal((await fetch(demo+path)).status,404);
  assert.equal((await fetch('http://127.0.0.1:'+demoPort)).status,421);
  for(const path of ['/setup','/setup.js','/style.css','/authrook-black.svg','/favicon.svg']) {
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
  await admin('me',undefined,session.cookie+'; '+session.cookie,401);
  const samples=await cli('samples');
  const code=samples.split('\n').find(line=>line.startsWith(email+' ')).trim().split(/\s+/).at(-1);
  const login=await fetch(demo+'/api/auth/login',{method:'POST',headers:{origin:demo,'content-type':'application/json'},
    body:JSON.stringify({email,password:user.password,code})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  assert.ok(cookie.startsWith('authrook='));
  assert.equal((await fetch(demo+'/api/auth/me',{headers:{cookie:cookie+'; '+cookie}})).status,401);
  assert.equal((await (await fetch(demo+'/api/auth/me',{headers:{cookie}})).json()).data.email,email);
  await cli('stop');
  await cli(...args);
  assert.equal(read('.authrook/tls/cert.pem'),cert);
  assert.equal(read('.authrook/samples.json'),state);
  assert.equal(sql('select count(*) from auth.users'),'2');
  assert.equal((await admin('me',undefined,session.cookie)).data.role,'owner');
  await assert.rejects(cli('studio','bootstrap'));
  await policyFlow(demo,session.cookie);
  await cli('studio','disable');
  assert.ok(!(await (await fetch(demo)).text()).includes('studio.localhost:'));
  assert.equal((await fetch(demo+'/api/auth/policy')).status,200);
  await demoFlow(demo);
  console.log('PASS one-command demo, fallback certificate, private onboarding, sample MFA, isolation, restart and disable');
}

async function fresh() {
  await cli('init','--subnet',subnet,'--port',String(port),'--mail-port',String(mailPort),'--image',image,...pages);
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
  const adminKey=settings().AUTHROOK_ADMIN_KEY;
  assert.ok(adminKey && adminKey!==original.AUTHROOK_KEY);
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
  assert.equal(settings().AUTHROOK_ADMIN_KEY,adminKey);
  await admin('me',undefined,adminSession.cookie,401);
  await assert.rejects(cli('studio','bootstrap'));
  console.log('PASS private HTTPS Studio, MFA, disablement, revoked sessions and re-enablement');

  const ownerSession=await admin('login',{password:ownerPassword,code:totp(setup.secret,1)});
  const before=['.env','compose.yaml','studio.yaml','studio.conf','tls/cert.pem','tls/key.pem']
    .map(f=>[f,read('.authrook/'+f)]);
  await assert.rejects(cli('upgrade','--image','postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'),/Image incompatible/);
  failPage=true;
  await assert.rejects(cli('upgrade','--image',tag),/HTML page/);
  assert.equal(settings().AUTHROOK_IMAGE,image);
  await api('me',undefined,200,session.cookie);
  failPage=false;
  const installation=await checkpoint({docker,compose,sql,api,link,verify,settings,revoked,
    spent:{email,password,code:session.data.codes[0]}});
  await cli('upgrade','--image',tag);
  await installation.check();
  await admin('me',undefined,ownerSession.cookie);
  const newFactor=await installation.redeem();
  assert.deepEqual(hits.slice(-2),[verify,reset]);
  assert.equal(settings().AUTHROOK_IMAGE,tag);
  await cli('upgrade','--image',tag);
  await installation.check();
  const runningImage=()=>docker(['inspect','--format','{{.Image}}',docker(compose('ps','-q','auth'))]);
  assert.equal(runningImage(),docker(['image','inspect','--format','{{.Id}}',tag]));
  await api('logout-all',{},200,session.cookie);
  sql("insert into public._sqlx_migrations(version,description,success,checksum,execution_time) values(9999,'fixture',true,'fixture',0)");
  await assert.rejects(cli('rollback'),/Database migrations changed/);
  sql('delete from public._sqlx_migrations where version=9999');
  await cli('rollback');
  assert.equal(settings().AUTHROOK_IMAGE,image);
  assert.equal(runningImage(),docker(['image','inspect','--format','{{.Id}}',image]));
  for(const [file,contents] of before) assert.ok(contents===read('.authrook/'+file),file+' changed on rollback');
  await admin('me',undefined,ownerSession.cookie);
  await api('me',undefined,200,newFactor.cookie);
  await api('login',{email:newFactor.email,password:newFactor.password,code:totp(newFactor.secret,1)});
  await api('me',undefined,401,session.cookie);
  await admin('me',undefined,adminSession.cookie,401);
  await installation.check();
  console.log('PASS schema 14 identity, spent recovery, revocation, pending MFA, custom mail and encrypted retry across upgrade');
  await api('reset-password',{token:freshReset,password:randomUUID()});
  await assert.rejects(cli('rollback'),/No previous/);
  console.log('PASS blocked redirect, compatible upgrade, repeat deployment, retained reset link and rollback without session revival');
}

function cleanup() {
  if(!existsSync(join(cwd,'.authrook','.env'))) return;
  docker(compose('down','--remove-orphans','--volumes'));
  rmSync(join(cwd,'.authrook'),{recursive:true});
}

try {
  execFileSync('tar',['-xzf',resolve('dist/authrook-'+version+'.tgz'),'-C',cwd]);
  docker(['build','--network','none','-t',tag,'-'], 'FROM '+image+'\nLABEL io.authrook.fixture="compatible"\n');
  await local();
  cleanup();
  if(!process.argv.includes('--local-only')) {
    await fresh();
    cleanup();
  }
} finally {
  server.close();
  cleanup();
  docker(['image','rm',tag]);
  rmSync(cwd,{recursive:true,force:true});
}
