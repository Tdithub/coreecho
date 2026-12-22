import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mixed} from './mixed.mjs';
import {sample} from './scale-mixed.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const ms=t=>Number((performance.now()-t).toFixed(2));
function bench(n,kind){
  const rows=Array.from({length:n},(_,i)=>{
    const r=sample(i);
    // The only change is the material used for the independent verifications.
    if(kind==='dense'&&i%10===4)r.rootId='one-shared-record';
    if(kind==='linked'&&i%10===4&&i>4)r.link=['supplement',`op${i-10}`];
    return r;
  });
  const extra={...rows[0],operationId:'late',rootId:'late-material',ordinal:2,text:'补充核验',
    link:['supplement','op20']};
  const t=performance.now();const h=mixed(rows,scope);const buildMs=ms(t);
  // Only the explicit counter links join adjacent events. Supplements must
  // survive in the original history without joining their computation groups.
  assert.equal(h.stats().components,n/20);
  const u=performance.now();const updated=h.extend([extra]);const extendMs=ms(u);
  const {reusedRows,rebuiltRows}=updated.stats();
  assert.equal(rebuiltRows,19);
  assert.equal(reusedRows+rebuiltRows,n*0.9+1);
  const all=[...rows,extra];const c=performance.now();const cold=mixed(all,scope);const coldMs=ms(c);
  const compareStart=performance.now();
  const current=updated.current(31);
  assert.deepEqual(current,cold.current(31));
  const links=current.decision.history.filter(r=>r.link?.[0]==='supplement');
  assert.equal(links.length,kind==='linked'?n/10:1);
  assert.deepEqual(links[0].link,['supplement','op20']);
  if(kind==='linked')for(let j=1;j<links.length;j++){
    assert.equal(links[j].operationId,`op${10*j+4}`);
    assert.deepEqual(links[j].link,['supplement',`op${10*j-6}`]);
  }
  if(kind==='dense'){
    assert.equal(current.decision.sharedRoots.length,1);
    assert.equal(current.decision.sharedRoots[0].length,1+n/10);
    assert.equal(current.decision.rootCount,3*n/10+2);
  }
  const expected=cold.iterate();let count=0;
  for(const rev of updated.iterate()){assert.deepEqual(rev,expected.next().value);count++;}
  assert.ok(expected.next().done);assert.equal(count,n*0.9+1);
  if(n===200)assert.deepEqual(updated.asOf(31),strictView(all,scope).asOf(31));
  return {kind,n,buildMs,extendMs,coldMs,compareMs:ms(compareStart),reusedRows,rebuiltRows,count,links:links.length,peakMiB:process.resourceUsage().maxRSS/1024};
}
if(process.argv[2])console.log(JSON.stringify(bench(+process.argv[2],process.argv[3])));
else for(const [n,kind] of [[200,'split'],[200,'dense'],[1000,'split'],[1000,'dense'],[10000,'dense'],[200,'linked'],[1000,'linked'],[10000,'linked']]){
  const r=spawnSync(process.execPath,['--max-old-space-size=384',fileURLToPath(import.meta.url),String(n),kind],
    {encoding:'utf8',timeout:25000,killSignal:'SIGKILL'});
  if(r.error?.code==='ETIMEDOUT')console.log(JSON.stringify({kind,n,status:'TIMEOUT',budgetMs:25000}));
  else {assert.equal(r.status,0,r.stderr);process.stdout.write(r.stdout);}
}
