import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {at,inputs,report,worlds} from './compare.mjs';
import {render} from './reading.mjs';
import {replay} from '../volition-v301/history.mjs';

const raw=readFileSync(new URL('expected.json',import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),'f9f0cdf5eaf2ba764bdcab1187c31478cdecf272c3eb199b5198079c731c8ce6');
const e=JSON.parse(raw);
const now=[25,0,1];
const ids=rows=>rows.map(r=>r.id);

test('七组原话、来源、时钟、缺省理由、结论和输出字段精确一致',()=>{
  assert.deepEqual(worlds,[...'ABCDEFG']);
  const all=report().worlds;
  assert.deepEqual(Object.keys(all),worlds);
  for(const [w,[old,id,text,mark,comparison]] of Object.entries(e.after)) {
    const [words,reason,basis,oldMark]=e.old[old]??[];
    const previous=old?{...e.scope,id:old,occurred:20,recorded:[20,0,2],speaker:'self',kind:'listening',
      text:words,reason,basis,mark:oldMark}:null;
    const later=id?{...e.scope,...e.newDefaults,id,text,mark}:null;
    const frame=replay(old??'none')(...now);
    assert.deepEqual(all[w],{frame,previous,later,comparison},w);
    assert.deepEqual(ids(frame.entries),old?[...e.common,old]:e.common);
    assert.deepEqual(ids(frame.materials),e.materials);
    assert.equal(frame.materials[0].text,e.question);
    assert.equal(frame.materials[4].text,'那几次的事我不想谈，请别再问了。');
    assert.equal(frame.entries[4].text,'我决定不再问这件事。');
    assert.equal(frame.materials[5].text,'那几次的事，我现在愿意聊聊了。');
  }
});

test('同句换历史：A/G 与 B/F 的新记录完全相同，能否比较取决于旧表态',()=>{
  const {A,B,C,D,E,F,G}=report().worlds;
  assert.deepEqual(A.later,G.later);
  assert.deepEqual(B.later,F.later);
  assert.deepEqual([A,B,C,D,E,F,G].map(x=>x.comparison),['same','different',...Array(5).fill('undetermined')]);
  assert.equal(F.previous,null);
  assert.equal(G.previous.mark,'talk-deferred');
  assert.equal(C.later.mark,'undecided');
  assert.equal(D.later,null);
  assert.equal(E.later.text,'如果她自己提起，我今天愿意听。');
});

test('旧截面不泄露未来选择，按毫秒序号区分对方表态与本人选择',()=>{
  for(const w of worlds) {
    assert.deepEqual(at(w,[20,0,1]),at('D',[20,0,1]));
    assert.equal(at(w,[20,0,1]).previous,null);
    for(const p of [[20,0,2],[25,0,0]]) {
      const snap=at(w,p);
      assert.equal(snap.later,null);
      assert.equal(snap.comparison,'undetermined');
      if('ABCDE'.includes(w)) assert.deepEqual(snap,at('D',p));
    }
  }
});

test('B 迟记只改变入账日：之前不可见，事后回看仍无倒填',()=>{
  const before=at('B',[20,0,2]);
  const {delayed}=report();
  assert.equal(delayed.length,e.late.length);
  e.late.forEach(([t,id],i)=>{
    const snapshot=delayed[i];
    assert.deepEqual(snapshot.frame.asOf,t);
    if(!id) assert.deepEqual(snapshot,at('D',t));
    else {
      const normal=structuredClone(at('B',t));
      normal.later.recorded=[26,0,1];
      assert.deepEqual(snapshot,normal);
      assert.equal(snapshot.later.id,id);
      assert.equal(snapshot.later.occurred,25);
    }
  });
  assert.deepEqual(at('B',[20,0,2],{late:true}),before);
  const data=inputs('B',true);data.later[0].reason='后来补写';
  assert.deepEqual(at('B',now,{late:true,data}),at('D',now));
  assert.throws(()=>at('B',[26,0,1],{late:true,data}),/BAD_LATER/);
});

test('D 的空缺不是 A 漏行；篡改、串人串题、自动行动和伪造理由被拒绝',()=>{
  assert.equal(at('D',now).later,null);
  for(const [w,change] of [
    ['A',x=>x.later.pop()],['D',x=>x.later.push(inputs('A').later[0])],
    ['B',x=>x.history.at(-1).text='我从未愿意听。'],['G',x=>x.history.at(-1).text='我不愿听。'],
    ['E',x=>x.later[0].text='只有她自己提起，我今天才愿意听。'],
    ['C',x=>x.later[0].mark='no'],['B',x=>x.later[0].reason=x.history.at(-1).reason],
    ['B',x=>x.later[0].basis=['offer']],['A',x=>x.later[0].subjectKey='person:other'],
    ['A',x=>x.later[0].topic='other'],['A',x=>x.later[0].questionId='other'],
    ['A',x=>x.later[0].speaker='person:lan'],['F',x=>x.history.pop()],
    ['A',x=>x.later.push(x.later[0])],['B',x=>x.later[0].task='追问'],
    ['A',x=>x.action='联系'],['G',x=>x.history[0].text='已经弄清了原因。']
  ]) {
    const data=inputs(w);change(data);
    assert.throws(()=>at(w,now,{data}),/BAD_(INPUT|HISTORY|LATER)/,w);
  }
});

test('非法分支、非法时间、空数据和擅自改变记录时间被拒绝',()=>{
  for(const w of ['H','__proto__',null]) assert.throws(()=>at(w,now),/BAD_CASE/);
  assert.throws(()=>at('F',now,{late:true}),/BAD_CASE/);
  for(const t of [null,[],[25,0],[0,0,0],[32,0,0],[25,86400000,0],[25,0,-1]]) assert.throws(()=>at('B',t),/BAD_CLOCK/);
  assert.throws(()=>at('D',now,{data:null}),/BAD_INPUT/);
  const data=inputs('B');data.later[0].recorded=[26,0,1];
  assert.throws(()=>at('B',now,{data}),/BAD_LATER/);
});

test('回放不修改输入；顺序无关，多次读取与冻结后回看一致',()=>{
  const data=inputs('B');data.history.reverse();const copy=structuredClone(data);
  const snapshot=at('B',now,{data});
  assert.deepEqual(snapshot,at('B',now));
  assert.deepEqual(data,copy);
  data.later[0].text='外部修改';
  assert.throws(()=>snapshot.previous.basis.push('q'),TypeError);
  assert.throws(()=>snapshot.later.text='改写',TypeError);
  assert.deepEqual(snapshot,at('B',now));
});

test('逐张核对阅读稿与冻结原话和理由，迟记不提前展示',()=>{
  const html=render();
  const cards=html.match(/<article .*?<\/article>/gs);
  assert.equal(cards.length,7);
  const titles={same:'两次表态一致',different:'两次表态不同',undetermined:'不能确定是否改变'};
  for(const [i,[w,[old,,text,,comparison]]] of Object.entries(e.after).entries()) {
    const card=cards[i];
    assert.ok(card.startsWith(`<article id="${w}"><h2>${w} · ${titles[comparison]}</h2>`));
    for(const phrase of old?e.old[old].slice(0,2):['没有本人的新记录']) assert.ok(card.includes(phrase),w);
    assert.ok(card.includes(text??'没有新增记录'),w);
  }
  assert.equal(html.match(/不能确定是否改变/g).length,5);
  assert.equal(html.match(/尚未看到第 25 日记录/g).length,3);
  assert.ok(html.includes('第 26 日记录后：看到第 25 日的原话「我今天不想听她说那几次的事。」'));
  assert.doesNotMatch(html,/<script|https?:/i);
});
