// Test-only subprocess: receives only post-restart records over stdin.
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {openLab} from '../offline-m1-151/lab14.mjs';
import {engine} from './unified.mjs';

const {file,scope,cutoff,days,tail}=JSON.parse(readFileSync(0,'utf8'));
const db=openLab(file);
try{
  const stamp=Date.UTC(2026,0,cutoff,12);
  const before=db.at(scope.subjectKey,scope.topic,stamp);
  // This test adapter stores one immutable page per operation. Enumerate the
  // operation keys, never reconstruct a history from the 200-page window.
  const index=new DatabaseSync(file,{readOnly:true});
  let initial;
  try{
    const ids=index.prepare(`SELECT id FROM pages JOIN events USING(seq)
      WHERE subject=? AND topic=? AND stamp<=? AND rev=1 ORDER BY seq`).all(scope.subjectKey,scope.topic,stamp);
    initial=ids.map(({id})=>JSON.parse(before.get(id,1).body));
  }finally{index.close();}
  if(!initial.length||before.count!==initial.length)throw Error('INCOMPLETE_TEST_HISTORY');
  const model=engine(initial.concat(tail),{subjects:[scope.subjectKey],topics:[scope.topic]}).select(scope);
  console.log(JSON.stringify({restored:initial.map(r=>r.operationId),views:days.map(d=>model.at(d).decision)}));
}finally{db.close()}
