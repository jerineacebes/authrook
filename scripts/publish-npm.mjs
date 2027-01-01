import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {compare,parse,releaseTags} from './release.mjs';

export function archivePath(name,version) {
  // npm can interpret a bare dist/file.tgz as a GitHub owner/repository.
  return './dist/'+name.replace('@','').replace('/','-')+'-'+version+'.tgz';
}

export function pending(metadata,version,integrity) {
  parse(version);
  const current=metadata['dist-tags'].latest;
  // npm currently points latest at a historical prerelease. Only accept an
  // older or equal base version when crossing into regular releases.
  if(current) assert(compare(current.replace(/-alpha\.\d+$/,''),version)<=0,'Refusing to downgrade npm latest');
  const published=metadata.versions[version];
  if(!published) return true;
  assert.equal(published.dist.integrity,integrity,'Existing npm archive differs from the tested archive');
  assert.equal(current,version,'Existing npm version has an unexpected channel');
  return false;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [version]=process.argv.slice(2);
  parse(version);
  assert.equal(process.env.GITHUB_REPOSITORY,'jerineacebes/authrook');
  assert.equal(process.env.GITHUB_REF,'refs/heads/recover-npm-020');
  assert.equal(version,'0.2.0');
  assert.equal(releaseTags().at(-1),version,'Refusing to publish over a newer release');
  assert(process.env.ACTIONS_ID_TOKEN_REQUEST_URL,'Publish from the GitHub OIDC job only');
  const registry='https://registry.npmjs.org/';
  // Check all three destinations before making the first irreversible write.
  const files=[];
  for(const dir of ['client','server','cli']) {
    const name=dir==='cli'?'authrook':'@authrook/'+dir;
    const file=archivePath(name,version);
    const pkg=JSON.parse(execFileSync('tar',['-xOzf',file,'package/package.json']));
    assert.equal(pkg.name,name);
    assert.equal(pkg.version,version);
    assert.deepEqual(pkg.publishConfig,{access:'public'});
    const response=await fetch(registry+encodeURIComponent(name),{signal:AbortSignal.timeout(30000)});
    assert(response.ok,'Registry lookup failed for '+name+' ('+response.status+')');
    const integrity='sha512-'+createHash('sha512').update(readFileSync(file)).digest('base64');
    if(pending(await response.json(),version,integrity)) files.push(file);
  }
  for(const file of files) {
    execFileSync('npm',['publish',file,'--registry',registry,'--ignore-scripts','--access','public',
      '--tag','latest','--provenance'],{stdio:'inherit'});
  }
}
