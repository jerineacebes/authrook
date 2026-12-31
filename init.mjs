import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const secret = () => randomBytes(32).toString('base64url');
const file = new URL('.env', import.meta.url);
const derived=basename(dirname(fileURLToPath(file))).toLowerCase().replace(/[^a-z0-9_-]/g,'').replace(/^[-_]+/,'');
if(process.argv[2]==='--pin-project') {
  const settings=readFileSync(file,'utf8');
  const names=settings.match(/^[ \t]*(?:export[ \t]+)?COMPOSE_PROJECT_NAME[ \t]*=.*$/gm)??[];
  const prior=names[0]?.match(/^COMPOSE_PROJECT_NAME=([a-z0-9][a-z0-9_-]*)$/)?.[1];
  if(names.length>1 || (names.length && !prior))
    throw Error('Use a single literal COMPOSE_PROJECT_NAME assignment before pinning.');
  const project=process.argv[3]??prior??derived;
  if(!/^[a-z0-9][a-z0-9_-]*$/.test(project) || (prior && prior!==project) ||
      (process.env.COMPOSE_PROJECT_NAME && process.env.COMPOSE_PROJECT_NAME!==project))
    throw Error('Conflicting project names. Restore the original Compose project before continuing.');
  const volumes=execFileSync('docker',['volume','ls','--filter','label=com.docker.compose.volume=database',
    '--format','{{.Name}} {{.Label "com.docker.compose.project"}}'],{encoding:'utf8'}).trim().split(/\r?\n/);
  const volume=project+'_database';
  if((!prior && !process.argv[3] && volumes.length!==1) || !volumes.includes(volume+' '+project))
    throw Error('Identify the original database volume and run node init.mjs --pin-project <original-project>.');
  if(!prior) appendFileSync(file,'\nCOMPOSE_PROJECT_NAME='+project+'\n');
  console.log('Pinned project '+project+' with volume '+volume+'. Keep the original .env and volume.');
  process.exit(0);
}
if (process.argv[2] === '--add-mail-key') {
  if (!/^\s*(?:AUTHROOK|FERRULATCH)_MAIL_KEY(?:_FILE)?\s*=/m.test(readFileSync(file,'utf8'))) {
    appendFileSync(file, '\nFERRULATCH_MAIL_KEY=' + secret() + '\n');
  }
  console.log('Local mail key configured. Existing credentials preserved.');
  process.exit(0);
}
const project=process.env.COMPOSE_PROJECT_NAME??derived;
if(!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw Error('Set a valid COMPOSE_PROJECT_NAME.');
const values = ['COMPOSE_PROJECT_NAME='+project,'FERRULATCH_COOKIE_PROFILE=ferrulatch','DB_PASSWORD=' + secret(), 'FERRULATCH_KEY=' + secret(), 'FERRULATCH_MAIL_KEY=' + secret()];
writeFileSync(file, values.join('\n') + '\n', {
  flag: 'wx',
  mode: 0o600,
});
console.log('Created local .env. Keep a private backup before using persistent accounts.');
