// Verify both release profiles from the archive in a clean directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const {version}=JSON.parse(readFileSync('packages/cli/package.json'));
const cwd=mkdtempSync(join(tmpdir(),'ferrulatch-bundle-'));
try {
  execFileSync('tar',['-xzf',resolve('dist/ferrulatch-deployment-'+version+'.tgz'),'-C',cwd]);
  for(const folder of ['migrations','deploy/production']) {
    for(const name of readdirSync(folder).filter(f=>/\.(sql|yaml|mjs|md|conf)$/.test(f))) {
      const file=join(folder,name);
      assert.ok(readFileSync(join(cwd,file)).equals(readFileSync(file)),file);
    }
  }
  function profile(studio) {
    const env={...process.env,FERRULATCH_IMAGE:'ferrulatch:fixture',FERRULATCH_APP_DIR:cwd,
      FERRULATCH_SECRET_DIR:cwd,PUBLIC_ORIGIN:'https://app.example.test',PEER_POST_LIMIT:'200',
      FERRULATCH_VERIFY_PATH:'/activate',FERRULATCH_RESET_PATH:'/reset',
      SMTP_HOST:'smtp.example.test',SMTP_FROM:'auth@example.test'};
    delete env.ADMIN_ORIGIN;
    if(studio) env.ADMIN_ORIGIN='https://studio.example.test:9443';
    const files=['-f','deploy/production/compose.yaml'];
    if(studio) files.push('-f','deploy/production/studio.yaml');
    return JSON.parse(execFileSync('docker',['compose','-p','bundle-test',...files,'config','--format','json'],
      {cwd,env,encoding:'utf8'})).services;
  }
  const core=profile(false), full=profile(true);
  for(const name of ['auth','worker','proxy']) assert.deepEqual(full[name],core[name]);
  for(const name of ['studio','admin-api']) assert.ok(!core[name] && full[name]);
  assert.equal(full.studio.ports[0].host_ip,'127.0.0.1');
  assert.ok(!full['admin-api'].ports);
  console.log('PASS isolated versioned deployment archive and optional private Studio overlay');
} finally {
  rmSync(cwd,{recursive:true,force:true});
}
