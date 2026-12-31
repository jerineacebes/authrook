#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve('.ferrulatch');
const file = join(root, '.env');
const template = new URL('compose.yaml', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url)));
const image = 'ghcr.io/jerineacebes/ferrulatch:' + version;
const help = `FerruLatch ${version} · local Docker Compose environment
  ferrulatch init [--port 8080] [--mail-port 8025] [--origin http://localhost:3000] [--subnet 10.234.10.0/24]
  ferrulatch start | status | logs | migrate | stop | upgrade
Run in your project root. Back up .ferrulatch/.env and your database before upgrades.`;

function initialize(flags) {
  const { values } = parseArgs({ args: flags, options: {
    port: { type: 'string', default: '8080' },
    'mail-port': { type: 'string', default: '8025' },
    origin: { type: 'string' },
    subnet: { type: 'string' },
  }});
  const web = Number(values.port), mail = Number(values['mail-port']);
  if (web === mail || ![web, mail].every(n => Number.isInteger(n) && n >= 1024 && n <= 65535))
    throw Error('Choose distinct ports from 1024 to 65535.');
  const origin = values.origin ?? 'http://localhost:' + web;
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || new URL(origin).origin !== origin)
    throw Error('Use an exact local HTTP origin without a trailing slash.');
  const subnet = values.subnet;
  if (subnet !== undefined && !/^10\.\d{1,3}\.\d{1,3}\.0\/24$/.test(subnet))
    throw Error('Use a free private 10.x.y.0/24 subnet.');
  const secret = () => randomBytes(32).toString('base64url');
  const settings = [
    'COMPOSE_PROJECT_NAME=ferrulatch-' + randomBytes(8).toString('hex'),
    'DB_PASSWORD=' + secret(), 'FERRULATCH_KEY=' + secret(),
    'AUTH_PORT=' + web, 'MAIL_PORT=' + mail, 'PUBLIC_ORIGIN=' + origin,
    'FERRULATCH_IMAGE=' + image, '',
  ];
  mkdirSync(root, { mode: 0o700 });
  const create = (name, contents) => writeFileSync(join(root, name), contents, { flag: 'wx', mode: 0o600 });
  create('.gitignore', '*\n');
  create('.env', settings.join('\n'));
  let yaml = readFileSync(template, 'utf8');
  if (subnet) yaml += '\nnetworks:\n  default:\n    ipam:\n      config:\n        - subnet: ' + subnet + '\n';
  create('compose.yaml', yaml);
  console.log('Created .ferrulatch. Keep its .env private. Run ferrulatch start.');
}

function manage(command) {
  const settings = readFileSync(file, 'utf8');
  const name = settings.match(/^COMPOSE_PROJECT_NAME=(ferrulatch-[a-f0-9]{16})$/m)?.[1];
  if (!name) throw Error('Invalid project settings.');
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(COMPOSE_|FERRULATCH_|AUTH_PORT$|MAIL_PORT$|DB_PASSWORD$|PUBLIC_ORIGIN$)/i.test(key)) delete env[key];
  }
  function compose(...args) {
    const result = spawnSync('docker', ['compose', '-p', name, '--env-file', file, '-f', join(root,'compose.yaml'), ...args],
      { cwd: root, env, shell: false, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error('Docker Compose failed. Check Docker and your project settings.');
  }
  switch (command) {
    case 'upgrade': {
      const current = settings.match(/^FERRULATCH_IMAGE=(.+)$/m)?.[1];
      if (!current) throw Error('Missing pinned image.');
      if (current === image) { console.log('Already pinned to ' + image); break; }
      env.FERRULATCH_IMAGE = image;
      compose('pull', 'auth');
      writeFileSync(file + '.new', settings.replace('FERRULATCH_IMAGE=' + current, 'FERRULATCH_IMAGE=' + image),
        { flag: 'wx', mode: 0o600 });
      renameSync(file + '.new', file);
      compose('up', '-d', '--wait');
      break;
    }
    case 'start': compose('up', '-d', '--wait'); break;
    case 'stop': compose('stop'); break;
    case 'status': compose('ps', '--all'); break;
    case 'logs': compose('logs', '--tail', '100', 'auth', 'migrate'); break;
    case 'migrate': compose('run', '--rm', 'migrate'); break;
  }
}

try {
  const [command = '--help', ...args] = process.argv.slice(2);
  if (command === '--version') console.log(version);
  else if (['help','--help','-h'].includes(command)) console.log(help);
  else if (command === 'init') initialize(args);
  else if (!args.length && ['start','status','logs','migrate','stop','upgrade'].includes(command)) manage(command);
  else throw Error(help);
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'Configuration already exists. No files overwritten.' : error.message);
  process.exitCode = 1;
}
