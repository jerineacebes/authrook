// Run from the source checkout. Always build the project image from the same source.
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { discover, config, path, read } from '../packages/cli/project.js';

discover();
const image='authrook:dev';
function run(command,args) {
  const result=spawnSync(command,args,{stdio:'inherit'});
  if(result.status!==0) process.exit(result.status??1);
}
if(existsSync(path('.env')) && config(read('.env')).AUTHROOK_IMAGE!==image) {
  console.error('Another CLI project exists here. Use its own start command or run dev in a clean checkout.');
  process.exit(1);
}
const flags=process.argv.slice(2);
// Keep this project separate from a running root Compose checkout.
if(!existsSync(path('.env'))) {
  const reserved=new Set();
  for(const key of ['port','mail-port','studio-port','demo-port']) {
    const i=flags.indexOf('--'+key);
    if(i>=0) reserved.add(Number(flags[i+1]));
    for(const f of flags) if(f.startsWith('--'+key+'=')) reserved.add(Number(f.split('=')[1]));
  }
  for(const [key,preferred] of Object.entries({port:8080,'mail-port':8025,'demo-port':3000,'studio-port':9443})) {
    if(flags.some(f=>f==='--'+key || f.startsWith('--'+key+'='))) continue;
    let port=preferred;
    for(;port<preferred+100;port++) {
      if(reserved.has(port)) continue;
      const available=await new Promise(resolve=>{
        const server=createServer();
        server.once('error',()=>resolve(false));
        server.listen(port,'127.0.0.1',()=>server.close(()=>resolve(true)));
      });
      if(available) break;
    }
    if(port===preferred+100) throw Error('Choose a free --'+key);
    reserved.add(port);
    flags.push('--'+key,String(port));
  }
}
run('docker',['build','-t',image,'.']);
run(process.execPath,['packages/cli/bin.js','start','--studio','--demo','--samples','--image',image,...flags]);
console.log('From this checkout use npm run samples, npm run studio:bootstrap or npm run stop.');
