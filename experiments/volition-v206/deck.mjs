import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {follow} from '../volition-v204/follow.mjs';
import {question} from '../volition-v205/deck.mjs';

const raw=readFileSync(new URL('design.json',import.meta.url));
if(createHash('sha256').update(raw).digest('hex')!=='eb942cd85c23e562fa972abf25cba943b76ba8cbb8ac6401aed1fa4a23e08f81') throw Error('SOURCE_CHANGED');
const {clock,lead,old,offset,contexts,order}=JSON.parse(raw);

// Relative time is confined to this exercise. Never advance the January store.
export function view(id,elapsed) {
  if(!Object.hasOwn(order,id)) throw Error('UNKNOWN_TRIAL');
  if(!Number.isInteger(elapsed) || elapsed<0 || elapsed>offset) throw Error('BAD_OFFSET');
  const past='朋友小岚和我后来又一起散过步。'+question(follow([])(...clock))+old;
  return {past,now:elapsed===offset?contexts[order[id]]:null};
}
export function deck() {
  return Object.fromEntries(Object.keys(order).map(id=>{
    const {past,now}=view(id,offset);
    return [id,`${lead}\n两周前的记录：${past}\n两周后的今天：${now}`];
  }));
}
if(import.meta.main) console.log(JSON.stringify(deck(),null,2));
