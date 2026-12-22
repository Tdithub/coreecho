import {test} from 'node:test';
import assert from 'node:assert/strict';
import {viewpoint} from './viewpoint.mjs';

const scope={subjectKey:'person:A',topic:'reliability.appointment'};
const time=recordedDay=>({recordedDay,millis:0,ordinal:1});
const originals=['未赴约','没有提前通知','未履行补救承诺'].map((text,i)=>({
  ...scope,...time(i+1),operationId:`p${i}`,eventId:`e${i}`,rootId:`r${i}`,claimId:`c${i}`,
  text,direction:-1,occurredDay:i+1,speakerKey:'self',sourceType:'verification',
  visibility:'private',assertionKind:'verified',claimStatus:'supported'}));
const refs=originals.map(({operationId,eventId,rootId,claimId})=>({...scope,operationId,eventId,rootId,claimId}));
const v1={...scope,...time(4),id:'v1',author:'self',previous:null,text:'下次约定先确认',reason:'三次经历',refs};
const fix={...originals[0],...time(5),operationId:'fix',claimId:'new',rootId:'signed',text:'已提前改期',
  direction:0,link:['correction','p0'],reason:'查阅改期记录',supersedesClaimIds:['c0']};
const opposite={...originals[1],...time(6),operationId:'counter',rootId:'delivery',direction:1,text:'有通知送达记录'};
const setup=(entries=[v1])=>viewpoint({scope,rows:[opposite,...originals,fix],authorEntries:entries});
test('三条理由分别撤销、存疑、保留；不替作者推出新判断',()=>{
  const h=setup();const v=h.review(6);
  assert.deepEqual(v.basis,{supported:[refs[2]],withdrawn:[refs[0]],disputed:[refs[1]],unavailable:[]});
  assert.equal(v.current,null);assert.equal(v.state,'needs_review');assert.deepEqual(v.history,[v1]);
  assert.deepEqual(v.decision.negative,['c2']);assert.equal(v.decision.unresolvedConflicts,1);
  assert.deepEqual(h.review(5).basis.supported,refs.slice(1));assert.deepEqual(h.review(4).current,v1);
});
test('新观点只能显式引用仍然有效的依据，旧版原话不变',()=>{
  const v2={...v1,...time(7),previous:'v1',id:'v2',text:'仍需确认补救安排',reason:'只看尚未履约的部分',refs:[refs[2]]};
  const h=setup([v2,v1]);assert.equal(h.review(6).current,null);
  assert.deepEqual(h.review(7).current,v2);assert.deepEqual(h.review(7).history,[v1,v2]);
  for(const bad of [refs[0],refs[1],{...refs[2],subjectKey:'person:B'}]){
    const v=setup([v1,{...v2,refs:[bad]}]).review(7);
    assert.equal(v.current,null);assert.deepEqual(v.rejected,[['v2','INVALID_BASIS']]);
  }
});
test('同一依据反复引用不放大，仍保留原始引用顺序',()=>{
  const entry={...v1,refs:[...refs,...refs]};const h=setup([entry]);
  const v=h.review(6);assert.deepEqual(v.history,[entry]);
  assert.deepEqual(v.basis,setup().review(6).basis);
  v.basis.supported.length=0;assert.deepEqual(h.review(6).basis.supported,[refs[2]]);
});
test('未能再确认的依据不等同于已被明确撤销',()=>{
  const report={...originals[2],...time(7),operationId:'heard',assertionKind:'report',speakerKey:'person:B',
    claimId:'statement',eventId:'report',direction:0,text:'乙转述补救情况',allegation:{eventId:'e2',claimId:'c2',occurredDay:3,claimStatus:'pending'}};
  const h=viewpoint({scope,rows:[...originals,report],authorEntries:[v1]});
  assert.deepEqual(h.review(7).basis,{supported:refs.slice(0,2),unavailable:[refs[2]],disputed:[],withdrawn:[]});
});
