import assert from 'node:assert/strict';
import { existsSync, unlinkSync } from 'node:fs';
import { discover, path, read, update, write } from '../../packages/cli/project.js';
import { current, pending, recover, transition } from '../../packages/cli/journal.js';

discover();
write('operation.lock','test');
const before={'.env':read('.env'),'compose.yaml':read('compose.yaml'),'studio.yaml':'old overlay',
  'studio.conf':'old conf','previous.json':JSON.stringify({prior:'earlier:v1'})};
const after={'.env':update(before['.env'],{FERRULATCH_IMAGE:'example:v2'}),'compose.yaml':'next',
  'studio.yaml':'new overlay','studio.conf':'new conf','previous.json':JSON.stringify({prior:'earlier:v2'})};
for(const [source,target] of [[before,after],[after,before],[after,{...before,'previous.json':null}]]) {
  for(const interrupt of ['transition.json',...Object.keys(target)]) {
    for(const [name,value] of Object.entries(source)) write(name,value);
    assert.throws(()=>transition(target,name=>{if(name===interrupt) throw Error('interruption');}),/interruption/);
    assert.ok(pending());
    recover();
    recover();
    for(const [name,value] of Object.entries(target)) assert.ok(current(name)===value,name);
    assert.ok(!pending() && existsSync(path('operation.lock')));
  }
}
assert.throws(()=>transition(after,()=>{throw Error('interruption');}),/interruption/);
write('studio.yaml','manual change');
assert.throws(()=>recover(),/modified/);
assert.ok(read('.env')===before['.env']);
unlinkSync(path('operation.lock'));
