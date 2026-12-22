import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLab} from './legacy.mjs';
import {observe} from './shadow.mjs';
import fixture from './contract.json' with {type:'json'};

test('I01 第二次规范化会读甲记乙时，旁路不采用乙的独立授权', async () => {
  const lab = createLab(), id = 'x'.repeat(63);
  const {write, group, direct, expected, ...binding} = fixture;
  const opts = {enabled:true,context:group,bindings:[{...binding,page:{...binding.page,id}}]};
  await lab.call('review_write',{...write,id:id+' Z',title:'甲',body:'甲正文'});
  const second = await lab.call('review_write',{...write,id});
  const opened = await lab.call('review_open',{id});
  assert.equal(opened.legacy.result.text,'甲正文');
  assert.deepEqual(lab.snapshot().pages.map(p=>[p.id,p.openCount]),[[id+' ',0],[id,1]]);
  for (const op of [second,opened]) {
    const result = observe(op,opts);
    assert.equal(result.legacy,op.legacy);
    assert.equal(result.personView,undefined,'AMBIGUOUS_NORMALIZED_ID');
    assert.equal(result.audit,undefined);
  }
  const unique = await createLab().call('review_write',{...write,id});
  assert.deepEqual(observe(unique,opts).personView,expected.public);
});
