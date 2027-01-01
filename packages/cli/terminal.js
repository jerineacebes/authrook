import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createServer, isIPv4 } from 'node:net';
import { randomInt } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { styleText } from 'node:util';
import { config, discover, read, validate, version } from './project.js';

export const interactive=Boolean(process.stdin.isTTY && process.stdout.isTTY &&
  !process.env.CI && process.env.TERM!=='dumb');
const color=(style,value)=>interactive && !('NO_COLOR' in process.env)?styleText(style,value):value;
export const title=value=>color(['bold','cyan'],value);
export function stage(message) {
  if(interactive) console.log(color('cyan','  > ')+message);
}

export function detect() {
  let pkg;
  try { pkg=JSON.parse(readFileSync('package.json','utf8')); } catch {}
  const deps={...pkg?.dependencies,...pkg?.devDependencies};
  const frameworks=[
    ['next','Next.js',3000],['nuxt','Nuxt',3000],['@sveltejs/kit','SvelteKit',5173],
    ['astro','Astro',4321],['@angular/core','Angular',4200],['vite','Vite',5173],
    ['react','React',3000],['vue','Vue',5173],['svelte','Svelte',5173],
  ];
  const [,framework,port]=frameworks.find(([key])=>Object.hasOwn(deps,key))??[null,null,3000];
  const locks={'pnpm-lock.yaml':'pnpm','yarn.lock':'yarn','bun.lock':'bun','bun.lockb':'bun','package-lock.json':'npm'};
  const manager=/^(npm|pnpm|yarn|bun)@/.exec(pkg?.packageManager)?.[1] ??
    locks[Object.keys(locks).find(file=>existsSync(file))] ??
    /^(npm|pnpm|yarn|bun)\//.exec(process.env.npm_config_user_agent)?.[1] ?? 'npm';
  const installed=Object.hasOwn(deps,'authrook') || existsSync('node_modules/.bin/authrook');
  const run={npm:'npx',yarn:installed?'yarn':'yarn dlx',pnpm:installed?'pnpm exec':'pnpm dlx',bun:'bunx'}[manager];
  return {framework,port,manager,cli:run+' authrook',sdk:manager+(manager==='npm'?' install':' add')+' @authrook/client@'+version};
}

export function free(port) {
  return new Promise(resolve=>{
    const server=createServer();
    server.once('error',()=>resolve(false));
    server.listen(Number(port),'127.0.0.1',()=>server.close(()=>resolve(true)));
  });
}

export async function available(preferred,reserved) {
  for(let n=0;n<100;n++) {
    const port=String(1024+((Number(preferred)-1024+n)%64512));
    if(!reserved.has(port) && await free(port)) return port;
  }
  throw Error('No free port nearby. Choose another range with init --custom.');
}

function docker(...args) {
  return new Promise(resolve=>{
    execFile('docker',args,{timeout:5000,windowsHide:true},(error,stdout)=>resolve({error,stdout}));
  });
}

export function chooseSubnet(ranges,offset=randomInt(254)) {
  const number=ip=>ip.split('.').reduce((n,b)=>n*256+Number(b),0);
  const occupied=ranges.flatMap(range=>{
    const [ip,prefix]=range.split('/');
    if(!isIPv4(ip) || !/^\d+$/.test(prefix) || +prefix>32) return [];
    const size=2**(32-Number(prefix));
    const start=Math.floor(number(ip)/size)*size;
    return [[start,start+size]];
  });
  for(const block of [243,244,245,246]) {
    for(let i=0;i<254;i++) {
      const ip='10.'+block+'.'+(1+(offset+i)%254)+'.0';
      const start=number(ip);
      if(!occupied.some(([a,b])=>a<start+256 && b>start)) return ip+'/24';
    }
  }
  // Leave routing to Docker if the host already routes our entire candidate range.
  return undefined;
}

export async function suggestSubnet() {
  const ranges=Object.values(networkInterfaces()).flat().map(entry=>entry.cidr).filter(Boolean);
  const list=await docker('network','ls','-q');
  const ids=list.stdout.trim().split(/\s+/).filter(id=>/^[a-f0-9]{12,64}$/.test(id));
  for(let i=0;i<ids.length;i+=100) {
    const result=await docker('network','inspect','--format','{{range .IPAM.Config}}{{.Subnet}} {{end}}',...ids.slice(i,i+100));
    if(!result.error) ranges.push(...result.stdout.trim().split(/\s+/));
  }
  return chooseSubnet(ranges);
}

export async function requirements() {
  const [engine,compose]=await Promise.all([
    docker('info','--format','{{.ServerVersion}}'),docker('compose','up','--help'),
  ]);
  const [major,minor]=process.versions.node.split('.').map(Number);
  return [
    [major>=24 || major===22 && minor>=13,'Node.js '+process.versions.node,'Use Node 22.13+ on 22.x or Node 24+.'],
    [!engine.error,'Docker engine',engine.error?.code==='ENOENT'?'Install Docker.':'Start Docker and check your context.'],
    [!compose.error && /--wait\b/.test(compose.stdout),'Docker Compose','Install Compose with up --wait support.'],
  ];
}

export function report(checks) {
  return checks.map(([ok,name,fix])=>ok?color('green','OK    ')+name:color('yellow','CHECK ')+name+' - '+fix).join('\n');
}

export async function doctor() {
  const checks=await requirements();
  try {
    if(discover()) {
      validate(config(read('.env')));
      checks.push([true,'Project settings']);
      checks.push([!existsSync('.authrook/operation.lock'),'Project lock','Check the operation PID before removing a stale lock.']);
    } else {
      for(const port of ['8080','8025','3000','9443']) {
        const candidate=await available(port,new Set());
        checks.push([candidate===port,'Port '+port,'Try '+candidate+' in guided setup.']);
      }
    }
  } catch(error) { checks.push([false,'Project',error.message]); }
  console.log(title('AuthRook diagnostics')+'\n'+report(checks));
  return checks.every(([ok])=>ok);
}

export function endpoints(c) {
  return [
    ['Auth API','http://127.0.0.1:'+c.AUTH_PORT],
    ['Mailpit','http://127.0.0.1:'+c.MAIL_PORT],
    ...(c.DEMO_PORT?[['Demo',c.PUBLIC_ORIGIN]]:[]),
    ...(c.STUDIO_ENABLED==='yes'?[['Studio','https://studio.localhost:'+c.STUDIO_PORT]]:[]),
  ].map(([key,value])=>'  '+key.padEnd(13)+value).join('\n');
}

export function ready(c) {
  const {cli,sdk}=detect();
  console.log('\n'+title('AuthRook is ready')+'\n'+endpoints(c));
  if(c.DEMO_PORT) {
    console.log('\n  Open the demo to sign up. Check Mailpit for the verification link.');
    if(existsSync('.authrook/samples.json')) console.log('  In a private terminal, run '+cli+' samples to view demo credentials.');
  } else {
    console.log('\n  Browser SDK  '+sdk);
    if(c.PUBLIC_ORIGIN==='http://localhost:'+c.AUTH_PORT || c.PUBLIC_ORIGIN==='http://127.0.0.1:'+c.AUTH_PORT)
      console.log('  The application origin points to Core. Configure your frontend origin before testing email flows.');
    else console.log('  Route /api/auth/* to the Auth API and host '+c.AUTHROOK_VERIFY_PATH+' and '+c.AUTHROOK_RESET_PATH+' at '+c.PUBLIC_ORIGIN+'.');
  }
  console.log('\n  '+cli+' status   |   '+cli+' logs   |   '+cli+' stop');
}

export function dashboard(services,c) {
  const rows=services.run(['ps','--all','--format','{{.Service}}\t{{.State}}\t{{.Health}}']);
  console.log(title('AuthRook services'));
  if(!rows) console.log('  No containers yet. Run '+detect().cli+' start.');
  else for(const line of rows.split(/\r?\n/).sort()) {
    const [name,state,health]=line.split('\t');
    console.log('  '+name.padEnd(16)+color(state==='running'?'green':'yellow',state??'unknown')+(health?'  '+health:''));
  }
  console.log('\nConfigured addresses\n'+endpoints(c));
}
