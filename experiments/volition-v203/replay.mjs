// Closed synthetic fixture. No model calls, storage writes or public projection.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {strictView, coordinate, position, compare} from '../person-view/strict.mjs';

function locked(file, digest) {
  const raw=readFileSync(new URL(file,import.meta.url));
  if (createHash('sha256').update(raw).digest('hex')!==digest) throw Error('SOURCE_CHANGED');
  return JSON.parse(raw);
}
const scenario=locked('scenario.json','c73843ef79df296a373ba985db127f30647840c564f65e9d7e0b2cdd980fa42f');
const base=locked('../volition-v202/history.json','40237a2bdcfc946beaef14777f4734e0eadc654b9c8758b15fe1cbe8929f07dc');
const {judgments}=locked('../volition-v202/design.json','5e7f3b2a8b3b9a1224289bb497b49d801d57f4d13e536ba87c88341303d64744');
const {scope,roles}=scenario;

export function sources(index) {
  if(!Number.isInteger(index) || !Object.hasOwn(judgments,index)) throw Error('BAD_VARIANT');
  const rows=structuredClone(scenario.base.map(id=>base.find(r=>r.operationId===id)));
  if(judgments[index]!==null) rows[0].interpretation=judgments[index];
  return rows.concat(structuredClone(scenario.notes));
}

function describe(row) {
  return {id:row.operationId,event:row.eventId,root:row.rootId,occurred:row.occurredDay,
    recorded:position(row),speaker:row.speakerKey,text:row.text};
}

function freeze(value) {
  if(value && typeof value==='object') {
    for(const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

// Select by recorded time before checking the closed list. A later invalid
// record must neither appear nor invalidate the earlier frame.
export function replay(index, rows, noteIds=Object.keys(roles)) {
  if(!Array.isArray(noteIds) || !noteIds.every(id=>Object.hasOwn(roles,id)) ||
      new Set(noteIds).size!==noteIds.length) throw Error('BAD_SELECTION');
  const catalog=sources(index).filter(r=>!Object.hasOwn(roles,r.operationId) || noteIds.includes(r.operationId));
  const input=structuredClone(rows===undefined?catalog:rows);
  const view=strictView(input,scope);
  return function at(...time) {
    if(time.length!==3) throw Error('BAD_CLOCK');
    const asOf=coordinate(...time);
    const {decision:d}=view.asOf(...asOf);
    const visible=catalog.filter(r=>compare(position(r),asOf)<=0);
    if(!visible.length) throw Error('NO_ORIGINAL');
    if(!same(d.history,visible) || d.rejected.length) throw Error('INVALID_HISTORY');
    const facts=d.facts.flatMap(f=>f.sources);
    const [first,second]=scenario.base.map(id=>facts.find(r=>r.operationId===id));
    if(!first || !same(d.historicalAffects,[[first.operationId,first.affect]])) throw Error('BAD_ORIGINAL');
    const old={...describe(first),feeling:d.historicalAffects[0][1],judgment:null};
    const frame={scope:{...scope},asOf,old,new:second?describe(second):null,
      reflection:null,unresolved:null,evidence:{claims:d.supported,events:d.events,roots:d.roots}};
    for(const [id,day,text] of d.interpretationHistory) {
      const row=d.history.find(r=>r.operationId===id);
      if(!row || row.recordedDay!==day) throw Error('UNBOUND_NOTE');
      if(id===first.operationId) {
        if(text!==first.interpretation) throw Error('BAD_JUDGMENT');
        old.judgment=text;
        continue;
      }
      const rule=Object.hasOwn(roles,id) && roles[id];
      if(!rule || row.text!==text || !same(row.link,['reinterpret',first.operationId]) ||
          row.eventId!==first.eventId || frame[rule.kind]!==null) throw Error('UNBOUND_NOTE');
      // Validate basis in the note's own prefix, not just at retrieval time.
      const then=view.asOf(...position(row)).decision;
      for(const sourceId of rule.basis) {
        const src=then.facts.flatMap(f=>f.sources).find(r=>r.operationId===sourceId);
        if(!src || compare(position(src),position(row))>=0 || src.occurredDay>row.occurredDay ||
            !facts.some(current=>same(current,src))) throw Error('BAD_BASIS');
      }
      frame[rule.kind]={...describe(row),kind:rule.kind,basis:[...rule.basis]};
    }
    if(old.judgment!==judgments[index] || visible.some(r=>Object.hasOwn(roles,r.operationId) &&
        frame[roles[r.operationId].kind]?.id!==r.operationId)) throw Error('MISSING_NOTE');
    return freeze(frame);
  };
}

export function snapshots() {
  return judgments.map((_,i)=>{
    const read=replay(i);
    return scenario.times.map(t=>read(...t));
  });
}
if(import.meta.main) console.log(JSON.stringify(snapshots(),null,2));
