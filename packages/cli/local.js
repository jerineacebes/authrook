import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { asset, config, configureStudio, path, read, update, validate, write } from './project.js';

// Do not install a CA or mount a developer's CA directory in Docker.
function generate(dir) {
  const cert=join(dir,'cert.pem'), key=join(dir,'key.pem');
  const ca=spawnSync('mkcert',['-CAROOT'],{encoding:'utf8'});
  const root=ca.stdout?.trim();
  if(ca.status===0 && root && ['rootCA.pem','rootCA-key.pem'].every(f=>existsSync(join(root,f)))) {
    const result=spawnSync('mkcert',['-cert-file',cert,'-key-file',key,'studio.localhost']);
    if(result.status!==0) throw Error('mkcert could not issue a certificate. Check the local CA or supply --cert and --key.');
    return {cert,key,kind:'mkcert'};
  }
  const result=spawnSync('docker',['run','--rm','--network','none','--read-only','--cap-drop','ALL',
    ...((process.getuid?.()??0)>0?['--user',process.getuid()+':'+process.getgid()]:[]),
    '-v',dir+':/out','-w','/out',
    'rust:1.96-bookworm@sha256:a339861ae23e9abb272cea45dfafde21760d2ce6577a70f8a926153677902663',
    'openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','30','-subj','/CN=studio.localhost',
    '-addext','subjectAltName=DNS:studio.localhost','-addext','basicConstraints=critical,CA:FALSE',
    '-keyout','key.pem','-out','cert.pem']);
  if(result.status!==0) throw Error('Could not generate local TLS with Docker. Configure mkcert or supply --cert and --key.');
  return {cert,key,kind:'self-signed'};
}

export function localStudio(settings,flags={}) {
  const c=config(settings);
  if(flags.cert!==undefined || flags.key!==undefined) {
    if(!flags.cert || !flags.key) throw Error('Provide both --cert and --key.');
    return update(configureStudio(settings,flags),{STUDIO_TLS:'custom'});
  }
  const present=existsSync(path('tls/cert.pem')) || existsSync(path('tls/key.pem'));
  const generated=['mkcert','self-signed'].includes(c.STUDIO_TLS);
  if(present && (!generated || Date.parse(new X509Certificate(read('tls/cert.pem')).validTo)>Date.now()+86400000))
    return configureStudio(settings,flags);
  if(!present && c.STUDIO_PORT && !generated) throw Error('Restore the custom Studio TLS files or provide --cert and --key.');
  const dir=mkdtempSync(path('generate-'));
  try {
    const pair=generate(dir);
    return update(configureStudio(settings,{...flags,...pair}),{STUDIO_TLS:pair.kind});
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export function demoSettings(settings,port) {
  const c=config(settings);
  const value=port??c.DEMO_PORT??'3000';
  if(c.PUBLIC_ORIGIN!=='http://localhost:'+value || c.AUTHROOK_VERIFY_PATH!=='/verify-email' ||
      c.AUTHROOK_RESET_PATH!=='/reset-password')
    throw Error('The demo needs its own localhost origin and default email paths. Use a fresh project directory.');
  const next=update(settings,{DEMO_PORT:value});
  validate(config(next));
  return next;
}

export function installPages(folder,files) {
  mkdirSync(path(folder),{recursive:true,mode:0o755});
  for(const file of files) write(folder+'/'+file,asset('local/'+file),0o644);
}

export function installDemo(c) {
  installPages('demo',['app.mjs','style.css']);
  for(const name of ['authrook-black.svg','favicon.svg']) {
    const bundled=existsSync(new URL('local/'+name,import.meta.url));
    write('demo/'+name,asset((bundled?'local/':'../../brand/')+name),0o644);
  }
  const sdk=existsSync(new URL('local/sdk.mjs',import.meta.url))?'local/sdk.mjs':'../client/index.js';
  write('demo/sdk.mjs',asset(sdk),0o644);
  write('demo/index.html',asset('local/index.html')
    .replaceAll('MAIL_PORT',c.MAIL_PORT)
    .replace('STUDIO_LINK',c.STUDIO_ENABLED==='yes'?
      '<a href="https://studio.localhost:'+c.STUDIO_PORT+'" target="_blank" rel="noreferrer">Studio ↗</a>':''),0o644);
  write('demo.conf',asset('demo.conf').replaceAll('DEMO_PORT',c.DEMO_PORT),0o644);
  write('demo.yaml',asset('demo.yaml'));
}
