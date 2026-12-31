import { randomBytes, X509Certificate, createPrivateKey } from 'node:crypto';
import { chownSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

export const root=resolve('.ferrulatch');
export const path=name=>join(root,name);
export const read=name=>readFileSync(path(name),'utf8');
export const asset=name=>readFileSync(new URL(name,import.meta.url),'utf8');
export const secret=()=>randomBytes(32).toString('base64url');
export const version=JSON.parse(asset('package.json')).version;
export const image='ghcr.io/jerineacebes/ferrulatch:'+version;

export function write(name,contents,mode=0o600) {
  const temp=path(name+'.'+randomBytes(8).toString('hex'));
  writeFileSync(temp,contents,{flag:'wx',mode});
  renameSync(temp,path(name));
}

// Only generated, literal assignments. Reject ambiguous Compose interpolation
// so that preflight and the containers always use the same values.
export function config(settings) {
  const values=Object.create(null);
  for(const line of settings.split(/\r?\n/)) {
    if(!line.trim() || line.trimStart().startsWith('#')) continue;
    const pair=/^([A-Z][A-Z0-9_]*)=([^\s$#'"]+)$/.exec(line) ??
      /^(FERRULATCH_KEY)='(\[[^'$\\]+\])'$/.exec(line);
    if(!pair || Object.hasOwn(values,pair[1])) throw Error('Expected unique, literal assignments in .ferrulatch/.env.');
    values[pair[1]]=pair[2];
  }
  if(!/^ferrulatch-[a-f0-9]{16}$/.test(values.COMPOSE_PROJECT_NAME)) throw Error('Invalid project settings.');
  return values;
}

export function update(settings,fields) {
  for(const [key,value] of Object.entries(fields)) {
    if(value===undefined) continue;
    if(/[\r\n]/.test(value)) throw Error('Settings must be single-line values.');
    const pattern=new RegExp('^'+key+'=.*$','m');
    settings=pattern.test(settings)?settings.replace(pattern,()=>key+'='+value):settings.trimEnd()+'\n'+key+'='+value+'\n';
  }
  return settings;
}

export function validate(c) {
  const ports=[c.AUTH_PORT,c.MAIL_PORT];
  if(c.STUDIO_PORT) ports.push(c.STUDIO_PORT);
  if(c.DEMO_PORT!==undefined) {
    ports.push(c.DEMO_PORT);
    if(c.PUBLIC_ORIGIN!=='http://localhost:'+c.DEMO_PORT || c.FERRULATCH_VERIFY_PATH!=='/verify-email' ||
        c.FERRULATCH_RESET_PATH!=='/reset-password') throw Error('Demo origin or email paths changed.');
  }
  if(new Set(ports).size!==ports.length || !ports.every(v=>/^[1-9]\d{3,4}$/.test(v) && +v>=1024 && +v<=65535))
    throw Error('Choose distinct ports from 1024 to 65535.');
  const origin=c.PUBLIC_ORIGIN;
  if(!/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin) ||
      Number(origin.split(':')[2]??80)>65535 || new URL(origin).origin!==origin)
    throw Error('Use an exact local HTTP origin without a trailing slash.');
  const paths=[c.FERRULATCH_VERIFY_PATH,c.FERRULATCH_RESET_PATH];
  if(paths.some(p=>!p || p.length>512 || !/^(\/[a-zA-Z0-9_.~-]+)+$/.test(p) ||
      /^\/(api\/auth|metrics|health)(\/|$)/i.test(p) || new URL(p,origin).pathname!==p) ||
      paths[0].toLowerCase()===paths[1].toLowerCase())
    throw Error('Choose two distinct application paths outside Core. Use --verify-path and --reset-path.');
  if(!/^[a-z0-9][a-z0-9._:/-]*(?::[\w.-]+|@sha256:[a-f0-9]{64})$/.test(c.FERRULATCH_IMAGE) ||
     c.FERRULATCH_IMAGE.endsWith(':latest')) throw Error('Use an explicit versioned image tag or digest.');
  if(c.STUDIO_ENABLED && !['yes','no'].includes(c.STUDIO_ENABLED)) throw Error('Invalid Studio setting.');
  const keys=c.FERRULATCH_MAIL_KEY?.split(',')??[];
  if(!keys.length) throw Error('Missing mail key.');
  if(c.FERRULATCH_KEY?.startsWith('[')) {
    try {
      const ring=JSON.parse(c.FERRULATCH_KEY);
      if(!ring.length || new Set(ring.map(entry=>entry.id)).size!==ring.length) throw Error();
      for(const entry of ring) {
        if(!Number.isInteger(entry.id) || entry.id<=0 || entry.id>2147483647 || Object.keys(entry).length!==2)
          throw Error();
        keys.push(entry.key);
      }
    } catch { throw Error('Invalid MFA keyring. Check version IDs and key material.'); }
  } else keys.push(c.FERRULATCH_KEY);
  if(c.STUDIO_ENABLED==='yes') {
    if(!c.STUDIO_PORT || !/^[\w-]{43}$/.test(c.STUDIO_DB_PASSWORD)) throw Error('Missing Studio settings.');
    keys.push(c.FERRULATCH_ADMIN_KEY,c.STUDIO_DB_PASSWORD);
  }
  if(!/^[\w-]+$/.test(c.DB_PASSWORD) || !c.DB_PASSWORD || new Set(keys).size!==keys.length ||
      keys.some(k=>typeof k!=='string' || !/^[\w-]{43}$/.test(k) || Buffer.from(k,'base64url').toString('base64url')!==k))
    throw Error('Missing or invalid project credentials. Restore the original independent keys.');
  return c;
}

export async function checkPages(c) {
  for(const page of [c.FERRULATCH_VERIFY_PATH,c.FERRULATCH_RESET_PATH]) {
    const url=c.PUBLIC_ORIGIN+page;
    const res=await fetch(url,{redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(8000)})
      .catch(()=>null);
    await res?.body?.cancel();
    if(res?.status!==200 || !/^text\/html(?:\s*;|$)/i.test(res.headers.get('content-type')??''))
      throw Error('Expected an application HTML page without redirects at '+url+'. Start the application before upgrading.');
  }
  console.log('Verified both application email pages.');
}

export function initialize(flags) {
  const subnet=flags.subnet;
  if(subnet!==undefined && (!/^10\.\d{1,3}\.\d{1,3}\.0\/24$/.test(subnet) ||
      subnet.split('.').slice(1,3).some(n=>String(+n)!==n || +n>255)))
    throw Error('Use a free private 10.x.y.0/24 subnet.');
  const web=flags.port??'8080';
  const settings=update('',{
    COMPOSE_PROJECT_NAME:'ferrulatch-'+randomBytes(8).toString('hex'),
    DB_PASSWORD:secret(),FERRULATCH_KEY:secret(),FERRULATCH_MAIL_KEY:secret(),
    AUTH_PORT:web,MAIL_PORT:flags['mail-port']??'8025',PUBLIC_ORIGIN:flags.origin??'http://localhost:'+web,
    FERRULATCH_VERIFY_PATH:flags['verify-path']??'/verify-email',
    FERRULATCH_RESET_PATH:flags['reset-path']??'/reset-password',
    FERRULATCH_IMAGE:flags.image??image,
  }).trimStart();
  const candidate=config(settings);
  validate({...candidate,STUDIO_PORT:flags['studio-port'],DEMO_PORT:flags['demo-port']});
  mkdirSync(root,{mode:0o700});
  write('.gitignore','*\n');
  write('.env',settings);
  let yaml=asset('compose.yaml');
  if(subnet) yaml+='\nnetworks:\n  default:\n    ipam:\n      config:\n        - subnet: '+subnet+'\n';
  write('compose.yaml',yaml);
  console.log('Created .ferrulatch. Keep its .env private.'+(flags['demo-port'] || flags['studio-port']?'':' Run ferrulatch start.'));
}

export function configureStudio(settings,flags) {
  if(Boolean(flags.cert)!==Boolean(flags.key)) throw Error('Provide both --cert and --key.');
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
    FERRULATCH_ADMIN_KEY:current.FERRULATCH_ADMIN_KEY??secret(),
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
