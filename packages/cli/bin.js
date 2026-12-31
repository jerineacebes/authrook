#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { randomInt } from 'node:crypto';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { asset, config, discover, initialize, path, read, update, validate, version, write } from './project.js';
import { localStudio, demoSettings, installDemo } from './local.js';
import { seed } from './samples.js';
import { ensureImage, installStudio, stack } from './stack.js';
import { recover, pending } from './journal.js';
import { checkOverlay, isSchema12, prepareUpgrade, rollback, upgrade } from './upgrade.js';

const help=`FerruLatch ${version} · project-local Docker Compose
  ferrulatch init [--profile ferrulatch|authrook] [--port 8080] [--mail-port 8025] [--subnet 10.234.10.0/24] [application options]
  ferrulatch start [--profile ferrulatch|authrook] [--studio] [--demo] [--samples] [--studio-port 9443] [--demo-port 3000]
  ferrulatch samples | status | logs | migrate | stop
  ferrulatch preflight | upgrade [application options] | rollback
  ferrulatch studio enable [--port 9443] [--cert cert.pem --key key.pem]
  ferrulatch studio disable | bootstrap | recovery | revoke
Application options: --origin http://localhost:3000 --verify-path /verify-email --reset-path /reset-password --image <trusted-tag-or-digest>
Back up the private project directory (.ferrulatch or .authrook) and the database before upgrading. Rollback never restores a database.`;

const options=['origin','verify-path','reset-path','image'];
function flags(args,keys) {
  return parseArgs({args,options:Object.fromEntries(keys.map(key=>[key,{type:'string'}]))}).values;
}

function startFlags(args) {
  const keys=['profile','image','port','mail-port','studio-port','demo-port','subnet'];
  const values=parseArgs({args,options:Object.fromEntries([...keys.map(k=>[k,{type:'string'}]),
    ...['studio','demo','samples'].map(k=>[k,{type:'boolean'}])])}).values;
  discover(values.profile);
  if(values.samples && !values.demo) throw Error('Use --samples together with --demo.');
  if(values['studio-port'] && !values.studio || values['demo-port'] && !values.demo)
    throw Error('Select --studio or --demo before choosing its port.');
  if(values.demo) values['demo-port']??=existsSync(path('.env'))?config(read('.env')).DEMO_PORT??'3000':'3000';
  if(!existsSync(path('.env')) && (values.studio || values.demo)) {
    const subnet=values.subnet??'10.243.'+randomInt(1,255)+'.0/24';
    initialize({...values,subnet,origin:values.demo?'http://localhost:'+values['demo-port']:undefined,
      'studio-port':values.studio?values['studio-port']??'9443':undefined});
  }
  return values;
}

async function start(settings,c,values) {
  checkCurrent(settings,c);
  if(values.image && values.image!==c.FERRULATCH_IMAGE || values.port && values.port!==c.AUTH_PORT ||
     values['mail-port'] && values['mail-port']!==c.MAIL_PORT ||
     values.subnet && !read('compose.yaml').includes('subnet: '+values.subnet+'\n'))
    throw Error('Project settings differ. Use upgrade or a fresh directory.');
  if(values.demo) settings=demoSettings(settings,values['demo-port']);
  if(values.studio || c.STUDIO_ENABLED==='yes') {
    ensureImage(c.FERRULATCH_IMAGE,c.FERRULATCH_COOKIE_PROFILE);
    settings=localStudio(settings,{port:values['studio-port']});
    installStudio();
  }
  const next=validate(config(settings));
  if(next.DEMO_PORT) installDemo(next);
  if(read('.env')!==settings) write('.env',settings);
  await stack(next).start();
  if(values.samples) await seed(next);
}

async function manage(command,args,values) {
  const settings=read('.env');
  if(['preflight','upgrade'].includes(command))
    return upgrade(settings,flags(args,options),command==='preflight');
  const c=config(settings);
  if(command==='start') return start(settings,c,values);
  const services=stack(c);
  if(command==='samples' && !args.length) {
    checkCurrent(settings,c);
    if(!c.DEMO_PORT || !services.run(['ps','--status','running','-q','demo']))
      throw Error('Start a local demo with --demo first.');
    return seed(c,true);
  }
  const enabled=c.STUDIO_ENABLED==='yes';
  if(command==='studio') {
    const [action,...rest]=args;
    if(action==='enable') {
      const values=flags(rest,['port','cert','key']);
      checkCurrent(settings,c);
      ensureImage(c.FERRULATCH_IMAGE,c.FERRULATCH_COOKIE_PROFILE);
      const next=localStudio(settings,values);
      const candidate=stack(config(next));
      if(enabled && (values.cert || values.port)) services.removeStudio();
      installStudio();
      if(c.DEMO_PORT) installDemo(config(next));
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
        if(c.DEMO_PORT) installDemo(config(next));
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
    case 'logs': return services.run(['logs','--tail','100','auth','worker','migrate',...(c.DEMO_PORT?['demo']:[]),...(enabled?['admin-api','studio']:[])],{show:true});
    case 'stop': return services.stop();
    case 'rollback': return rollback(settings);
    case 'migrate':
      checkCurrent(settings,c);
      services.check();
      ensureImage(c.FERRULATCH_IMAGE,c.FERRULATCH_COOKIE_PROFILE);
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
  checkOverlay(c);
  if(prepareUpgrade(settings,yaml,asset('compose.yaml')).yaml!==yaml &&
    !(isSchema12(yaml) && (c.FERRULATCH_COOKIE_PROFILE??'ferrulatch')==='ferrulatch'))
    throw Error('Legacy Compose project. Run ferrulatch preflight and upgrade before starting or migrating.');
  validate(c);
}

try {
  const [command='--help',...args]=process.argv.slice(2);
  if(command==='--version') console.log(version);
  else if(['help','--help','-h'].includes(command)) console.log(help);
  else if(command==='init') initialize(flags(args,['profile','port','mail-port','subnet',...options]));
  else if(['start','stop','migrate','upgrade','rollback','studio','samples','status','logs','preflight'].includes(command)) {
    discover();
    if(pending() && !['start','upgrade','rollback'].includes(command))
      throw Error('An interrupted upgrade needs recovery. Run start first.');
    const values=command==='start'?startFlags(args):undefined;
    if(!existsSync(path('.env'))) throw Error('Run ferrulatch init or start --studio first.');
    try { writeFileSync(path('operation.lock'),String(process.pid),{flag:'wx',mode:0o600}); }
    catch(e) {
      if(e.code==='EEXIST') throw Error('Another operation holds the project operation.lock. Check that process before removing a stale lock.');
      throw e;
    }
    try {
      recover();
      await manage(command,args,values);
    } finally { unlinkSync(path('operation.lock')); }
  } else throw Error(help);
} catch(error) {
  console.error(error.code==='EEXIST'?'Configuration already exists. No files overwritten.':error.message);
  process.exitCode=1;
}
