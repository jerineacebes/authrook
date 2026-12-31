import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient, AuthError } from '@ferrulatch/client';
import { createAuth, AuthUnavailable } from '@ferrulatch/server';

test('CLI generates an isolated, pinned project without overwriting keys', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ferrulatch-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const cli = (...args) => spawnSync(process.execPath, [resolve('packages/cli/bin.js'), ...args], {cwd,encoding:'utf8'});
  assert.equal(cli('init', '--port', '8025').status, 1);
  assert.equal(cli('init', '--origin', 'https://external.test').status, 1);
  assert.equal(cli('init', '--port', '3456').status, 0);
  const config = () => readFileSync(join(cwd,'.ferrulatch','.env'),'utf8');
  const initial = config();
  assert.ok(initial.includes('PUBLIC_ORIGIN=http://localhost:3456'));
  assert.ok(initial.includes('ghcr.io/jerineacebes/ferrulatch:' + cli('--version').stdout.trim()));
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
      return Response.json({data:{signedIn:true,codes:[]}});
    }
    return Response.json({message:'slow down'}, {status:429});
  }});
  assert.equal(await client.getUser(),null);
  assert.ok((await client.signIn({email:'e',password:'p',code:'123456'})).signedIn);
  await assert.rejects(client.listSessions(),e=>e instanceof AuthError && e.status===429);
  assert.deepEqual(calls,['/api/auth/me','/api/auth/login','/api/auth/sessions']);
});

const token='a'.repeat(43);
const cookie='__Host-ferrulatch='+token;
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
  for(const value of ['', 'ferrulatch='+token,cookie+'; '+cookie,'other='+cookie])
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
    [()=>Response.json({data:{...user,mfa:false}}),503],
  ]){
    const auth=createAuth({url,fetch:send});
    const response={end(){}};
    const req={headers:{cookie}};
    await auth.requireUser()(req,response,()=>assert.fail('unexpected authorization'));
    assert.equal(response.statusCode,status);
    if(status===503)await assert.rejects(auth.getUser(req),AuthUnavailable);
  }
});
