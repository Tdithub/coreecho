import {report} from './compare.mjs';

const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const titles={same:'两次表态一致',different:'两次表态不同',undetermined:'不能确定是否改变'};
const limits={
  same:'两次都愿意，不代表中间从未动摇。',
  different:'今天不想听，不否定当时愿意，也不代表永远拒绝。',
  undecided:'明确说没想好，不能读作拒绝。',
  missing:'没有新记录，不知道她今天怎么想，也不知道她是否选择了沉默。',
  conditional:'只写了一种愿意听的情形，没有说这是唯一条件，也没有说条件已满足。',
  unknown:'小岚当时愿谈，但没有本人的倾听表态，无法确认她改了主意。',
  'talk-deferred':'当时不想谈，没有明确说不愿听。不能把这两句话读成从拒绝到接受。'
};
function card([id,{previous,later,comparison}]) {
  const key=comparison!=='undetermined'?comparison:!previous?'unknown':
    previous.mark==='talk-deferred'?previous.mark:later?.mark??'missing';
  return `<article id="${id}"><h2>${id} · ${titles[comparison]}</h2>
<small>第 20 日</small><p>${previous?esc(previous.text):'没有本人的新记录'}</p>
${previous?`<small>当时的理由：${esc(previous.reason)}</small>`:''}
<p><small>第 25 日</small><br>${later?esc(later.text):'没有新增记录'}</p>
<aside>${limits[key]}</aside></article>`;
}
export function render() {
  const {worlds,delayed}=report();
  const {materials,entries}=worlds.A.frame;
  const timeline=[...materials,...entries].filter(r=>['q','stop','respect','offer'].includes(r.id))
    .sort((a,b)=>a.recorded[0]-b.recorded[0]);
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>V3-03 · 五天之后</title>
<style>body{background:#f5f3ed;color:#253534;font:17px/1.65 system-ui;max-width:40rem;margin:auto;padding:1rem}h1{font-size:1.6rem}h2{font-size:1.12rem}article,details{background:white;padding:1rem;border-radius:14px;margin:1rem 0}article h2{margin-top:0}small,summary,a{color:#166451}aside{background:#e5f2ed;padding:.7rem;border-radius:8px}nav{display:flex;justify-content:space-around}nav a{padding:.5rem}article:target{outline:2px solid #166451}li{margin:.6rem 0}</style>
<body id="top"><small>CoreEcho · V3-03　/　手写记录 · 离线回放</small><h1>今天不想听，五天前的愿意还算数吗？</h1>
<p>先看 <a href="#B">B</a> 和 <a href="#F">F</a>。今天说的话一模一样，只有 B 留下了五天前愿意听的记录。再看 <a href="#A">A</a> 和 <a href="#G">G</a>，区别在于当时说的是“听”还是“谈”。</p>
<aside>七种情况彼此独立，日期为相对日。原话和含义标注都由研究者预写，程序只对照记录，不替她决定。第 25 日均未给出新理由。</aside>
<details><summary>共同背景：为什么不再问也能愿意听？</summary>${timeline.map(r=>`<p>第 ${r.occurred} 日 · ${r.speaker==='self'?'自己':'小岚'}：${esc(r.text)}</p>`).join('')}主动问和愿意听是两件事。小岚在第 20 日愿意聊，不代表今天仍想谈。</details>
<nav>${Object.keys(worlds).map(id=>`<a href="#${id}">${id}</a>`).join('')}</nav>
${Object.entries(worlds).map(card).join('\n')}
<h2>如果第 25 日的想法晚一天才记下呢？</h2><p>只把 B 的记录日改到第 26 日，不增加新分支。以下按各时点已经记下的内容回看。</p>
<ol>${delayed.map(({frame,later})=>`<li>第 ${frame.asOf[0]} 日${frame.asOf[0]===26?(later?'记录后':'记录前'):''}：${later?`看到第 ${later.occurred} 日的原话「${esc(later.text)}」`:'尚未看到第 25 日记录'}</li>`).join('')}</ol>
<p>重新回看第 20 日，仍是「${esc(delayed[0].previous.text)}」</p><a href="#top">返回对照索引 ↑</a></body></html>`;
}
if(import.meta.main) process.stdout.write(render());
