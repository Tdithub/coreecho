import {createHash,randomUUID} from 'node:crypto';
import {prepare,recordObservation} from './pilot.mjs';

// Pair labels and example answers are for the examiner only.
export function buildDeck({scope,asOf,history,pairs}){
  const records=history.map(([operationId,recordedDay,millis,ordinal,speakerKey,kind,text,rootId])=>
    ({...scope,operationId,recordedDay,millis,ordinal,speakerKey,kind,text,rootId}));
  const make=rows=>prepare({scope,asOf,records:rows});
  const baseline=make(records);
  const variants=pairs.map(([factor,target,text])=>{
    const original=baseline.records.find(r=>r.operationId===target);
    if(!original||original.text===text)throw Error('BAD_PAIR');
    const packet=make(records.map(r=>r.operationId===target?{...r,text}:r));
    return {factor,packet};
  });
  return {baseline,pairs:variants,repeat:make(records),reordered:baseline.records.toReversed()};
}

export function cards(scenario){
  const {baseline,pairs,repeat,reordered}=buildDeck(scenario);
  const entries=[{factor:'基线',packet:baseline},...pairs,{factor:'原样复测',packet:repeat},
    {factor:'逆序呈现',packet:prepare(baseline)}];
  return entries.map(({factor,packet},i)=>{
    const records=i===entries.length-1?reordered:packet.records;
    return {factor,packet,display:{question:scenario.question,records}};
  });
}

// Preserve the original compound contrast. This separate probe holds the
// personal project constant and changes only its stated urgency.
export function urgency(scenario){
  const {baseline}=buildDeck(scenario);
  const records=baseline.records.map(r=>r.operationId==='m08'?
    {...r,text:'我也想把今晚的时间留给自己的画，这件事对我很紧迫。'}:r);
  return prepare({...baseline,records});
}

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function bind({factor,packet,display},run,index){
  const trialId=digest([run,index,display.question,packet.scope,packet.asOf,display.records]).slice(0,16);
  const records=Object.freeze(display.records.map(r=>Object.freeze({...r,
    operationId:trialId+':'+r.operationId})));
  const presented=prepare({...packet,records});
  const content={trialId,question:display.question,scope:packet.scope,asOf:packet.asOf,records};
  const form=Object.freeze({...content,digest:digest(content)});
  const ids=new Set(records.map(r=>r.operationId));
  let recorded=false;
  function collect(input){
    if(recorded)throw Error('ALREADY_RECORDED');
    const envelope=structuredClone(input);
    if(envelope?.trialId!==trialId||envelope.digest!==form.digest)throw Error('WRONG_PRESENTATION');
    if(!Object.hasOwn(envelope,'response')||envelope.response===undefined)throw Error('MISSING_RESPONSE');
    for(const group of [envelope.response?.basis,envelope.response?.counter]){
      if(Array.isArray(group)&&Array.from(group).some(ref=>!ids.has(ref)))throw Error('WRONG_REFERENCE');
    }
    const result=recordObservation(presented,envelope.response);
    recorded=true;
    return {presentation:form,...result};
  }
  return Object.freeze({factor,form,collect});
}

// Only form is presented. A fixed run name is for reproducing a demo only.
// Use a fresh run for new observations.
export function trials(scenario,{run=randomUUID(),supplement=false}={}){
  if(typeof run!=='string'||!run.trim())throw Error('BAD_RUN');
  const entries=cards(scenario);
  if(supplement){
    const packet=urgency(scenario);
    entries.push({factor:'个人需要的紧迫度',packet,display:{question:scenario.question,records:packet.records}});
  }
  return entries.map((entry,i)=>bind(entry,run,i)).sort((a,b)=>
    a.form.trialId<b.form.trialId?-1:a.form.trialId>b.form.trialId?1:0);
}
