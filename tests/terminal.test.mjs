import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { available, chooseSubnet, dashboard } from '../packages/cli/terminal.js';

const bin=resolve('packages/cli/bin.js');
function project(t) {
  const cwd=mkdtempSync(join(tmpdir(),'authrook-ui-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const cli=(...args)=>spawnSync(process.execPath,[bin,...args],{cwd,encoding:'utf8',timeout:5000,
    env:{...process.env,CI:'true',NO_COLOR:'1',PATH:''}});
  return {cwd,cli,env:()=>readFileSync(join(cwd,'.authrook','.env'),'utf8')};
}

test('help, CI defaults and diagnostics work without Docker or terminal input',t=>{
  const {cwd,cli,env}=project(t);
  assert.match(cli().stdout,/authrook init/);
  assert.match(cli('init','--help').stdout,/--yes/);
  assert.match(cli('help','start').stdout,/--studio/);
  assert.equal(cli('init','--custom').status,1);
  assert.equal(cli('init','--interactive').status,1);
  assert.equal(cli('init','--demo','--origin','http://localhost:3000').status,1);
  assert.equal(existsSync(join(cwd,'.authrook')),false);
  assert.equal(cli('init').status,0);
  assert.match(env(),/PUBLIC_ORIGIN=http:\/\/localhost:8080/);
  const result=cli('doctor');
  assert.equal(result.status,1);
  assert.match(result.stdout,/Docker engine/);
  assert.match(result.stdout,/Project settings/);
  assert.doesNotMatch(result.stdout,/\x1b|AUTHROOK_KEY|DB_PASSWORD/);
});

test('scripted demo creates a reusable overlay and prints the detected runner',t=>{
  const {cwd,cli,env}=project(t);
  writeFileSync(join(cwd,'package.json'),JSON.stringify({packageManager:'pnpm@10.1.0',devDependencies:{authrook:'*'}}));
  const result=cli('init','--demo','-y');
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/pnpm exec authrook start --demo/);
  assert.match(env(),/^DEMO_PORT=3000$/m);
  assert.ok(existsSync(join(cwd,'.authrook','demo.yaml')));
  assert.ok(!existsSync(join(cwd,'.authrook','samples.json')));
  assert.equal(cli('init','--yes').status,1);
});

test('subnet selection skips occupied Docker ranges and host routes',()=>{
  assert.equal(chooseSubnet(['10.243.1.128/25','10.243.2.0/23'],0),'10.243.4.0/24');
  assert.equal(chooseSubnet(['10.243.11.9/16'],0),'10.244.1.0/24');
  assert.equal(chooseSubnet(['10.0.0.0/8'],0),undefined);
});

test('port suggestions skip listeners and reserved ports',async t=>{
  const listener=createServer();
  await new Promise(done=>listener.listen(0,'127.0.0.1',done));
  t.after(()=>listener.close());
  const port=listener.address().port;
  const candidate=await available(port,new Set([String(port+1)]));
  assert.notEqual(+candidate,port);
  assert.notEqual(+candidate,port+1);
});

test('status lists service health and public addresses only',t=>{
  const output=[];
  t.mock.method(console,'log',line=>output.push(line));
  dashboard({run:()=> 'auth\trunning\thealthy\ndb\texited\t'},
    {AUTH_PORT:'8080',MAIL_PORT:'8025',AUTHROOK_KEY:'hidden'});
  assert.match(output.join('\n'),/auth\s+running\s+healthy/);
  assert.match(output.join('\n'),/127.0.0.1:8025/);
  assert.doesNotMatch(output.join('\n'),/hidden/);
});

// Feed key presses through Clack's actual input handling without requiring a PTY in CI.
async function session(cwd,args,steps,prelude='') {
  const script="process.stdin.isTTY=process.stdout.isTTY=true;process.stdout.columns=100;process.stdin.setRawMode=()=>{};"+
    prelude+"process.argv.splice(1,0,'authrook');await import("+JSON.stringify(pathToFileURL(bin).href)+");process.stdin.destroy();";
  const child=spawn(process.execPath,['--input-type=module','-e',script,'--',...args],{cwd,timeout:10000,
    env:{...process.env,PATH:'',CI:'',GITHUB_ACTIONS:'',TERM:'xterm-256color',NO_COLOR:'1',FORCE_COLOR:'0'}});
  let output='',pending='';
  child.stdout.on('data',chunk=>{
    output+=chunk;
    pending+=chunk;
    if(/◆[^\r\n]*is in use\. Use/.test(pending)) {
      pending='';
      child.stdin.write('y');
    } else if(steps.length && pending.includes(steps[0][0])) {
      pending='';
      child.stdin.write(steps.shift()[1]);
    }
  });
  child.stderr.on('data',chunk=>output+=chunk);
  const code=await new Promise(done=>child.once('close',done));
  assert.equal(code,0,output);
  assert.equal(steps.length,0,output);
  return output;
}

test('guided existing app detects Vite, saves settings and keeps secrets private',async t=>{
  const {cwd,env}=project(t);
  writeFileSync(join(cwd,'package.json'),JSON.stringify({devDependencies:{vite:'*'}}));
  const result=await session(cwd,['init'],[
    ['What would you like','\x1b[B'],['Connect an existing app','\r'],
    ['Enable Studio','n'],['Application URL','\r'],['Ready to create','\r'],
  ]);
  assert.match(result,/Detected Vite/);
  assert.match(env(),/PUBLIC_ORIGIN=http:\/\/localhost:5173/);
  assert.ok(!result.includes(env().match(/^AUTHROOK_KEY=(.+)$/m)[1]));
});

test('cancelling guided setup leaves no project',async t=>{
  const {cwd}=project(t);
  const result=await session(cwd,['init','--demo'],[['Create disposable','\x03']]);
  assert.match(result,/Setup cancelled/);
  assert.ok(!existsSync(join(cwd,'.authrook')));
});

test('guided launch reports progress and readiness against simulated Docker and HTTP',async t=>{
  const {cwd,env}=project(t);
  const result=await session(cwd,['init','--interactive','--origin','http://localhost:4200'],[
    ['Enable Studio','n'],['Application URL','\r'],['Ready to create','\r'],
  ],`
    import child from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    child.execFile=(name,args,opts,done)=>done(null,'--wait');
    child.spawnSync=(name,args,options)=>{
      let stdout='';
      if(args[0]==='image') stdout=args.includes('{{.Id}}')?'image':'{"io.authrook.cli":"1","io.authrook.schema":"12"}';
      if(args[0]==='volume') stdout=args.at(-1).replace(/_database$/,'');
      if(args.at(-1)==='worker' && args.includes('ps')) stdout='worker';
      if(options.input?.includes('observations')) stdout='t';
      return {status:0,stdout};
    };
    syncBuiltinESMExports();
    globalThis.fetch=async()=>new Response('ready');
  `);
  assert.match(result,/Applying database migrations/);
  assert.match(result,/AuthRook is ready/);
  assert.match(result,/Browser SDK/);
  assert.ok(!result.includes(env().match(/^DB_PASSWORD=(.+)$/m)[1]));
  assert.ok(!existsSync(join(cwd,'.authrook','operation.lock')));
});

test('custom wizard accepts valid defaults and menu recognizes the saved project',async t=>{
  const {cwd,env}=project(t);
  await session(cwd,['init','--custom'],[
    ['Include the demo','n'],['Enable Studio','n'],['Application URL','\r'],
    ['Auth API port','\r'],['Mailpit port','\r'],['Email verification path','\r'],
    ['Password reset path','\r'],['Trusted AuthRook image','\r'],['Private Docker subnet','\r'],
    ['Ready to create','\r'],
  ]);
  assert.match(env(),/PUBLIC_ORIGIN=http:\/\/localhost:3000/);
  assert.match(readFileSync(join(cwd,'.authrook','compose.yaml'),'utf8'),/subnet: 10\.24[3-6]\./);
  const result=await session(cwd,[],[['Manage this project','\x03']]);
  assert.match(result,/Service status/);
});
