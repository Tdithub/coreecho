import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGate} from './project.mjs';
import policy from './contract.json' with {type:'json'};
import base from '../m3a/contract.json' with {type:'json'};

const {page,scope,rows,releases,authorEntries,write}=base;
const {route,request,denied}=policy;
function setup(){
  const gate=createGate({bindings:[{page,scope,rows,releases,authorEntries}]});
  gate.enable(true);gate.activate(route);gate.advance(10);
  function issue(id){
    const r={...request,id};
    gate.issue({id,route,request:r,page,release:releases[0],issued:10,expires:20});
    return r;
  }
  return {gate,a:issue('a'),b:issue('b')};
}

test('P01 同值写在保存完成时立即淘汰前票，最新票可用',async()=>{
  for(const wait of [false,true]){
    const {gate,a,b}=setup();
    const prior=await gate.begin(a,'review_write',write);
    const before=gate.snapshot();
    const next=gate.begin(b,'review_write',write);
    if(wait)await next;
    assert.deepEqual(gate.snapshot().pages,before.pages);
    assert.equal(gate.snapshot().saves,2);
    assert.deepEqual(gate.public(prior.ticket,route,a),denied,'IMMEDIATE_INVALIDATION');
    assert.deepEqual(gate.public((await next).ticket,route,b),policy.public);
  }
});

test('P02 失败写入、只打开和写其他页不误废当前页',async()=>{
  for(const [name,args,opts,saves] of [['review_write',write,{failSave:true},1],
    ['review_open',{id:'alpha'},{},2],['review_write',{...write,id:'beta'},{},2]]){
    const {gate,a,b}=setup();
    const prior=await gate.begin(a,'review_write',write);
    const pending=gate.begin(b,name,args,opts);
    assert.equal(gate.snapshot().saves,saves);
    assert.deepEqual(gate.public(prior.ticket,route,a),policy.public);
    await pending;
    assert.equal(gate.snapshot().saves,saves);
  }
});

test('P03 连续双写未等返回，前请求不得借用后请求的页代次',async()=>{
  const {gate,a,b}=setup();
  const [first,second]=await Promise.all([gate.begin(a,'review_write',write),gate.begin(b,'review_write',write)]);
  assert.deepEqual(gate.public(first.ticket,route,a),denied);
  assert.deepEqual(gate.public(second.ticket,route,b),policy.public);
  assert.equal(gate.snapshot().saves,2);
});

test('P04 禁止外部回调影响内存发布顺序',async()=>{
  const {gate,a,b}=setup();
  const prior=await gate.begin(a,'review_write',write);
  let invoked=false;
  await gate.begin(b,'review_write',write,{venueHint(){invoked=true;return '内部异常标记';}});
  assert.equal(invoked,false);
  assert.deepEqual(gate.public(prior.ticket,route,a),denied);
});
