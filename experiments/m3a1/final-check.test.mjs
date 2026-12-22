import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGate} from './project.mjs';
import data from './contract.json' with {type:'json'};
import base from '../m3a/contract.json' with {type:'json'};

const {page,scope,rows,releases,authorEntries,write}=base;
const {request,route,denied}=data;

test('F01 首检之后才撤销、到期或切换：送出前必须重查，未改变时为阳性',async()=>{
  for (const change of ['none','revoke','expire','epoch']) {
    const g=createGate({bindings:[{page,scope,rows,releases,authorEntries}]});
    g.activate(route);g.advance(10);g.enable(true);
    g.issue({id:'g',route,request,page,release:releases[0],issued:10,expires:20});
    const {legacy,ticket}=await g.begin(request,'review_write',write);
    const title=legacy.result.title;
    let seen=false;
    // The local observer compares this value after the first grant check.
    Object.defineProperty(legacy.result,'title',{enumerable:true,get(){
      if (!seen) {
        seen=true;
        if (change==='revoke') g.revoke('g');
        if (change==='expire') g.advance(20);
        if (change==='epoch') {g.enable(false);g.enable(true);}
      }
      return title;
    }});
    const result=g.public(ticket,route,request);
    assert.equal(seen,true);
    assert.deepEqual(result,change==='none'?data.public:denied,'FINAL_RECHECK');
    assert.deepEqual(g.public(ticket,route,request),denied);
    assert.deepEqual(g.logs(),[change==='none'?'ALLOWED':'DENIED','DENIED']);
    assert.equal(g.snapshot().saves,1);
  }
});
