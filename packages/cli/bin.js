#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { asset, config, configureStudio, initialize, path, read, update, validate, version, write } from './project.js';
import { ensureImage, installStudio, stack } from './stack.js';
import { prepareUpgrade, rollback, upgrade } from './upgrade.js';

const help=`FerruLatch ${version} · project-local Docker Compose
  ferrulatch init [--port 8080] [--mail-port 8025] [--subnet 10.234.10.0/24] [application options]
  ferrulatch start | status | logs | migrate | stop
  ferrulatch preflight | upgrade [application options] | rollback
  ferrulatch studio enable [--port 9443] [--cert cert.pem --key key.pem]
  ferrulatch studio disable | bootstrap | recovery | revoke
Application options: --origin http://localhost:3000 --verify-path /verify-email --reset-path /reset-password --image <trusted-tag-or-digest>
Back up .ferrulatch and the database before upgrading. Rollback never restores a database.`;

const options=['origin','verify-path','reset-path','image'];
function flags(args,keys) {
  return parseArgs({args,options:Object.fromEntries(keys.map(key=>[key,{type:'string'}]))}).values;
}

async function manage(command,args) {
  const settings=read('.env');
  if(['preflight','upgrade'].includes(command))
    return upgrade(settings,flags(args,options),command==='preflight');
  const c=config(settings);
  const services=stack(c);
  const enabled=c.STUDIO_ENABLED==='yes';
  if(command==='studio') {
    const [action,...rest]=args;
    if(action==='enable') {
      const values=flags(rest,['port','cert','key']);
      checkCurrent(settings,c);
      ensureImage(c.FERRULATCH_IMAGE);
      const next=configureStudio(settings,values);
      const candidate=stack(config(next));
      if(enabled && (values.cert || values.port)) services.removeStudio();
      installStudio();
      write('.env',next);
      await candidate.start();
      console.log('For a new owner run ferrulatch studio bootstrap in a private terminal.');
      console.log('Keep the Studio TLS files and administrator key private.');
      return;
    }
    if(rest.length) throw Error(help);
    if(action==='disable') {
      if(enabled) {
        services.disable();
        const next=update(settings,{STUDIO_ENABLED:'no'});
        write('.env',next);
      }
      console.log('Studio disabled. Core and owner credentials are preserved.');
      return;
    }
    if(!enabled) throw Error('Enable Studio first.');
    if(!['bootstrap','recovery','revoke'].includes(action)) throw Error(help);
    console.log(services.operator(action));
    return;
  }
  if(args.length) throw Error(help);
  switch(command) {
    case 'status': return services.run(['ps','--all'],{show:true});
    case 'logs': return services.run(['logs','--tail','100','auth','worker','migrate',...(enabled?['admin-api','studio']:[])],{show:true});
    case 'stop': return services.stop();
    case 'rollback': return rollback(settings);
    case 'start':
      checkCurrent(settings,c);
      return services.start();
    case 'migrate':
      checkCurrent(settings,c);
      services.check();
      ensureImage(c.FERRULATCH_IMAGE);
      services.stop();
      services.db();
      services.migrate();
      console.log('Migration complete. Run ferrulatch start to resume service.');
      return;
    default: throw Error(help);
  }
}

function checkCurrent(settings,c) {
  const yaml=read('compose.yaml');
  if(prepareUpgrade(settings,yaml,asset('compose.yaml')).yaml!==yaml)
    throw Error('Legacy Compose project. Run ferrulatch preflight and upgrade before starting or migrating.');
  validate(c);
}

try {
  const [command='--help',...args]=process.argv.slice(2);
  if(command==='--version') console.log(version);
  else if(['help','--help','-h'].includes(command)) console.log(help);
  else if(command==='init') initialize(flags(args,['port','mail-port','subnet',...options]));
  else if(['status','logs','preflight'].includes(command)) await manage(command,args);
  else if(['start','stop','migrate','upgrade','rollback','studio'].includes(command)) {
    if(!existsSync(path('.env'))) throw Error('Run ferrulatch init first.');
    try { writeFileSync(path('operation.lock'),String(process.pid),{flag:'wx',mode:0o600}); }
    catch(e) {
      if(e.code==='EEXIST') throw Error('Another operation holds .ferrulatch/operation.lock. Check that process before removing a stale lock.');
      throw e;
    }
    try { await manage(command,args); } finally { unlinkSync(path('operation.lock')); }
  } else throw Error(help);
} catch(error) {
  console.error(error.code==='EEXIST'?'Configuration already exists. No files overwritten.':error.message);
  process.exitCode=1;
}
