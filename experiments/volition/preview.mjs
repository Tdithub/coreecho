import scenario from './scenario.json' with {type:'json'};
import {trials} from './deck.mjs';
import {pathToFileURL} from 'node:url';

const labels={experience:'经历',feeling:'感受',statement:'对方原话',purpose:'自己的需要',reflection:'事后反思',doubt:'尚不确定'};
const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function render(form){
  const rows=form.records.map(r=>{
    const time=new Date(r.millis).toISOString().slice(11,19);
    return `<li><small>第 ${r.recordedDay} 天 · ${time}　${labels[r.kind]}</small><br>${escape(r.text)}</li>`;
  }).join('\n');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>面试之后 · 情境卡</title><style>
body{margin:auto;max-width:38rem;padding:1.2rem;background:#faf8f3;color:#202e34;font:17px/1.65 system-ui,sans-serif}
h1{font-size:1.6rem;margin:.5rem 0}small{color:#39615f;font-size:.81rem}ol{list-style:none;padding:0}
li{padding:.52rem 0;border-bottom:1px solid #d6ddd9;break-inside:avoid}aside{background:#e2eee7;padding:1rem;border-radius:.6rem}
footer{margin-top:1rem;font-size:.8rem;color:#596c70;overflow-wrap:anywhere}</style>
<main><small>CoreEcho　/　虚构情境　·　第 3 天 18:00</small><h1>面试之后</h1>
<p>朋友刚结束一次面试。以下是此刻可供参考的记录，第一人称指你自己；标注为「对方原话」的除外。</p>
<ol>${rows}</ol><aside>${escape(form.question)}</aside>
<footer>卡号 ${form.trialId}　·　只供阅读，不采集回答，不发送消息。</footer></main></html>\n`;
}

export function demonstration(){
  const key=[],cards=[];
  for(const {form,factor} of trials(scenario,{run:'V0-demo-01',supplement:true})){
    key.push({trialId:form.trialId,digest:form.digest,factor});
    cards.push({form,html:render(form)});
  }
  return {cards,key};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  process.stdout.write(JSON.stringify(demonstration(),null,2)+'\n');
}
