// Standalone synthetic experiment. Never attach the production store.
import { DatabaseSync } from 'node:sqlite';
import {openSync,closeSync} from 'node:fs';
const check=(ok,msg)=>{if(!ok) throw new Error(msg)};
const text=s=>typeof s==='string' && s.trim() && !s.includes('\0') && s.isWellFormed();
const time=n=>Number.isSafeInteger(n)&&n>=0&&n<=8640000000000000;
const kinds=new Set(['counter','supplement','correction','corroborate','reinterpret']);
const columns={page:['id','baseRevision','subject','topic','occurredAt','body'],
  link:['from','fromRevision','to','toRevision','kind','reason']};
function canonical(input){
  check(input && typeof input.type==='string' && Object.hasOwn(columns,input.type),'BAD_TYPE');
  const keys=['type','operationId','recordedAt',...columns[input.type]];
  check(Object.keys(input).length===keys.length && keys.every(k=>Object.hasOwn(input,k)),'BAD_FIELDS');
  const op=Object.fromEntries(keys.map(k=>[k,input[k]]));
  check(text(op.operationId)&&time(op.recordedAt),'BAD_HEADER');
  if(op.type==='page'){
    check([op.id,op.subject,op.topic,op.body].every(text),'BAD_PAGE');
    check(time(op.occurredAt)&&op.occurredAt<=op.recordedAt,'BAD_TIME');
    check(Number.isSafeInteger(op.baseRevision)&&op.baseRevision>=0,'BAD_REVISION');
  }else{
    check([op.from,op.to,op.reason].every(text)&&kinds.has(op.kind),'BAD_LINK');
    check([op.fromRevision,op.toRevision].every(n=>Number.isSafeInteger(n)&&n>0),'BAD_REVISION');
  }
  return op;
}
const schema=`
  BEGIN IMMEDIATE;
  CREATE TABLE events(seq INTEGER PRIMARY KEY, oid TEXT UNIQUE NOT NULL, stamp INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;
  CREATE INDEX clock ON events(stamp,seq);
  CREATE TABLE pages(seq INTEGER PRIMARY KEY REFERENCES events, id TEXT NOT NULL, rev INTEGER NOT NULL,
    subject TEXT NOT NULL, topic TEXT NOT NULL, occurred INTEGER NOT NULL, UNIQUE(id,rev)) STRICT;
  CREATE INDEX recent ON pages(subject,topic,seq DESC);
  CREATE INDEX history ON pages(id,seq DESC);
  CREATE TABLE edges(seq INTEGER PRIMARY KEY REFERENCES events, a TEXT NOT NULL, b TEXT NOT NULL) STRICT;
  CREATE INDEX outgoing ON edges(a,b);
  CREATE INDEX incoming ON edges(b);
  PRAGMA application_id=140014;
  PRAGMA user_version=1;
  COMMIT;`;

export function openLab(file,{create=false,staging=false}={}){
  if(create) closeSync(openSync(file,'wx',0o600));
  const db=new DatabaseSync(file);
  try{
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA cache_size=-4096;');
    if(create){ db.exec('PRAGMA journal_mode=WAL;'); db.exec(schema); }
    check(db.prepare('PRAGMA application_id').get().application_id===140014 &&
      db.prepare('PRAGMA user_version').get().user_version===1,'NOT_LAB_DB');
    if(!staging && db.prepare("SELECT 1 FROM sqlite_master WHERE name='stage15'").get()){
      check(db.prepare('SELECT 1 FROM import15 WHERE singleton=1').get(),'NOT_READY');
    }
    db.exec('PRAGMA synchronous=FULL');
  }catch(err){db.close();throw err;}
  const cache=new Map();
  function sql(query){
    if(!cache.has(query)) cache.set(query,db.prepare(query));
    return cache.get(query);
  }
  function insert(op){
    const payload=JSON.stringify(op);
    const prev=sql('SELECT payload FROM events WHERE oid=?').get(op.operationId);
    if(prev){ check(prev.payload===payload,'OP_CONFLICT');return false; }
    if(op.type==='page'){
      const prior=sql('SELECT rev,subject,topic,occurred FROM pages WHERE id=? ORDER BY rev DESC LIMIT 1').get(op.id);
      check((prior?.rev??0)===op.baseRevision,'STALE_WRITE');
      if(prior) check(prior.subject===op.subject && prior.topic===op.topic && prior.occurred===op.occurredAt,'IDENTITY_CHANGE');
    }else{
      const endpoint=sql('SELECT subject,topic,stamp FROM pages JOIN events USING(seq) WHERE id=? AND rev=?');
      const a=endpoint.get(op.from,op.fromRevision), b=endpoint.get(op.to,op.toRevision);
      check(a&&b,'MISSING_VERSION');
      check(a.subject===b.subject&&a.topic===b.topic,'CROSS_SCOPE');
      check(a.subject!=='legacy:unassigned'&&a.topic!=='legacy:unclassified','UNASSIGNED');
      check(op.recordedAt>=Math.max(a.stamp,b.stamp),'LINK_BEFORE_ENDPOINT');
      check(op.from!==op.to,'SELF_LINK');
      check(!sql(`WITH RECURSIVE walk(id) AS (SELECT ? UNION SELECT b FROM edges JOIN walk ON a=walk.id)
        SELECT 1 FROM walk WHERE id=? LIMIT 1`).get(op.to,op.from),'CYCLE');
    }
    check(op.recordedAt>=(sql('SELECT stamp FROM events ORDER BY seq DESC LIMIT 1').get()?.stamp??0),'BACKDATED_WRITE');
    const seq=sql('INSERT INTO events(oid,stamp,payload) VALUES(?,?,?)').run(op.operationId,op.recordedAt,payload).lastInsertRowid;
    if(op.type==='page') sql('INSERT INTO pages VALUES(?,?,?,?,?,?)').run(seq,op.id,op.baseRevision+1,op.subject,op.topic,op.occurredAt);
    else sql('INSERT INTO edges VALUES(?,?,?)').run(seq,op.from,op.to);
    return true;
  }
  function batch(ops){
    const normalized=ops.map(canonical);
    db.exec('BEGIN IMMEDIATE');
    try{
      const results=normalized.map(insert);
      db.exec('COMMIT');
      return results;
    }catch(err){if(db.isTransaction)db.exec('ROLLBACK');throw err;}
  }
  const decode=r=>r&&Object.freeze({...JSON.parse(r.payload),revision:r.rev,sequence:r.seq});
  function at(subject,topic,asOf){
    check(text(subject)&&text(topic)&&time(asOf),'BAD_QUERY');
    // Monotonic recording time + immutable sequence: a later commit cannot leak into this view.
    const end=sql('SELECT seq FROM events WHERE stamp<=? ORDER BY stamp DESC,seq DESC LIMIT 1').get(asOf)?.seq??0;
    function get(id,revision){
      if(!text(id) || (revision!==undefined && (!Number.isSafeInteger(revision)||revision<=0))) return;
      const hint=revision===undefined ? 'INDEXED BY history' : '';
      const query=`SELECT seq,rev,payload FROM pages ${hint} JOIN events USING(seq) WHERE id=? AND subject=? AND topic=? AND seq<=? `;
      return decode(revision===undefined ? sql(query+'ORDER BY seq DESC LIMIT 1').get(id,subject,topic,end) :
        sql(query+'AND rev=?').get(id,subject,topic,end,revision));
    }
    function hot(){
      return sql(`SELECT p.seq,p.rev,e.payload FROM pages p JOIN events e ON p.seq=e.seq
        WHERE p.subject=? AND p.topic=? AND p.seq<=? AND NOT EXISTS
        (SELECT 1 FROM pages x WHERE x.id=p.id AND x.seq>p.seq AND x.seq<=?) ORDER BY p.seq DESC LIMIT 200`)
        .all(subject,topic,end,end).map(decode);
    }
    function related(id){
      if(!get(id)) return [];
      return sql('SELECT payload FROM edges JOIN events USING(seq) WHERE seq<=? AND (a=? OR b=?) ORDER BY seq')
        .all(end,id,id).map(row=>{
          const link=Object.freeze(JSON.parse(row.payload));
          return {link,from:get(link.from,link.fromRevision),to:get(link.to,link.toRevision)};
        });
    }
    return {get,hot,related,get count(){return sql('SELECT count(*) AS n FROM pages WHERE subject=? AND topic=? AND rev=1 AND seq<=?').get(subject,topic,end).n;}};
  }
  return {batch,write:op=>batch([op])[0],at,close:()=>db.close(),
    integrity:()=>sql('PRAGMA integrity_check').get().integrity_check};
}
