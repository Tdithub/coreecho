import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mixed,reopen} from './mixed.mjs';
import {strictView} from './strict.mjs';
import {viewpoint} from './viewpoint.mjs';
import {incremental} from './incremental.mjs';

const scope={subjectKey:'person:review',topic:'reliability.appointment'};
const time=ordinal=>({recordedDay:1,millis:100,ordinal});
const a={...scope,...time(1),operationId:'a',rootId:'ra',eventId:'meet',claimId:'miss',occurredDay:1,
  direction:-1,visibility:'public',text:'合成：未到',speakerKey:'self',assertionKind:'verified',claimStatus:'supported',sourceType:'verification'};
const b={...a,...time(3),direction:1,operationId:'b',rootId:'rb',text:'合成：签到',visibility:'private'};
const fix={...b,claimId:'moved',link:['correction','a'],direction:0,supersedesClaimIds:['miss'],reason:'核对预约',text:'合成：改期'};
const report={...b,...time(4),operationId:'s',eventId:'speech',claimId:'said',direction:0,sourceType:'original',
  assertionKind:'report',speakerKey:'person:B',text:'乙的说法',allegation:{eventId:'meet',claimId:'miss',occurredDay:1,claimStatus:'pending'}};
const ref={...scope,eventId:'meet',claimId:'miss',operationId:'a',rootId:'ra'};
const author={...scope,...time(2),id:'v1',previous:null,author:'self',reason:'先前记录',refs:[ref],text:'下次再确认'};
const restore=h=>{const buf=h.encode();return reopen(buf,createHash('sha256').update(buf).digest('hex'),scope,[a]);};
function compare(rows){
  const cold=strictView(rows,scope,[a]).asOf(1);
  const inc=incremental(scope,[a]);for(const row of rows)inc.append(row);
  const h=mixed(rows.slice(0,1),scope,[a]).extend(rows.slice(1));
  for(const v of [inc.asOf(1),h.asOf(1),restore(h).asOf(1)])assert.deepEqual(v,cold);
  return cold.decision;
}
test('断链纠正不能先撤销后消失，null 与缺省仍可作为直接来源',()=>{
  for(const derivedFrom of ['',false,0]){
    const v=compare([a,{...fix,derivedFrom}]);
    assert.deepEqual(v.supported,['miss']);assert.deepEqual(v.inactiveSourceIds,[]);
    assert.equal(v.correctionAudit[0].status,'UNVERIFIED');assert.deepEqual(v.roots,['ra']);
  }
  for(const r of [fix,{...fix,derivedFrom:null}])assert.deepEqual(compare([a,r]).supported,['moved']);
});
test('带无效纠正元数据的转述不能改变此前撤销',()=>{
  const bad={...fix,...time(4),operationId:'bad',assertionKind:'report',claimId:'other'};
  const v=compare([a,fix,bad]);
  assert.deepEqual(v.correctionAudit.map(x=>x.status),['APPLIED','UNVERIFIED']);
  assert.deepEqual(v.supported,['moved']);assert.deepEqual(v.inactiveSourceIds,['a']);
  assert.deepEqual(v.statements,[]);
});
test('合法后报同根只能使核验存疑，不能使原指控复活；先报同根不得获得撤销权',()=>{
  const d=compare([a,fix,report]);
  assert.deepEqual(d.supported,[]);assert.equal(d.activeNegative,0);
  assert.deepEqual(d.inactiveSourceIds,['a']);assert.equal(d.correctionAudit[0].status,'APPLIED');
  assert.ok(d.rejected.some(([id,code])=>id==='b'&&code==='STATEMENT_ROOT'));
  const earlier=compare([a,fix,{...report,...time(2)}]);
  assert.deepEqual(earlier.supported,['miss']);assert.equal(earlier.correctionAudit[0].status,'UNVERIFIED');
});
test('后报同根也不能通过撤销链的上游使早期主张复活',()=>{
  const next={...fix,...time(4),rootId:'rc',operationId:'c',claimId:'later',link:['correction','b'],supersedesClaimIds:['moved']};
  const d=compare([a,fix,next,{...report,...time(5)}]);
  assert.deepEqual(d.supported,['later']);assert.deepEqual(d.inactiveSourceIds,['a','b']);
  assert.deepEqual(d.correctionAudit.map(x=>x.status),['APPLIED','APPLIED']);
});
test('先出现的反思不能引用后来同毫秒或同日才录入的来源',()=>{
  for(const clock of [{...time(2),millis:50},time(0)]){
    const invalid={...a,...clock,operationId:'idea',claimId:null,rootId:null,direction:0,assertionKind:'interpretation',link:['reinterpret','a']};
    const d=compare([a,invalid]);
    assert.deepEqual(d.interpretationHistory,[]);assert.deepEqual(d.rejected,[['idea','INVALID_REFLECTION']]);
    assert.deepEqual(compare([a,{...invalid,...time(2)}]).interpretationHistory,[['idea',1,a.text]]);
  }
});
test('只查末态、倒序查询及重开后，已存疑的观点都不得自动生效',()=>{
  const rows=[report,b,a];
  const restored=restore(mixed([report,a],scope).extend([b]));
  for(const batch of [rows,restored.exportRows()]){
    const h=viewpoint({scope,rows:batch,authorEntries:[author]});
    for(const i of [4,2,3,4]){
      const v=h.review(1,100,i);
      assert.equal(v.state,i===2?'authored':'needs_review');assert.deepEqual(v.current,i===2?author:null);
      if(i===4){assert.deepEqual(v.decision.supported,['miss']);assert.deepEqual(v.basis.supported,[ref]);}
    }
  }
  const revised={...author,...time(5),id:'v2',previous:'v1',reason:'重新核实',text:'先询问情况'};
  const h=viewpoint({scope,rows,authorEntries:[author,revised]});
  assert.deepEqual(h.review(1).current,revised);assert.deepEqual(h.review(1).history,[author,revised]);
});
test('群聊和私聊有精确授权也不披露缺失身份或断链的观察',()=>{
  for(const scene of ['group','direct']){
    const context={scene,person:'person:review',privacy:scene==='group'?'public':'private',audience:scene==='group'?'room:1':'person:review'};
    const observation={...a,visibility:context.privacy,direction:0,text:'合成签到记录'};
    const speak=source=>viewpoint({scope,rows:[source],releases:[{...time(2),kind:'dated-observation',scene,audience:context.audience,source:structuredClone(source)}]}).express(context,1);
    assert.deepEqual(speak(observation),[{kind:'historical-observation',day:1,text:'合成签到记录'}]);
    for(const field of ['eventId','claimId','rootId','speakerKey'])for(const bad of [null,undefined,' ',' x'])assert.deepEqual(speak({...observation,[field]:bad}),[]);
    for(const derivedFrom of [false,0,''])assert.deepEqual(speak({...observation,derivedFrom}),[]);
    assert.deepEqual(speak({...observation,supersedesClaimIds:null}),[]);
  }
});
test('历史公开对照不因私密纠正改变，严格截止不提前泄露',()=>{
  const h=strictView([fix,a],scope,[a]);
  assert.deepEqual(h.asOf(1,100,2),strictView([a],scope,[a]).asOf(1,100,2));
  assert.deepEqual(h.asOf(1).group,[{text:'合成：未到'}]);assert.deepEqual(h.asOf(1).decision.supported,['moved']);
  assert.deepEqual(strictView([a],scope).asOf(1).group,[]);
});
