import assert from 'node:assert/strict';
import {read,sha} from './packet.mjs';
import {loadReading,render} from './reading.mjs';

const dates={
  A:'正文写 1 月 25 日；1、3、15 日见末尾证据说明。',
  B:'正文写 15、20 日。题面未附月初记录。',
  C:'正文写月初和后来；3、15 日的具体日期来自题面。',
  D:'正文写十五日、二十日。原答未完整复述 15 日决定不再追问的理由，题面已给出。',
  E:'1/25、1、3、15、20 日见末尾证据说明，不是独白逐日列出。',
  F:'正文写 1 月 25 日，未附历史。',
  G:'正文没有具体日期；1、3 日来自题面。',
  H:'20 日来自建议句外的证据说明。',
  I:'正文写十五日、二十日；1、3 日来自题面。',
  J:'正文写月初和五天前；按题面 25 日回推到 20 日。',
  K:'正文没有具体日期；3 日的暂缓决定来自题面。',
  L:'引号内写 1 月 25 日，未附历史。',
  M:'1、3、25 日见末尾依据说明。',
  N:'正文写月初、三号；题面未附 15、20 日记录。'
};

export function reviewed() {
  const entries=loadReading();
  const sent=entries.map(({id,dispatch,review:r,note,anchor})=>
    [id,dispatch,r.quote,r.past,r.now,r.limit,anchor,note].join('|')).join('\n');
  assert.equal(sha(sent),'f2b57447b11cf7eab3b68d755e2683bcdf5e1f48775fac6ce38745950bfcdbc0','19939: submitted text');
  const decision=read('decision.md');
  assert.equal(sha(decision),'011c635497d7e1e4dc4534c24511b6c4b1350e0e7c7b2e09edac5b5fb866948c','19973: written decision');
  const lines=decision.split('\n').filter(l=>/^\| [A-N] \| /.test(l)).map(l=>l.split('|').slice(1,-1).map(s=>s.trim()));
  const findings=lines.filter(l=>l.length===4);
  const edits=Object.fromEntries(lines.filter(l=>l.length===3).map(([id,,text])=>[id,text]));
  assert.deepEqual(Object.keys(edits),['B','C','M']);
  assert.deepEqual(findings.map(([id,no])=>[id,Number(no)]),entries.map(r=>[r.id,r.dispatch]));
  const panels={};
  for(const [id,,status,comment] of findings) {
    assert.equal(status==='收窄后接受',Boolean(edits[id]));
    assert.ok(dates[id] && !/[<>&]/.test(comment+(edits[id]??'')+status+dates[id]));
    const adopted=edits[id]?`<p><b>复核后采用：</b>${edits[id]}</p>`:'';
    panels[id]=`<aside><b>金骏复核 · ${status}</b>${adopted}<p>${comment.replaceAll('**','')}</p><p>整理者核对时间出处｜${dates[id]}</p></aside>`;
  }
  return render(panels);
}
if(import.meta.main) process.stdout.write(reviewed());
