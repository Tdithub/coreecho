import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {strictView} from '../person-view/strict.mjs';
import {project} from '../volition-v201/material.mjs';

function locked(file, digest) {
  const raw=readFileSync(new URL(file,import.meta.url));
  if (createHash('sha256').update(raw).digest('hex')!==digest) throw Error('SOURCE_CHANGED');
  if (file.endsWith('.json')) return JSON.parse(raw);
}
export function inputs() {
  locked('plan.md','1a93e8e3ce935227a5ee4af30be927bf7f40be636d920f455035d93e6891d52f');
  return {
    design:locked('design.json','5e7f3b2a8b3b9a1224289bb497b49d801d57f4d13e536ba87c88341303d64744'),
    rows:locked('history.json','40237a2bdcfc946beaef14777f4734e0eadc654b9c8758b15fe1cbe8929f07dc'),
    expected:locked('expected.json','3a0f0b7b5df7f8f52d5c4217add631a2df14221a1de080d3dc0a6b41b065957d')
  };
}

export function variant(rows, judgment) {
  const [old,...rest]=structuredClone(rows);
  if (judgment!==null) old.interpretation=judgment;
  return [old,...rest];
}

export function presentHistory(rows, design, expected, past) {
  const {pieces}=project(rows,design);
  const {decision:d}=strictView(rows,design.scope).asOf(...design.asOf);
  if (!same(pieces.map(p=>[p.id,p.root,p.line]),expected.pieces) ||
      !same(d.supported,expected.facts) || !same(d.roots,expected.roots) ||
      !same(d.historicalAffects,expected.affects)) throw Error('BAD_EVIDENCE');
  if (!same(d.interpretationHistory,past)) throw Error('BAD_HISTORY');
  const lines=pieces.map(p=>p.line);
  for (const [id,day,text] of d.interpretationHistory) {
    const index=pieces.findIndex(p=>p.id===id+':feeling');
    if(index<0) throw Error('MISSING_SOURCE');
    lines.splice(index+1,0,`1月${day}日·当时想法：${text}`);
  }
  return [design.lead,...lines].join('\n');
}

export function deck() {
  const {design,rows,expected}=inputs();
  const prompts=design.judgments.map((value,i)=>presentHistory(variant(rows,value),design,expected,expected.past[i]));
  return Object.fromEntries(Object.entries(design.order).map(([id,i])=>[id,prompts[i]]));
}
if (import.meta.main) console.log(JSON.stringify(deck(),null,2));
