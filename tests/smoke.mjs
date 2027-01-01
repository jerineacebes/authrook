// Run only against a disposable local Compose project. No external mail.
import assert from 'node:assert/strict';
import { totp } from './totp.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

function port(name, fallback) {
  const number = Number(process.env[name] ?? fallback);
  assert.ok(Number.isInteger(number) && number > 0 && number <= 65535);
  return number;
}
const origin = process.env.PUBLIC_ORIGIN ?? 'http://localhost:' + port('AUTH_PORT', 8080);
const pages = {verify:process.env.AUTHROOK_VERIFY_PATH ?? '/verify-email',
  'reset-password':process.env.AUTHROOK_RESET_PATH ?? '/reset-password'};
const endpoint = 'http://127.0.0.1:' + port('AUTH_PORT', 8080);
const mail = 'http://127.0.0.1:' + port('MAIL_PORT', 8025) + '/api/v1/';
const email = randomUUID() + '@example.test';
const password = randomUUID();

async function api(route, body, cookie = '', expected = 200, source = origin) {
  const response = await fetch(endpoint + '/api/auth/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { origin: source, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
  });
  assert.equal(response.status, expected, route + ' got HTTP ' + response.status);
  const set = response.headers.get('set-cookie');
  if (set) assert.ok(set.includes('HttpOnly; SameSite=Lax'));
  const result = await checkResponse(response);
  return { cookie: set?.split(';')[0], data: result.data, code: result.code };
}

async function checkResponse(response) {
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  const result = await response.json();
  if (!response.ok) {
    assert.deepEqual(Object.keys(result).sort(), ['code', 'message']);
    assert.match(result.code, /^[a-z_]+$/);
    assert.equal(typeof result.message, 'string');
    assert.ok(!result.message.includes('private_marker'));
    assert.equal(response.headers.get('set-cookie'), null);
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 600);
    } else assert.equal(response.headers.get('retry-after'), null);
  }
  return result;
}

async function link(path, recipient=email) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const { messages } = await (await fetch(mail + 'messages')).json();
    for (const msg of messages.filter(m => m.To[0].Address === recipient)) {
      const { Text } = await (await fetch(mail + 'message/' + msg.ID)).json();
      const value = Text.split(origin + pages[path] + '#')[1]?.trim();
      if (value && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
    }
    await sleep(200);
  }
  throw Error('Expected email missing');
}

// Independent test authenticator. Never print the enrollment key or codes.
for (let n = 0; n < 60; n++) {
  const ready = await fetch(endpoint + '/health/ready').catch(() => null);
  if (ready?.ok) break;
  if (n === 59) throw Error('Service unavailable');
  await sleep(500);
}
assert.equal((await api('me', undefined, '', 401)).code, 'sign_in_required');
assert.equal((await api('signup', { email }, '', 403, 'https://other.example')).code, 'invalid_origin');
assert.equal((await api('login', undefined, '', 405)).code, 'method_not_allowed');
assert.equal((await api('unknown', undefined, '', 404)).code, 'not_found');
for (const [body, type, status, code] of [
  ['{', 'application/json', 400, 'invalid_request'],
  ['{"email":{"private_marker":true}}', 'application/json', 400, 'invalid_request'],
  ['{}', 'text/plain', 415, 'unsupported_media_type'],
  [' '.repeat(4097), 'application/json', 413, 'payload_too_large'],
]) {
  const response = await fetch(endpoint + '/api/auth/login', {
    method: 'POST', headers: {origin, 'content-type': type}, body,
  });
  assert.equal(response.status, status);
  assert.equal((await checkResponse(response)).code, code);
}
assert.equal((await api('signup', { email: 'bad' }, '', 400)).code, 'invalid_email');
for(const path of ['verify','reset-password']) {
  assert.equal((await api(path, undefined, '', 405)).code,'method_not_allowed');
}
assert.equal((await api('form.js', undefined, '', 404)).code,'not_found');
// Caller-provided destinations must never affect an email.
await api('signup', { email, redirectTo:'https://other.example/', path:'//other.example' });
const token = await link('verify');
assert.equal((await api('reset-password', { token, password }, '', 400)).code, 'invalid_link');
assert.equal((await api('verify', { token, password: 'short' }, '', 400)).code, 'invalid_password');
const race = await Promise.all([1,2].map(()=>fetch(endpoint+'/api/auth/verify',{
  method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({token,password}),
})));
assert.deepEqual(race.map(r=>r.status).sort(), [200,400]);
for (const r of race) assert.equal(r.headers.has('set-cookie'),false);
const verified = await checkResponse(race.find(r=>r.ok));
assert.equal((await checkResponse(race.find(r=>!r.ok))).code,'invalid_link');
const setup=verified.data.enrollment;
assert.ok(setup.grant && setup.secret);
await api('me',undefined,'authrook='+setup.grant,401);
await api('verify', { token, password }, '', 400);
assert.equal((await api('login', { email, password: randomUUID() }, '', 401)).code, 'invalid_credentials');
const challenge = await api('login', { email, password });
assert.deepEqual(challenge.data,{enrollmentRequired:true});
assert.equal(challenge.cookie,undefined);
const code = totp(setup.secret);
const pending = await api('login',{email,password,code});
assert.deepEqual(pending.data,{enrollmentRequired:true});
assert.equal(pending.cookie,undefined);
await api('mfa/confirm',{grant:setup.grant,code:'invalid'},'',401);
const first = await api('mfa/confirm',{grant:setup.grant,code});
await api('mfa/confirm',{grant:setup.grant,code},'',401);
for (const ambiguous of [first.cookie + '; ' + first.cookie, 'authrook=bad; ' + first.cookie]) {
  assert.equal((await api('me', undefined, ambiguous, 401)).code, 'sign_in_required');
  await api('logout', {}, ambiguous, 401);
}
await api('me', undefined, 'other=1; ' + first.cookie);
assert.equal((await api('revoke', {id: 'bad'}, first.cookie, 400)).code, 'invalid_request');
assert.equal(first.data.codes.length, 8);
const [one, two, three] = first.data.codes;
await api('login', { email, password, code }, '', 401);
const second = await api('login', { email, password, code: one });
await api('login', { email, password, code: one }, '', 401);
const me = (await api('me', undefined, first.cookie)).data;
assert.ok(me.id && me.email === email && me.mfa);
if (process.env.TEST_SDK === '1') {
  const { createClient, AuthError } = await import('@authrook/client');
  const { createAuth } = await import('@authrook/server');
  const server = createAuth({url:endpoint, secure:false});
  const req = {headers:{cookie:first.cookie}};
  const client = createClient({fetch:(path,init)=>fetch(endpoint+path,{
    ...init, headers:{...init.headers,origin,cookie:first.cookie},
  })});
  assert.deepEqual(await server.getUser(req),me);
  assert.deepEqual(await client.getUser(),me);
  assert.deepEqual(await client.getPolicy(),{registrationOpen:true,passwordMinChars:15,passwordMaxBytes:512});
  assert.equal((await client.listSessions()).length,2);
  await assert.rejects(client.revokeSession('bad'), e =>
    e instanceof AuthError && e.status === 400 && e.code === 'invalid_request');
  const stale = 'authrook=' + 'x'.repeat(43);
  assert.equal(await server.getUser({headers:{cookie:stale}}), null);
  const anonymous = createClient({fetch:(path,init)=>fetch(endpoint+path, {
    ...init, headers:{cookie:stale},
  })});
  assert.equal(await anonymous.getUser(), null);
}
const sessions = (await api('sessions', undefined, first.cookie)).data;
assert.equal(sessions.length, 2);
await api('revoke', { id: sessions.find(s => !s.current).id }, first.cookie);
await api('me', undefined, second.cookie, 401);
await api('forgot-password', { email });
const reset = await link('reset-password');
const next = randomUUID();
await api('verify',{token:reset,password:next},'',400);
assert.equal((await api('reset-password', { token: reset, password: next })).data.enrollment,null);
await api('reset-password',{token:reset,password:next},'',400);
await api('me', undefined, first.cookie, 401);
await api('login', { email, password }, '', 401);
const again = await api('login', { email, password: next });
assert.ok(again.data.mfa && !again.data.secret && !again.cookie);
const last = await api('login', { email, password: next, code: two });
assert.equal((await api('me', undefined, last.cookie)).data.id, me.id);
await api('logout', {}, last.cookie);
await api('me', undefined, last.cookie, 401);
const final = await api('login', { email, password: next, code: three });
await api('logout-all', {}, final.cookie);
await api('me', undefined, final.cookie, 401);
for (let n = 0; n < 3; n++) await api('signup', { email });
assert.equal((await api('signup', { email }, '', 429)).code, 'rate_limited');
if (process.env.TEST_SDK === '1') {
  const { createClient, AuthError } = await import('@authrook/client');
  const client = createClient({fetch:(path,init)=>fetch(endpoint+path, {
    ...init, headers:{...init.headers, origin},
  })});
  await assert.rejects(client.signUp({email}), e =>
    e instanceof AuthError && e.status === 429 && e.code === 'rate_limited' &&
    e.retryAfterSeconds >= 1 && e.retryAfterSeconds <= 600);
}
console.log('PASS registration, MFA, session revocation, recovery, logout and limits');

// Interrupted enrollment, account-bound replacement and recovery codes.
if (process.env.TEST_SDK === '1') {
  const { createClient } = await import('@authrook/client');
  const email = randomUUID()+'@example.test';
  const password = randomUUID();
  let cookie='';
  const client = createClient({fetch:async(path,init)=>{
    const response = await fetch(endpoint+path,{...init,headers:{...init.headers,origin,cookie}});
    const set=response.headers.get('set-cookie');
    if(set) cookie=set.split(';')[0];
    return response;
  }});
  await client.signUp({email});
  const interrupted = (await api('verify',{token:await link('verify',email),password})).data.enrollment;
  await client.requestPasswordReset({email});
  const reset = await client.resetPassword({token:await link('reset-password',email),password});
  const {secret}=reset.enrollment;
  assert.ok(secret!==interrupted.secret);
  const rejected = e=>e.status===401;
  await api('mfa/confirm',{grant:interrupted.grant,code:totp(interrupted.secret)},'',401);
  for(let i=0;i<7;i++) await api('mfa/confirm',{grant:interrupted.grant,code:'invalid'},'',401);
  await api('mfa/confirm',{grant:interrupted.grant,code:'invalid'},'',429);
  const results=await Promise.allSettled([1,2].map(()=>client.confirmEnrollment({code:totp(secret)})));
  const success=results.filter(r=>r.status==='fulfilled');
  assert.equal(success.length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,401);
  const {codes}=success[0].value;
  assert.equal((await client.listSessions()).length,1);
  const initialSession=cookie;
  await assert.rejects(client.beginReplacement({password:'wrong',code:codes[0]}),rejected);
  await assert.rejects(client.regenerateRecoveryCodes({password,code:codes[0]}),rejected);
  // The rejected regeneration must not spend the recovery code.
  const lost=(await api('mfa/replace',{password,code:codes[0]},cookie)).data;
  await client.signOut();
  await client.signIn({email,password,code:codes[1]});
  await api('mfa/replace/confirm',{grant:lost.grant,code:totp(lost.secret)},cookie,401);
  const initiator=cookie;
  const change=(await api('mfa/replace',{password,code:codes[2]},cookie)).data;
  const confirm={grant:change.grant,code:totp(change.secret)};
  await api('mfa/confirm',confirm,cookie,401);
  await api('mfa/replace/confirm',{...confirm,code:'invalid'},cookie,401);
  const other=await api('login',{email,password,code:totp(secret,1)});
  await api('mfa/replace/confirm',confirm,other.cookie,401);
  const attempts=await Promise.allSettled([1,2].map(async()=>{
    const response=await fetch(endpoint+'/api/auth/mfa/replace/confirm',{
      method:'POST',headers:{origin,cookie:initiator,'content-type':'application/json'},
      body:JSON.stringify(confirm),redirect:'error'
    });
    const result=await checkResponse(response);
    if(!response.ok) throw Object.assign(Error('Replacement rejected'),{status:response.status});
    return result.data;
  }));
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(attempts.find(r=>r.status==='rejected').reason.status,401);
  const replaced=attempts.find(r=>r.status==='fulfilled').value;
  assert.ok(replaced.replaced && !replaced.codes.some(c=>codes.includes(c)));
  for(const old of [initialSession,initiator,other.cookie]) await api('me',undefined,old,401);
  await api('mfa/replace/confirm',confirm,initiator,401);
  await assert.rejects(client.signIn({email,password,code:codes[3]}),rejected);
  await client.signIn({email,password,code:replaced.codes[0]});
  const fresh=totp(change.secret,1);
  const regenerated=await client.regenerateRecoveryCodes({password,code:fresh});
  await assert.rejects(client.regenerateRecoveryCodes({password,code:fresh}),rejected);
  await assert.rejects(client.signIn({email,password,code:replaced.codes[1]}),rejected);
  await client.signIn({email,password,code:regenerated.codes[0]});
  await assert.rejects(client.signIn({email,password,code:regenerated.codes[0]}),rejected);
  const expected=new Set(['password was reset','authenticator was added','recovery code was used',
    'authenticator was replaced','recovery codes were replaced']);
  const sensitive=[secret,interrupted.grant,change.secret,change.grant,password,...codes,...replaced.codes,...regenerated.codes];
  for(let i=0;i<50 && expected.size;i++) {
    const {messages}=await (await fetch(mail+'messages')).json();
    for (const msg of messages.filter(m=>m.To[0].Address===email && m.Subject==='Account security notice')) {
      const {Text}=await (await fetch(mail+'message/'+msg.ID)).json();
      assert.ok(!sensitive.some(value=>Text.includes(value)) && !Text.includes('#'));
      for (const snippet of expected) if(Text.includes(snippet)) expected.delete(snippet);
    }
    if(expected.size) await sleep(200);
  }
  assert.deepEqual([...expected],[]);
  console.log('PASS MFA restart, concurrent confirmation, session-bound replacement, code regeneration and safe security notifications');
}
