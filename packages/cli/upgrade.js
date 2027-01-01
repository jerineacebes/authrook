import { existsSync, unlinkSync } from 'node:fs';
import { asset, checkPages, config, image, path, read, update, validate, write } from './project.js';
import { compatible, ensureImage, imageId, studioOverlay, stack } from './stack.js';

import { current, fingerprint, transition } from './journal.js';

const normalize=text=>text.replaceAll('\r\n','\n').trimEnd();

export function checkOverlay(c) {
  if(c.DEMO_PORT && (normalize(read('demo.yaml'))!==normalize(asset('demo.yaml')) ||
      normalize(read('demo.conf'))!==normalize(asset('demo.conf').replaceAll('DEMO_PORT',c.DEMO_PORT))))
    throw Error('Custom demo overlay. Review the project before upgrading.');
  if(c.STUDIO_ENABLED!=='yes') return;
  const overlay=normalize(read('studio.yaml')).replace(/user: "\d+:101"/,'user: "101:101"')
    .replace(/(io\.authrook\.local-gateway: ")[a-f0-9]{64}"/,'$1LOCAL_GATEWAY_REVISION"');
  if(overlay!==normalize(asset('studio.yaml')) ||
      normalize(read('studio.conf'))!==normalize(asset('studio.conf')))
    throw Error('Custom Studio overlay. Review the project before upgrading.');
}

export function prepareUpgrade(settings, yaml, template) {
  const normalized = yaml.replaceAll('\r\n', '\n').trimEnd();
  const subnet = normalized.match(/\n+networks:\n  default:\n    ipam:\n      config:\n        - subnet: 10\.\d{1,3}\.\d{1,3}\.0\/24$/)?.[0] ?? '';
  const base = normalized.slice(0, normalized.length - subnet.length);
  if(base!==normalize(template))
    throw Error('Custom Compose file. Review the packaged template before upgrading.');
  if(!/^AUTHROOK_MAIL_KEY(?:_FILE)?=/m.test(settings))
    throw Error('Missing mail key. Restore it from backup.');
  return {settings,yaml};
}

export function plan(settings,flags) {
  const old=config(settings);
  checkOverlay(old);
  const original=read('compose.yaml');
  const next=prepareUpgrade(settings,original,asset('compose.yaml'));
  const target=update(next.settings,{
    AUTHROOK_IMAGE:flags.image??image,
    PUBLIC_ORIGIN:flags.origin??old.PUBLIC_ORIGIN,
    AUTHROOK_VERIFY_PATH:flags['verify-path']??old.AUTHROOK_VERIFY_PATH??'/verify-email',
    AUTHROOK_RESET_PATH:flags['reset-path']??old.AUTHROOK_RESET_PATH??'/reset-password',
  });
  const c=validate(config(target));
  const files={'.env':target,'compose.yaml':next.yaml};
  if(c.STUDIO_ENABLED==='yes') {
    files['studio.yaml']=studioOverlay();
    files['studio.conf']=asset('studio.conf');
  }
  return {old,c,files,changed:Object.entries(files).some(([name,value])=>value!==read(name))};
}

export async function upgrade(settings,flags,preflight) {
  const {old,c,files,changed}=plan(settings,flags);
  await checkPages(c);
  if(preflight) return;
  if(!changed) {
    console.log('Already pinned to '+c.AUTHROOK_IMAGE+'. Checking services.');
    return stack(c).start();
  }
  // Validate the candidate and resolve the image before draining the old stack.
  const previous=stack(old);
  const priorId=previous.deployedImage();
  ensureImage(c.AUTHROOK_IMAGE);
  const candidates=['candidate.env','candidate.yaml','candidate-studio.yaml'];
  try {
    write(candidates[0],files['.env']);
    write(candidates[1],files['compose.yaml']);
    if(files['studio.yaml']) write(candidates[2],files['studio.yaml']);
    stack(c,...candidates).check();
    previous.storage(true);
    previous.db();
    const schema=previous.schema();
    if(old.PUBLIC_ORIGIN!==c.PUBLIC_ORIGIN)
      throw Error('Changing a project origin requires a separate mail queue cutover.');
    const snapshot=Object.fromEntries(Object.keys(files).map(name=>[name,read(name)]));
    const hashes=Object.fromEntries(Object.entries(files).map(([name,value])=>[name,fingerprint(value)]));
    const checkpoint={snapshot,hashes,parent:previousCheckpoint(),project:c.COMPOSE_PROJECT_NAME,prior:old.AUTHROOK_IMAGE,priorId,
      target:c.AUTHROOK_IMAGE,schema,
      compatible:!!priorId && compatible(priorId) && /^13\|[a-f0-9]+\|t$/m.test(schema) &&
        old.PUBLIC_ORIGIN===c.PUBLIC_ORIGIN && old.AUTHROOK_VERIFY_PATH===c.AUTHROOK_VERIFY_PATH &&
        old.AUTHROOK_RESET_PATH===c.AUTHROOK_RESET_PATH};
    previous.stop();
    transition({...files,'previous.json':JSON.stringify(checkpoint)});
    try {
      await stack(c).start();
    } catch {
      throw Error('Upgrade incomplete. Check logs, repair the target and run start. Rollback requires unchanged migrations.');
    }
  } finally {
    for(const file of candidates) if(existsSync(path(file))) unlinkSync(path(file));
  }
}

function previousCheckpoint() {
  const raw=current('previous.json');
  if(raw===null) return null;
  try { return JSON.parse(raw); }
  catch { throw Error('Invalid rollback checkpoint. Restore the original metadata.'); }
}

export async function rollback(settings) {
  if(!existsSync(path('previous.json'))) throw Error('No previous upgrade checkpoint.');
  const prior=previousCheckpoint();
  const c=validate(config(settings));
  checkOverlay(c);
  prepareUpgrade(settings,read('compose.yaml'),asset('compose.yaml'));
  if(!prior.compatible || prior.project!==c.COMPOSE_PROJECT_NAME || prior.target!==c.AUTHROOK_IMAGE)
    throw Error('Incompatible rollback. Keep the current database and deploy a compatible forward fix.');
  const files=prior.snapshot;
  if(!files?.['.env'] || !prior.hashes) throw Error('Invalid rollback checkpoint.');
  for(const [name,digest] of Object.entries(prior.hashes))
    if(!['.env','compose.yaml','studio.yaml','studio.conf'].includes(name) || fingerprint(current(name))!==digest)
      throw Error('Project configuration changed. Refusing rollback.');
  const restored=validate(config(files['.env']));
  if(restored.AUTHROOK_IMAGE!==prior.prior || restored.COMPOSE_PROJECT_NAME!==c.COMPOSE_PROJECT_NAME)
    throw Error('Invalid rollback identity.');
  if(imageId(prior.prior,false)!==prior.priorId) throw Error('Previous image missing or changed. Restore its exact digest.');
  ensureImage(prior.prior);
  const active=stack(c);
  active.storage(true);
  active.db();
  if(active.schema()!==prior.schema) throw Error('Database migrations changed. Refusing rollback.');
  active.stop();
  transition({...files,'previous.json':prior.parent?JSON.stringify(prior.parent):null});
  await stack(restored).start({migrations:false});
  console.log('Previous image restored. Database, keys and revocations retained.');
}
