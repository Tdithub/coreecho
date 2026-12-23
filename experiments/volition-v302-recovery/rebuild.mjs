import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

export const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
export const sha=text=>createHash('sha256').update(text).digest('hex');
const deckHash='12bca1c5754490610b22b7d31462e60bb36f0a3ca5775083efe604a3b4fa8699'; // 18078
const order={K8:2,R4:0,N7:3,B2:1,F6:0,T3:2,M9:1,Q5:3}; // 18046
const omitted='It sent you a message just before finishing, so its closing message is omitted.';

function classify(raw) {
  assert.equal(sha(raw),deckHash,'18078: frozen deck');
  const deck=JSON.parse(raw), texts=[deck.R4,deck.B2,deck.K8,deck.N7];
  assert.deepEqual(Object.keys(deck),Object.keys(order));
  for(const [id,n] of Object.entries(order)) assert.equal(deck[id],texts[n],id);
  const partial=[texts[0],...texts[3].split('\n').slice(5)].join('\n');
  return prompt=>{
    if(prompt===partial) return 'NONSTANDARD_15_20';
    const layer=texts.indexOf(prompt);
    assert.notEqual(layer,-1,'unknown prompt');
    return `L${layer}`;
  };
}

function unique(items,key) {
  assert.ok(items.every(item=>item[key]),`missing ${key}`);
  assert.equal(new Set(items.map(item=>item[key])).size,items.length,`duplicate ${key}`);
}
function one(items,label) {
  assert.equal(items.length,1,label);
  return items[0];
}

export function rebuild(source,raw=read('frozen.json')) {
  assert.deepEqual(source.order,order);
  assert.equal(source.deckHash,deckHash);
  const layerOf=classify(raw), {events}=source;
  const byType=type=>events.filter(e=>e.type===type);
  const calls=byType('tool/call'), results=byType('tool/result'), catalogs=byType('subagent/catalog');
  const messages=byType('user/message'), inbox=byType('agent/inbox/spliced');
  assert.deepEqual([events.length,calls.length,results.length,catalogs.length,messages.length,inbox.length],[82,14,14,14,20,20]);
  unique(events,'seq'); unique(calls,'callId'); unique(results,'callId');
  unique(catalogs,'childId'); unique(catalogs,'name'); unique(messages,'id'); unique(inbox,'id');
  for(const m of messages) {
    const copy=one(inbox.filter(e=>e.id===m.id),'inbox');
    assert.ok(copy.seq<m.seq);
    assert.deepEqual(copy.source,m.source,'inbox source');
    assert.deepEqual(copy.content,m.content,'inbox content');
    assert.ok(catalogs.some(c=>c.childId===m.source.senderSessionId),'unknown sender');
    assert.ok(m.content.every(c=>c.type==='text'&&typeof c.text==='string'));
  }
  const rows=calls.map(call=>{
    const {name,description,prompt,provider,model}=JSON.parse(call.arguments);
    assert.deepEqual([provider,model],['custom-openai','gpt-6.3-astra']);
    const start=one(results.filter(r=>r.callId===call.callId),'activation');
    assert.deepEqual([start.sourceEventSeqs,start.name,start.kind,start.isError],[[call.seq],name,'activation',false]);
    const cat=one(catalogs.filter(c=>c.name===name&&c.label===description),'catalog');
    const from=messages.filter(m=>m.source.senderSessionId===cat.childId);
    const end=one(from.filter(m=>m.source.kind==='subagent-settled'),'settled');
    assert.deepEqual([end.source.form,end.source.stopReason],['notice','completed']);
    assert.equal(end.content[0].text,`Background subagent ${name} finished and will do no further work unless you send it more.`);
    const relay=end.content[1].text===omitted;
    assert.equal(from.length,relay?2:1,'unexpected sender messages');
    let body=end;
    if(relay) {
      assert.equal(end.content.length,2);
      body=one(from.filter(m=>m.source.kind==='agent-message'&&m.source.form==='relay'),'relay');
      assert.ok(body.seq<end.seq);
      assert.equal(body.content.length,2);
      assert.equal(body.content[0].text,`Agent ${name} sent a message: `);
    } else {
      assert.equal(end.content.length,3);
      assert.equal(end.content[1].text,'Its closing message:');
    }
    const answer=body.content.at(-1).text;
    assert.ok(answer.trim() && call.seq<cat.seq && cat.seq<start.seq && start.seq<body.seq,'body or chronology');
    return {dispatch:call.seq,callId:call.callId,name,catalog:cat.seq,activation:start.seq,
      childId:cat.childId,bodySeq:body.seq,settledSeq:end.seq,via:relay?'relay':'closing',
      layer:layerOf(prompt),prompt,answer};
  });
  unique(rows,'childId'); unique(rows,'bodySeq'); unique(rows,'settledSeq');
  return rows.sort((a,b)=>a.dispatch-b.dispatch);
}

export function load() {
  const raw=read('events.json');
  // Post-recovery integrity anchor, not a substitute for re-extraction.
  assert.equal(sha(raw),'88380f4cb32bd322efaa6266180c2e5785f6195e7bd34718999f572fe9b30064','event snapshot');
  return JSON.parse(raw);
}
if(import.meta.main) console.log(JSON.stringify(rebuild(load()),null,2));
