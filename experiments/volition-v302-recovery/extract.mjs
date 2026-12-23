// Optional local provenance check. Only project the relevant events of this one study.
import assert from 'node:assert/strict';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {createZstdDecompress} from 'node:zlib';

export async function extract(file) {
  const stream=createReadStream(file), unzip=createZstdDecompress();
  stream.on('error',err=>unzip.destroy(err));
  const lines=createInterface({input:stream.pipe(unzip)});
  const events=[], children=new Set(), calls=new Set();
  let order, deckHash, readerInput, readerReturn;
  try {
    for await(const line of lines) {
      const {seq,type,data:d,sourceEventSeqs}=JSON.parse(line);
      if(seq===18046) order=JSON.parse(d.meta.lines.map(l=>l.text).join('\n')).order;
      if(seq===18078) deckHash=d.message.content[0].text.match(/([a-f0-9]{64})  \/tmp\/v302-frozen-prompts.json/)[1];
      if(!seq||seq<18088) continue;
      if(seq>18339) break;
      if(type==='tool/call' && d.name==='subagent') {
        const args=JSON.parse(d.arguments);
        if(seq===18322) { readerInput={seq,name:args.name,prompt:args.prompt}; continue; }
        assert.ok(/^v302-[a-z]\db?$/.test(args.name));
        calls.add(d.callId);
        events.push({seq,type,callId:d.callId,arguments:d.arguments});
      } else if(type==='tool/result' && calls.has(d.message.toolCallId)) {
        events.push({seq,type,sourceEventSeqs,callId:d.message.toolCallId,name:d.meta.name,kind:d.meta.kind,isError:d.message.isError});
      } else if(type==='subagent/catalog' && d.name.startsWith('v302-')) {
        if(seq===18323) {
          assert.equal(d.name,readerInput.name);
          Object.assign(readerInput,{catalog:seq,childId:d.childId});
          continue;
        }
        children.add(d.childId);
        events.push({seq,type,name:d.name,childId:d.childId,label:d.label});
      } else if(type==='user/message' && children.has(d.source?.senderSessionId)) {
        events.push({seq,type,id:d.id,source:d.source,content:d.content});
      } else if(type==='agent/inbox/spliced') {
        for(const m of d.inserted??[]) if(children.has(m.source?.senderSessionId))
          events.push({seq,type,id:m.id,source:m.source,content:m.content});
      } else if(seq===18339 && type==='user/message') {
        assert.equal(d.source.senderSessionId,readerInput.childId);
        readerReturn={seq,senderSessionId:d.source.senderSessionId,text:d.content[2].text};
      }
    }
  } finally { lines.close(); stream.destroy(); unzip.destroy(); }
  assert.ok(order && deckHash && readerInput && readerReturn,'incomplete source');
  return {order,deckHash,events,voidReader:{readerInput,readerReturn}};
}
if(import.meta.main) console.log(JSON.stringify(await extract(process.argv[2]),null,2));
