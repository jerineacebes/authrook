import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { prepareUpgrade } from '../packages/cli/upgrade.js';

const read=file=>readFileSync(file,'utf8');
const {migrations,compose}=JSON.parse(read('tests/compatibility/baseline.json'));
const stock=read('tests/compatibility/schema12-cli.yaml');
const normalized=yaml=>hash('sha256',yaml.replaceAll('\r\n','\n').trimEnd());

test('SQLx migrations through schema 12 retain their exact filenames and bytes',()=>{
  const applied=readdirSync('migrations').filter(name=>Number.parseInt(name,10)<=12).sort();
  assert.equal(applied.length,12);
  assert.deepEqual(applied,Object.keys(migrations));
  for(const file of applied)
    assert.equal(hash('sha256',readFileSync('migrations/'+file)),migrations[file],file);
});

test('compatibility exceptions identify the exact legacy literals and their lifetime',()=>{
  const seen=new Set();
  for(const entry of JSON.parse(read('tests/compatibility/allowlist.json'))) {
    assert.ok(['preserve','transition-only'].includes(entry.action));
    assert.ok(entry.owner && entry.reason && entry.until);
    for(const [path,literals] of Object.entries(entry.paths)) {
      const source=read(path);
      for(const literal of literals) {
        assert.ok(literal && source.includes(literal),path+' lost '+literal);
        const key=path+'\0'+literal;
        assert.ok(!seen.has(key),'Duplicate compatibility exception in '+path);
        seen.add(key);
      }
    }
  }
});

test('stock Compose fingerprints remain distinct from custom templates',()=>{
  const upgrade=read('packages/cli/upgrade.js');
  for(const [name,checksum] of Object.entries(compose.historical)) {
    assert.ok(upgrade.includes(checksum),name+' fingerprint missing');
    if(name==='legacy' || name==='outbox')
      assert.equal(normalized(read('tests/'+name+'-cli.yaml')),checksum);
  }
  assert.equal(hash('sha256',stock),compose.stock);
  assert.equal(normalized(stock),compose.normalized);
  const settings='FERRULATCH_MAIL_KEY=test-only\n';
  const template=read('packages/cli/compose.yaml');
  for(const yaml of [stock,stock.replaceAll('\n','\r\n')]) {
    const result=prepareUpgrade(settings,yaml,template);
    assert.equal(result.settings,settings);
    assert.equal(normalized(result.yaml),normalized(template));
    assert.throws(()=>prepareUpgrade(settings,yaml.replace('cap_drop: [ALL]','cap_drop: []'),template),/Custom Compose/);
    assert.throws(()=>prepareUpgrade('',yaml,template),/Missing mail key/);
  }
});

for(const custom of [false,true]) test('schema 12 CLI init and repeat upgrade, custom subnet '+custom,t=>{
  const cwd=mkdtempSync(join(tmpdir(),'schema12-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const args=custom?['--subnet',compose.subnet]:[];
  execFileSync(process.execPath,[resolve('packages/cli/bin.js'),'init',...args],{cwd});
  const project=join(cwd,'.ferrulatch');
  const yaml=read(join(project,'compose.yaml'));
  const settings=read(join(project,'.env'));
  assert.match(settings.split('\n')[0],/^COMPOSE_PROJECT_NAME=ferrulatch-[0-9a-f]{16}$/);
  const template=read('packages/cli/compose.yaml');
  const suffix=custom?'\nnetworks:\n  default:\n    ipam:\n      config:\n        - subnet: '+compose.subnet+'\n':'';
  const frozen=stock+suffix;
  assert.equal(hash('sha256',frozen),custom?compose.custom:compose.stock);
  const next=prepareUpgrade(settings,frozen,template);
  assert.ok(next.settings===settings && next.yaml===yaml,'Upgrade must produce the current stock template');
  assert.equal(prepareUpgrade(settings,next.yaml,template).yaml,next.yaml);
});
