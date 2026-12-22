import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {openLab} from './lab14.mjs';
import {rehearse,exportInitial,rollbackPreview} from './legacy15.mjs';

const stamp=Date.UTC(2026,0,25),at=Date.UTC(2026,0,1);
function sample(i){
  const body=`第 ${i} 次虚构约定\n甲和乙都到了 🌱`;
  return {id:`p${i}`,title:`虚构记录 ${i}`,period:'2026-01-01',at,chars:body.length,body,
    sourceText:'仅作演练的私密来源\n第二行',memberIds:['m1','m2'],tags:['约定','虚构'],
    scene:'private',persons:['甲','乙'],relation:'朋友',openCount:i,lastOpenedAt:at+20,
    affect:{warmth:-0.25,flavor:'苦',label:'失望',count:2,at},extra:{unknown:[null,0,false]}};
}
function fake(raw){
  const dir=mkdtempSync(join(tmpdir(),'ce15-fake-'));
  const src=join(dir,'sample.json'),dest=join(dir,'shadow.db');
  const original=JSON.stringify(raw,null,2);
  writeFileSync(src,original,{flag:'wx'});
  return {src,dest,original,run:()=>rehearse(dest,readFileSync(src,'utf8'),stamp)};
}
const scope=['legacy:unassigned','legacy:unclassified'];
test('201 页全量往返，元数据、顺序、空值、扩展字段与源文件完整',()=>{
  const raw={version:1,custom:'保留',pages:Array.from({length:201},(_,i)=>sample(i+1))};
  const f=fake(raw);
  assert.deepEqual(f.run(),{status:'imported',pages:201});
  assert.deepEqual(f.run(),{status:'already-imported',pages:201});
  assert.deepEqual(exportInitial(f.dest),raw);
  assert.throws(()=>rollbackPreview(f.dest),/V1_WOULD_TRUNCATE/);
  const db=openLab(f.dest);
  try{
    const v=db.at(...scope,stamp);
    assert.equal(v.count,201);assert.equal(v.hot().length,200);
    assert.equal(v.get('p1').body,raw.pages[0].body);
    assert.equal(v.get('p1',2),undefined);
    assert.equal(db.at(...scope,stamp-1).count,0);
    assert.equal(db.at('甲','约定',stamp).count,0);
    assert.equal(db.integrity(),'ok');
  }finally{db.close()}
  assert.equal(readFileSync(f.src,'utf8'),f.original);
});
test('旧数组、text 别名、无时间、无版本对象、空集合原样还原',()=>{
  for(const raw of [[{id:'a',title:'旧页',text:'  正文  ',at:0,affect:null}],{pages:[sample(1)]},[],{version:1,pages:[]}]){
    const f=fake(raw);f.run();assert.deepEqual(exportInitial(f.dest),raw);
  }
});
test('发现重复 ID、坏页、不认识的格式或越界数值，在建库前拒绝',()=>{
  for(const raw of [[sample(1),sample(1)],[sample(1),{...sample(2),body:''}],{version:2,pages:[]},
    {version:1,pages:null},[{...sample(1),at:stamp+1}],[{...sample(1),openCount:2**54}]]){
    const f=fake(raw);assert.throws(f.run,/DUPLICATE_ID|BAD_BODY|BAD_ENVELOPE|UNKNOWN_TIME|UNSAFE_NUMBER/);
    assert.equal(existsSync(f.dest),false);
  }
  const f=fake([]);assert.throws(()=>rehearse(f.dest,'{"pages":[',stamp),SyntaxError);
  assert.equal(existsSync(f.dest),false);
});
test('变更源数据或导入时间不能伪装成重复执行',()=>{
  const f=fake([sample(1)]);f.run();
  assert.throws(()=>rehearse(f.dest,JSON.stringify([{...sample(1),openCount:12}]),stamp),/SOURCE_CONFLICT/);
  assert.throws(()=>rehearse(f.dest,f.original,stamp+1),/SOURCE_CONFLICT/);
  assert.deepEqual(exportInitial(f.dest),[sample(1)]);
});
for(const stage of ['after-pages','first-meta','after-ready'])test(`子进程在 ${stage} 终止：重试不重写页面、未完成不导出`,()=>{
  const raw=[sample(1),sample(2)],f=fake(raw);
  const code=`import {rehearse} from ${JSON.stringify(new URL('./legacy15.mjs',import.meta.url).href)};
    import {readFileSync} from 'node:fs';
    rehearse(process.argv[1],readFileSync(process.argv[2],'utf8'),${stamp},
      phase=>{if(phase===process.argv[3])process.kill(process.pid,'SIGKILL')});`;
  assert.throws(()=>execFileSync(process.execPath,['--input-type=module','-e',code,f.dest,f.src,stage],
    {stdio:'pipe',timeout:10000}),e=>e.signal==='SIGKILL');
  if(stage==='after-ready')assert.deepEqual(exportInitial(f.dest),raw);
  else assert.throws(()=>exportInitial(f.dest),/NOT_READY/);
  assert.throws(()=>rehearse(f.dest,JSON.stringify([sample(3)]),stamp),/SOURCE_CONFLICT/);
  assert.equal(f.run().status,stage==='after-ready'?'already-imported':'imported');
  assert.deepEqual(exportInitial(f.dest),raw);
  const sql=new DatabaseSync(f.dest,{readOnly:true});
  try{assert.equal(sql.prepare('select count(*) n from events').get().n,2)}finally{sql.close()}
  assert.equal(readFileSync(f.src,'utf8'),f.original);
});
test('模拟改写后导出的是迁移初态，不覆盖旧源或新版本',()=>{
  const f=fake([sample(1)]);f.run();
  assert.deepEqual(rollbackPreview(f.dest),[sample(1)]);
  const h=openLab(f.dest);
  try{
    h.write({type:'page',operationId:'edit1',id:'p1',baseRevision:1,subject:scope[0],topic:scope[1],
      occurredAt:at,recordedAt:stamp+1,body:'模拟改写'});
    const restored=exportInitial(f.dest);
    assert.throws(()=>rollbackPreview(f.dest),/NEW_HISTORY_EXISTS/);
    assert.deepEqual(restored,JSON.parse(f.original));
    assert.equal(h.at(...scope,stamp+1).get('p1').body,'模拟改写');
    assert.equal(readFileSync(f.src,'utf8'),f.original);
  }finally{h.close()}
});
test('正好 200 页可预览回退；未分配身份不能关联',()=>{
  const raw=Array.from({length:200},(_,i)=>sample(i+1));
  const f=fake(raw);f.run();assert.deepEqual(rollbackPreview(f.dest),raw);
  const h=openLab(f.dest);
  try{
    assert.throws(()=>h.write({type:'link',operationId:'link',from:'p1',fromRevision:1,to:'p2',toRevision:1,
      kind:'counter',reason:'虚构反例',recordedAt:stamp+1}),/UNASSIGNED/);
    assert.deepEqual(rollbackPreview(f.dest),raw);
  }finally{h.close()}
});
