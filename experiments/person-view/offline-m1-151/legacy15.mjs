// Synthetic, single-import experiment only. No live storage discovery or cutover.
import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdtempSync,linkSync,unlinkSync,realpathSync,statSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {openLab} from './lab14.mjs';

const requireOk=(value,code)=>{if(!value)throw new Error(code)};
const valid=s=>typeof s==='string'&&s.trim()&&s.isWellFormed()&&!s.includes('\0');
const scope=['legacy:unassigned','legacy:unclassified'];
const digest=raw=>createHash('sha256').update(JSON.stringify(raw,(_,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
function parse(source,stamp){
  requireOk(typeof source==='string' && Number.isSafeInteger(stamp) && stamp>0 && stamp<=8640000000000000,'INVALID_INPUT');
  const raw=JSON.parse(source,(_,v)=>{
    if(typeof v==='number') requireOk(Number.isFinite(v)&&(!Number.isInteger(v)||Number.isSafeInteger(v)),'UNSAFE_NUMBER');
    return v;
  });
  const array=Array.isArray(raw);
  requireOk(array || (raw && (raw.version===1 || !Object.hasOwn(raw,'version')) && Array.isArray(raw.pages)),'BAD_ENVELOPE');
  const pages=array?raw:raw.pages;
  const header=array?null:{...raw};
  if(header)delete header.pages;
  const ids=new Set();
  const entries=pages.map(p=>{
    requireOk(p && valid(p.id)&&p.id.trim()===p.id&&p.id.length<=64 && valid(p.title),'BAD_PAGE');
    requireOk(!ids.has(p.id),'DUPLICATE_ID');ids.add(p.id);
    const field=Object.hasOwn(p,'body')?'body':'text';
    requireOk(valid(p[field]),'BAD_BODY');
    requireOk(p.at===undefined || (Number.isSafeInteger(p.at)&&p.at>=0&&p.at<=stamp),'UNKNOWN_TIME');
    const meta={...p};delete meta.id;delete meta[field];
    return {op:{type:'page',id:p.id,baseRevision:0,operationId:`legacy:${p.id}`,subject:scope[0],topic:scope[1],
      occurredAt:p.at||stamp,recordedAt:stamp,body:p[field]},field,meta};
  });
  return {raw,header,entries};
}

// Reconstruct from the actual first revision, not from a saved copy of source JSON.
function restore(db){
  const row=db.prepare('SELECT header,n,stamp,checksum FROM import15 WHERE singleton=1').get();
  requireOk(row,'NOT_READY');
  const header=JSON.parse(row.header);
  const records=db.prepare(`SELECT m.id,m.field,m.meta,e.payload,e.stamp,e.oid,p.subject,p.topic,p.occurred FROM meta15 m
    JOIN pages p ON m.id=p.id AND p.rev=1 JOIN events e ON e.seq=p.seq ORDER BY m.position`).all();
  requireOk(records.length===row.n,'INCOMPLETE');
  const pages=records.map(r=>{
    const op=JSON.parse(r.payload);
    requireOk(op.id===r.id&&op.recordedAt===row.stamp&&op.subject===scope[0]&&op.topic===scope[1]&&
      r.subject===op.subject&&r.topic===op.topic&&r.occurred===op.occurredAt&&r.stamp===row.stamp&&
      r.oid===`legacy:${r.id}`&&op.operationId===r.oid&&op.type==='page'&&op.baseRevision===0,'INVALID_PROJECTION');
    return {...JSON.parse(r.meta),id:r.id,[r.field]:op.body};
  });
  const restored=header===null?pages:{...header,pages};
  requireOk(digest(restored)===row.checksum,'INTEGRITY');
  return restored;
}
export function exportInitial(file){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    requireOk(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='import15'`).get(),'NOT_READY');
    return restore(db);
  }finally{db.close()}
}

// A v1 reader truncates data even if the JSON itself contains every page.
// Never propose switching back after a subsequent edit or new relationship.
export function rollbackPreview(file){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('BEGIN');
    const original=restore(db);
    const pages=Array.isArray(original)?original:original.pages;
    requireOk(pages.length<=200,'V1_WOULD_TRUNCATE');
    requireOk(db.prepare('SELECT count(*) AS n FROM events').get().n===pages.length,'NEW_HISTORY_EXISTS');
    return original;
  }finally{db.close()}
}

// Dedicated staging DB. One transaction publishes the metadata plus ready row.
// An interrupted projection is never considered ready and may only retry identical input.
export function rehearse(file,source,stamp,checkpoint=()=>{}){
  const {raw,header,entries}=parse(source,stamp);
  if(!existsSync(file)){
    // Prepare away from the target. An interrupted initialization cannot claim the final path.
    const dir=mkdtempSync(join(realpathSync(dirname(file)),'init-'));
    const tmp=join(dir,'empty.db');
    openLab(tmp,{create:true}).close();
    checkpoint('after-schema');
    const init=new DatabaseSync(tmp);
    try{
      const db=init;
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL');
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE stage15(stamp INTEGER NOT NULL, source TEXT NOT NULL) STRICT;
        CREATE TABLE meta15(position INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,field TEXT NOT NULL,meta TEXT NOT NULL) STRICT;
        CREATE TABLE import15(singleton INTEGER PRIMARY KEY CHECK(singleton=1),header TEXT NOT NULL,n INTEGER NOT NULL,stamp INTEGER NOT NULL,checksum TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO stage15 VALUES(?,?)').run(stamp,source);
      db.exec('COMMIT');
    }finally{init.close()}
    linkSync(tmp,file);
    // Keep only one SQLite filename after publication, never remove an existing target.
    requireOk(realpathSync(tmp)===join(dir,'empty.db') && realpathSync(file)!==tmp && statSync(file).ino===statSync(tmp).ino,'BAD_TEMP_PATH');
    unlinkSync(tmp);
  }
  const h=openLab(file,{staging:true});
  let db;
  try{
    db=new DatabaseSync(file);
    db.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000');
    requireOk(db.prepare(`SELECT 1 FROM sqlite_master WHERE name='stage15'`).get(),'FOREIGN_STAGE');
    const ready=db.prepare('SELECT stamp FROM import15').get();
    if(ready){
      requireOk(ready.stamp===stamp&&isDeepStrictEqual(restore(db),raw),'SOURCE_CONFLICT');
      return {status:'already-imported',pages:entries.length};
    }
    const lock=db.prepare('SELECT stamp,source FROM stage15').get();
    requireOk(lock?.stamp===stamp&&lock.source===source,'SOURCE_CONFLICT');
    h.batch(entries.map(x=>x.op));
    checkpoint('after-pages');
    db.exec('BEGIN IMMEDIATE');
    const insert=db.prepare('INSERT INTO meta15 VALUES(?,?,?,?)');
    entries.forEach(({op,field,meta},i)=>{
      insert.run(i,op.id,field,JSON.stringify(meta));
      if(i===0)checkpoint('first-meta');
    });
    db.prepare('INSERT INTO import15 VALUES(1,?,?,?,?)').run(JSON.stringify(header),entries.length,stamp,digest(raw));
    const snapshot=h.at(...scope,stamp);
    requireOk(snapshot.count===entries.length,'COUNT_MISMATCH');
    for(const {op} of entries){
      const row=snapshot.get(op.id,1);
      requireOk(row&&row.body===op.body&&row.occurredAt===op.occurredAt&&row.recordedAt===stamp,'PAGE_MISMATCH');
    }
    requireOk(isDeepStrictEqual(restore(db),raw),'ROUNDTRIP_MISMATCH');
    db.exec('DELETE FROM stage15; COMMIT');
    checkpoint('after-ready');
    return {status:'imported',pages:entries.length};
  }finally{
    if(db?.isTransaction)db.exec('ROLLBACK');
    db?.close();h.close();
  }
}
