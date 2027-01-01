import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config, validate } from '../packages/cli/project.js';
import { prepareUpgrade } from '../packages/cli/upgrade.js';
import { createClient, AuthError, takeEmailToken } from '@authrook/client';
import { createAuth, AuthUnavailable } from '@authrook/server';

test('CLI generates an isolated, pinned project without overwriting keys', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'authrook-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const cli = (...args) => spawnSync(process.execPath, [resolve('packages/cli/bin.js'), ...args], {cwd,encoding:'utf8'});
  assert.equal(cli('init', '--port', '8025').status, 1);
  assert.equal(cli('init', '--origin', 'https://external.test').status, 1);
  assert.equal(cli('init', '--port', '3456').status, 0);
  const config = () => readFileSync(join(cwd,'.authrook','.env'),'utf8');
  const initial = config();
  assert.ok(initial.includes('PUBLIC_ORIGIN=http://localhost:3456'));
  const key = initial.match(/^AUTHROOK_MAIL_KEY=([\w-]{43})$/m)?.[1];
  assert.ok(key && !initial.includes('AUTHROOK_KEY=' + key));
  assert.match(readFileSync(join(cwd,'.authrook','compose.yaml'),'utf8'), /command: \[worker\]/);
  assert.ok(initial.includes('ghcr.io/jerineacebes/authrook:' + cli('--version').stdout.trim()));
  assert.equal(cli('init').status,1);
  assert.ok(config() === initial);
  assert.equal(cli('delete').status,1);
});

test('browser routes, MFA and HTTP errors', async () => {
  assert.throws(() => createClient({baseURL:'//evil.example'}));
  const calls = [];
  const client = createClient({fetch: async (url,init) => {
    calls.push(url);
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'same-origin');
    if(url.endsWith('/me'))return Response.json({}, {status:401});
    if(url.endsWith('/login')){
      assert.equal(JSON.parse(init.body).code,'123456');
      return Response.json({data:{signedIn:true,codes:[],user}});
    }
    return Response.json({message:'slow down'}, {status:429});
  }});
  assert.equal(await client.getUser(),null);
  assert.ok((await client.signIn({email:'e',password:'p',code:'123456'})).signedIn);
  await assert.rejects(client.listSessions(),e=>e instanceof AuthError && e.status===429);
  assert.deepEqual(calls,['/api/auth/me','/api/auth/login','/api/auth/sessions']);
});

const token='a'.repeat(43);
const cookie='__Host-authrook='+token;
const user={id:randomUUID(),email:'demo@example.test',mfa:true};
const url='http://auth:8080';
test('server forwards only a single secure session and never follows redirects',async()=>{
  let calls=0;
  const auth=createAuth({url,fetch:async(target,init)=>{
    calls++;
    assert.equal(String(target),url+'/api/auth/me');
    assert.deepEqual(init.headers,{cookie});
    assert.equal(init.redirect,'error');
    return Response.json({data:user});
  }});
  for(const value of ['', 'authrook='+token,cookie+'; '+cookie,'other='+cookie])
    assert.equal(await auth.getUser({headers:{cookie:value}}),null);
  assert.deepEqual(await auth.getUser(new Request('https://app.test',{headers:{cookie:'other=secret; '+cookie}})),user);
  const req={headers:{cookie}};
  await auth.requireUser()(req,{},()=>assert.deepEqual(req.user,user));
  assert.equal(calls,2);
});
test('middleware fails closed on missing, invalid or unavailable identity',async()=>{
  for(const [send,status] of [
    [()=>Response.json({}, {status:401}),401],
    [()=>{throw Error('offline')},503],
    [()=>Response.json({data:{...user,mfa:null}}),503],
  ]){
    const auth=createAuth({url,fetch:send});
    const headers = {};
    const response = {
      setHeader(name, value) { headers[name] = value; },
      end(body) { this.body = JSON.parse(body); },
    };
    const req={headers:{cookie}};
    await auth.requireUser()(req,response,()=>assert.fail('unexpected authorization'));
    assert.equal(response.statusCode,status);
    assert.equal(headers['Cache-Control'], 'no-store');
    assert.equal(headers['Content-Type'], 'application/json');
    assert.equal(response.body.code, status === 401 ? 'sign_in_required' : 'unavailable');
    if(status===503)await assert.rejects(auth.getUser(req),AuthUnavailable);
  }
});

test('server rejects malformed and ambiguous session cookies before forwarding', async () => {
  let calls = 0;
  const auth = createAuth({url, fetch: async () => { calls++; return Response.json({data:user}); }});
  for (const raw of [
    cookie + '=', cookie.slice(0, -1), cookie.slice(0, -1) + '/',
    cookie + '; __Host-authrook=', '__Host-authrook =bad; ' + cookie,
    cookie + ', other=1', cookie + '\n', [cookie, cookie],
  ]) {
    assert.equal(await auth.getUser({headers: {cookie: raw}}), null);
  }
  assert.equal(calls, 0);
});

test('both SDKs distinguish missing sessions from malformed identity and transport failures', async () => {
  for (const send of [
    () => Response.json({data:{...user, id:'invalid'}}),
    () => Response.json({data:{...user, mfa:null}}),
    () => Response.json({data:{...user, email:' '}}),
    () => Response.json({data:user}, {status:202}),
    () => new Response('broken'),
    () => { throw Error('sensitive transport detail'); },
    () => { throw new DOMException('sensitive transport detail', 'TimeoutError'); },
  ]) {
    const client = createClient({fetch:send});
    const server = createAuth({url, fetch:send});
    for (const [promise, Type] of [
      [() => client.getUser(), AuthError],
      [() => server.getUser({headers:{cookie}}), AuthUnavailable],
    ]) {
      await assert.rejects(promise(), e => e instanceof Type && e.status === 503 &&
        e.code === 'unavailable' && !e.message.includes('sensitive'));
    }
  }
});

test('client preserves error codes and numeric retry guidance without replaying POSTs', async () => {
  for (const [status, code, retry, expected] of [
    [401, 'invalid_credentials', null, undefined],
    [403, 'invalid_origin', null, undefined],
    [429, 'rate_limited', '120', 120],
    [429, 'rate_limited', '-1', undefined],
    [503, 'unavailable', null, undefined],
  ]) {
    let calls = 0;
    const client = createClient({fetch: async (_, init) => {
      calls++;
      assert.ok(init.signal instanceof AbortSignal);
      const headers = retry ? {'retry-after': retry} : {};
      return Response.json({code, message:'safe error'}, {status, headers});
    }});
    await assert.rejects(client.signIn({email:'user@example.test', password:'test'}),
      e => e instanceof AuthError && e.status === status && e.code === code &&
        e.message === 'safe error' && e.retryAfterSeconds === expected);
    assert.equal(calls, 1);
  }
});

test('client rejects malformed success payloads across routes', async () => {
  const client = createClient({fetch: async () => Response.json({data:{signedIn:true}})});
  for (const call of [
    () => client.signIn({}), () => client.signUp({}), () => client.verifyEmail({token}),
    () => client.requestPasswordReset({}), () => client.resetPassword({token}),
    () => client.listSessions(), () => client.revokeSession(user.id),
    () => client.signOut(), () => client.signOutAll(),
  ]) {
    await assert.rejects(call(), e => e instanceof AuthError && e.status === 503);
  }
});

test('AuthRook upgrades preserve credentials and subnet and reject custom templates', () => {
  const template=readFileSync('packages/cli/compose.yaml','utf8');
  const settings='AUTHROOK_MAIL_KEY='+token+'\n';
  for(const suffix of ['','\nnetworks:\n  default:\n    ipam:\n      config:\n        - subnet: 10.32.4.0/24\n']) {
    const yaml=template+suffix;
    assert.deepEqual(prepareUpgrade(settings,yaml,template),{settings,yaml});
    assert.throws(()=>prepareUpgrade(settings,yaml+'\n# customization',template),/Custom Compose/);
    assert.throws(()=>prepareUpgrade('',yaml,template),/Missing mail key/);
  }
});

test('client rejects legacy seed disclosure and incomplete MFA responses', async () => {
  const codes = Array.from({length:8},(_,i)=>String(i).repeat(22));
  const enrollment = {grant:token,secret:'A'.repeat(32)};
  for (const [method,data] of [
    ['signIn',{mfa:true,secret:enrollment.secret}],
    ['signIn',{enrollmentRequired:true,signedIn:true}],
    ['verifyEmail',{updated:true}],
    ['resetPassword',{updated:true,enrollment:{secret:enrollment.secret}}],
    ['confirmEnrollment',{signedIn:true,codes:[]}],
    ['beginReplacement',{...enrollment,grant:'bad'}],
    ['confirmReplacement',{signedIn:true,codes}],
    ['regenerateRecoveryCodes',{codes:Array(8).fill(codes[0])}],
  ]) {
    const client=createClient({fetch:async()=>Response.json({data})});
    await assert.rejects(client[method]({token}),e=>method.startsWith('confirm')?e.code==='restart_required':e.status===503 && e.code==='unavailable');
  }
  const client=createClient({fetch:async()=>Response.json({data:{enrollmentRequired:true}})});
  assert.deepEqual(await client.signIn({}),{nextStep:'VERIFY_ENROLLMENT_EMAIL'});
});

test('email helper removes valid and malformed fragments and never submits a proof', t => {
  const location=new URL('https://app.example.test/account/activate?lang=en');
  const base=location.href;
  let changes=0;
  const history={state:{router:1},replaceState(state,unused,url){
    assert.equal(state,this.state);
    assert.ok(url===base);
    changes++;
    location.href=url;
  }};
  globalThis.location=location;
  globalThis.history=history;
  t.after(()=>{ delete globalThis.history; delete globalThis.location; });
  assert.equal(takeEmailToken(),null);
  assert.equal(changes,0);
  for (const hash of [token,token+'=',token.slice(1),'token='+token,'#'+token,'bad%20token']) {
    location.hash='#'+hash;
    assert.ok(takeEmailToken()===(hash===token ? token : null));
    assert.equal(location.hash,'');
    assert.equal(takeEmailToken(),null);
  }
  assert.equal(changes,6);
  history.replaceState=()=>{throw Error('History unavailable')};
  location.hash=token;
  assert.throws(takeEmailToken,/History unavailable/);
});

test('SDK sends only the email address when requesting a link',async()=>{
  const seen=[];
  const client=createClient({fetch:async(path,options)=>{
    seen.push([path,JSON.parse(options.body)]);
    assert.equal(options.redirect,'error');
    return Response.json({data:{accepted:true}});
  }});
  const email='example@example.test';
  await client.signUp({email,redirectTo:'https://other.test'});
  await client.requestPasswordReset({email,path:'//other.test'});
  assert.deepEqual(seen,[['/api/auth/signup',{email}],['/api/auth/forgot-password',{email}]]);
});

test('headless policy exposes only validated public form settings', async () => {
  const policy={registrationOpen:false,passwordMinChars:22,passwordMaxBytes:512};
  const read=data=>createClient({fetch:async (path,init)=>{
    assert.equal(path,'/api/auth/policy');
    assert.equal(init.method,'GET');
    return Response.json({data});
  }}).getPolicy();
  assert.deepEqual(await read(policy),policy);
  for(const invalid of [null,{...policy,registrationOpen:1},{...policy,passwordMinChars:14},
    {...policy,passwordMinChars:65},{...policy,passwordMaxBytes:513},{...policy,loginLimit:4}]) {
    await assert.rejects(read(invalid),e=>e instanceof AuthError && e.code==='unavailable');
  }
});

test('CLI refuses ambiguous page settings, credential loss and conflicting project operations', t=>{
  const cwd=mkdtempSync(join(tmpdir(),'authrook-'));
  t.after(()=>rmSync(cwd,{recursive:true}));
  const cli=(...args)=>spawnSync(process.execPath,[resolve('packages/cli/bin.js'),...args],{cwd,encoding:'utf8'});
  for(const args of [
    ['--verify-path','//other.test'],['--reset-path','/api/auth/password'],['--reset-path','/a/../b'],
    ['--verify-path','/same','--reset-path','/SAME'],['--verify-path','/a%2fb'],
    ['--verify-path','/a\nINJECT=value'],['--subnet','10.256.0.0/24'],['--image','example:latest'],
  ]) assert.equal(cli('init',...args).status,1);
  assert.equal(cli('init','--verify-path','/welcome','--reset-path','/recover').status,0);
  const path=name=>join(cwd,'.authrook',name);
  const original=readFileSync(path('.env'),'utf8');
  const initial=config(original);
  assert.equal(initial.AUTHROOK_VERIFY_PATH,'/welcome');
  assert.equal(initial.AUTHROOK_RESET_PATH,'/recover');
  assert.throws(()=>config(original+'PUBLIC_ORIGIN=http://localhost:3200\n'),/unique/);
  assert.throws(()=>validate({...initial,AUTHROOK_MAIL_KEY:initial.AUTHROOK_KEY}),/credentials/);
  assert.throws(()=>validate({...initial,STUDIO_PORT:initial.AUTH_PORT}),/distinct ports/);
  const ring=JSON.stringify([{id:1,key:initial.AUTHROOK_KEY}]);
  assert.ok(validate(config(original.replace(initial.AUTHROOK_KEY,"'"+ring+"'"))));
  const template=readFileSync('packages/cli/compose.yaml','utf8');
  const generated=readFileSync(path('compose.yaml'),'utf8');
  assert.throws(()=>prepareUpgrade(original.replace(/^AUTHROOK_MAIL_KEY=.*\n/m,''),
    generated,template),/Restore/);
  assert.throws(()=>prepareUpgrade(original,generated+'\n# customized',template),/Custom/);
  assert.match(cli('studio','bootstrap').stderr,/Enable Studio/);
  assert.match(cli('rollback').stderr,/No previous/);
  writeFileSync(path('operation.lock'),'test');
  assert.match(cli('start').stderr,/Another operation/);
  assert.ok(readFileSync(path('.env'),'utf8')===original);
});

test('Studio packaging keeps the listener private and admin grants aligned',()=>{
  const file=path=>readFileSync(path,'utf8').replaceAll('\r','');
  const overlay=file('packages/cli/studio.yaml');
  assert.match(overlay,/127\.0\.0\.1:\$\{STUDIO_PORT/);
  assert.match(overlay,/network_mode: service:admin-api/);
  assert.doesNotMatch(overlay,/8081:|AUTHROOK_MAIL_KEY|AUTHROOK_KEY:/);
  assert.doesNotMatch(file('packages/cli/compose.yaml'),/ADMIN_KEY|STUDIO_DB_PASSWORD|admin-serve/);
  assert.match(file('packages/cli/studio.conf'),/127\.0\.0\.1:8081/);
  const grants=path=>file(path).split('grant execute on function studio.email_settings()')[1];
  assert.ok(grants('packages/cli/studio.sql'));
  assert.equal(grants('packages/cli/studio.sql'),grants('deploy/production/grants.sql'));
  const routes=path=>file(path).split('\n').filter(l=>l.includes('location ~'));
  assert.deepEqual(routes('packages/cli/studio.conf'),routes('deploy/production/studio.conf'));
});

test('headless login owns the proof, retries codes and does not read identity after success',async()=>{
  const calls=[];
  const client=createClient({fetch:async(path,init)=>{
    const body=JSON.parse(init.body);
    calls.push(path);
    if(path.endsWith('/login')) return Response.json({data:{mfa:true,challenge:token}});
    assert.deepEqual(Object.keys(body).sort(),['code','token']);
    assert.ok(body.token===token);
    if(calls.length===2) return Response.json({code:'invalid_credentials'}, {status:401});
    return Response.json({data:{signedIn:true,codes:[],user}});
  }});
  const events=[];
  const stop=client.onAuthStateChange(event=>events.push(event));
  assert.equal(client.currentUser,undefined);
  assert.deepEqual(await client.signIn({}),{nextStep:'VERIFY_MFA'});
  await assert.rejects(client.confirmSignIn({code:'invalid'}),e=>e.status===401);
  assert.equal((await client.confirmSignIn({code:'retry'})).nextStep,'DONE');
  await assert.rejects(client.confirmSignIn({code:'again'}),e=>e.code==='restart_required');
  assert.equal((await client.ready()).id,user.id);
  assert.deepEqual(events,['SIGNED_IN']);
  assert.equal(calls.length,3);
  stop();
  client.dispose();
});

test('overlapping reads share work, logout supersedes a late read and outages stay distinct',async()=>{
  let release,reads=0;
  const client=createClient({fetch:async path=>{
    if(path.endsWith('/logout'))return Response.json({data:true});
    if(++reads===1)await new Promise(resolve=>{release=resolve;});
    if(reads===2)throw Error('offline');
    return Response.json({data:user});
  }});
  const events=[];
  client.onAuthStateChange(event=>events.push(event));
  const first=client.ready();
  assert.equal(first,client.getUser());
  assert.equal(reads,1);
  await client.signOut();
  release();
  await assert.rejects(first,e=>e.code==='superseded');
  assert.equal(client.currentUser,null);
  await assert.rejects(client.getUser(),e=>e.status===503);
  assert.equal(client.currentUser,undefined);
  assert.deepEqual(events,['SIGNED_OUT','UNAVAILABLE']);
  assert.ok(await client.ready());
});

test('tabs share signals only and revalidate identity before displaying a user',async t=>{
  const prior=globalThis.BroadcastChannel;
  const channels=new Set(),events=[];
  globalThis.window={};
  globalThis.BroadcastChannel=class {
    constructor(){ channels.add(this); }
    postMessage(data){
      events.push(data);
      for(const peer of channels)if(peer!==this)peer.onmessage({data});
    }
    close(){channels.delete(this);}
  };
  t.after(()=>{delete globalThis.window;globalThis.BroadcastChannel=prior;});
  const weak={...user,mfa:false};
  const a=createClient({fetch:async path=>Response.json({data:path.endsWith('logout')?true:{signedIn:true,user:weak,codes:[]}})});
  let reads=0;
  const b=createClient({fetch:async()=>{reads++;return Response.json({data:weak});}});
  await a.signIn({});
  assert.equal((await b.ready()).mfa,false);
  assert.equal(reads,1);
  await a.signOut();
  assert.equal(b.currentUser,null);
  assert.deepEqual(events,['SIGNED_IN','SIGNED_OUT']);
  a.dispose(); b.dispose();
  assert.equal(channels.size,0);
  const server=createAuth({url,fetch:async()=>Response.json({data:weak})});
  assert.equal((await server.getUser({headers:{cookie}})).mfa,false);
});

test('SDK captures enrollment email once and hides grant across retries',async t=>{
  const location=new URL('https://app.example.test/activate#enroll.'+token);
  globalThis.location=location;
  globalThis.history={replaceState:(_,__,href)=>{location.href=href;}};
  t.after(()=>{delete globalThis.location;delete globalThis.history;});
  const client=createClient({fetch:async(path,init)=>{
    assert.equal(location.hash,'');
    assert.equal(path,'/api/auth/mfa/verify');
    assert.ok(JSON.parse(init.body).token===token);
    return Response.json({data:{updated:true,enrollment:{grant:token,secret:'A'.repeat(32)}}});
  }});
  assert.equal(client.captureEmailLink(),'enroll');
  const result=await client.verifyEmail({});
  assert.equal(result.nextStep,'ENROLL_MFA');
  assert.deepEqual(Object.keys(result.enrollment),['secret']);
  client.dispose();
  await assert.rejects(client.confirmEnrollment({}),e=>e.code==='restart_required');
});

test('headless contracts type-check and the browser SDK stays within its size budget', async()=>{
  const {gzipSync}=await import('node:zlib');
  assert.ok(gzipSync(readFileSync('packages/client/index.js')).length<=5*1024);
  const result=spawnSync(process.execPath,[
    'node_modules/typescript/bin/tsc','--noEmit','--strict','--target','es2022',
    '--module','esnext','--moduleResolution','bundler','tests/sdk-contract.ts'
  ],{encoding:'utf8'});
  assert.equal(result.status,0,result.stdout);
});

test('failed logout retains the verified user and never retries the write',async t=>{
  const original=globalThis.BroadcastChannel;
  globalThis.window={};
  globalThis.BroadcastChannel=class { constructor(){throw Error('blocked');} };
  t.after(()=>{delete globalThis.window;globalThis.BroadcastChannel=original;});
  let calls=0;
  const client=createClient({fetch:async path=>{
    calls++;
    if(path.endsWith('logout')) throw Error('offline');
    return Response.json({data:user});
  }});
  const events=[];
  const stop=client.onAuthStateChange(event=>events.push(event));
  await client.ready();
  stop();
  await assert.rejects(client.signOut(),e=>e.status===503);
  assert.equal(client.currentUser.id,user.id);
  assert.equal(calls,2);
  assert.deepEqual(events,['INITIAL_SESSION']);
  client.dispose();
});

test('replacement only exposes the setup key and forgets the grant after confirmation',async()=>{
  const client=createClient({fetch:async(path,init)=>{
    if(path.endsWith('/replace'))return Response.json({data:{grant:token,secret:'A'.repeat(32)}});
    assert.ok(JSON.parse(init.body).grant===token);
    return Response.json({data:{replaced:true,codes:Array.from({length:8},(_,i)=>String(i).repeat(22))}});
  }});
  assert.deepEqual(Object.keys(await client.beginReplacement({})),['secret']);
  assert.equal((await client.confirmReplacement({code:'synthetic'})).codes.length,8);
  assert.equal(client.currentUser,null);
  await assert.rejects(client.confirmReplacement({}),e=>e.code==='restart_required');
});
