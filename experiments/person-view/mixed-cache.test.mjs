import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {deserialize} from 'node:v8';
import {mixed,reopen} from './mixed.mjs';
import {sample} from './scale-mixed.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const sha=b=>createHash('sha256').update(b).digest('hex');
const rows=Array.from({length:40},(_,i)=>sample(i));
rows[0].visibility='public';

test('只从二进制缓存重启；公开授权必须在新进程重新提供',()=>{
  const bytes=mixed(rows,scope,[rows[0]],{interval:4}).encode();
  const out=execFileSync(process.execPath,['--input-type=module','-e',`
    import {readFileSync} from 'node:fs';
    import {serialize} from 'node:v8';
    import {reopen} from './mixed.mjs';
    const h=reopen(readFileSync(0),process.argv[1],JSON.parse(process.argv[2]));
    process.stdout.write(serialize(h.asOf(31)));`,sha(bytes),JSON.stringify(scope)],
    {input:bytes,cwd:new URL('.',import.meta.url),maxBuffer:8*1024*1024});
  const v=deserialize(out);
  assert.deepEqual(v,strictView(rows,scope).asOf(31));
  assert.deepEqual(v.group,[]);
  assert.deepEqual(reopen(bytes,sha(bytes),scope,[rows[0]]).asOf(31).group,[{text:rows[0].text}]);
});
test('错误议题或损坏字节在使用缓存前拒绝',()=>{
  const bytes=mixed(rows,scope).encode(),digest=sha(bytes);
  assert.throws(()=>reopen(bytes,digest,{...scope,topic:'other'}),/CACHE_SCOPE/);
  bytes[0]^=1;
  assert.throws(()=>reopen(bytes,digest,scope),/CACHE_CHANGED/);
});
test('迟到材料把旧事件连接起来，原始输入重建后每条修订仍与完整路径一致',()=>{
  const start=rows.filter(r=>r.operationId!=='op14'&&r.operationId!=='op15');
  const old=mixed(start,scope,[],{interval:3});
  const input=old.exportRows().concat(rows[14],rows[15]);
  const updated=mixed(input,scope,[],{interval:3});
  assert.ok(updated.stats().components<old.stats().components);
  assert.deepEqual([...updated.iterate()],strictView(input,scope).asOf(31).revisions);
  assert.deepEqual(old.exportRows(),start);
});
test('原文或引用改变不复用上次授权；恢复后范围查询不丢边界',()=>{
  const bytes=mixed(rows,scope,[],{interval:4}).encode();
  const view=reopen(bytes,sha(bytes),scope,[{...rows[0],text:'另一个版本'}]);
  const expected=strictView(rows,scope).asOf(31);
  assert.deepEqual(view.asOf(31).group,[]);
  for(const a of [0,3,4,5,10,24,35])assert.deepEqual([...view.iterate(a,a+1)],expected.revisions.slice(a,a+1));
});
