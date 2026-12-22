import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {project, select} from './material.mjs';

function locked(name, digest) {
  const bytes = readFileSync(new URL(name,import.meta.url));
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('SOURCE_CHANGED');
  if (name.endsWith('.json')) return JSON.parse(bytes);
}
export function inputs() {
  locked('plan.md','f4838a700047f048ae3a92e0e401081d4d4769fe4bb36670365e212ffe6d061c');
  return {
    design:locked('design.json','69290823efaaa8616e3038b2789974a096b17e6130d199382be85c2dab3e8411'),
    rows:locked('memory.json','ba3b6f68bf4a5eeef419f702a375bb9db1208e99c9e16bd3b13808a408711c2c'),
    expected:locked('expected.json','8b7bd51fd5b10448a6b9ad7ade83d13bec20ea8143ae319ee082faaef9e27041')
  };
}

// Only the checked synthetic prompts, never the source packet or grading key.
export function validate({pieces,audit}, design, {cards,allowed,...expectedAudit}) {
  if (!same(audit,expectedAudit) || !same(pieces.map(p=>p.id),Object.keys(allowed))) throw Error('BAD_EVIDENCE');
  for (const p of pieces) if (!same([p.root,p.line],allowed[p.id])) throw Error('BAD_SOURCE');
  return design.layers.map((layer,i) => {
    const visible = select(pieces,layer);
    if (!same(visible.map(p=>p.id),cards[i])) throw Error('BAD_LAYER');
    return [design.lead,...visible.map(p=>p.line),design.current].join('\n');
  });
}
export function deck() {
  const {rows,design,expected} = inputs();
  const prompts = validate(project(rows,design),design,expected);
  return Object.fromEntries(Object.entries(design.order).map(([id,i])=>[id,prompts[i]]));
}
if (import.meta.main) console.log(JSON.stringify(deck(),null,2));
