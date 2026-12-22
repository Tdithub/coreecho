import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serialize} from 'node:v8';
import {make} from './scale.mjs';
import {mixed,reopen} from './mixed.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const hash=()=>createHash('sha256');
const elapsed=t=>Number((performance.now()-t).toFixed(3));
const old=readFileSync(new URL('scale-shared.jsonl',import.meta.url),'utf8').trim().split('\n').map(JSON.parse);
export function sample(i){
  const row=make(i),j=i%10,base=i-j;
  if(j===1)return {...row,sourceType:'verification',derivedFrom:undefined,assertionKind:'report',speakerKey:'person:B',
    rootId:`report${base}`,eventId:`said${base}`,claimId:`statement${base}`,direction:0,
    allegation:{eventId:row.eventId,claimId:row.claimId,occurredDay:row.occurredDay,claimStatus:'pending'}};
  if(j===2){const {operationId,occurredDay,recordedDay,millis,ordinal}=row;
    return {...scope,operationId,occurredDay,recordedDay,millis,ordinal,action:'recall',target:`op${base}`};}
  if(j===3)return {...row,sourceType:'reflection',derivedFrom:undefined,assertionKind:'interpretation',
    claimId:null,rootId:null,direction:0,text:'也许是我误会了',link:['reinterpret',`op${base}`]};
  if(j===4)return {...row,sourceType:'verification',derivedFrom:undefined,rootId:`joint${Math.floor(i/20)}`};
  if(j===5&&base%20===10)return {...row,link:['counter',`op${base-10}`]};
  return row;
}

function measure(n,kind){
  const rows=Array.from({length:n},(_,i)=>kind==='mixed'?sample(i):make(i));
  const start=performance.now();const h=mixed(rows,scope);const buildMs=elapsed(start);
  const {revisions}=h.stats();
  const bytes=h.encode(),digest=hash().update(bytes).digest('hex');
  const t=performance.now();const back=reopen(bytes,digest,scope);const reopenMs=elapsed(t);
  const qs=[];
  for(let i=0;i<50;i++){
    const k=(i*7919)%revisions,ts=performance.now();const entry=back.revision(k);
    qs.push(elapsed(ts));assert.deepEqual(entry,h.revision(k));
  }
  qs.sort((a,b)=>a-b);
  const snap=back.current(31);
  if(kind==='mixed'){
    assert.equal(snap.decision.hits,n/10);assert.equal(snap.decision.interpretationHistory.length,n/10);
    assert.equal(snap.decision.verifiedStatementCount,n/10);assert.equal(snap.decision.sharedRoots.length,n/20);
  }
  const scan=performance.now();
  const all=hash().update(JSON.stringify(snap).slice(0,-1)+',"revisions":[');
  let count=0,expanded=2,independentV8=0;
  for(const entry of back.iterate()){
    if(count++){all.update(',');expanded++;}
    const text=JSON.stringify(entry);expanded+=Buffer.byteLength(text);all.update(text);
    independentV8+=serialize(entry).length;
  }
  const scanMs=elapsed(scan),output=all.update(']}').digest('hex');assert.equal(count,revisions);
  if(kind==='baseline')assert.equal(output,old.find(x=>x.n===n).digest);
  if(kind==='mixed'&&n===200)assert.deepEqual(back.asOf(31),strictView(rows,scope).asOf(31));
  return {kind,...h.stats(),buildMs,reopenMs,lookupMedianMs:qs[24],lookupP95Ms:qs[47],scanMs,
    rawV8:serialize(rows).length,archiveV8:bytes.length,expandedJSON:expanded,independentV8,
    peakMiB:process.resourceUsage().maxRSS/1024,output};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(process.argv[2])console.log(JSON.stringify(measure(Number(process.argv[2]),process.argv[3])));
  else for(const [kind,n] of [['baseline',200],['baseline',1000],['mixed',200],['mixed',1000],['baseline',10000],['mixed',10000]]){
    const r=spawnSync(process.execPath,['--max-old-space-size=384',fileURLToPath(import.meta.url),String(n),kind],
      {encoding:'utf8',timeout:60000,killSignal:'SIGKILL'});
    assert.equal(r.status,0,r.stderr||String(r.error));process.stdout.write(r.stdout);
  }
}
