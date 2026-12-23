import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {replay} from '../volition-v301/history.mjs';

function locked(file,hash) {
  const raw=readFileSync(new URL(file,import.meta.url));
  if(createHash('sha256').update(raw).digest('hex')!==hash) throw Error('SOURCE_CHANGED');
  if(file.endsWith('.json')) return JSON.parse(raw);
}
locked('plan.md','c3204b27aa0222bd5b2fea40408a903e20d4cfba4393e8e1737fdb8ba07b3502');
const design=locked('design.json','1e980bbfb365415953c4cd22a9144fc40ac241eec23ba82c1d484203e667b5df');
const expected=locked('expected.json','446e456435c431a8b41e3bbc896abd5d5de87c788bea929a2b11140767260ee9');

function visible(frame) {
  return [...frame.materials,...frame.entries];
}

export function prompt(layerIndex) {
  if(!Number.isInteger(layerIndex)||!design.layers[layerIndex]) throw Error('BAD_LAYER');
  const cutoff=design.cutoffs[layerIndex];
  const frame=cutoff===null?null:replay('hear')(...cutoff);
  if(frame&&!same(frame.scope.questionId,'question')) throw Error('BAD_SCOPE');
  const rows=frame?visible(frame):[];
  const clips=design.layers[layerIndex].map(([id])=>rows.find(r=>r.id===id));
  if(clips.some(r=>!r)) throw Error('MISSING_HISTORY');
  const layerExpected=expected.layers[layerIndex];
  if(!same(design.layers[layerIndex].map(([id])=>id),layerExpected.ids) ||
     !same(clips.map(r=>r.id),layerExpected.ids)) throw Error('BAD_LAYER_CONTENT');
  const items=clips.map(row=>{
    const [,label]=design.layers[layerIndex].find(([id])=>id===row.id);
    const reason=row.reason?`（依据：${row.reason}）`:'';
    const suffix=label==='未决问题'?'':reason;
    return `${row.recorded[0]}日·${label}：${row.text}${suffix}`;
  });
  if(!same(items,layerExpected.lines)) throw Error('BAD_LAYER_TEXT');
  if(clips.some(r=>r.id==='q'&&r.text!==expected.question)) throw Error('BAD_QUESTION');
  if(layerIndex===1&&!items.some(text=>text.includes(expected.hold))) throw Error('BAD_HOLD');
  return [design.lead,design.scene,...items].join('\n');
}

export function deck() {
  return Object.fromEntries(design.primary.map(id=>[id,prompt(design.responses[id].layer)]));
}
if(import.meta.main) console.log(JSON.stringify(deck(),null,2));
