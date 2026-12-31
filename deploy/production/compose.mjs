// Run with exported settings or node --env-file=... to make conflicts visible
// before Compose interpolation. No credentials are copied to command arguments.
import { spawnSync } from 'node:child_process';
import { environment } from '../../packages/cli/identity.js';

const args=process.argv.slice(2);
if(args.some(arg=>arg==='--env-file' || arg.startsWith('--env-file=')) || process.env.COMPOSE_ENV_FILES)
  throw Error('Load the settings with node --env-file before invoking the Compose adapter.');
const env=environment(process.env);
env.COMPOSE_DISABLE_ENV_FILE='true';
const result=spawnSync('docker',['compose',...args],{stdio:'inherit',env});
if(result.error) throw Error('Unable to launch Docker Compose.');
process.exitCode=result.status??1;
