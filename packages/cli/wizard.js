import * as ui from '@clack/prompts';
import { randomInt } from 'node:crypto';
import { discover, image, projectOptions, validateOptions, validateSubnet, version } from './project.js';
import { available, detect, endpoints, report, requirements, suggestSubnet, title } from './terminal.js';

const cancelled=Symbol('cancelled');
async function answer(prompt) {
  const value=await prompt;
  if(ui.isCancel(value)) throw cancelled;
  return value;
}
const confirm=(message,initialValue=true)=>answer(ui.confirm({message,initialValue}));
const select=(message,options)=>answer(ui.select({message,options}));
const input=(message,initialValue,check)=>answer(ui.text({
  message,initialValue,
  validate(value) {
    if(!value?.trim()) return 'Enter a value.';
    try { check(value); } catch(error) { return error.message; }
  },
}));

export async function menu() {
  let existing;
  try { existing=discover(); } catch(error) { ui.log.warn(error.message); }
  ui.intro(title('AuthRook  '+version));
  const actions=existing?[
    ['status','Service status'],['start','Start services'],['logs','Recent logs'],
    ['studio','Start with Studio'],['stop','Stop services'],
  ]:existing===false?[['init','Set up AuthRook']]:[];
  const choice=await ui.select({message:existing?'Manage this project':'Local development',
    options:[...actions,['doctor','Check system and project'],['help','Command reference'],['exit','Exit']]
      .map(([value,label])=>({value,label}))});
  if(ui.isCancel(choice) || choice==='exit') { ui.outro('Goodbye.'); return; }
  return choice==='studio'?['start','--studio']:[choice];
}

async function choosePort(label,preferred,custom,reserved) {
  let value=String(preferred);
  for(;;) {
    if(custom) value=await input(label+' port',value,port=>{
      if(!/^[1-9]\d{3,4}$/.test(port) || +port<1024 || +port>65535)
        throw Error('Choose a port from 1024 to 65535.');
    });
    const candidate=await available(value,reserved);
    if(candidate===value || await confirm(label+' port '+value+' is in use. Use '+candidate+' instead?')) {
      reserved.add(candidate);
      return candidate;
    }
    custom=true;
  }
}

async function collect(flags) {
  const app=detect();
  ui.intro(title('AuthRook  /  Local setup'));
  const spin=ui.spinner();
  spin.start('Checking local requirements');
  const [checks,subnet]=await Promise.all([requirements(),flags.subnet??suggestSubnet()]);
  spin.stop('System check');
  ui.log.info(report(checks));
  if(app.framework) ui.log.info('Detected '+app.framework+' with '+app.manager+'.');
  const hasApp=flags.origin || flags['verify-path'] || flags['reset-path'];
  const mode=flags.custom?'custom':flags.demo?'demo':hasApp?'app':await select('What would you like to do?',[
    {value:'demo',label:'Quick start',hint:'recommended, demo app and Studio'},
    {value:'app',label:'Connect an existing app',hint:'use your own frontend'},
    {value:'custom',label:'Custom setup',hint:'ports, paths, image and subnet'},
  ]);
  const custom=mode==='custom';
  const demo=mode==='demo' || (custom && !hasApp && await confirm('Include the demo app?',false));
  const studio=mode==='demo' || await confirm('Enable Studio on first start?');
  const samples=demo && await confirm('Create disposable sample users on first start?',false);
  const options={...flags,subnet};
  if(!demo) {
    options.origin=await input('Application URL',flags.origin??'http://localhost:'+app.port,
      origin=>validateOptions(projectOptions({origin})));
  }
  const reserved=new Set(demo?[]:[new URL(options.origin).port]);
  const ports=[['port','Auth API',8080],['mail-port','Mailpit',8025]];
  if(demo) ports.push(['demo-port','Demo',3000]);
  if(studio) ports.push(['studio-port','Studio',9443]);
  for(const [key,label,preferred] of ports) {
    options[key]=await choosePort(label,flags[key]??preferred,custom,reserved);
  }
  if(demo) options.origin='http://localhost:'+options['demo-port'];
  if(custom) {
    if(!demo) {
      for(const [key,label,path] of [['verify-path','Email verification path','/verify-email'],['reset-path','Password reset path','/reset-password']]) {
        options[key]=await input(label,options[key]??path,value=>validateOptions(projectOptions({...options,[key]:value})));
      }
    }
    options.image=await input('Trusted AuthRook image',options.image??image,
      value=>validateOptions(projectOptions({...options,image:value})));
    options.subnet=await input('Private Docker subnet',options.subnet??'10.243.'+randomInt(1,255)+'.0/24',validateSubnet);
  }
  const c={...projectOptions(options),DEMO_PORT:options['demo-port'],STUDIO_PORT:options['studio-port'],
    STUDIO_ENABLED:studio?'yes':'no'};
  validateOptions(c);
  validateSubnet(options.subnet);
  const lines=[endpoints(c)];
  if(!demo) lines.push('  Application  '+c.PUBLIC_ORIGIN,'  Email paths  '+c.AUTHROOK_VERIFY_PATH+' and '+c.AUTHROOK_RESET_PATH);
  if(samples) lines.push('  Samples      Two disposable users');
  lines.push('  Image        '+c.AUTHROOK_IMAGE,'  Network      '+(options.subnet??'Docker default'),'  Directory    .authrook/');
  ui.note(lines.join('\n'),'Review your project');
  let canStart=checks.every(([ok])=>ok);
  if(!canStart) ui.log.warn('Fix the checks above to start now, or save and start later.');
  let action;
  for(;;) {
    action=await select('Ready to create this project?',[
      ...(canStart?[{value:'start',label:'Create and start services'}]:[]),
      {value:'save',label:'Save configuration only'},
      ...(!canStart?[{value:'retry',label:'Recheck requirements'}]:[]),
      {value:'cancel',label:'Cancel'},
    ]);
    if(action!=='retry') break;
    spin.start('Rechecking local requirements');
    const result=await requirements();
    spin.stop('System check');
    ui.log.info(report(result));
    canStart=result.every(([ok])=>ok);
  }
  if(action==='cancel') throw cancelled;
  ui.outro('Creating project and generating private keys.');
  return {options,demo,studio,samples,start:action==='start'};
}

export async function wizard(flags) {
  try { return await collect(flags); }
  catch(error) {
    if(error!==cancelled) throw error;
    ui.cancel('Setup cancelled. No files changed.');
  }
}
