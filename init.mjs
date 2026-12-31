import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const secret = () => randomBytes(32).toString('base64url');
const file = new URL('.env', import.meta.url);
if(process.argv[2]==='--pin-project') {
  const settings=readFileSync(file,'utf8');
  const names=settings.match(/^[ \t]*(?:export[ \t]+)?COMPOSE_PROJECT_NAME[ \t]*=.*$/gm)??[];
  const prior=names[0]?.match(/^COMPOSE_PROJECT_NAME=([a-z0-9][a-z0-9_-]*)$/)?.[1];
  if(names.length!==1 || !prior)
    throw Error('Use a single literal COMPOSE_PROJECT_NAME assignment before pinning.');
  const project=process.argv[3]??prior;
  if(!/^[a-z0-9][a-z0-9_-]*$/.test(project) || prior!==project ||
      (process.env.COMPOSE_PROJECT_NAME && process.env.COMPOSE_PROJECT_NAME!==project))
    throw Error('Conflicting project names. Restore the original Compose project before continuing.');
  const volumes=execFileSync('docker',['volume','ls','--filter','label=com.docker.compose.volume=database',
    '--format','{{.Name}} {{.Label "com.docker.compose.project"}}'],{encoding:'utf8'}).trim().split(/\r?\n/);
  const volume=project+'_database';
  if(!volumes.includes(volume+' '+project))
    throw Error('Missing project database volume. Check the Docker context and restore the original project.');
  console.log('Verified pinned project '+project+' with volume '+volume+'. Keep the original .env and volume.');
  process.exit(0);
}
if(process.argv.length!==2) throw Error('Use node init.mjs or node init.mjs --pin-project [project].');
const project=process.env.COMPOSE_PROJECT_NAME??'authrook-'+randomBytes(8).toString('hex');
if(!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw Error('Set a valid COMPOSE_PROJECT_NAME.');
const values = ['COMPOSE_PROJECT_NAME='+project,'DB_PASSWORD=' + secret(), 'AUTHROOK_KEY=' + secret(), 'AUTHROOK_MAIL_KEY=' + secret()];
writeFileSync(file, values.join('\n') + '\n', {
  flag: 'wx',
  mode: 0o600,
});
console.log('Created local .env. Keep a private backup before using persistent accounts.');
