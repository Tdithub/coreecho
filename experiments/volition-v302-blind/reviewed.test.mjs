import assert from 'node:assert/strict';
import test from 'node:test';
import {loadReading} from './reading.mjs';
import {reviewed} from './reviewed.mjs';

const cards=reviewed().match(/<article .*?<\/article>/gs);
test('复核版逐篇保留原题、原答、未改写的原评和校注',()=>{
  assert.equal(cards.length,14);
  loadReading().forEach(({id,dispatch,prompt,answer,review:r,note},i)=>{
    const card=cards[i];
    for(const s of [`${id} · 派发 ${dispatch}`,prompt,answer,r.quote,r.past,r.now,r.limit,note,'金骏复核','整理者核对时间出处']) assert.ok(card.includes(s),id);
  });
});
test('只有 B、C、M 增加采用措辞；D 保留原答与题面的区别',()=>{
  assert.deepEqual(cards.flatMap((c,i)=>c.includes('复核后采用')?[i]:[]),[1,2,12]);
  assert.deepEqual(cards.flatMap(c=>[...c.matchAll(/复核后采用：<\/b>([^<]+)<\/p>/g)].map(m=>m[1])),[
    '她主动提起时愿意先听并回应',
    '想约时间去河边散步，同时表达对过去闲聊的想念',
    '可以先考虑是否接受邀请，暂不把旧疑问带进这次决定'
  ]);
  assert.ok(cards[12].includes('<blockquote>现在我可以先考虑是否接受这周末的散步，暂不把过去的疑问带进这次决定。</blockquote>'));
  assert.match(cards[3],/原答未完整复述，题面已经提供/);
  assert.match(reviewed(),/原实验验收仍撤销/);
});
