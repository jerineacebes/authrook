import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { totp } from './totp.mjs';

const ca = readFileSync('/ca.crt');
const origin = 'https://proxy:8443';
function call(path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(origin + path, {
      ca, method: body === undefined ? 'GET' : 'POST',
      headers: { origin, 'content-type':'application/json', ...headers },
    }, res => {
      let text = '';
      res.on('data', chunk => text += chunk);
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, text}));
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(Error('timeout')));
    req.end(JSON.stringify(body));
  });
}
async function api(path, body, headers, expected = 200) {
  const res = await call('/api/auth/' + path, body, headers);
  assert.equal(res.status, expected, path + ' returned ' + res.status);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.headers['strict-transport-security']);
  return { ...JSON.parse(res.text), cookie:res.headers['set-cookie']?.[0] };
}

if (process.argv[2] === 'flow') {
  for (let i = 0; i < 60; i++) {
    if ((await call('/api/auth/me').catch(() => null))?.status === 401) break;
    await sleep(500);
  }
  for (const path of ['/health/ready', '/health/live', '/metrics', '/']) {
    assert.equal((await call(path)).status, 404);
  }
  for(const path of ['verify','reset-password']) await api(path,undefined,{},405);
  await api('form.js',undefined,{},404);
  for(const [path,title] of [['activate','verification'],['reset','reset']]) {
    const page=await call('/account/'+path);
    assert.equal(page.status,200);
    assert.ok(page.text.includes('Application '+title+' fixture'));
    assert.equal(page.headers['referrer-policy'],'no-referrer');
    assert.equal(page.headers['cache-control'],'no-store');
    assert.equal(page.headers['set-cookie'],undefined);
  }
  await api('login', {}, {origin:'https://other.test'}, 403);
  await api('login', {password:'x'.repeat(4100)}, {}, 413);
  const email = 'user@example.test';
  const password = 'synthetic passphrase';
  const proof = await api('verify', {token:'verify-fixture', password});
  assert.equal(proof.cookie, undefined);
  const {grant,secret} = proof.data.enrollment;
  assert.deepEqual((await api('login', {email,password})).data,{enrollmentRequired:true});
  writeFileSync('/tmp/authenticator',secret,{mode:0o600});
  const first = await api('mfa/confirm', {grant,code:totp(secret)});
  writeFileSync('/tmp/codes', JSON.stringify(first.data.codes), {mode:0o600});
  assert.match(first.cookie, /^__Host-ferrulatch=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7200; Secure$/);
  const h = {cookie:first.cookie.split(';')[0]};
  const second = await api('login', {email,password,code:first.data.codes[0]});
  const other = {cookie:second.cookie.split(';')[0]};
  assert.equal((await api('me', undefined, h)).data.email, email);
  const {data} = await api('sessions', undefined, h);
  await api('revoke', {id:data.find(s=>!s.current).id}, h);
  await api('me', undefined, other, 401);
  assert.match((await api('logout', {}, h)).cookie, /^__Host-ferrulatch=; .*Max-Age=0; Secure$/);
  await api('me', undefined, h, 401);
  // Requests for an existing signup or unknown reset never send mail.
  await api('signup', {email});
  await api('forgot-password', {email:'missing@example.test'});
  await api('signup', {email:'queue@example.test'});
  console.log('PASS HTTPS, private probes, origin, size, enrollment, MFA, revocation and secure cookies');
} else if (process.argv[2] === 'closed') {
  assert.deepEqual((await api('policy')).data,{registrationOpen:false,passwordMinChars:22,passwordMaxBytes:512});
  await api('policy',{registrationOpen:true},{},405);
  await api('audit-history',undefined,{},404);
  assert.deepEqual((await api('signup',{email:'private_marker@example.test'})).data,{accepted:true});
  assert.equal((await api('verify',{token:'verify-fixture',password:'must never create this account'}, {},400)).code,'invalid_link');
  await api('forgot-password',{email:'user@example.test'});
  for(let i=0;i<5;i++) {
    await api('login',{email:'private_marker@example.test',password:'private_marker'}, {},i===4?429:401);
  }
} else if (process.argv[2] === 'reset') {
  for(const password of ['synthetic passphrase','Correct Horse Battery Staple']) {
    assert.equal((await api('reset-password',{token:'reset-fixture',password},{},400)).code,'invalid_password');
  }
  await api('reset-password', {token:'reset-fixture', password:'new synthetic passphrase'});
  console.log('PASS password reset with runtime grants');
} else if (process.argv[2] === 'existing') {
  const codes = JSON.parse(readFileSync('/tmp/codes'));
  const login = await api('login', {email:'user@example.test',password:'new synthetic passphrase',code:codes[1]});
  assert.match(login.cookie,/Max-Age=900;/);
  writeFileSync('/tmp/session',login.cookie.split(';')[0],{mode:0o600});
} else if (process.argv[2] === 'mixed') {
  const email = 'new@example.test', password = 'new synthetic passphrase';
  const {grant,secret} = (await api('verify', {token:'verify-fixture', password})).data.enrollment;
  const first=await api('mfa/confirm', {grant,code:totp(secret)});
  const current={cookie:first.cookie.split(';')[0]};
  const swap=(await api('mfa/replace',{password,code:first.data.codes[0]},current)).data;
  const proof={grant:swap.grant,code:totp(swap.secret)};
  await api('mfa/replace/confirm',proof,{cookie:readFileSync('/tmp/session','utf8')},401);
  const replaced=await api('mfa/replace/confirm',proof,current);
  assert.match(replaced.cookie,/Max-Age=0/);
  await api('me',undefined,current,401);
  const fresh=await api('login',{email,password,code:replaced.data.codes[0]});
  const result=await api('mfa/recovery-codes',{password,code:totp(swap.secret,1)},{cookie:fresh.cookie.split(';')[0]});
  assert.equal(result.data.codes.length,8);
  console.log('PASS previous-key sign-in, active-key enrollment, replacement and recovery code regeneration');
} else if (process.argv[2] === 'rotated') {
  const codes = JSON.parse(readFileSync('/tmp/codes'));
  const credentials = {email:'user@example.test',password:'new synthetic passphrase'};
  await api('me', undefined, {cookie:readFileSync('/tmp/session','utf8')});
  await api('login', {...credentials,code:codes[1]}, {}, 401);
  await api('login', {...credentials,code:codes[2]});
  const code = totp(readFileSync('/tmp/authenticator','utf8'), 1);
  await api('login', {...credentials,code});
  await api('login', {...credentials,code}, {}, 401);
  console.log('PASS preserved authenticator, replay protection, sessions and one-use recovery codes');
} else if (['disabled','reactivated','signed-out','revoked'].includes(process.argv[2])) {
  const codes = JSON.parse(readFileSync('/tmp/codes'));
  const email = 'user@example.test', password = 'new synthetic passphrase';
  await api('me',undefined,{cookie:readFileSync('/tmp/session','utf8')},401);
  if (process.argv[2] === 'disabled') {
    await api('disable-user',{}, {},404);
    const result = await api('login',{email,password,code:codes[3]}, {},401);
    assert.equal(result.code,'invalid_credentials');
    assert.equal(result.cookie,undefined);
    await api('forgot-password',{email});
  } else if (process.argv[2] === 'revoked') {
    const changed = 'replacement synthetic passphrase';
    const reset = await api('reset-password',{token:'reset-fixture',password:changed});
    assert.equal(reset.data.enrollment,null);
    assert.equal((await api('login',{email,password:changed})).data.mfa,true);
    await api('login',{email,password:changed,code:codes[5]}, {},401);
  } else {
    if (process.argv[2] === 'reactivated') {
      await api('reset-password',{token:'reset-fixture',password}, {},400);
    }
    const code = codes[process.argv[2] === 'reactivated' ? 3 : 4];
    const fresh = await api('login',{email,password,code});
    writeFileSync('/tmp/session',fresh.cookie.split(';')[0],{mode:0o600});
  }
  console.log('PASS account '+process.argv[2]);
} else if (process.argv[2] === 'aggregate') {
  let limited = false;
  for (let i = 0; i < 40; i++) {
    const res = await call('/api/auth/logout', {}, {forwarded:'for=192.0.2.'+i});
    if (res.status === 429) {
      assert.ok(Number(res.headers['retry-after']) > 4);
      limited = true;
      break;
    }
    assert.equal(res.status, 200);
  }
  assert.ok(limited);
  console.log('PASS shared aggregate limit across replicas');
} else {
  // The two sources together exceed the development ceiling behind one proxy.
  for (let i = 0; i < 76; i++) {
    await api('logout', {}, {'x-forwarded-for':'192.0.2.1'});
  }
  let limited = false;
  for (let i = 0; i < 25; i++) {
    const res = await call('/api/auth/logout', {}, {'x-forwarded-for':'192.0.2.' + i});
    if (res.status === 429) {
      assert.equal(res.headers['retry-after'], '4');
      assert.equal(JSON.parse(res.text).code, 'rate_limited');
      limited = true;
      break;
    }
    assert.equal(res.status, 200);
  }
  assert.ok(limited);
  await api('me', undefined, {}, 401);
  console.log('PASS per-address ingress throttling despite forged forwarding headers');
}
