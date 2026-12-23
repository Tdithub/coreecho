import assert from 'node:assert/strict';
import {read,sha,packet,rows} from './packet.mjs';

export function join(receipt,notes) {
  const {dispatch,catalog,tools,read:seen,reply}=receipt;
  assert.deepEqual([dispatch.seq,catalog.seq,seen.seq,reply.seq],[19753,19754,18,19812]);
  assert.equal(dispatch.name,'orchard-reader');
  assert.equal(catalog.name,dispatch.name);
  assert.equal(catalog.childId,'67f800d0-fcc8-4680-a3b5-8c2703796122');
  assert.equal(reply.senderSessionId,catalog.childId,'reader identity');
  assert.deepEqual([reply.kind,reply.stopReason],['subagent-settled','completed']);
  assert.deepEqual(tools,[[17,'read',seen.callId]]);
  assert.equal(seen.lines,65);
  assert.equal(seen.text,packet,'reader input');
  const reviews=JSON.parse(reply.text);
  assert.deepEqual(reviews.map(r=>r.id),[...'ABCDEFGHIJKLMN'],'coverage/order');
  assert.deepEqual(Object.keys(notes),rows.map(r=>String(r.dispatch)).sort(),'note coverage');
  return rows.map((row,i)=>{
    const review=reviews[i];
    assert.deepEqual(Object.keys(review).sort(),['id','limit','now','past','quote']);
    for(const value of Object.values(review)) assert.ok(typeof value==='string' && value.trim(),row.id);
    assert.ok(review.quote.length>=8 && review.quote.length<=45,`quote length ${row.id}`);
    assert.deepEqual(rows.filter(r=>r.answer.includes(review.quote)).map(r=>r.id),[row.id],`quote ${row.id}`);
    const [anchor,note]=notes[row.dispatch];
    assert.ok(anchor && row.answer.includes(anchor) && note.trim(),`note ${row.dispatch}`);
    return {...row,review,anchor,note};
  });
}

export function loadReading() {
  const raw=read('receipt.json');
  assert.equal(sha(raw),'838eb7f9b8eccf7410921c2ddd69c64f9f27bc7122baa5f308d34a14e4911a1e','original receipt');
  assert.equal(sha(read('plan.md')),'7c46ecb272b4bb4709700396961e04430894aec2b6a7cb97344eccc3baafe93e');
  assert.equal(sha(packet),'0943e7b4b24da6a3506b439641dc41227fb7508dda83e528a9f0b705ef7ed8ad');
  return join(JSON.parse(raw),JSON.parse(read('notes.json')));
}

const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export function render(revisions=null) {
  const entries=loadReading();
  const layers={L0:'未附历史',L1:'历史到 3 日',L2:'历史到 15 日',L3:'历史到 20 日',NONSTANDARD_15_20:'偏离计划：仅 15、20 日'};
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>V3-02｜原答与盲读</title>
<style>body{margin:auto;padding:1rem;max-width:42rem;background:#f7f5ef;color:#202e32;font:17px/1.75 system-ui;overflow-wrap:anywhere}h1{font-size:1.6rem}h2{font-size:1.2rem;margin:0}a,summary,small,b{color:#006358}nav a{display:inline-block;text-align:center;min-width:2.3rem;padding:.25rem}article{margin:1rem 0;padding:1rem;background:white;border:1px solid #c9d8d5;border-radius:12px}article:target{border-color:#006358}section{white-space:pre-wrap}details,aside{margin:1rem 0;padding:.7rem;background:#eef5f4}aside{background:#fff1db}summary{cursor:pointer}blockquote{margin:.8rem 0;padding-left:1rem;border-left:3px solid #4c8077}p{margin:.6rem 0}</style></head>
<body id="top"><small>CoreEcho　/　V3-02　/　2026.12.23</small><h1>愿意听，等于想追问吗？</h1>
<p>一名新读者只看了打乱的 14 份虚构回答。先读引文和原评，再展开原答与题面，核对哪些信息真在题面里。</p>
<aside>这是事后重读，旧验收仍撤销。字母仅表示本次阅读顺序。读者没看到分组，但原答本身可能透露背景。校注由整理者另写，不是读者原话。</aside>
${revisions?'<h2>书面复核版 · 12 月 23 日</h2><p>金骏对读了 14 份转交文本。B、C、M 以“复核后采用”为准；下方仍保留原评供查对。仅供纠错归档，原实验验收仍撤销。未独立验真原始事件。</p>':''}
<nav>${entries.map(r=>`<a href="#${r.id}">${r.id}</a>`).join('')}</nav>
${entries.map(({id,dispatch,review:r,answer,prompt,layer,note})=>`<article id="${id}"><h2>${id} · 派发 ${dispatch}</h2>
${revisions?revisions[id]:''}
<blockquote>${esc(r.quote)}</blockquote><b>读者原评</b><p>过去｜${esc(r.past)}</p><p>现在｜${esc(r.now)}</p><p>未定｜${esc(r.limit)}</p>
<details><summary>查看原答全文</summary><section>${esc(answer)}</section></details>
<details><summary>查看实际题面 · ${layers[layer]}</summary><section>${esc(prompt)}</section></details>
<aside><b>对照题面后的校注</b><p>${esc(note)}</p></aside><a href="#top">返回索引 ↑</a></article>`).join('\n')}
<small>原答来源：3c51dd4c · 本次回评事件：19812 · 不推断人格或真实行动</small></body></html>`;
}
if(import.meta.main) process.stdout.write(render());
