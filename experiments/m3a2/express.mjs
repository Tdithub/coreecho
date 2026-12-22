import {isDeepStrictEqual as equal} from 'node:util';
import {viewpoint} from '../person-view/viewpoint.mjs';
import {coordinate} from '../person-view/strict.mjs';

const unique=(items,match)=>{
  const hits=items.filter(match);
  return hits.length===1 ? hits[0] : null;
};
const compact=s=>s.normalize('NFKC').replace(/[\s\p{Cf}\p{P}]/gu,'');

// Each fixed sentence has a separate approval for its ordered provenance.
// This deliberately does not try to classify unrestricted model output.
export function project(config,request,permit,draft){
  const {scope,rows,releases,sentences,route,sensitive}=config;
  if(!Array.isArray(request.cutoff)||request.cutoff.length!==3) return null;
  const cutoff=coordinate(...request.cutoff);
  const approved=unique(sentences,s=>equal(s,draft));
  if(!approved || typeof approved.text!=='string' || !approved.text.trim()) return null;
  const {sources,text}=approved;
  if(!Array.isArray(sources)||!sources.length||new Set(sources).size!==sources.length) return null;
  const normalized=compact(text);
  if(!normalized||sensitive.some(marker=>normalized.includes(compact(marker)))) return null;
  const fragments=[];
  let day;
  for(const id of sources){
    if(typeof id!=='string'||!permit.sources.includes(id)) return null;
    const row=unique(rows,r=>r.operationId===id);
    const release=unique(releases,r=>r.scene===route.scene&&r.audience===route.audience&&r.source?.operationId===id);
    if(!row||!release||!equal(row,release.source)||row.subjectKey!==scope.subjectKey||row.topic!==scope.topic) return null;
    const observations=viewpoint({scope,rows,releases:[release]}).express(route,...cutoff);
    if(observations.length!==1||observations[0].text!==row.text||observations[0].day!==row.occurredDay) return null;
    if(day!==undefined && day!==row.occurredDay) return null;
    day=row.occurredDay;
    fragments.push(row.text);
  }
  // This experiment permits literal excerpts only, not free paraphrases.
  if(text!==fragments.join('，')+'。')return null;
  return Object.freeze({kind:'historical-observation',day,text});
}
