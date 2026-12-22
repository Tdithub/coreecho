import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,fork} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {openLab} from './lab14.mjs';

const page=(id,extra={})=>({type:'page',operationId:`create-${id}`,id,body:`虚构约定 ${id}`,
  baseRevision:0,subject:'甲',topic:'约定',occurredAt:1,recordedAt:1,...extra});
const edit=operationId=>page('a',{operationId,baseRevision:1,body:operationId,recordedAt:2});
const link=(from,to,extra={})=>({type:'link',operationId:`${from}->${to}`,from,to,fromRevision:1,
  toRevision:1,kind:'correction',reason:'确认改期',recordedAt:2,...extra});
const view=(db,t=10)=>db.at('甲','约定',t);
function setup(t){
  const file=join(mkdtempSync(join(tmpdir(),'lab14-fake-')),'h.db');
  const db=openLab(file,{create:true});
  db.batch([page('a'),page('b')]);
  db.close();
  return file;
}
function check(t,file){
  const db=openLab(file);t.after(()=>db.close());
  assert.equal(db.integrity(),'ok');
  return db;
}

for(const when of ['before','after']) test(`强制终止：${when==='before'?'提交前全部撤回':'提交后未回执仍可幂等重试'}`,t=>{
  const file=setup(t), ops=[edit('rev2'),link('a','b')];
  // Instrument only this child process, exactly at the COMMIT of the real batch.
  const child=`import {DatabaseSync} from 'node:sqlite';
    import {openLab} from ${JSON.stringify(new URL('./lab14.mjs',import.meta.url).href)};
    const db=openLab(process.argv[1]);const orig=DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec=function(q){
      if(q==='COMMIT' && this.isTransaction){
        if(process.argv[2]==='after') orig.call(this,q);
        process.kill(process.pid,'SIGKILL');
      }
      return orig.call(this,q);
    };
    db.batch(JSON.parse(process.argv[3]));`;
  assert.throws(()=>execFileSync(process.execPath,['--input-type=module','-e',child,file,when,JSON.stringify(ops)],
    {stdio:'pipe',timeout:10000}),e=>e.signal==='SIGKILL');
  const db=check(t,file), old=view(db);
  const committed=when==='after';
  assert.equal(old.get('a').revision,committed?2:1);
  assert.equal(old.get('a',1).body,'虚构约定 a');
  assert.equal(old.related('a').length,committed?1:0);
  assert.deepEqual(db.batch(ops),[!committed,!committed]);
  assert.equal(view(db).get('a').revision,2);
  assert.equal(view(db).related('a').length,1);
  assert.equal(view(db).get('a',3),undefined);
});

async function race(t,file,left,right){
  const workers=[left,right].map(op=>{
    const child=fork(new URL('./writer14.mjs',import.meta.url),[file,JSON.stringify(op)],{execArgv:[],timeout:15000});
    t.after(()=>{if(child.exitCode===null && child.signalCode===null) child.kill();});
    return {child,ready:once(child,'message'),exit:once(child,'exit')};
  });
  await Promise.all(workers.map(async w=>assert.equal((await w.ready)[0],'ready')));
  const results=workers.map(w=>once(w.child,'message'));
  for(const w of workers) w.child.send('start');
  const out=(await Promise.all(results)).map(([message])=>message).sort();
  for(const w of workers)assert.deepEqual(await w.exit,[0,null]);
  return out;
}
test('同一旧版本同时改写：一个胜出，一个明确过期',{timeout:20000},async t=>{
  const file=setup(t);
  assert.deepEqual(await race(t,file,edit('left'),edit('right')),['STALE_WRITE','written']);
  const v=view(check(t,file));
  assert.equal(v.get('a').revision,2);assert.ok(['left','right'].includes(v.get('a').body));
  assert.equal(v.get('a',1).body,'虚构约定 a');
});
test('两个进程重放同一操作只产生一个版本',{timeout:20000},async t=>{
  const file=setup(t);
  assert.deepEqual(await race(t,file,edit('x'),edit('x')),['duplicate','written']);
  const db=check(t,file);assert.equal(view(db).get('a').revision,2);
  assert.throws(()=>db.write({...edit('x'),body:'另一个正文'}),/OP_CONFLICT/);
});
test('并发反向关联不能绕过防环',{timeout:20000},async t=>{
  const file=setup(t);
  assert.deepEqual(await race(t,file,link('a','b'),link('b','a')),['CYCLE','written']);
  assert.equal(view(check(t,file)).related('a').length,1);
});
test('两页同时更新不丢失；相同毫秒的旧快照不漂移',{timeout:20000},async t=>{
  const file=setup(t), db=check(t,file);
  const snap=view(db,2);
  assert.deepEqual(await race(t,file,edit('left'),{...edit('right'),id:'b'}),['written','written']);
  assert.deepEqual(snap.hot().map(x=>x.revision),[1,1]);
  assert.deepEqual(view(db,2).hot().map(x=>x.revision),[2,2]);
});
test('批次中途出错：不留下正文、关系或操作号',t=>{
  const db=check(t,setup(t));
  assert.throws(()=>db.batch([edit('v2'),link('a','b'),link('b','a')]),/CYCLE/);
  assert.equal(view(db).get('a').revision,1); assert.deepEqual(view(db).related('a'),[]);
  assert.equal(db.write(edit('v2')),true);
});
test('第201页、窗外回查、晚记录、固定版本、范围和不可回填',t=>{
  const db=check(t,setup(t));
  db.batch(Array.from({length:199},(_,i)=>page('x'+i)));
  assert.equal(view(db).count,201);assert.equal(view(db).hot().length,200);
  assert.ok(!view(db).hot().some(x=>x.id==='a'));
  db.write(page('verify',{recordedAt:5}));
  assert.throws(()=>db.write(link('a','verify')),/LINK_BEFORE_ENDPOINT/);
  db.write(link('a','verify',{recordedAt:6}));
  db.write({...edit('v2'),recordedAt:7});
  assert.equal(view(db,4).get('verify'),undefined);
  assert.deepEqual(view(db,5).related('a'),[]);
  assert.equal(view(db,6).get('a',2),undefined);
  assert.equal(view(db).related('verify')[0].from.body,'虚构约定 a');
  assert.equal(view(db).get('a').body,'v2');
  assert.deepEqual(db.at('乙','约定',10).related('a'),[]);
  assert.throws(()=>db.write(page('late')),/BACKDATED_WRITE/);
});
test('关系拒绝自指、断链、跨人物、跨议题及多跳成环',t=>{
  const db=check(t,setup(t));
  db.batch([page('c'),page('d',{subject:'乙'}),page('e',{topic:'别的事'}),link('a','b'),link('b','c')]);
  for(const [op,re] of [[link('a','a'),/SELF_LINK/],[link('a','f'),/MISSING_VERSION/],
    [link('a','d'),/CROSS_SCOPE/],[link('a','e'),/CROSS_SCOPE/],[link('c','a'),/CYCLE/]]){
    assert.throws(()=>db.write(op),re);
  }
});
