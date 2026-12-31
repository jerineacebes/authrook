// Run against the application before the cutover, then through the new
// gateway before opening traffic. Never supply a real link or credential.
import { environment } from '../../packages/cli/identity.js';
const env=environment(process.env);
const { PUBLIC_ORIGIN: origin, FERRULATCH_VERIFY_PATH: verify, FERRULATCH_RESET_PATH: reset } = env;
if (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://'))
  throw Error('Set PUBLIC_ORIGIN to the exact HTTPS application origin.');
const paths=[verify,reset,...['FERRULATCH_VERIFY_ALTERNATES','FERRULATCH_RESET_ALTERNATES']
  .flatMap(key=>env[key]?env[key].split(','):[])];
for (const path of paths) {
  if (!path || path.length > 512 || !/^([/][a-zA-Z0-9_.~-]+)+$/.test(path) ||
      /^\/(api\/auth|metrics|health)(\/|$)/i.test(path) || new URL(path, origin).pathname !== path)
    throw Error('Set valid application paths outside Core.');
}
if (new Set(paths.map(p=>p.toLowerCase())).size!==paths.length) throw Error('Use distinct application paths.');
for (const path of paths) {
  const response = await fetch(origin + path, {
    redirect:'manual', credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  if (response.status !== 200 || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''))
    throw Error('Expected an HTML page at '+path+' without redirects, got HTTP '+response.status);
}
console.log('PASS approved application email pages returned HTML without redirects');
