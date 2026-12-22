import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {engine} from './offline-m2/unified.mjs';
import {incremental} from './incremental.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const directory={subjects:[scope.subjectKey],topics:[scope.topic]};
const elapsed=t=>Number((performance.now()-t).toFixed(3));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const peak=()=>Number((process.resourceUsage().maxRSS/1024).toFixed(2));
export function make(i){
  const event=Math.floor(i/10),pos=i%10,day=1+Math.floor(i/400);
  const base={...scope,operationId:`op${i}`,eventId:`e${event}`,rootId:`r${event}`,claimId:`c${event}`,
    speakerKey:'self',assertionKind:'verified',claimStatus:'supported',visibility:'private',sourceType:'verification',
    text:`合成约定 ${event} 记录 ${pos}`,occurredDay:day,recordedDay:day,millis:i%400,ordinal:1,direction:-1};
  if(pos>=1&&pos<=7)return {...base,derivedFrom:`op${i-pos}`,sourceType:'diary'};
  if(pos>=8)return {...base,link:['correction',`op${i-pos+(pos===8?0:8)}`],direction:0,
    rootId:`verify${i}`,reason:'合成核对',claimId:`fix${i}`,supersedesClaimIds:[pos===8?base.claimId:`fix${i-1}`]};
  return base;
}
function inspect(out,n){
  const {decision:v}=out;
  assert.equal(v.eventCount,n/10);assert.equal(v.rootCount,3*n/10);
  assert.equal(v.history.length,n);assert.equal(v.activeNegative,0);
  assert.equal(v.inactiveSourceIds.length,n*0.9);assert.equal(v.facts.length,n/10);
  assert.deepEqual(v.facts.map(x=>x.claimId).sort(),Array.from({length:n/10},(_,i)=>`fix${10*i+9}`).sort());
  return hash(out);
}
function worker(mode,file){
  const started=performance.now();
  const rows=JSON.parse(readFileSync(file,'utf8')),n=rows.length;
  if(mode==='full'){
    const t=performance.now();
    const h=engine(rows,directory).select(scope);
    const out={decision:h.at(31).decision,group:h.group(31)};
    return {ms:elapsed(t),digest:inspect(out,n)};
  }
  if(mode==='log'||mode==='logUpdate'){
    const t=performance.now();
    if(mode==='log'){
      const cold=strictView(rows,scope).asOf(31);
      const replayMs=elapsed(t);
      assert.equal(cold.revisions.length,n);
      return {replayMs,digest:hash(cold)};
    }
    const h=incremental(scope);
    for(const r of rows.slice(0,-1))h.append(r);
    h.asOf(31);
    const warmupMs=elapsed(t);
    const start=performance.now();h.append(rows.at(-1));const updated=h.asOf(31);
    const updateMs=elapsed(start);
    assert.deepEqual(h.stats(),{reused:n-1,rebuilt:1});
    return {warmupMs,updateMs,reused:n-1,rebuilt:1,digest:hash(updated)};
  }
  const view=incremental(scope);
  for(let i=0;i<n-1;i++)view.append(rows[i]);
  if(mode==='append')view.current(31);
  const t=performance.now();view.append(rows.at(-1));const appendMs=elapsed(t);
  const out=view.current(31);
  const ms=elapsed(mode==='append'?t:started);
  return {ms,appendMs,digest:inspect(out,n)};
}
if(process.argv[1]===fileURLToPath(import.meta.url) && process.argv[2]){
  const data=worker(process.argv[2],process.argv[3]);
  console.log(JSON.stringify({...data,peakMiB:peak()}));
}else if(process.argv[1]===fileURLToPath(import.meta.url)){
  const dir=mkdtempSync(join(tmpdir(),'ce-scale-'));
  for(const n of [200,1000,10000]){
    const file=join(dir,`${n}.json`);
    writeFileSync(file,JSON.stringify(Array.from({length:n},(_,i)=>make(i))),{flag:'wx'});
    const result={n,node:process.version,bytes:statSync(file).size};
    for(const mode of ['full','append','restart','log','logUpdate']){
      const logMode=mode.startsWith('log');
      const proc=spawnSync(process.execPath,['--max-old-space-size=384',fileURLToPath(import.meta.url),mode,file],
        {timeout:logMode?20000:30000,killSignal:'SIGKILL',encoding:'utf8'});
      if(logMode&&proc.error?.code==='ETIMEDOUT')result[mode]={status:'TIMEOUT',budgetMs:20000};
      else{
        assert.equal(proc.status,0,proc.stderr||String(proc.error));
        result[mode]=JSON.parse(proc.stdout);
      }
    }
    assert.equal(result.full.digest,result.append.digest);assert.equal(result.full.digest,result.restart.digest);
    if(result.log.digest&&result.logUpdate.digest)assert.equal(result.log.digest,result.logUpdate.digest);
    console.log(JSON.stringify(result));
  }
}
