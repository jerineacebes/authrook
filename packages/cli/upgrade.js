import { createHash, randomBytes } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { asset, checkPages, config, image, path, read, update, validate, write } from './project.js';
import { compatible, ensureImage, imageId, studioOverlay, stack } from './stack.js';

import { current, fingerprint, transition } from './journal.js';

const schema12='4dfbe6211cabee1bff4f18f06750cf0d8bac8c50566f8e5c610b0b14f21e8872';
const priorStudio='8c97a21168410d462ca3f6e6b5e021902399296054d6c61a855021579bde07de';
export const isSchema12=yaml=>fingerprint(normalize(yaml).replace(/\n+networks:[\s\S]*$/,''))===schema12;
const normalize=text=>text.replaceAll('\r\n','\n').trimEnd();

export function checkOverlay(c) {
  if(c.DEMO_PORT && (normalize(read('demo.yaml'))!==normalize(asset('demo.yaml')) ||
      normalize(read('demo.conf'))!==normalize(asset('demo.conf').replaceAll('DEMO_PORT',c.DEMO_PORT))))
    throw Error('Custom demo overlay. Review the project before upgrading.');
  if(c.STUDIO_ENABLED!=='yes') return;
  const overlay=normalize(read('studio.yaml')).replace(/user: "\d+:101"/,'user: "101:101"')
    .replace(/(io\.ferrulatch\.local-gateway: ")[a-f0-9]{64}"/,'$1LOCAL_GATEWAY_REVISION"');
  if((overlay!==normalize(asset('studio.yaml')) && fingerprint(overlay)!==priorStudio) ||
      normalize(read('studio.conf'))!==normalize(asset('studio.conf')))
    throw Error('Custom Studio overlay. Review the project before upgrading.');
}

// Fingerprint of the original CLI template, excluding its optional --subnet block.
const legacy = 'fefc7e127eec5f6f868b26ce3af64e29b8b1ef4a5ebe6559c8199768a9f05356';

export function prepareUpgrade(settings, yaml, template) {
  const normalized = yaml.replaceAll('\r\n', '\n').trimEnd();
  const subnet = normalized.match(/\n+networks:\n  default:\n    ipam:\n      config:\n        - subnet: 10\.\d{1,3}\.\d{1,3}\.0\/24$/)?.[0] ?? '';
  const base = normalized.slice(0, normalized.length - subnet.length);
  const outbox = 'a828a5330d2eaca0e1a320706bcd91069d4874a66960560a45071a0e847a5775';
  const headless = '15b5dfdcbd1b0a4e9c0e181ebc5db75579a4f9759578cb6955ed63bb318ecc57';
  const hash = createHash('sha256').update(base).digest('hex');
  const studio = '7b07cdc47c99cb7cd2eda25dab99ae248287832030f9b6891a0922c626980dad';
  const stock = [legacy,outbox,headless,studio,schema12].includes(hash) && base!==normalize(template);
  if (!stock && base !== template.replaceAll('\r\n','\n').trimEnd())
    throw Error('Custom Compose file. Review and merge the packaged template manually before upgrading.');
  if (!/^(?:AUTHROOK|FERRULATCH)_MAIL_KEY(?:_FILE)?=/m.test(settings)) {
    if (hash!==legacy)
      throw Error('Missing mail key. Restore it from backup before upgrading the outbox.');
    settings += '\nFERRULATCH_MAIL_KEY=' + randomBytes(32).toString('base64url') + '\n';
  }
  return { settings, yaml: stock ? template.trimEnd() + subnet + '\n' : yaml };
}

export function plan(settings,flags) {
  const old=config(settings);
  checkOverlay(old);
  const original=read('compose.yaml');
  const next=prepareUpgrade(settings,original,asset('compose.yaml'));
  const target=update(next.settings,{
    FERRULATCH_COOKIE_PROFILE:old.FERRULATCH_COOKIE_PROFILE??'ferrulatch',
    FERRULATCH_IMAGE:flags.image??image,
    PUBLIC_ORIGIN:flags.origin??old.PUBLIC_ORIGIN,
    FERRULATCH_VERIFY_PATH:flags['verify-path']??old.FERRULATCH_VERIFY_PATH??'/verify-email',
    FERRULATCH_RESET_PATH:flags['reset-path']??old.FERRULATCH_RESET_PATH??'/reset-password',
  });
  const c=validate(config(target));
  const files={'.env':target,'compose.yaml':next.yaml};
  if(c.STUDIO_ENABLED==='yes') {
    files['studio.yaml']=studioOverlay();
    files['studio.conf']=asset('studio.conf');
  }
  return {old,c,files,changed:Object.entries(files).some(([name,value])=>value!==read(name))};
}

export const notice='The first headless cutover invalidates outstanding legacy email links and pending enrollment. Request fresh links after upgrading.';

export async function upgrade(settings,flags,preflight) {
  const {old,c,files,changed}=plan(settings,flags);
  console.log(notice);
  await checkPages(c);
  if(preflight) return;
  if(!changed) {
    console.log('Already pinned to '+c.FERRULATCH_IMAGE+'. Checking services.');
    return stack(c).start();
  }
  // Validate the candidate and resolve the image before draining the old stack.
  const previous=stack(old);
  const priorId=previous.deployedImage();
  ensureImage(c.FERRULATCH_IMAGE,c.FERRULATCH_COOKIE_PROFILE);
  const candidates=['candidate.env','candidate.yaml','candidate-studio.yaml'];
  try {
    write(candidates[0],files['.env']);
    write(candidates[1],files['compose.yaml']);
    if(files['studio.yaml']) write(candidates[2],files['studio.yaml']);
    stack(c,...candidates).check();
    previous.storage(true);
    previous.db();
    const schema=previous.schema();
    if(/^5\|/m.test(schema) && old.PUBLIC_ORIGIN!==c.PUBLIC_ORIGIN)
      throw Error('Changing an existing headless origin requires a separate mail queue cutover.');
    const snapshot=Object.fromEntries(Object.keys(files).map(name=>[name,read(name)]));
    const hashes=Object.fromEntries(Object.entries(files).map(([name,value])=>[name,fingerprint(value)]));
    const checkpoint={snapshot,hashes,parent:previousCheckpoint(),project:c.COMPOSE_PROJECT_NAME,prior:old.FERRULATCH_IMAGE,priorId,
      target:c.FERRULATCH_IMAGE,schema,
      compatible:!!priorId && compatible(priorId) && /^12\|[a-f0-9]+\|t$/m.test(schema) &&
        old.PUBLIC_ORIGIN===c.PUBLIC_ORIGIN && old.FERRULATCH_VERIFY_PATH===c.FERRULATCH_VERIFY_PATH &&
        old.FERRULATCH_RESET_PATH===c.FERRULATCH_RESET_PATH &&
        (old.FERRULATCH_COOKIE_PROFILE??'ferrulatch')===c.FERRULATCH_COOKIE_PROFILE};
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
  if(!prior.compatible || prior.project!==c.COMPOSE_PROJECT_NAME || prior.target!==c.FERRULATCH_IMAGE)
    throw Error('Incompatible rollback. Keep the current database and deploy a compatible forward fix.');
  const files=prior.snapshot??{'.env':update(settings,{FERRULATCH_IMAGE:prior.prior})};
  for(const [name,digest] of Object.entries(prior.hashes??{}))
    if(!['.env','compose.yaml','studio.yaml','studio.conf'].includes(name) || fingerprint(current(name))!==digest)
      throw Error('Project configuration changed. Refusing rollback.');
  const restored=validate(config(files['.env']));
  if(restored.FERRULATCH_IMAGE!==prior.prior || restored.COMPOSE_PROJECT_NAME!==c.COMPOSE_PROJECT_NAME ||
      (restored.FERRULATCH_COOKIE_PROFILE??'ferrulatch')!==(c.FERRULATCH_COOKIE_PROFILE??'ferrulatch'))
    throw Error('Invalid rollback identity.');
  if(imageId(prior.prior,false)!==prior.priorId) throw Error('Previous image missing or changed. Restore its exact digest.');
  ensureImage(prior.prior,restored.FERRULATCH_COOKIE_PROFILE);
  const active=stack(c);
  active.storage(true);
  active.db();
  if(active.schema()!==prior.schema) throw Error('Database migrations changed. Refusing rollback.');
  active.stop();
  transition({...files,'previous.json':prior.parent?JSON.stringify(prior.parent):null});
  await stack(restored).start({migrations:false});
  console.log('Previous image restored. Database, keys and revocations retained.');
}
