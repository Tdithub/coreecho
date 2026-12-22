import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {make} from './scale.mjs';
import {checkpointed} from './checkpoint.mjs';
import {incremental} from './incremental.mjs';
const previous=readFileSync(new URL('scale-split.jsonl',import.meta.url),'utf8').trim().split('\n').map(JSON.parse);
const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const elapsed=t=>Number((performance.now()-t).toFixed(3));
const hash=()=>createHash('sha256');
function measure(n){
  const old=previous.find(x=>x.n===n),rows=Array.from({length:n},(_,i)=>make(i));
  assert.equal(Buffer.byteLength(JSON.stringify(rows)),old.bytes);
  const index=checkpointed(scope);
  const start=performance.now();
  for(let i=0;i<n-1;i++)index.append(rows[i]);
  index.build();const warmMs=elapsed(start);
  const t=performance.now();index.append(rows.at(-1));index.build();const last=index.revision(n-1);
  const appendLastMs=elapsed(t);
  assert.equal(last.operations[0][0],rows.at(-1).operationId);
  assert.equal(index.stats().rebuilt,n);
  const queries=[];
  for(let i=0;i<50;i++){
    const k=(7919*i)%n,t=performance.now();const v=index.revision(k);
    queries.push(elapsed(t));assert.equal(v.operations[0][0],rows[k].operationId);
  }
  queries.sort((a,b)=>a-b);
  const current=incremental(scope);for(const r of rows)current.append(r);
  const result=current.current(31);
  assert.equal(hash().update(JSON.stringify(result)).digest('hex'),old.full.digest);
  const digest=hash().update(JSON.stringify(result).slice(0,-1)+',"revisions":[');
  const scan=performance.now();let count=0,bytes=0;
  for(const v of index.iterate()){
    assert.equal(v.operations[0][0],rows[count].operationId);
    const json=JSON.stringify(v);if(count)digest.update(',');digest.update(json);
    bytes+=Buffer.byteLength(json);count++;
  }
  const scanMs=elapsed(scan),actual=digest.update(']}').digest('hex');
  assert.equal(count,n);
  if(old.log.digest)assert.equal(actual,old.log.digest);
  return {n,warmMs,appendLastMs,lookupMedianMs:queries[24],lookupP95Ms:queries[47],scanMs,
    bytes,count,checkpoints:index.stats().checkpoints,peakMiB:process.resourceUsage().maxRSS/1024,
    match:old.log.digest?'FULL':'CURRENT_ONLY',digest:actual};
}
if(process.argv[2])console.log(JSON.stringify(measure(Number(process.argv[2]))));
else for(const n of [200,1000,10000]){
  const r=spawnSync(process.execPath,['--max-old-space-size=384',fileURLToPath(import.meta.url),String(n)],
    {encoding:'utf8',timeout:90000,killSignal:'SIGKILL'});
  if(r.error?.code==='ETIMEDOUT')console.log(JSON.stringify({n,status:'TIMEOUT'}));
  else{assert.equal(r.status,0,r.stderr);process.stdout.write(r.stdout);}
}
