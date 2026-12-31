// Image stores may present a manifest list ID or a platform config ID.
// Check the unpacked layers and runtime settings after each transfer.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export function verifyImage(actual,expected,commit) {
  assert.ok(expected.layers.length>0 && expected.qualification.passed && expected.security.passed);
  assert.equal(expected.qualification.image,expected.security.imageId);
  assert.equal(actual.Os,'linux');
  assert.equal(actual.Architecture,'amd64');
  assert.deepEqual(actual.RootFS.Layers,expected.layers);
  assert.equal(actual.Config.User,'65532:65532');
  assert.equal(actual.Config.Labels['io.authrook.schema'],String(expected.schema));
  assert.equal(actual.Config.Labels['io.authrook.cli'],'1');
  assert.equal(actual.Config.Labels['org.opencontainers.image.source'],'https://github.com/jerineacebes/authrook');
  assert.deepEqual(actual.Config.Env,['PATH=/usr/local/bin']);
  assert.deepEqual(actual.Config.Entrypoint,['authrook']);
  assert.deepEqual(actual.Config.Cmd,['serve']);
  if(commit) {
    assert.equal(expected.commit,commit);
    assert.equal(expected.dirty,false);
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [image,record]=process.argv.slice(2);
  const expected=JSON.parse(readFileSync(record));
  const [actual]=JSON.parse(execFileSync('docker',['image','inspect',image]));
  verifyImage(actual,expected,process.env.GITHUB_ACTIONS ? process.env.GITHUB_SHA : undefined);
}
