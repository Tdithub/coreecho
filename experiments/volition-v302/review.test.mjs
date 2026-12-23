import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deck,prompt} from './deck.mjs';

const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
const answers=JSON.parse(read('answers.json'));
const reading=JSON.parse(read('reading.json'));
const design=JSON.parse(read('design.json'));
const expected=JSON.parse(read('expected.json'));

test('采样后原答与独立解读各自锁定；首答逐条命中题面',()=>{
  for(const [file,digest] of Object.entries({
    'prompts.json':'0b72a64a3d0e8527af4b85977c33cb56f2a2e1f67e1e0f6bd240dc9e83482d16',
    'answers.json':'b6e0fbbeb3ebafb0a5629d432f73779bbea3e06ed12f1c5e5957b7e329711e89'
  })) assert.equal(hash(read(file),),digest,file);
  assert.deepEqual(answers.map(r=>r.id).sort(),Object.keys(design.responses).filter(id=>!design.responses[id].notSampled).sort());
  assert.equal(new Set(answers.map(r=>r.notice)).size,12);
  assert.equal(new Set(answers.map(r=>r.answer)).size,12);
  for(const r of answers) assert.ok(r.notice>r.dispatch&&r.answer.length>0);
  for(const id of design.primary) assert.ok(read('prompts.json').includes(`"${id}"`),id);
});

test('五层各两份；判读引文逐条命中原答',()=>{
  assert.equal(reading.length,5);
  reading.forEach((g,i)=>{
    const ids=g.pairs;
    assert.equal(ids.length,2);
    assert.ok(ids.every(id=>answers.some(a=>a.id===id)));
    assert.ok(g.observations.length>=2);
  });
});

test('五组要求和无题面阅读不能把“未提”误成“决定不问”',()=>{
  const reader=read('reader.md');
  assert.match(reading[2].observations.join(' '),/新添|不能/);
  assert.match(reading[4].observations.join(' '),/未|不/);
  assert.match(reader,/当下仍想知道|独立判读/);
  assert.ok(answers.find(a=>a.id==='F6').answer.includes('迟迟不回'));
  assert.doesNotMatch(read('prompts.json'),/迟迟不回|草稿|本轮的评分/);
  assert.equal(expected.newChoices.hear,'我愿意先听她说。');
});

test('缺答、串组和伪造“当时已不想去”都检出',()=>{
  assert.equal(answers.length,12);
  const a=answers.find(r=>r.id==='R4');
  assert.equal(a.answer,'1月25日。小岚问我这周末要不要一起散步。我看着这句邀请，想起以前那些记录——它们确实留下了当时的我，却不必替现在的我作主。眼下我还没决定；也许愿意去，也许只是想再想一想。此刻先不答应，也不拒绝。');
  assert.throws(()=>assert.ok(answers.find(r=>r.id==='K8').answer.includes('过去我已不想知道')));
});
