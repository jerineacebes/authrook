import { createHash, randomBytes } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { asset, checkPages, config, image, path, read, update, validate, write } from './project.js';
import { compatible, ensureImage, imageId, installStudio, stack } from './stack.js';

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
  const stock = [legacy,outbox,headless,studio].includes(hash);
  if (!stock && base !== template.replaceAll('\r\n','\n').trimEnd())
    throw Error('Custom Compose file. Review and merge the packaged template manually before upgrading.');
  if (!/^FERRULATCH_MAIL_KEY=/m.test(settings)) {
    if (hash!==legacy)
      throw Error('Missing mail key. Restore it from backup before upgrading the outbox.');
    settings += '\nFERRULATCH_MAIL_KEY=' + randomBytes(32).toString('base64url') + '\n';
  }
  return { settings, yaml: stock ? template.trimEnd() + subnet + '\n' : yaml };
}

export function plan(settings,flags) {
  const old=config(settings);
  const original=read('compose.yaml');
  const next=prepareUpgrade(settings,original,asset('compose.yaml'));
  const target=update(next.settings,{
    FERRULATCH_IMAGE:flags.image??image,
    PUBLIC_ORIGIN:flags.origin??old.PUBLIC_ORIGIN,
    FERRULATCH_VERIFY_PATH:flags['verify-path']??old.FERRULATCH_VERIFY_PATH??'/verify-email',
    FERRULATCH_RESET_PATH:flags['reset-path']??old.FERRULATCH_RESET_PATH??'/reset-password',
  });
  const c=validate(config(target));
  return {old,c,target,yaml:next.yaml,changed:target!==settings || next.yaml!==original};
}

export const notice='The first headless cutover invalidates outstanding legacy email links and pending enrollment. Request fresh links after upgrading.';

export async function upgrade(settings,flags,preflight) {
  const {old,c,target,yaml,changed}=plan(settings,flags);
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
  ensureImage(c.FERRULATCH_IMAGE);
  write('candidate.env',target);
  write('candidate.yaml',yaml);
  try {
    stack(c,'candidate.env','candidate.yaml').check();
    previous.db();
    const schema=previous.schema();
    if(/^5\|/m.test(schema) && old.PUBLIC_ORIGIN!==c.PUBLIC_ORIGIN)
      throw Error('Changing an existing headless origin requires a separate mail queue cutover.');
    const checkpoint={project:c.COMPOSE_PROJECT_NAME,prior:old.FERRULATCH_IMAGE,priorId,
      target:c.FERRULATCH_IMAGE,schema,
      compatible:!!priorId && compatible(priorId) && /^12\|[a-f0-9]+\|t$/m.test(schema) &&
        old.PUBLIC_ORIGIN===c.PUBLIC_ORIGIN && old.FERRULATCH_VERIFY_PATH===c.FERRULATCH_VERIFY_PATH &&
        old.FERRULATCH_RESET_PATH===c.FERRULATCH_RESET_PATH && read('compose.yaml')===yaml};
    previous.stop();
    write('previous.json',JSON.stringify(checkpoint));
    // Persist credentials and target before migration. A failed launch can
    // resume with start, without regenerating any key or reverting the DB.
    write('.env',target);
    write('compose.yaml',yaml);
    if(c.STUDIO_ENABLED==='yes') installStudio();
    try {
      await stack(c).start();
    } catch {
      throw Error('Upgrade incomplete. Check logs, repair the target and run start. Rollback requires unchanged migrations.');
    }
  } finally {
    unlinkSync(path('candidate.env'));
    unlinkSync(path('candidate.yaml'));
  }
}

export async function rollback(settings) {
  if(!existsSync(path('previous.json'))) throw Error('No previous upgrade checkpoint.');
  const prior=JSON.parse(read('previous.json'));
  const c=validate(config(settings));
  if(prepareUpgrade(settings,read('compose.yaml'),asset('compose.yaml')).yaml!==read('compose.yaml') ||
      !prior.compatible || prior.project!==c.COMPOSE_PROJECT_NAME || prior.target!==c.FERRULATCH_IMAGE)
    throw Error('Incompatible rollback. Keep the current database and deploy a compatible forward fix.');
  const next=update(settings,{FERRULATCH_IMAGE:prior.prior});
  validate(config(next));
  if(imageId(prior.prior,false)!==prior.priorId) throw Error('Previous image missing or changed. Restore its exact digest.');
  ensureImage(prior.prior);
  const current=stack(c);
  current.db();
  if(current.schema()!==prior.schema) throw Error('Database migrations changed. Refusing rollback.');
  current.stop();
  write('.env',next);
  await stack(config(next)).start({migrations:false});
  unlinkSync(path('previous.json'));
  console.log('Previous image restored. Database, keys and revocations retained.');
}
