import {test} from 'node:test';
import assert from 'node:assert/strict';
import {viewpoint} from './viewpoint.mjs';

const scope={subjectKey:'person:A',topic:'reliability.appointment'};
const time=d=>({recordedDay:d,millis:0,ordinal:1});
const miss={...scope,...time(1),operationId:'one',eventId:'meeting',claimId:'miss',rootId:'r1',
  occurredDay:1,assertionKind:'verified',claimStatus:'supported',sourceType:'verification',
  visibility:'public',speakerKey:'person:B',direction:-1,text:'甲失约',affect:'失望'};
const fix={...miss,...time(3),operationId:'two',claimId:'agreed',rootId:'r2',speakerKey:'person:A',
  direction:0,visibility:'private',text:'双方同意改期',reason:'核对私信',supersedesClaimIds:['miss'],link:['correction','one']};
const next={...fix,...time(5),operationId:'three',claimId:'uncertain',rootId:'r3',
  text:'核实那封私信对应另一次约定',reason:'核对预约编号',supersedesClaimIds:['agreed'],link:['correction','two']};
const ref=({subjectKey,topic,eventId,claimId,rootId,operationId})=>({subjectKey,topic,eventId,claimId,rootId,operationId});
const first={...scope,...time(2),id:'opinion1',previous:null,author:'self',text:'下次我会再确认时间',reason:'上次没等到',refs:[ref(miss)]};
const second={...first,...time(4),id:'opinion2',previous:first.id,text:'是我误会了',reason:'看过当时的记录',refs:[ref(fix)]};
const make=(authorEntries=[first,second],rows=[miss,fix,next],releases=[])=>viewpoint({rows,scope,authorEntries,releases});

test('判断建议不代写本人看法；撤销依据后只标待复核',()=>{
  const h=make();
  assert.equal(h.review(1).decision.stance,'cautious');
  assert.equal(h.review(1).state,'unwritten');
  assert.equal(h.review(1).current,null);
  assert.deepEqual(h.review(2).current,first);
  const v=h.review(3);
  assert.equal(v.state,'needs_review');assert.equal(v.current,null);
  assert.deepEqual(v.invalid,[ref(miss)]);assert.deepEqual(v.history,[first]);
  assert.deepEqual(v.decision.historicalAffects,[['one','失望']]);
});
test('纠正被再纠正后，两次原话都保留，不恢复第一次的判断',()=>{
  const h=make([second,first,first],[next,fix,miss]);
  assert.deepEqual(h.review(4).current,second);
  const v=h.review(5);
  assert.deepEqual(v.history,[first,second]);assert.deepEqual(v.invalid,[ref(fix)]);
  assert.equal(v.state,'needs_review');assert.equal(v.current,null);
  assert.deepEqual(v.decision.supported,['uncertain']);
  assert.deepEqual(h.review(2).current,first);
});
test('重新理解同一经历只修订观点，不增加事实',()=>{
  const reflection={...second,text:'先问问他当时的处境',reason:'我重新考虑了',refs:first.refs};
  const h=make([first,reflection],[miss]);
  assert.deepEqual(h.review(4).current,reflection);
  assert.deepEqual(h.review(2).decision,h.review(4).decision);
});
test('新独立经历只提示有新依据；复述不触发提示',()=>{
  const copy={...miss,...time(3),operationId:'copy',derivedFrom:'one',sourceType:'diary'};
  const good={...miss,...time(4),operationId:'new',eventId:'other',claimId:'kept',rootId:'r4',occurredDay:4,direction:1,text:'甲按约出现'};
  const h=make([first],[miss,copy,good]);
  assert.deepEqual(h.review(3).newEvidence,[]);assert.deepEqual(h.review(4).newEvidence,[['other','kept']]);
  assert.deepEqual(h.review(4).current,first);
});
test('作者不符、跨人、跨议题、引用未来或过期前版均不生效',()=>{
  for(const patch of [{author:'system'},{refs:[{...ref(miss),subjectKey:'person:C'}]},
    {refs:[{...ref(miss),topic:'technical'}]},{refs:[ref(fix)]},{previous:'outdated'},{refs:[{...ref(miss),rootId:'fake'}]}]){
    const v=make([{...first,...patch}]).review(5);assert.equal(v.current,null);assert.equal(v.rejected.length,1);
  }
  assert.throws(()=>make([first,{...first,text:'意外覆盖'}]).review(3),/REVISION_CONFLICT/);
});
test('认人只改变回想顺序，换场景不改变认知或观点',()=>{
  const h=make(),v=h.review(4);
  assert.deepEqual(h.recallOrder('person:B',4),['one','two']);
  assert.deepEqual(h.recallOrder('person:A',4),['two','one']);
  assert.deepEqual(h.express({scene:'group',privacy:'public',person:'person:B',audience:'room:A'},4),[]);
  assert.deepEqual(h.review(4),v);
});
const group={scene:'group',privacy:'public',person:'person:B',audience:'room:A'};
const dm={scene:'direct',privacy:'private',person:'person:A',audience:'person:A'};
const observation={...miss,operationId:'obs',eventId:'other',claimId:'attendance',rootId:'rx',direction:0,text:'活动签到簿上有甲的记录'};
const grant=(source,context)=>({...time(2),kind:'dated-observation',scene:context.scene,audience:context.audience,source});
test('私密纠正前后群聊一致：不复述旧评判，保留已授权的独立观察',()=>{
  const permissions=[grant(miss,group),grant(observation,group)];
  const h=make([first,second],[miss,observation,fix,next],permissions);
  const expected=[{kind:'historical-observation',day:1,text:observation.text}];
  assert.deepEqual(h.express(group,1),[]);
  for(const d of [2,3,4,5])assert.deepEqual(h.express(group,d),expected);
  assert.deepEqual(h.express(group,5),make([], [observation],permissions).express(group,5));
  assert.deepEqual(h.express({...group,audience:'room:B'},5),[]);
  assert.deepEqual(h.express({...group,privacy:'private'},5),[]);
});
test('私聊授权不可转给其他人、群聊或其他版本',()=>{
  const secret={...observation,visibility:'private',text:'仅向甲提供的模拟说明'};
  const auth=[grant(secret,dm)];const h=make([],[secret],auth);
  assert.equal(h.express(dm,4).length,1);
  assert.deepEqual(h.express({...dm,person:'person:B'},4),[]);
  assert.deepEqual(h.express(group,4),[]);
  assert.deepEqual(make([],[{...secret,text:'另一份正文'}],auth).express(dm,4),[]);
});

test('换页号复写同一根不算新依据，独立核验同一主张才提示',()=>{
  const repeat={...miss,...time(3),operationId:'repeat'};
  const verify={...repeat,...time(4),operationId:'independent',rootId:'other-root'};
  const h=make([first],[miss,repeat,verify]);
  assert.deepEqual(h.review(3).newEvidence,[]);
  assert.deepEqual(h.review(4).newEvidence,[['meeting','miss']]);
  assert.deepEqual(h.review(4).current,first);
});
test('同一时刻同一序号的两份不同观点不能靠输入顺序抢占当前版本',()=>{
  const rival={...first,id:'rival',text:'另一种判断'};
  for(const versions of [[first,rival],[rival,first]]){
    const h=make(versions);
    assert.deepEqual(h.review(1).history,[]);
    assert.throws(()=>h.review(2),/AMBIGUOUS_REVISION_ORDER/);
  }
});
test('同毫秒按可靠序号重放，作者确实重新判断后才结束待复核',()=>{
  const third={...second,...time(5),ordinal:2,id:'opinion3',previous:second.id,refs:[ref(next)],
    text:'我还不能确定那次究竟怎么回事',reason:'预约编号不一致'};
  const h=make([third,first,second]);
  assert.equal(h.review(5,0,1).state,'needs_review');
  assert.deepEqual(h.review(5,0,2).current,third);
  assert.deepEqual(h.review(5).history,[first,second,third]);
  assert.deepEqual(h.review(5).decision.supported,['uncertain']);
});
