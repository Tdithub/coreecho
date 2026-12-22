// Experimental single-writer journal. No production storage imports.
import {appendFileSync, readFileSync} from 'node:fs';

const kinds = new Set(['counter','corroborate','supplement','correction','reinterpret']);
const requireThat = (ok, code) => { if (!ok) throw new Error(code); };
const text = x => typeof x === 'string' && x.trim() !== '';
const time = x => Number.isSafeInteger(x) && x >= 0 && x <= 8640000000000000;
const fields = {
  page: ['id','baseRevision','subject','topic','occurredAt','body'],
  link: ['from','fromRevision','to','toRevision','kind','reason'],
};

function normalize(input) {
  requireThat(input && Object.hasOwn(fields,input.type) && typeof input.type === 'string','BAD_TYPE');
  const keys = ['type','operationId','recordedAt',...fields[input.type]];
  requireThat(keys.length === Object.keys(input).length && keys.every(k=>Object.hasOwn(input,k)), 'BAD_FIELDS');
  requireThat(text(input.operationId) && time(input.recordedAt),'BAD_HEADER');
  if (input.type === 'page') {
    requireThat([input.id,input.subject,input.topic,input.body].every(text),'BAD_PAGE');
    requireThat(Number.isSafeInteger(input.baseRevision) && input.baseRevision>=0,'BAD_REVISION');
    requireThat(time(input.occurredAt) && input.occurredAt<=input.recordedAt,'BAD_TIME');
  } else {
    requireThat([input.from,input.to,input.reason].every(text) && kinds.has(input.kind),'BAD_LINK');
    requireThat([input.fromRevision,input.toRevision].every(n=>Number.isSafeInteger(n)&&n>0),'BAD_REVISION');
  }
  return Object.freeze(Object.fromEntries(keys.map(k=>[k,input[k]])));
}

// Even changing the endpoint revision must not hide a cycle between pages.
function reaches(graph,start,target) {
  const todo=[start], visited=new Set();
  while (todo.length) {
    const id=todo.pop();
    if (id===target) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const next of graph.get(id) ?? []) todo.push(next);
  }
  return false;
}

export function openHistory(file) {
  const pages=new Map(), links=[], graph=new Map(), seen=new Map();
  let last=-1, failed=false;
  const version=(id,n)=>pages.get(id)?.[n-1];

  function apply(input,replaying) {
    requireThat(!failed,'REOPEN_REQUIRED');
    const op=normalize(input), line=JSON.stringify(op);
    if (seen.has(op.operationId)) {
      requireThat(seen.get(op.operationId)===line,'OP_CONFLICT');
      return false;
    }
    if (op.type==='page') {
      const prior=pages.get(op.id) ?? [];
      requireThat(prior.length===op.baseRevision,'STALE_WRITE');
      if (prior.length) {
        const first=prior[0];
        requireThat(first.subject===op.subject && first.topic===op.topic && first.occurredAt===op.occurredAt,'IDENTITY_CHANGE');
      }
    } else {
      const a=version(op.from,op.fromRevision), b=version(op.to,op.toRevision);
      requireThat(a && b,'MISSING_VERSION');
      requireThat(a.subject===b.subject && a.topic===b.topic,'CROSS_SCOPE');
      requireThat(op.recordedAt>=Math.max(a.recordedAt,b.recordedAt),'LINK_BEFORE_ENDPOINT');
      requireThat(op.from!==op.to,'SELF_LINK');
      requireThat(!reaches(graph,op.to,op.from),'CYCLE');
    }
    requireThat(op.recordedAt>=last,'BACKDATED_WRITE');
    if (!replaying) {
      try { appendFileSync(file,line+'\n',{flush:true}); }
      catch (error) { failed=true; throw error; }
    }
    if (op.type==='page') {
      if (!pages.has(op.id)) pages.set(op.id,[]);
      pages.get(op.id).push(Object.freeze({...op,revision:op.baseRevision+1,sequence:seen.size+1}));
    } else {
      if (!graph.has(op.from)) graph.set(op.from,new Set());
      graph.get(op.from).add(op.to);
      links.push(op);
    }
    seen.set(op.operationId,line);
    last=op.recordedAt;
    return true;
  }

  function at(subject,topic,asOf) {
    requireThat(text(subject)&&text(topic)&&time(asOf),'BAD_QUERY');
    const visible=new Map();
    for (const [id,rows] of pages) {
      if (rows[0].subject!==subject || rows[0].topic!==topic) continue;
      const known=rows.filter(v=>v.occurredAt<=asOf && v.recordedAt<=asOf);
      if (known.length) visible.set(id,known);
    }
    const get=(id,n)=>n===undefined ? visible.get(id)?.at(-1) :
      Number.isSafeInteger(n) && n>0 ? visible.get(id)?.[n-1] : undefined;
    const edges=links.filter(l=>l.recordedAt<=asOf && get(l.from,l.fromRevision) && get(l.to,l.toRevision));
    return {
      get, count:visible.size,
      hot:()=>Array.from(visible.values(),rows=>rows.at(-1)).sort((a,b)=>b.sequence-a.sequence).slice(0,200),
      related:id=>edges.filter(l=>l.from===id||l.to===id).map(l=>({
        link:l, from:get(l.from,l.fromRevision), to:get(l.to,l.toRevision),
      })),
    };
  }

  const raw=readFileSync(file,'utf8');
  requireThat(!raw || raw.endsWith('\n'),'INCOMPLETE_TAIL');
  for (const line of raw.split('\n').slice(0,-1)) apply(JSON.parse(line),true);
  return {write:op=>apply(op,false),at};
}
