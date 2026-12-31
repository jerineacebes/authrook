// Synthetic SMTP peer. No message bodies, addresses or link tokens in logs.
import {totp} from './totp.mjs';
import {createServer} from 'node:net';
import {readFileSync, writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const origin = 'http://localhost:8080';
const command = process.argv[2];
if (command === 'request') {
  const [, , , route, name, status] = process.argv;
  const body = route === 'verify'
    ? {token:readFileSync('/tmp/token','utf8'),password:'synthetic passphrase'}
    : {email:name+'@example.test'};
  const result = await fetch('http://auth:8080/api/auth/'+route,{
    method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body),
  });
  assert.equal(result.status,Number(status));
  if (status === '200' && route !== 'verify') assert.deepEqual(await result.json(),{data:{accepted:true}});
  if (status==='200' && route==='verify') {
    const {data}=await result.json();
    assert.ok(data.enrollment.grant && data.enrollment.secret);
    writeFileSync('/tmp/setup',JSON.stringify(data.enrollment),{mode:0o600});
  }
} else if(command==='confirm') {
  const {grant,secret}=JSON.parse(readFileSync('/tmp/setup','utf8'));
  const result=await fetch('http://auth:8080/api/auth/mfa/confirm',{
    method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({grant,code:totp(secret)}),
  });
  assert.equal(result.status,Number(process.argv[3]));
  assert.equal(result.headers.has('set-cookie'),result.ok);
  if(result.ok) assert.equal((await result.json()).data.codes.length,8);
} else if (command === 'mode') {
  writeFileSync('/tmp/mode',process.argv[3]);
} else {
  let deliveries = 0;
  writeFileSync('/tmp/mode','accept');
  writeFileSync('/tmp/count','0');
  createServer(socket => {
    socket.on('error',()=>{});
    const reply = line => socket.write(line+'\r\n');
    reply('220 test ESMTP');
    let input='', data=false, message='';
    socket.on('data',chunk=>{
      input+=chunk;
      while (input.includes('\r\n')) {
        const index = input.indexOf('\r\n');
        const line = input.slice(0,index);
        input = input.slice(index+2);
        const mode = readFileSync('/tmp/mode','utf8');
        if(data) {
          if(line!=='.') { message+=line+'\r\n'; continue; }
          data=false;
          if(mode==='probe' || mode==='snapshot') {
            const content=message.replaceAll('=\r\n','');
            assert.ok(content.includes('Custom welcome') && content.includes('Hello friend'));
            const link=content.split(origin+'/approved#')[1]?.split(/\s/)[0];
            if(mode==='probe') {
              assert.ok(link==='studio-test' && !/#[\w-]{43}/.test(content));
              assert.ok(content.includes('[Test]') && content.includes('AuthRook Studio test.'));
            } else {
              assert.ok(/^[\w-]{43}$/.test(link));
            }
            writeFileSync('/tmp/count',String(++deliveries));
            reply('250 accepted');
            continue;
          }
          if(mode==='notice') {
            assert.ok(message.includes('Account security notice') && message.includes('authenticator was added'));
            assert.ok(!message.includes('#') && !message.includes(readFileSync('/tmp/token','utf8')));
            writeFileSync('/tmp/count',String(++deliveries));
            reply('250 accepted');
            continue;
          }
          const id = message.match(/^Message-ID: (.+)$/im)?.[1];
          const path = mode==='original' ? '/account/activate' : '/new/verify';
          const token = message.replaceAll('=\r\n','').split(origin+path+'#')[1]?.split(/\s/)[0];
          assert.ok(/^[\w-]{43}$/.test(token),'Unexpected link destination or token');
          assert.ok(id?.endsWith('@ferrulatch.invalid>') && token,'Expected stable message ID and link');
          if(mode==='duplicate') {
            assert.ok(readFileSync('/tmp/id','utf8')===id,'Changed message ID');
            assert.ok(readFileSync('/tmp/token','utf8')===token,'Changed token');
          }
          writeFileSync('/tmp/token',token,{mode:0o600});
          writeFileSync('/tmp/id',id);
          writeFileSync('/tmp/count',String(++deliveries));
          reply('250 accepted');
        } else if(line.startsWith('RCPT')) {
          if(mode==='probe') assert.ok(line.includes('<synthetic-probe@example.test>'),'Wrong test destination');
          if(mode==='snapshot') assert.ok(line.includes('<snapshot@example.test>'),'Wrong signup destination');
          writeFileSync('/tmp/seen',mode);
          if(mode==='hold') continue;
          if(mode==='temporary') reply('451 temporary');
          else if(mode==='permanent') reply('550 permanent');
          else reply('250 OK');
        } else if(line==='DATA') {
          data=true; message=''; reply('354 send data');
        } else if(line==='QUIT') {
          reply('221 closing'); socket.end();
        } else reply('250 OK');
      }
    });
  }).listen(1025);
}
