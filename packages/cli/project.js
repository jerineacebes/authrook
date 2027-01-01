import { randomBytes, X509Certificate, createPrivateKey } from 'node:crypto';
import { lstatSync, chownSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

export const root=resolve('.authrook');

// Resolve before writing anything, including operation.lock. Never initialize
// beside an interrupted installation or follow a symlink into another project.
export function discover() {
  if(!lstatSync(root,{throwIfNoEntry:false})) return false;
  const regular=name=>lstatSync(path(name),{throwIfNoEntry:false})?.isFile();
  if(!lstatSync(root).isDirectory() || !regular('.env') || !regular('compose.yaml'))
    throw Error('Incomplete project. Restore the original settings and Compose file from backup.');
  return true;
}
export const path=name=>join(root,name);
export const read=name=>readFileSync(path(name),'utf8');
export const asset=name=>readFileSync(new URL(name,import.meta.url),'utf8');
export const secret=()=>randomBytes(32).toString('base64url');
export const version=JSON.parse(asset('package.json')).version;
export const image='ghcr.io/jerineacebes/authrook:'+version;

export function write(name,contents,mode=0o600) {
  const temp=path(name+'.'+randomBytes(8).toString('hex'));
  writeFileSync(temp,contents,{flag:'wx',mode,flush:true});
  renameSync(temp,path(name));
}

// Only generated, literal assignments. Reject ambiguous Compose interpolation
// so that preflight and the containers always use the same values.
export function config(settings) {
  const values=Object.create(null);
  for(const line of settings.split(/\r?\n/)) {
    if(!line.trim() || line.trimStart().startsWith('#')) continue;
    const pair=/^(AUTHROOK_(?:VERIFY|RESET)_ALTERNATES)=()$/.exec(line) ??
      /^([A-Z][A-Z0-9_]*)=([^\s$#'"]+)$/.exec(line) ??
      /^(AUTHROOK_KEY)='(\[[^'$\\]+\])'$/.exec(line);
    if(!pair) throw Error('Expected unique, literal assignments in the project settings.');
    if(Object.hasOwn(values,pair[1])) throw Error('Expected unique settings.');
    values[pair[1]]=pair[2];
  }
  if(!/^authrook-[a-f0-9]{16}$/.test(values.COMPOSE_PROJECT_NAME))
    throw Error('Invalid project settings.');
  if((values.AUTHROOK_ENV??'development')!=='development') throw Error('Use the production deployment profile for production.');
  for(const key of ['AUTHROOK_KEY','AUTHROOK_MAIL_KEY','AUTHROOK_ADMIN_KEY']) {
    if(!(key+'_FILE' in values)) continue;
    if(key in values) throw Error('Set exactly one key or key file.');
    try {
      const value=readFileSync(resolve(root,values[key+'_FILE']),'utf8').replace(/[\r\n]+$/,'');
      if(!value || /[\r\n]/.test(value)) throw Error();
      values[key]=value;
    } catch { throw Error('Restore the original project key file.'); }
  }
  return values;
}

export function update(settings,fields) {
  for(const [key,value] of Object.entries(fields)) {
    if(value===undefined) continue;
    if(/[\r\n]/.test(value)) throw Error('Settings must be single-line values.');
    const pattern=new RegExp('^'+key+'=.*$','m');
    const line=key+'='+value;
    settings=pattern.test(settings)?settings.replace(pattern,()=>line):settings.trimEnd()+'\n'+line+'\n';
  }
  return settings;
}

function pagePaths(c) {
  return [c.AUTHROOK_VERIFY_PATH,c.AUTHROOK_RESET_PATH,
    ...[c.AUTHROOK_VERIFY_ALTERNATES,c.AUTHROOK_RESET_ALTERNATES].flatMap(s=>s?s.split(','):[])];
}

export function validateOptions(c) {
  const ports=[c.AUTH_PORT,c.MAIL_PORT];
  if(c.STUDIO_PORT) ports.push(c.STUDIO_PORT);
  if(c.DEMO_PORT!==undefined) {
    ports.push(c.DEMO_PORT);
    if(c.PUBLIC_ORIGIN!=='http://localhost:'+c.DEMO_PORT || c.AUTHROOK_VERIFY_PATH!=='/verify-email' ||
        c.AUTHROOK_RESET_PATH!=='/reset-password') throw Error('Demo origin or email paths changed.');
  }
  if(new Set(ports).size!==ports.length || !ports.every(v=>/^[1-9]\d{3,4}$/.test(v) && +v>=1024 && +v<=65535))
    throw Error('Choose distinct ports from 1024 to 65535.');
  const origin=c.PUBLIC_ORIGIN;
  if(!/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin) ||
      Number(origin.split(':')[2]??80)>65535 || new URL(origin).origin!==origin)
    throw Error('Use an exact local HTTP origin without a trailing slash.');
  const paths=pagePaths(c);
  if(paths.some(p=>!p || p.length>512 || !/^(\/[a-zA-Z0-9_.~-]+)+$/.test(p) ||
      /^\/(api\/auth|metrics|health)(\/|$)/i.test(p) || new URL(p,origin).pathname!==p) ||
      new Set(paths.map(p=>p.toLowerCase())).size!==paths.length)
    throw Error('Choose two distinct application paths outside Core. Use --verify-path and --reset-path.');
  if(!/^[a-z0-9][a-z0-9._:/-]*(?::[\w.-]+|@sha256:[a-f0-9]{64})$/.test(c.AUTHROOK_IMAGE) ||
     c.AUTHROOK_IMAGE.endsWith(':latest')) throw Error('Use an explicit versioned image tag or digest.');
  if(c.STUDIO_ENABLED && !['yes','no'].includes(c.STUDIO_ENABLED)) throw Error('Invalid Studio setting.');
}

export function validate(c) {
  validateOptions(c);
  const keys=c.AUTHROOK_MAIL_KEY?.split(',')??[];
  if(!keys.length) throw Error('Missing mail key.');
  if(c.AUTHROOK_KEY?.startsWith('[')) {
    try {
      const ring=JSON.parse(c.AUTHROOK_KEY);
      if(!ring.length || new Set(ring.map(entry=>entry.id)).size!==ring.length) throw Error();
      for(const entry of ring) {
        if(!Number.isInteger(entry.id) || entry.id<=0 || entry.id>2147483647 || Object.keys(entry).length!==2)
          throw Error();
        keys.push(entry.key);
      }
    } catch { throw Error('Invalid MFA keyring. Check version IDs and key material.'); }
  } else keys.push(c.AUTHROOK_KEY);
  if(c.STUDIO_ENABLED==='yes') {
    if(!c.STUDIO_PORT || !/^[\w-]{43}$/.test(c.STUDIO_DB_PASSWORD)) throw Error('Missing Studio settings.');
    keys.push(c.AUTHROOK_ADMIN_KEY,c.STUDIO_DB_PASSWORD);
  }
  if(!/^[\w-]+$/.test(c.DB_PASSWORD) || !c.DB_PASSWORD || new Set(keys).size!==keys.length ||
      keys.some(k=>typeof k!=='string' || !/^[\w-]{43}$/.test(k) || Buffer.from(k,'base64url').toString('base64url')!==k))
    throw Error('Missing or invalid project credentials. Restore the original independent keys.');
  return c;
}

export async function checkPages(c) {
  for(const page of pagePaths(c)) {
    const url=c.PUBLIC_ORIGIN+page;
    const res=await fetch(url,{redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(8000)})
      .catch(()=>null);
    await res?.body?.cancel();
    if(res?.status!==200 || !/^text\/html(?:\s*;|$)/i.test(res.headers.get('content-type')??''))
      throw Error('Expected an application HTML page without redirects at '+url+'. Start the application before upgrading.');
  }
  console.log('Verified application email pages.');
}

export function validateSubnet(subnet) {
  if(subnet!==undefined && (!/^10\.\d{1,3}\.\d{1,3}\.0\/24$/.test(subnet) ||
      subnet.split('.').slice(1,3).some(n=>String(+n)!==n || +n>255)))
    throw Error('Use a free private 10.x.y.0/24 subnet.');
}

export function projectOptions(flags) {
  const web=flags.port??'8080';
  return {
    AUTH_PORT:web,MAIL_PORT:flags['mail-port']??'8025',PUBLIC_ORIGIN:flags.origin??'http://localhost:'+web,
    AUTHROOK_VERIFY_PATH:flags['verify-path']??'/verify-email',
    AUTHROOK_RESET_PATH:flags['reset-path']??'/reset-password',
    AUTHROOK_IMAGE:flags.image??image,
  };
}

export function initialize(flags,{quiet=false}={}) {
  if(discover()) throw Error('Configuration already exists. No files overwritten.');
  const subnet=flags.subnet;
  validateSubnet(subnet);
  const settings=update('',{
    COMPOSE_PROJECT_NAME:'authrook-'+randomBytes(8).toString('hex'),
    DB_PASSWORD:secret(),AUTHROOK_KEY:secret(),AUTHROOK_MAIL_KEY:secret(),
    ...projectOptions(flags),
  }).trimStart();
  const candidate=config(settings);
  validate({...candidate,STUDIO_PORT:flags['studio-port'],DEMO_PORT:flags['demo-port']});
  mkdirSync(root,{mode:0o700});
  write('.gitignore','*\n');
  write('.env',settings);
  let yaml=asset('compose.yaml');
  if(subnet) yaml+='\nnetworks:\n  default:\n    ipam:\n      config:\n        - subnet: '+subnet+'\n';
  write('compose.yaml',yaml);
  if(!quiet) console.log('Created .authrook. Keep its .env private.'+(flags['demo-port'] || flags['studio-port']?'':' Run authrook start.'));
}

export function configureStudio(settings,flags) {
  if(Boolean(flags.cert)!==Boolean(flags.key)) throw Error('Provide both --cert and --key.');
  const prior=config(settings);
  if((prior.STUDIO_PORT || prior.STUDIO_ENABLED) && (!prior.AUTHROOK_ADMIN_KEY || !prior.STUDIO_DB_PASSWORD))
    throw Error('Restore the original Studio credentials before continuing.');
  if(!flags.cert && !existsSync(path('tls/cert.pem'))) throw Error('Supply --cert and --key for studio.localhost.');
  const cert=readFileSync(flags.cert??path('tls/cert.pem'));
  const key=readFileSync(flags.key??path('tls/key.pem'));
  try {
    const x=new X509Certificate(cert);
    if(!x.checkHost('studio.localhost',{subject:'never',wildcards:false}) ||
        !x.checkPrivateKey(createPrivateKey({key,passphrase:''})) ||
        Date.parse(x.validFrom)>Date.now() || Date.parse(x.validTo)<=Date.now()) throw Error();
  } catch { throw Error('Use a current studio.localhost PEM certificate and matching unencrypted PEM key.'); }
  const current=config(settings);
  const next=update(settings,{
    STUDIO_PORT:flags.port??current.STUDIO_PORT??'9443',STUDIO_ENABLED:'yes',
    AUTHROOK_ADMIN_KEY:current.AUTHROOK_ADMIN_KEY===undefined?secret():undefined,
    STUDIO_DB_PASSWORD:current.STUDIO_DB_PASSWORD??secret(),
  });
  validate(config(next));
  if(flags.cert) {
    // The gateway mounts only tls. The project parent is private.
    mkdirSync(path('tls'),{recursive:true,mode:0o755});
    write('tls/cert.pem',cert,0o644);
    write('tls/key.pem',key);
    if(process.getuid?.()===0) chownSync(path('tls/key.pem'),101,101);
  }
  return next;
}
