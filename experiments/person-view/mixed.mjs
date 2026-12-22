import {isDeepStrictEqual} from 'node:util';
import {serialize,deserialize} from 'node:v8';
import {createHash} from 'node:crypto';
import {compare,coordinate,position} from './strict.mjs';
import {incremental} from './incremental.mjs';
import {appointmentView,createView} from './offline-m2/cognition.mjs';
import {describe,validScope} from './offline-m2/unified.mjs';
import {normalize} from './offline-m2/replay.mjs';

// Only plain supplements on direct observations are navigational. Leave the
// link in history and in the visibility checks, not in the invalidation graph.
function linkRole(r){
  if(r.link==null)return 'none';
  if(!Array.isArray(r.link)||r.link.length!==2||typeof r.link[1]!=='string'||
     !r.link[1].trim()||r.link[1].trim()!==r.link[1]||r.link[1]===r.operationId||
     r.derivedFrom!=null||Object.hasOwn(r,'supersedesClaimIds')||r.assertionKind!=='verified'||
     r.claimStatus!=='supported'||!['verification','original'].includes(r.sourceType))return 'dependency';
  if(r.link[0]==='supplement')return 'association';
  if(r.link[0]==='counter'||r.link[0]==='corroborate')return 'evidence';
  return 'dependency';
}

// A late row can connect previously independent histories. Repartition before
// considering reuse, including links to sources not yet present in the batch.
function partition(rows,independentRoots){
  const parent=rows.map((_,i)=>i),owner=new Map();
  function find(i){
    while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}
    return i;
  }
  function connect(i,kind,id){
    if(typeof id!=='string'||!id)return;
    const k=kind+':'+id;
    if(!owner.has(k))owner.set(k,i);
    else parent[find(i)]=find(owner.get(k));
  }
  rows.forEach((r,i)=>{
    connect(i,'event',r.eventId);connect(i,'event',r.allegation?.eventId);
    if(!independentRoots.has(r.rootId))connect(i,'root',r.rootId);
    connect(i,'op',r.operationId);connect(i,'op',r.derivedFrom);
    if(linkRole(r)!=='association')connect(i,'op',r.link?.[1]);
  });
  return rows.map((_,i)=>find(i));
}

function frozen(x){
  if(x&&typeof x==='object'&&!Object.isFrozen(x)){
    for(const value of Object.values(x))frozen(value);
    Object.freeze(x);
  }
  return x;
}

export function mixed(input,scope,registry=[],options={}){
  return build(input,scope,registry,options);
}

// Lab cache only. Reload only local artifacts with an independently pinned digest.
// Permissions come from the caller on every open, never from a prior snapshot.
export function reopen(bytes,digest,scope,registry=[]){
  if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('CACHE_CHANGED');
  const data=deserialize(bytes);
  if(!isDeepStrictEqual(data.scope,scope))throw Error('CACHE_SCOPE');
  // A v2 component could straddle multiple v3 groups. Its state indices are
  // not safe to relocate even when all the underlying operations still exist.
  if(data.version===2||(data.version===3&&[undefined,'prefix-1'].includes(data.rules)))return mixed(data.rows,scope,registry,{interval:data.interval});
  if(data.version!==3)throw Error('CACHE_VERSION');
  if(data.rules!=='prefix-2')throw Error('CACHE_RULES');
  return build(data.rows,scope,registry,{interval:data.interval},data);
}

function build(input,{subjectKey,topic},registry,{interval=64},cache=null,prior=null){
  if(!validScope(subjectKey,topic))throw Error('UNKNOWN_SCOPE');
  if(!Number.isSafeInteger(interval)||interval<1)throw Error('BAD_INTERVAL');
  const scope={subjectKey,topic};
  const grants=structuredClone(registry);
  const current=incremental(scope,grants),seen=new Map();
  for(const row of input){
    if(row.subjectKey!==subjectKey||row.topic!==topic)continue;
    if(seen.has(row.operationId)){
      if(!isDeepStrictEqual(seen.get(row.operationId),row))throw Error('OP_CONFLICT');
      continue;
    }
    position(row);
    if(row.action==='recall'){
      if(typeof row.target!=='string'||!row.target||row.target.trim()!==row.target)throw Error('BAD_RECALL');
    }else current.append(row);
    seen.set(row.operationId,structuredClone(row));
  }
  const raw=[...seen.values()];
  const events=normalize(raw).sort((a,b)=>compare(position(a),position(b)));
  for(let i=1;i<events.length;i++)if(!compare(position(events[i-1]),position(events[i])))throw Error('AMBIGUOUS_ORDER');
  const rows=events.filter(r=>r.action!=='recall');
  // A root used exclusively for direct verification affects distinct-root
  // counts and the audit trail, not the validity of other events. Any report,
  // correction or derived use restores the conservative dependency edge.
  const independentRoots=new Set(rows.map(r=>r.rootId).filter(Boolean));
  for(const r of rows){
    if(r.sourceType!=='verification'||r.assertionKind!=='verified'||r.claimStatus!=='supported'||
       ![-1,0,1].includes(r.direction)||r.derivedFrom!=null||(r.link&&linkRole(r)!=='association')||Object.hasOwn(r,'supersedesClaimIds')){
      independentRoots.delete(r.rootId);
    }
  }
  const counted=new Set();
  const members=cache?[]:partition(rows,independentRoots),rank=new Map(rows.map((r,i)=>[r.operationId,i]));
  // extend() only adds rows. A component with no new member cannot lose or
  // gain dependencies; only its global row numbers may have shifted.
  const dirty=new Set();
  if(prior)rows.forEach((r,i)=>{if(!prior.rank.has(r.operationId))dirty.add(members[i]);});
  let reusedRows=0,rebuiltRows=0;
  const reusable=i=>prior&&!dirty.has(members[i]);
  const changes=cache?.changes??[],points=cache?.points??[new Map()],latest=new Map(),components=new Map();
  const initial=createView([],scope).at(1);
  // Store each distinct fact projection once, referring back to the original
  // rows for source text. Do not serialize the global before/after arrays.
  const pool=cache?.pool??[],keys=new Map();
  function intern(f){
    const {sources,...rest}=f;
    // A valid retelling inherits its source's day and direction. Keep all
    // conflict evidence, but do not replicate retellings in accepted snapshots.
    const needed=f.status==='supported'?sources.filter(s=>!s.derivedFrom):sources;
    const item={...rest,refs:needed.map(s=>rank.get(s.operationId))};
    return poolId(item);
  }
  function poolId(item){
    const k=JSON.stringify(item);
    if(!keys.has(k)){
      keys.set(k,pool.length);pool.push(item);
    }
    return keys.get(k);
  }
  const remapped=new Map();
  function relocate(i){return rank.get(prior.rows[i].operationId)}
  function relocateFact(old){
    if(!remapped.has(old)){
      const item=prior.pool[old];
      remapped.set(old,poolId({...item,refs:item.refs.map(relocate)}));
    }
    return remapped.get(old);
  }
  function reuse(i){
    const {entry,state}=prior.changes[prior.rank.get(rows[i].operationId)];
    const updated=state&&{facts:state.facts.map(relocateFact),conflicts:state.conflicts.map(relocateFact),
      pending:state.pending.map(([index,a])=>[relocate(index),a]),interpretations:state.interpretations.map(relocate)};
    save(i,entry,updated);reusedRows++;
  }
  function save(i,entry,state){
    const component=members[i];
    const {operationId,rootId}=rows[i];
    if(independentRoots.has(rootId)){
      // A late insertion can change which source was first, even for a
      // reused fact. Never edit the parent batch's audit entry in place.
      const excluded=entry.excluded.filter(([,reason])=>reason!=='SHARED_ROOT');
      if(!excluded.length&&counted.has(rootId))excluded.push([operationId,'SHARED_ROOT',rootId]);
      entry={...entry,excluded};
      counted.add(rootId);
    }
    changes.push({component,entry,state});
    if(state)latest.set(component,i);
    if((i+1)%interval===0)points.push(new Map(latest));
  }
  function process(i){
    const row=rows[i],component=members[i];
    const local=components.get(component)??{rows:[],decision:initial};
    local.rows.push(row);
    const after=createView(local.rows,scope).at(row.recordedDay);
    const {from,to,...entry}=describe(local.decision,after,[row],scope);
    const pending=[];
    let a=0;
    for(const r of local.rows){
      if(r.assertionKind!=='report'||Object.hasOwn(r,'supersedesClaimIds')||r.link?.[0]==='correction')continue;
      const allegation=after.allegations[a++];
      if(allegation?.status==='pending')pending.push([rank.get(r.operationId),allegation]);
    }
    const state={facts:after.facts.map(intern),conflicts:after.conflicts.map(intern),
      pending,interpretations:after.interpretationHistory.map(t=>rank.get(t[0]))};
    const prev=latest.get(component);
    const changed=prev===undefined||!isDeepStrictEqual(changes[prev].state,state);
    save(i,entry,changed?state:null);rebuiltRows++;
    local.decision=after;
    components.set(component,local);
  }
  // A recall has no factual effect. Resolve its target against the last
  // known state of that component, before processing any later operation.
  const attempts=cache?.attempts??[];
  if(!cache){
    let i=0;
    for(const r of events){
      if(r.action!=='recall'){
        if(reusable(i))reuse(i);else process(i);
        i++;continue;
      }
      const index=rank.get(r.target);
      let hit=false;
      if(index<i){
        if(reusable(index)){
          // A newly inserted recall can fall before a later correction or
          // conflict. Recompute the target group at that exact prefix only.
          const memo=prior.hits.get(r.operationId);
          hit=memo??createView(rows.slice(0,i).filter((_,j)=>members[j]===members[index]),scope)
            .at(r.recordedDay).recallable.includes(r.target);
        }else hit=components.get(members[index]).decision.recallable.includes(r.target);
      }
      attempts.push({clock:position(r),target:r.target,hit:!!hit});
    }
  }
  components.clear();keys.clear();remapped.clear();prior=null;

  const resolved=pool.map(({refs,...fact})=>{
    const sources=refs.map(i=>rows[i]);
    const {eventId,claimId,status,rootIds}=fact;
    return frozen({fact:{...fact,sources},accepted:{eventId,claimId,status,rootIds},first:refs[0]});
  });
  const isFix=r=>Number(Object.hasOwn(r,'supersedesClaimIds')||r.link?.[0]==='correction');
  function compareFacts(a,b){
    const x=rows[a.first],y=rows[b.first];
    return x.recordedDay-y.recordedDay||isFix(x)-isFix(y)||a.first-b.first;
  }
  function snapshot(map){
    const facts=[],conflicts=[],pending=[],interpretations=[];
    for(const i of map.values()){
      const state=changes[i].state;
      for(const f of state.facts)facts.push(resolved[f]);
      for(const f of state.conflicts)conflicts.push(resolved[f]);
      pending.push(...state.pending);interpretations.push(...state.interpretations);
    }
    facts.sort(compareFacts);conflicts.sort(compareFacts);
    const stance=appointmentView(facts.map(x=>x.fact),topic).stance;
    return Object.freeze({stance,accepted:Object.freeze(facts.map(x=>x.accepted)),
      negative:Object.freeze(facts.filter(x=>x.fact.direction<0).map(x=>x.fact.claimId).sort()),
      positive:Object.freeze(facts.filter(x=>x.fact.direction>0).map(x=>x.fact.claimId).sort()),
      pending:frozen(pending.sort((a,b)=>a[0]-b[0]).map(x=>x[1])),
      conflicts:Object.freeze(conflicts.map(x=>x.fact)),
      interpretations:frozen(interpretations.sort((a,b)=>a-b).map(i=>{
        const r=rows[i];return [r.operationId,r.recordedDay,r.assertionKind==='interpretation'?r.text:r.interpretation];
      }))});
  }
  function* iterate(start=0,end=changes.length){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||end>changes.length)throw RangeError('BAD_RANGE');
    const block=Math.floor(start/interval),map=new Map(points[block]);
    const advance=i=>{const d=changes[i];if(d.state)map.set(d.component,i)};
    for(let i=block*interval;i<start;i++)advance(i);
    let from=snapshot(map);
    for(let i=start;i<end;i++){
      advance(i);
      const to=changes[i].state?snapshot(map):from;
      const {subjectKey,topic,recordedDay,type,...rest}=changes[i].entry;
      yield {subjectKey,topic,recordedDay,type,from,to,...structuredClone(rest),millis:rows[i].millis,ordinal:rows[i].ordinal};
      from=to;
    }
  }
  function revision(i){return structuredClone(iterate(i,i+1).next().value)}
  function readCurrent(day,ms=86399999,ordinal=Number.MAX_SAFE_INTEGER){
    const cutoff=coordinate(day,ms,ordinal),out=current.current(day,ms,ordinal);
    const strength=new Map();
    for(const r of attempts){
      if(compare(r.clock,cutoff)>0)break;
      out.decision.attempts++;
      if(r.hit){out.decision.hits++;strength.set(r.target,(strength.get(r.target)??0)+1);}
    }
    out.decision.strength=Object.fromEntries(strength);
    return out;
  }
  function asOf(day,ms=86399999,ordinal=Number.MAX_SAFE_INTEGER){
    const cutoff=coordinate(day,ms,ordinal);
    let n=0;
    while(n<rows.length&&compare(position(rows[n]),cutoff)<=0)n++;
    return {...readCurrent(day,ms,ordinal),revisions:structuredClone([...iterate(0,n)])};
  }
  function encode(){return serialize({version:3,rules:'prefix-2',scope,interval,rows:raw,pool,changes,points,attempts})}
  function extend(extra){
    for(const r of extra)if(r.subjectKey!==subjectKey||r.topic!==topic)throw Error('WRONG_SCOPE');
    const hits=new Map(events.filter(r=>r.action==='recall').map((r,i)=>[r.operationId,attempts[i].hit]));
    return build([...raw,...extra],scope,grants,{interval},null,{rank,rows,pool,changes,hits});
  }
  return {asOf,revision,iterate,encode,extend,exportRows:()=>structuredClone(raw),current:readCurrent,
    stats:()=>({operations:raw.length,revisions:rows.length,checkpoints:points.length-1,
      components:new Set(changes.map(x=>x.component)).size,states:changes.filter(x=>x.state).length,pooledFacts:pool.length,
      reusedRows,rebuiltRows})};
}
