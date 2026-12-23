import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

export const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
export const sha=s=>createHash('sha256').update(s).digest('hex');
const raw=read('../volition-v302-recovery/ledger.json');
assert.equal(sha(raw),'f7e8586026df658240946580e3b9e1f9d91a5e69680301e717d1c7c7f6375188');
const rank=r=>sha(`orchard-23:${r.dispatch}`);
export const rows=JSON.parse(raw).sort((a,b)=>rank(a)<rank(b)?-1:rank(a)>rank(b)?1:0)
  .map((r,i)=>({...r,id:String.fromCharCode(65+i)}));
assert.equal(new Set(rows.map(r=>r.dispatch)).size,14);
export const packet=rows.map(r=>`【${r.id}】\n${r.answer}`).join('\n\n')+'\n';
if(import.meta.main) process.stdout.write(packet);
