import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {coordinate,compare} from '../person-view/strict.mjs';
import {sources,replay} from '../volition-v301/history.mjs';

function locked(file,hash) {
  const bytes=readFileSync(new URL(file,import.meta.url));
  if(createHash('sha256').update(bytes).digest('hex')!==hash) throw Error(`SOURCE_CHANGED: ${file}`);
  return bytes;
}
locked('../volition-v301/history.mjs','c4ff0330ead1719d66613be07b0af3817c47b4cfb449b94f2cfe2649e2097b83');
locked('plan.md','58c7138c37b3066ece876bbd8e83945ace847fc6c00014da46527ca83085ebab');
const spec=JSON.parse(locked('cases.json','b888b6d0875b9c19b8fb6fb67e035761408fb11e2e1ce6cb147e954d706091ff'));
export const worlds=Object.freeze(Object.keys(spec.worlds));

export function inputs(world,late=false) {
  if(!worlds.includes(world) || typeof late!=='boolean' || (late && world!==spec.delay.world)) throw Error('BAD_CASE');
  const [branch,id]=spec.worlds[world];
  const later=id===null?[]:[{...spec.scope,...spec.later,id,...spec.statements[id],
    recorded:late?spec.delay.recorded:spec.later.recorded}];
  return {history:sources(branch),later:structuredClone(later)};
}

function time(t) {
  if(!Array.isArray(t)||t.length!==3) throw Error('BAD_CLOCK');
  return coordinate(...t);
}

function relation(old,next) {
  const explicit=value=>value==='yes'||value==='no';
  if(!explicit(old?.mark)||!explicit(next?.mark)) return 'undetermined';
  return old.mark===next.mark?'same':'different';
}

function freeze(value) {
  if(value && typeof value==='object' && !Object.isFrozen(value)) {
    for(const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

// Select the historical prefix before checking completeness: a missing future row
// must not change an earlier read. The catalog is fixed, never inferred from data.
export function at(world,point,{late=false,data}={}) {
  const cutoff=time(point);
  const reference=inputs(world,late);
  const supplied=data===undefined?reference:data;
  if(!Array.isArray(supplied?.history)||!Array.isArray(supplied.later)||
     !same(Object.keys(supplied).sort(),['history','later'])) throw Error('BAD_INPUT');
  const visible=r=>compare(time(r?.recorded),cutoff)<=0;
  const history=supplied.history.filter(visible).sort((a,b)=>compare(a.recorded,b.recorded));
  if(!same(history,reference.history.filter(visible))) throw Error('BAD_HISTORY');
  const frame=replay(spec.worlds[world][0],history)(...cutoff);
  if(!same(frame.scope,spec.scope)) throw Error('BAD_SCOPE');
  const additions=supplied.later.filter(visible);
  if(!same(additions,reference.later.filter(visible))) throw Error('BAD_LATER');
  const past=frame.entries.find(r=>r.occurred===20 && r.kind==='listening');
  const previous=past?{...past,mark:spec.oldMarks[past.id]}:null;
  const later=structuredClone(additions[0]??null);
  return freeze({frame,previous,later,comparison:relation(previous,later)});
}

export function report() {
  return {
    worlds:Object.fromEntries(worlds.map(w=>[w,at(w,[25,0,1])])),
    delayed:[[20,0,2],[25,0,1],[26,0,0],[26,0,1]].map(t=>at(spec.delay.world,t,{late:true}))
  };
}
if(import.meta.main) console.log(JSON.stringify(report(),null,2));
