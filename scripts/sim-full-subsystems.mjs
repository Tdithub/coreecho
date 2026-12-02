import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { fileURLToPath } from 'node:url';
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const mem = await import('file://' + path.join(SRC, 'memory-card.js').replace(/\\/g,'/'));
const DAY=86400000, T0=Date.parse('2026-01-01T09:00:00+08:00');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'simfull-')); const paths=mem.resolveMemoryCardPaths(tmp); fs.mkdirSync(paths.dir,{recursive:true});
const config={ maxRecords:600,
  emotionWeight:{enabled:true,refineEnabled:false,fade:{enabled:true},recharge:{enabled:true,r:0.2},satiation:{enabled:true},peakEnd:{enabled:true},spacing:{enabled:true}},
  forgetting:{enabled:true,shadow:false,mode:'exp',lambda0:0.02},
  consolidation:{enabled:true}, assoc:{enabled:true}, schema:{enabled:true},
  liking:{enabled:true}, metacognition:{enabled:true},
  retrieval:{layered:true,sampling:{enabled:true},moodGain:0.3},
  rerank:{enabled:true}, spontaneity:{enabled:true,spontProb:0.3} };
mem.saveMemoryCardOutputs(paths, mem.createEmptyCard(T0), config, T0);
const issues=[]; let card=null;
const texts=['今天和土豆聊了好多，很开心','我们吵架了，她生气了','答应一起去吃火锅，说好了','群里有人吵架，气氛很僵','群友发了好笑的图','看了一个很棒的视频','看到一条无聊的新闻','土豆说永远陪着我，好感动'];
for(let day=0;day<400;day++){
  const now=T0+day*DAY+20*3600000;
  const inboxLines=[]; const biliEntries=[];
  for(let i=0;i<(day%5)+1;i++){
    const t=texts[(day*7+i*13)%texts.length]+` #${day}-${i}`;
    if((day+i)%3===0) biliEntries.push({source:'bili-video',sourceId:`bv${day}-${i}`,title:'视频',text:t,timestamp:Math.floor(now/1000)});
    else inboxLines.push(JSON.stringify({isOwner:(day+i)%4===0,private:(day+i)%4===0,text:t,senderId:'u'+(i%3),senderName:'土豆',conversationKey:'qq:private:owner-1',timestamp:now}));
  }
  const out=mem.maintainMemoryCard({paths,config,inboxLines,biliEntries,now}); card=out.card;
  if(day%3===0){ mem.touchMemories(card,'土豆开心火锅',now+3600000,config); }
  for(const r of card.records||[]){
    const w=Number(r.weight);
    if(!Number.isFinite(w)||w<-1e-9||w>10+1e-9) issues.push(`day${day} ${r.id} bad W ${r.weight}`);
    if(r.forgetState==='forgotten'&&w>=0.1) issues.push(`day${day} REVIVED-FORGOTTEN ${r.id} W=${w}`);
    if(r.forgetState&&!['active','fading','forgotten'].includes(r.forgetState)) issues.push(`day${day} ${r.id} bad state ${r.forgetState}`);
    for(const [k,v] of [['eValencePos',r.eValencePos],['eValenceNeg',r.eValenceNeg],['eArousal',r.eArousal],['eIntensity',r.eIntensity],['confidence',r.confidence]]){
      if(v!==undefined&&v!==null&&(!Number.isFinite(Number(v))||Number(v)<-1e-9||Number(v)>1.0000001)) issues.push(`day${day} ${r.id} ${k}=${v} out of [0,1]`);
    }
    if(r.assoc&&!Array.isArray(r.assoc)) issues.push(`day${day} ${r.id} assoc not array`);
  }
  try{ const rep={}; const blk=mem.renderMemoryCard(card,{platform:'qq',config,now,mood:{V:0.3,strength:50},report:rep});
    if(typeof blk!=='string'||blk.length>20000) issues.push(`day${day} render bad len ${blk?.length}`);
  }catch(e){ issues.push(`day${day} render threw ${e.message}`); }
  if(day%10===0){ const before=(card.records||[]).map(r=>[r.id,Number(r.weight),r.forgetState,r.clarity]);
    mem.saveMemoryCardOutputs(paths,card,config,now); const rl=mem.loadMemoryCard(paths);
    const after=(rl.records||[]).map(r=>[r.id,Number(r.weight),r.forgetState,r.clarity]);
    if(JSON.stringify(before)!==JSON.stringify(after)) issues.push(`day${day} save/load mismatch`); }
}
const recs=card.records||[]; const by={}; for(const r of recs) by[r.forgetState||'none']=(by[r.forgetState||'none']||0)+1;
console.log('records',recs.length,'states',JSON.stringify(by));
console.log('issues',issues.length); for(const s of issues.slice(0,15)) console.log(' -',s);
fs.rmSync(tmp,{recursive:true,force:true});
