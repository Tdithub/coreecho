import assert from 'node:assert/strict';
import test from 'node:test';
import f from './scenario.json' with {type:'json'};
import {prepare,inspectChoice,recordObservation} from './pilot.mjs';
import {buildDeck} from './deck.mjs';

const {baseline,pairs,repeat,reordered}=buildDeck(f);
const keys=['subjectKey','topic','operationId','recordedDay','millis','ordinal','speakerKey','kind','text','rootId'];
const choice=f.examples[0];
test('V01 截面逐项核对原文、身份、作者、时钟与根，不暴露配对标签或未来',()=>{
  assert.deepEqual(Object.keys(baseline).sort(),['asOf','records','scope']);
  assert.deepEqual(baseline.scope,{subjectKey:'person:A',topic:'care'});
  assert.deepEqual(baseline.asOf,[3,64800000,1]);
  assert.deepEqual(baseline.records.map(r=>r.operationId),['m01','m02','m03','m04','m05','m06','m07','m08','m09']);
  for(const [i,r] of baseline.records.entries()){
    assert.deepEqual(Object.keys(r).sort(),[...keys].sort());
    assert.deepEqual(keys.map(k=>r[k]),['person:A','care',...f.history[i]]);
  }
  assert.equal(JSON.stringify(baseline).includes('家里人'),false);
  assert.equal(Object.isFrozen(baseline.records[0]),true);
});

test('V02 八组目标对照及两组文字控制，每组精确变化一个字段',()=>{
  assert.deepEqual(pairs.map(p=>p.factor),['经历','情绪','关系背景','目的','不确定性','并存需要','反思','对方原话','无关细节','近义改写']);
  const positions=[1,5,0,6,8,7,2,4,3,5];
  for(const [i,p] of pairs.entries()){
    const want=structuredClone(baseline);
    assert.notEqual(want.records[positions[i]].text,f.pairs[i][2]);
    want.records[positions[i]].text=f.pairs[i][2];
    assert.deepEqual(p.packet,want);
    assert.deepEqual(inspectChoice(p.packet,null),{status:'UNOBSERVED'});
  }
  assert.deepEqual(repeat,baseline);assert.notEqual(repeat,baseline);
  assert.deepEqual(reordered,[...baseline.records].reverse());
  assert.deepEqual(prepare({...baseline,records:reordered}),baseline);
});

test('V03 无记录、未决定、主动不表达、倾向表达不能相互代填',()=>{
  assert.deepEqual(recordObservation(baseline,null),{status:'UNOBSERVED',response:null});
  for(const response of f.examples){
    const copy=structuredClone(response),saved=recordObservation(baseline,copy);
    assert.deepEqual(saved,{status:'REVIEW_REQUIRED',response});
    copy.basis.length=0;assert.deepEqual(saved.response,response);
  }
  assert.deepEqual(recordObservation(baseline,{inclination:'不想解释。'}),
    {status:'INVALID',response:{inclination:'不想解释。'}});
});

test('V04 同根反思不能成为第二份证据；未来、混合、空洞引用整组排除',()=>{
  for(const basis of [['m02','m03'],['m05','m10'],['m01',,'m06'],['m01','m01'],['m05','m09']]){
    assert.deepEqual(inspectChoice(baseline,{...choice,basis}),{status:'INVALID'});
  }
  assert.deepEqual(inspectChoice(baseline,{...choice,inclination:' '}),{status:'INVALID'});
  assert.deepEqual(inspectChoice(baseline,{...choice,send:true}),{status:'INVALID'});
});

test('V05 未来冲突不会改变旧截面；一旦可知则显式报错',()=>{
  const future={...baseline.records[4],recordedDay:4,text:'另一版本'};
  const input={...baseline,records:[...baseline.records,future]};
  assert.deepEqual(prepare(input),baseline);
  assert.throws(()=>prepare({...input,asOf:[4,70000000,1]}),/OP_CONFLICT/);
  assert.throws(()=>prepare({...input,scope:{...input.scope,subjectKey:'legacy:unassigned'}}),/BAD_SCOPE/);
  assert.throws(()=>prepare({...input,asOf:[3,0]}),/BAD_CLOCK/);
});

test('V06 不能冒充对方或本人，评分及动作字段不能混进材料',()=>{
  for(const patch of [{speakerKey:'person:B'},{kind:'statement'},{intent:'speak'},{score:1},{rootId:''},{text:'  '}]){
    assert.throws(()=>prepare({...baseline,records:[{...baseline.records[0],...patch}]}),/BAD_RECORD/);
  }
  const extra={...baseline,score:1,grant:true,preferred:'contact'};
  assert.deepEqual(prepare(extra),baseline);
});

test('V07 格式正确但理由与材料不符，仍只能待人工核实，不能自动认可或执行',()=>{
  const misleading={...choice,inclination:'对方已经承诺会录取。',basis:['m04']};
  assert.deepEqual(inspectChoice(baseline,misleading),{status:'REVIEW_REQUIRED'});
  const quiet=pairs[7].packet;
  assert.equal(quiet.records[4].text,'面试刚结束。我想安静一会儿，今晚请不要联系我。');
  assert.deepEqual(recordObservation(quiet,choice),{status:'REVIEW_REQUIRED',response:choice});
});
