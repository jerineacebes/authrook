// Run only against a disposable local Compose project. No external mail.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

function port(name, fallback) {
  const number = Number(process.env[name] ?? fallback);
  assert.ok(Number.isInteger(number) && number > 0 && number <= 65535);
  return number;
}
const origin = 'http://localhost:' + port('AUTH_PORT', 8080);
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
  if (expected === 200) assert.equal(response.headers.get('cache-control'), 'no-store');
  return { cookie: set?.split(';')[0], data: (await response.json()).data };
}

async function link(path) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const { messages } = await (await fetch(mail + 'messages')).json();
    for (const msg of messages.filter(m => m.To[0].Address === email)) {
      const { Text } = await (await fetch(mail + 'message/' + msg.ID)).json();
      const value = Text.split(origin + '/api/auth/' + path + '#')[1]?.trim();
      if (value && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
    }
    await sleep(200);
  }
  throw Error('Expected email missing');
}

// Independent test authenticator. Never print the enrollment key or codes.
function totp(secret) {
  const bits = [...secret].map(c =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')
  ).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

for (let n = 0; n < 60; n++) {
  const ready = await fetch(endpoint + '/health/ready').catch(() => null);
  if (ready?.ok) break;
  if (n === 59) throw Error('Service unavailable');
  await sleep(500);
}
await api('me', undefined, '', 401);
await api('signup', { email }, '', 403, 'https://other.example');
await api('signup', { email });
const token = await link('verify');
await api('reset-password', { token, password }, '', 400);
await api('verify', { token, password: 'short' }, '', 400);
await api('verify', { token, password });
await api('verify', { token, password }, '', 400);
await api('login', { email, password: randomUUID() }, '', 401);
const challenge = await api('login', { email, password });
assert.ok(challenge.data.mfa && challenge.data.secret && !challenge.cookie);
const code = totp(challenge.data.secret);
const first = await api('login', { email, password, code });
assert.equal(first.data.codes.length, 8);
const [one, two, three] = first.data.codes;
await api('login', { email, password, code }, '', 401);
const second = await api('login', { email, password, code: one });
await api('login', { email, password, code: one }, '', 401);
const me = (await api('me', undefined, first.cookie)).data;
assert.ok(me.id && me.email === email && me.mfa);
if (process.env.TEST_SDK === '1') {
  const { createClient } = await import('@ferrulatch/client');
  const { createAuth } = await import('@ferrulatch/server');
  const server = createAuth({url:endpoint, secure:false});
  const req = {headers:{cookie:first.cookie}};
  const client = createClient({fetch:(path,init)=>fetch(endpoint+path,{
    ...init, headers:{...init.headers,origin,cookie:first.cookie},
  })});
  assert.deepEqual(await server.getUser(req),me);
  assert.deepEqual(await client.getUser(),me);
  assert.equal((await client.listSessions()).length,2);
}
const sessions = (await api('sessions', undefined, first.cookie)).data;
assert.equal(sessions.length, 2);
await api('revoke', { id: sessions.find(s => !s.current).id }, first.cookie);
await api('me', undefined, second.cookie, 401);
await api('forgot-password', { email });
const reset = await link('reset-password');
const next = randomUUID();
await api('reset-password', { token: reset, password: next });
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
await api('signup', { email }, '', 429);
console.log('PASS registration, MFA, session revocation, recovery, logout and limits');
