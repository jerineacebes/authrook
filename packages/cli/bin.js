#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { asset, config, discover, initialize, path, projectOptions, read, update, validate, validateOptions, validateSubnet, version, write } from './project.js';
import { localStudio, demoSettings, installDemo } from './local.js';
import { seed } from './samples.js';
import { ensureImage, installStudio, stack } from './stack.js';
import { recover, pending } from './journal.js';
import { dashboard, detect, doctor, interactive, ready, stage, suggestSubnet } from './terminal.js';
import { checkOverlay, prepareUpgrade, rollback, upgrade } from './upgrade.js';

const help=`AuthRook ${version} - project-local Docker Compose

  authrook                     Open the interactive menu
  authrook init                Walk through local setup
  authrook init -y             Create configuration with defaults
  authrook init --demo         Set up the demo app
  authrook init --custom       Choose ports, paths, image and subnet
  authrook doctor              Diagnose setup problems

  authrook start [--studio] [--demo] [--samples] [--studio-port 9443] [--demo-port 3000]
  authrook samples | status | logs | migrate | stop
  authrook preflight | upgrade [application options] | rollback
  authrook studio enable [--port 9443] [--cert cert.pem --key key.pem]
  authrook studio disable | bootstrap | recovery | revoke
Run authrook <command> --help for options.
Back up the private project directory (.authrook) and the database before upgrading. Rollback never restores a database.`;

const options=['origin','verify-path','reset-path','image'];
const applicationHelp='--origin http://localhost:3000 --verify-path /verify-email --reset-path /reset-password --image <trusted-tag-or-digest>';
const topics={
  init:`init [-y | --yes | --interactive] [--demo | --custom]
  --port 8080  --mail-port 8025  --subnet 10.234.10.0/24
  ${applicationHelp}
  Bare init opens the wizard in a terminal. -y skips questions and startup.
  Use --interactive with settings to review them. --demo uses localhost:3000.`,
  start:'start [--studio] [--demo] [--samples] [--studio-port 9443] [--demo-port 3000]\n  First launch also accepts --port, --mail-port, --subnet and --image. Samples require --demo.',
  doctor:'doctor    Check Node, Docker, Compose and local project settings.',
  status:'status    Show service state and configured addresses.',
  logs:'logs      Show recent service logs.',
  samples:'samples   Show disposable demo credentials in a private terminal.',
  stop:'stop      Stop services and keep project data.',
  migrate:'migrate   Stop services and apply migrations. Run start afterwards.',
  preflight:'preflight [options]    Check upgrade readiness.\n  '+applicationHelp,
  upgrade:'upgrade [options]    Back up the database and .authrook first.\n  '+applicationHelp,
  rollback:'rollback    Revert configuration without restoring the database.',
  studio:'studio enable [--port 9443] [--cert cert.pem --key key.pem]\n  authrook studio disable | bootstrap | recovery | revoke',
};

async function setup(args) {
  const values=parseArgs({args,options:{
    ...Object.fromEntries(['port','mail-port','subnet',...options].map(key=>[key,{type:'string'}])),
    yes:{type:'boolean',short:'y'},interactive:{type:'boolean'},demo:{type:'boolean'},custom:{type:'boolean'},
  }}).values;
  if(values.custom && (values.demo || values.yes) || values.interactive && values.yes)
    throw Error('Choose one setup mode. See authrook init --help.');
  if(values.demo && options.slice(0,3).some(key=>key in values))
    throw Error('The demo uses its own origin and email paths. Omit --origin, --verify-path and --reset-path.');
  if(!interactive && (values.interactive || values.custom))
    throw Error('Guided setup needs an interactive terminal. Use init --yes with explicit settings.');
  if(discover()) throw Error('Configuration already exists. No files overwritten. Run authrook start or authrook status.');
  const guided=interactive && !values.yes && (!args.length || values.interactive || values.demo || values.custom);
  validateOptions(projectOptions(values));
  validateSubnet(values.subnet);
  const plan=guided?await (await import('./wizard.js')).wizard(values):{
    options:values.demo?{...values,origin:'http://localhost:3000','demo-port':'3000'}:values,demo:values.demo,
  };
  if(!plan) return;
  if(!guided) plan.options.subnet??=await suggestSubnet();
  initialize(plan.options,{quiet:true});
  const launch=[];
  if(plan.demo) {
    const settings=demoSettings(read('.env'),plan.options['demo-port']);
    installDemo(config(settings));
    write('.env',settings);
    launch.push('--demo');
  }
  if(plan.studio) launch.push('--studio','--studio-port',plan.options['studio-port']);
  if(plan.samples) launch.push('--samples');
  console.log('Created .authrook. Keep its .env private.');
  const next=[detect().cli,'start',...launch].join(' ');
  if(!plan.start) { console.log('Next: '+next); return; }
  try { await dispatch('start',launch); }
  catch(error) { throw Error(error.message+'\nProject saved. Retry with '+next); }
}
function flags(args,keys) {
  return parseArgs({args,options:Object.fromEntries(keys.map(key=>[key,{type:'string'}]))}).values;
}

async function startFlags(args) {
  const keys=['image','port','mail-port','studio-port','demo-port','subnet'];
  const values=parseArgs({args,options:Object.fromEntries([...keys.map(k=>[k,{type:'string'}]),
    ...['studio','demo','samples'].map(k=>[k,{type:'boolean'}])])}).values;
  if(values.samples && !values.demo) throw Error('Use --samples together with --demo.');
  if(values['studio-port'] && !values.studio || values['demo-port'] && !values.demo)
    throw Error('Select --studio or --demo before choosing its port.');
  if(values.demo) values['demo-port']??=existsSync(path('.env'))?config(read('.env')).DEMO_PORT??'3000':'3000';
  if(!existsSync(path('.env')) && (values.studio || values.demo)) {
    const subnet=values.subnet??await suggestSubnet();
    initialize({...values,subnet,origin:values.demo?'http://localhost:'+values['demo-port']:undefined,
      'studio-port':values.studio?values['studio-port']??'9443':undefined});
  }
  return values;
}

async function start(settings,c,values) {
  checkCurrent(settings,c);
  if(values.image && values.image!==c.AUTHROOK_IMAGE || values.port && values.port!==c.AUTH_PORT ||
     values['mail-port'] && values['mail-port']!==c.MAIL_PORT ||
     values.subnet && !read('compose.yaml').includes('subnet: '+values.subnet+'\n'))
    throw Error('Project settings differ. Use upgrade or a fresh directory.');
  if(values.demo) settings=demoSettings(settings,values['demo-port']);
  if(values.studio || c.STUDIO_ENABLED==='yes') {
    stage('Checking the image and preparing Studio TLS');
    ensureImage(c.AUTHROOK_IMAGE);
    settings=localStudio(settings,{port:values['studio-port']});
    installStudio();
  }
  const next=validate(config(settings));
  if(next.DEMO_PORT) installDemo(next);
  if(read('.env')!==settings) write('.env',settings);
  await stack(next).start({showAddresses:!interactive});
  if(values.samples) {
    stage('Setting up disposable demo users');
    await seed(next);
  }
  if(interactive) ready(next);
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
      ensureImage(c.AUTHROOK_IMAGE);
      const next=localStudio(settings,values);
      const candidate=stack(config(next));
      if(enabled && (values.cert || values.port)) services.removeStudio();
      installStudio();
      if(c.DEMO_PORT) installDemo(config(next));
      write('.env',next);
      await candidate.start();
      console.log('For a new owner run authrook studio bootstrap in a private terminal.');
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
    case 'status': return interactive?dashboard(services,validate(c)):services.run(['ps','--all'],{show:true});
    case 'logs': return services.run(['logs','--tail','100','auth','worker','migrate',...(c.DEMO_PORT?['demo']:[]),...(enabled?['admin-api','studio']:[])],{show:true});
    case 'stop': return services.stop();
    case 'rollback': return rollback(settings);
    case 'migrate':
      checkCurrent(settings,c);
      services.check();
      ensureImage(c.AUTHROOK_IMAGE);
      services.stop();
      services.db();
      services.migrate();
      console.log('Migration complete. Run authrook start to resume service.');
      return;
    default: throw Error(help);
  }
}

function checkCurrent(settings,c) {
  const yaml=read('compose.yaml');
  checkOverlay(c);
  prepareUpgrade(settings,yaml,asset('compose.yaml'));
  validate(c);
}

async function dispatch(command='--help',args=[]) {
  if(command==='help' && args.length) {
    if(!Object.hasOwn(topics,args[0])) throw Error('Unknown topic. Run authrook --help.');
    return console.log('Usage: authrook '+topics[args[0]]);
  }
  if(Object.hasOwn(topics,command) && args.some(arg=>arg==='--help' || arg==='-h'))
    return console.log('Usage: authrook '+topics[command]);
  if(command==='--version') console.log(version);
  else if(['help','--help','-h'].includes(command)) console.log(help);
  else if(command==='init') return setup(args);
  else if(command==='doctor' && !args.length) {
    if(!await doctor() && process.argv.length>2) process.exitCode=1;
  }
  else if(['start','stop','migrate','upgrade','rollback','studio','samples','status','logs','preflight'].includes(command)) {
    discover();
    if(pending() && !['start','upgrade','rollback'].includes(command))
      throw Error('An interrupted upgrade needs recovery. Run start first.');
    const values=command==='start'?await startFlags(args):undefined;
    if(!existsSync(path('.env'))) throw Error('Run authrook init or start --studio first.');
    try { writeFileSync(path('operation.lock'),String(process.pid),{flag:'wx',mode:0o600}); }
    catch(e) {
      if(e.code==='EEXIST') throw Error('Another operation holds the project operation.lock. Check that process before removing a stale lock.');
      throw e;
    }
    try {
      recover();
      await manage(command,args,values);
    } finally { unlinkSync(path('operation.lock')); }
  } else throw Error('Unknown command or extra arguments. Run authrook --help.');
}

function failure(error) {
  const message=error.code==='EEXIST'?'Configuration already exists. No files overwritten.':
    error.code==='ENOENT' && error.path==='docker'?'Docker was not found. Run authrook doctor.':error.message;
  console.error(message);
}

try {
  const [command,...args]=process.argv.slice(2);
  if(!command && interactive) {
    const {menu}=await import('./wizard.js');
    for(;;) {
      const choice=await menu();
      if(!choice) break;
      try { await dispatch(choice[0],choice.slice(1)); }
      catch(error) { failure(error); }
    }
  } else await dispatch(command,args);
} catch(error) {
  failure(error);
  process.exitCode=1;
}
