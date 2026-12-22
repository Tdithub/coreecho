import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {serialize,deserialize} from 'node:v8';
import {strictView} from './strict.mjs';
import {incremental} from './incremental.mjs';
import {mixed,reopen} from './mixed.mjs';
import {viewpoint} from './viewpoint.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
function locked(path,digest){
  const raw=readFileSync(new URL(path,import.meta.url));
  assert.equal(sha(raw),digest);return JSON.parse(raw);
}
const {scope,rows:[first,report],expected}=locked('extra.json','133a1f7bac327c5df70840232f73298944fd37b079e7842f3d2e0dc7444e93fe');
const {affect,interpretation,...plain}=first;
const thought={...plain,operationId:'thought',millis:60,assertionKind:'interpretation',direction:0,
  text:'我不清楚他当时的处境',link:['reinterpret','one'],rootId:null,claimId:null};
const fix={...plain,operationId:'fix',recordedDay:2,millis:25,rootId:'receipt',claimId:'moved',direction:0,
  text:'改期已经确认',reason:'双方确认记录',link:['correction','one'],supersedesClaimIds:['miss']};
const none={affects:[],interpretations:[]};
const compareTime=(a,b)=>a.recordedDay-b.recordedDay||a.millis-b.millis||a.ordinal-b.ordinal;

function verify(rows,day,want,{registry=[],group=[],subject=scope,child=false}={}){
  const ordered=[...new Map(rows.map(r=>[r.operationId,r])).values()].sort(compareTime);
  const original=ordered.filter(r=>r.recordedDay<=day);
  const full=strictView(rows,subject,registry).asOf(day);
  const inc=incremental(subject,registry);
  const [late,...rest]=rows;
  for(const r of rest)inc.append(r);
  inc.asOf(day);inc.append(late);
  const h=mixed(rest,subject,registry).extend([late]);
  const bytes=h.encode();
  const views=[full,inc.asOf(day),h.asOf(day),reopen(bytes,sha(bytes),subject,registry).asOf(day)];
  if(child){
    const output=execFileSync(process.execPath,['--input-type=module','-e',`
      import {readFileSync} from 'node:fs';import {serialize} from 'node:v8';import {reopen} from './mixed.mjs';
      const m=reopen(readFileSync(0),process.argv[1],JSON.parse(process.argv[2]));
      process.stdout.write(serialize(m.asOf(Number(process.argv[3]))));`,sha(bytes),JSON.stringify(subject),String(day)],
      {cwd:new URL('.',import.meta.url),input:bytes,maxBuffer:32*1024*1024,timeout:20000});
    views.push(deserialize(output));
  }
  for(const view of views){
    const d=view.decision;
    assert.deepEqual(d.historicalAffects,want.affects,'historical affect identity');
    assert.deepEqual(d.interpretationHistory,want.interpretations,'interpretation identity');
    assert.deepEqual(view.revisions.at(-1)?.to.interpretations??[],want.interpretations,'revision explanation');
    assert.deepEqual(d.history,original,'source text, scope, clock and visibility');
    assert.deepEqual(view.group,group,'public projection');
    assert.deepEqual(view,full,'all projections and complete revision log');
  }
  return full.decision;
}

test('H01 同根转述降级不抹去历史体验，读旧版不恢复采信',()=>{
  const rows=[first,report];
  const after=verify(rows,2,expected);
  assert.deepEqual(after.supported,expected.after);assert.deepEqual(after.facts,[]);
  assert.deepEqual(after.roots,[]);assert.equal(after.activeNegative,0);assert.equal(after.verifiedStatementCount,1);
  assert.deepEqual(verify(rows,1,expected).supported,expected.before);
  assert.deepEqual(verify(rows,2,expected),after);
  const stale=deserialize(mixed(rows,scope).encode());
  stale.rules='prefix-1';stale.changes=[];stale.points=[];
  const bytes=serialize(stale);
  assert.deepEqual(reopen(bytes,sha(bytes),scope).asOf(2),strictView(rows,scope).asOf(2));
});
test('H02 合法纠正撤贡献，后报原根也不撤历史',()=>{
  for(const rows of [[first,fix],[first,fix,report]]){
    const v=verify(rows,2,expected);
    assert.deepEqual(v.supported,['moved']);assert.deepEqual(v.inactiveSourceIds,['one']);
    assert.equal(v.activeNegative,0);assert.equal(v.correctionAudit[0].status,'APPLIED');
  }
});
test('H03 旧解释与合法反思按时并存，不因反思增加事实或证据',()=>{
  const want={...expected,interpretations:[...expected.interpretations,['thought',1,'我不清楚他当时的处境']]};
  const rows=[first,thought,report];
  const v=verify(rows,1,want);assert.deepEqual(v.supported,['miss']);assert.deepEqual(v.roots,['log']);
  assert.deepEqual(verify(rows,2,want).acceptance,[]);
});
test('H04 复述继承原文副本不另生情感或解释，幂等重放不增殖',()=>{
  const echo={...first,operationId:'copy',millis:55,derivedFrom:'one',sourceType:'diary'};
  const rows=[first,echo,first,echo,report,report];
  const v=verify(rows,1,expected);assert.equal(v.derivedCount,1);assert.deepEqual(v.roots,['log']);
  assert.deepEqual(verify(rows,2,expected).facts,[]);
});
test('H05 转述、无效来源、先占用的根不能产生本人体验',()=>{
  const other={...report,affect:'他人的失望',interpretation:'他人的解释'};
  verify([other],2,none);
  verify([other,{...first,recordedDay:2,millis:90}],2,none);
  verify([{...first,derivedFrom:'missing'},other],2,none);
  verify([{...first,assertionKind:'pending'},other],2,none);
});
test('H06 私密历史与独立公开阳性并存，不改变可见范围',()=>{
  const safe={...plain,operationId:'open',claimId:'sign',eventId:'other',rootId:'sheet',millis:10,
    visibility:'public',text:'合成签到记录',direction:0};
  const rows=[first,safe,report],group=[{text:'合成签到记录'}];
  const v=verify(rows,2,expected,{registry:[safe],group});
  assert.deepEqual(v.supported,['sign']);assert.deepEqual(strictView([safe],scope,[safe]).asOf(2).group,group);
  const ctx={scene:'group',privacy:'public',person:'person:B',audience:'room:lab'};
  const releases=[{...ctx,kind:'dated-observation',source:safe,recordedDay:1,millis:20,ordinal:1}];
  const h=viewpoint({scope,rows,releases}),before=h.review(2);
  assert.deepEqual(h.express(ctx,2),[{kind:'historical-observation',day:1,text:safe.text}]);
  assert.deepEqual(h.review(2),before);
});
test('H07 旧页落在 200 条窗口外，迟到补入后跨进程恢复且不能提前出现',()=>{
  const padding=Array.from({length:200},(_,i)=>({...plain,operationId:`pad${i}`,millis:100+i,
    claimId:`other${i}`,eventId:`event${i}`,rootId:`source${i}`,direction:0,text:`合成中性材料 ${i}`}));
  const rows=[first,...padding,report];
  const v=verify(rows,2,expected,{child:true});
  assert.equal(v.history.length,202);assert.equal(v.facts.length,200);assert.ok(!v.supported.includes('miss'));
  const h=mixed(rows.slice(1),scope).extend([first]);
  assert.deepEqual(h.current(1,49).decision.historicalAffects,[]);
  assert.deepEqual(h.current(1,50,1).decision.historicalAffects,expected.affects);
  assert.deepEqual(h.current(2,39).decision.negative,['miss']);
  assert.deepEqual(h.current(2,40,1).decision.negative,[]);
});

test('E03 原始错指分支与反向错指均整次拒绝，正向有实际阳性对照',()=>{
  const f=locked('offline-m2/fixture.json','2daaf8f1b53efe79b4db81c5ccdcc6b8c8edd83835cd27b0f97a4fe9a86f99e2');
  const spec=f.cases.find(c=>c.id==='M2-E03'),branch=spec.branches.find(b=>b.name==='misdirected-existing-id');
  assert.equal(branch.status,'BLOCKED');assert.equal(branch.replaceMetadataOf,'c5');
  const subject={subjectKey:f.defaults.subjectKey,topic:f.defaults.topic};
  const want={affects:[['c1','失望']],interpretations:[]};
  for(const [patch,target,page] of [[branch.metadata,'B','c1'],[{...branch.metadata,link:['correction','c4'],supersedesClaimIds:['A']},'A','c4']]){
    const rows=spec.rows.map(([operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,meta],i)=>({
      ...f.defaults,operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,millis:0,ordinal:i,
      sourceType:'verification',...(operationId===branch.replaceMetadataOf?patch:meta)}));
    const before=verify(rows,4,want,{subject});const after=verify(rows,5,want,{subject});
    const audit=after.correctionAudit;assert.equal(audit.length,1);assert.equal(audit[0].status,'LINK_MISMATCH');
    assert.deepEqual(audit[0].record.targets,[target]);assert.equal(audit[0].record.link,page);
    assert.deepEqual(after.negative,['A','B']);assert.deepEqual(after.inactiveSourceIds,[]);
    assert.equal(after.activeNegative,1);assert.deepEqual(after.facts,before.facts);
    assert.deepEqual(after.roots,['rc1','rc2']);assert.deepEqual(after.history.at(-1),rows.at(-1));
    console.log('E03',page,target,audit[0].status,after.negative,after.inactiveSourceIds);
    const valid=[...rows.slice(0,-1),{...rows.at(-1),link:['correction','c1'],supersedesClaimIds:['A']}];
    const ok=verify(valid,5,want,{subject});assert.equal(ok.correctionAudit[0].status,'APPLIED');
    assert.deepEqual(ok.negative,['B']);assert.deepEqual(ok.inactiveSourceIds,['c1','c2','c3']);
  }
});
