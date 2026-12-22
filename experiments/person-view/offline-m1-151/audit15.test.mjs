import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openLab} from './lab14.mjs';
import {rehearse,exportInitial,rollbackPreview} from './legacy15.mjs';

const dest=()=>join(mkdtempSync(join(tmpdir(),'m1-accept-')),'fake.db');
const source=JSON.stringify({version:1,pages:['甲','乙'].map((who,i)=>({
  id:`p${i}`,title:`模拟${who}`,persons:[who],scene:'private',body:`${who}的约定`,at:1
}))});
const importFake=f=>rehearse(f,source,2);
function change(f,sql){const db=new DatabaseSync(f);try{db.exec(sql)}finally{db.close()}}

test('身份未核实的两页不能因均属待整理区就建立事实纠正关系',()=>{
  const f=dest();importFake(f);const h=openLab(f);
  try{assert.throws(()=>h.write({operationId:'edge',type:'link',from:'p0',to:'p1',fromRevision:1,toRevision:1,
    recordedAt:3,kind:'correction',reason:'模拟'}),/UNASSIGNED/)}finally{h.close()}
});
test('影子库未完成时，不能作为普通历史库读取',()=>{
  const f=dest();
  assert.throws(()=>rehearse(f,source,2,phase=>{if(phase==='after-pages')throw Error('stop')}),/stop/);
  assert.throws(()=>{const h=openLab(f);h.close()},/NOT_READY/);
  assert.equal(importFake(f).status,'imported');
});
test('元数据受损但总页数正确：阻止错误回退',()=>{
  const f=dest();importFake(f);
  change(f,`UPDATE meta15 SET meta='{}' WHERE id='p0'`);
  assert.throws(()=>rollbackPreview(f),/INTEGRITY/);
});
test('索引中的主体与正文分离：拒绝将其视为已成功导入',()=>{
  const f=dest();importFake(f);
  change(f,`UPDATE pages SET subject='other' WHERE id='p0'`);
  assert.throws(()=>importFake(f),/INVALID_PROJECTION/);
});
test('外来实验库不能被旧数据导入器接管',()=>{
  const f=dest();openLab(f,{create:true}).close();
  assert.throws(()=>importFake(f),/FOREIGN_STAGE/);
  assert.throws(()=>exportInitial(f),/NOT_READY/);
});
test('基础表建好但暂存表未建时中断，同一目标可重试',()=>{
  const f=dest();
  assert.throws(()=>rehearse(f,source,2,phase=>{if(phase==='after-schema')throw Error('interrupt')}),/interrupt/);
  assert.equal(importFake(f).status,'imported');
  assert.deepEqual(exportInitial(f),JSON.parse(source));
});
test('旧 at=0 表示未知；首版按导入时刻可见，导出保留 0',()=>{
  const f=dest(),raw=[{id:'unknown',at:0,title:'虚构',body:'没有记录日期'}];
  rehearse(f,JSON.stringify(raw),2);
  const h=openLab(f);
  try{assert.equal(h.at('legacy:unassigned','legacy:unclassified',2).get('unknown').occurredAt,2)}finally{h.close()}
  assert.deepEqual(exportInitial(f),raw);
});
test('仅新增关系记录，仍必须拒绝回退',()=>{
  const f=dest();importFake(f);
  change(f,`INSERT INTO events(oid,stamp,payload) VALUES('extra-link',3,'{"type":"link"}')`);
  assert.throws(()=>rollbackPreview(f),/NEW_HISTORY_EXISTS/);
});
