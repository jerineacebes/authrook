import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const secret = () => randomBytes(32).toString('base64url');
const values = ['DB_PASSWORD=' + secret(), 'FERRULATCH_KEY=' + secret()];
writeFileSync(new URL('.env', import.meta.url), values.join('\n') + '\n', {
  flag: 'wx',
  mode: 0o600,
});
console.log('Created local .env. Keep a private backup before using persistent accounts.');
