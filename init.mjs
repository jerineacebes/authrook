import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const secret = () => randomBytes(32).toString('base64url');
const file = new URL('.env', import.meta.url);
if (process.argv[2] === '--add-mail-key') {
  if (!/^\s*FERRULATCH_MAIL_KEY\s*=/m.test(readFileSync(file,'utf8'))) {
    appendFileSync(file, '\nFERRULATCH_MAIL_KEY=' + secret() + '\n');
  }
  console.log('Local mail key configured. Existing credentials preserved.');
  process.exit(0);
}
const values = ['DB_PASSWORD=' + secret(), 'FERRULATCH_KEY=' + secret(), 'FERRULATCH_MAIL_KEY=' + secret()];
writeFileSync(file, values.join('\n') + '\n', {
  flag: 'wx',
  mode: 0o600,
});
console.log('Created local .env. Keep a private backup before using persistent accounts.');
