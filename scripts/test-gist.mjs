// [localpatch:brainline] gist 异步概括回归（纯离线，假 callModel，不联网）：
//   1. 默认配置关、常量正确；
//   2. collectGistQueue：筛短文本/已有 gist/已脱敏丢弃，按 attn.p→ts 排序，batch 截断；
//   3. buildGistPrompt：注入情绪/好感档位/情境/心气/近邻事件（用户 m01730「接入前面的变量」）；
//   4. parseGist：去围栏/前缀、句数校验、超长截断、隐私闸（severe 命中拒）；
//   5. refineGists：依赖注入全链路，单条失败不打断整批，关/无 callModel 边界；
//   6. brainline.setGists：批量原地回写，只改 gist、不动 ts/e/p/attn、不滚动 .1、跨实例重载。
// 运行：node scripts/test-gist.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GIST_VERSION, DEFAULT_GIST_CONFIG, collectGistQueue, buildGistPrompt,
  splitSentences, parseGist, refineGists,
} from '../src/gist.js';
import { createBrainline } from '../src/brainline.js';

let pass = 0;
const ok = (cond, label) => { assert.ok(cond, label); pass += 1; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gist-'));
const cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } };

// ── 1. 常量 / 默认关 ────────────────────────────────────────────────────────
ok(GIST_VERSION === 1, '版本');
ok(DEFAULT_GIST_CONFIG.enabled === false, '默认关（灰度纪律）');
ok(DEFAULT_GIST_CONFIG.minSentences === 2 && DEFAULT_GIST_CONFIG.maxSentences === 5, '2~5 句');

// ── 2. collectGistQueue ─────────────────────────────────────────────────────
const cfgOn = { enabled: true, minChars: 20, batch: 3, minSentences: 2, maxSentences: 5, maxGistChars: 300 };
const long = '这是第一段足够长的文字内容，用来测试概括队列的筛选逻辑是否正常工作。';
const long2 = '这是第二段足够长的文字内容，同样用来测试概括队列，注意力分数更高一些。';
const long3 = '这是第三段足够长的文字内容，注意力最低但依然在队列里等待被概括处理。';
const events = [
  { id: 'a', text: '短', attn: { p: 0.9 }, e: {}, ts: 100 },                       // 太短
  { id: 'b', text: long, gist: '已有概括。', attn: { p: 0.9 }, e: {}, ts: 100 },   // 已有 gist
  { id: 'c', text: long, textDropped: true, attn: { p: 0.9 }, e: {}, ts: 100 },    // 脱敏丢弃
  { id: 'd', text: long, attn: { p: 0.5 }, e: { label: '中性' }, who: '甲', venue: 'private', relation: 4, ts: 100 },
  { id: 'e', text: long2, attn: { p: 0.8 }, e: {}, ts: 200 },
  { id: 'f', text: long3, attn: { p: 0.5 }, e: {}, ts: 300 },
];
const queue = collectGistQueue(events, cfgOn);
ok(queue.length === 3, `筛出 3 条（实际 ${queue.length}）`);
ok(queue[0].id === 'e' && queue[1].id === 'f' && queue[2].id === 'd', '按 attn.p 再 ts 降序排序');
ok(queue[2].who === '甲' && queue[2].relation === 4, '保留 e/who/relation 前文变量');
ok(queue[0].who === '', '没 who 归一为空串不编造');
ok(collectGistQueue(events, { ...cfgOn, enabled: false }).length === 0, '关着不挑');
ok(collectGistQueue(events, { ...cfgOn, batch: 1 }).length === 1, 'batch 截断');
const snap = JSON.stringify(events);
collectGistQueue(events, cfgOn);
ok(JSON.stringify(events) === snap, '纯函数：不动入参');

// ── 3. buildGistPrompt：注入前面的变量 ───────────────────────────────────────
const prompt = buildGistPrompt(
  { text: long, e: { label: '约定', V: -0.06, A: 0.2, I: 0.3 }, who: '主人', relation: 4, venue: 'private' },
  {
    neighbors: ['上一句甲说了什么', '再上一句乙回了什么', '第三条', '第四条不该出现'],
    mood: { label: '开心' },
    situation: 'private:2021116102',
  },
);
ok(/第一人称/.test(prompt.system) && /2~5 句/.test(prompt.system), 'system 要求第一人称 2~5 句');
ok(/约定/.test(prompt.user) && /效价 -0.06/.test(prompt.user), '注入情绪 label/V');
ok(/唤醒 0.20/.test(prompt.user) && /强度 0.30/.test(prompt.user), '注入 A/I');
ok(/主人/.test(prompt.user) && /自己人/.test(prompt.user), '注入好感档位（relation 4 = 自己人）');
ok(/当时的场合/.test(prompt.user) && /此刻的心气：开心/.test(prompt.user), '注入情境与心气');
ok(/上一句甲说了什么/.test(prompt.user) && !/第四条不该出现/.test(prompt.user), '近邻只取前 3 条');
const promptNoRel = buildGistPrompt({ text: long, e: {}, relation: null }, {});
ok(!/关系：/.test(promptNoRel.user), 'relation null 不猜档位');

// ── 4. splitSentences / parseGist ───────────────────────────────────────────
ok(splitSentences('第一句。第二句！第三句？').length === 3, '中文分句');
const wiped = parseGist('```\n她看着那条消息，心里有点发酸。她没急着回，先把话在心里过了一遍。\n```', cfgOn);
ok(wiped && /她看着/.test(wiped), '去代码块围栏');
const prefixed = parseGist('心里想：她觉得这事有点意思。她决定先记下来，以后再慢慢想。', cfgOn);
ok(prefixed && /她觉得/.test(prefixed), '去前缀');
ok(parseGist('只有一句话。', cfgOn) === null, '句数不足拒收');
const truncated = parseGist('第一句话在这里。第二句话在这里。第三句话在这里。第四句话在这里。第五句话在这里。第六句话在这里。', cfgOn);
ok(truncated && (truncated.match(/。/g) || []).length === 5, '最多 5 句');
ok(parseGist('', cfgOn) === null, '空输出拒收');
const pii = parseGist('她记住了手机号 13812345678。她还说密码是 hunter2。她决定不说出去。', cfgOn);
ok(pii === null || !/13812345678|hunter2/.test(pii), 'severe 命中不落原文');

// ── 5. refineGists：依赖注入全链路 ──────────────────────────────────────────
const fakeCall = async ({ system, user }) => {
  ok(/第一人称/.test(system) && /【这段经历】/.test(user), 'callModel 收到构造好的 prompt');
  return '他说的那句话她记下了。心里有点不是滋味，但她没表现出来。';
};
const result = await refineGists(queue, {
  config: cfgOn,
  callModel: fakeCall,
  contextFor: (item) => ({ neighbors: ['前文'], mood: { label: '平静' }, situation: item.venue }),
});
ok(result.refined === 3 && result.failed === 0, `全成功（实际 ${result.refined}/${result.failed}）`);
ok(Object.keys(result.gists).length === 3 && result.gists.e.length > 0, 'gists map 有内容');

// 单条失败不打断：第 2 条抛错、第 3 条返回空
let calls = 0;
const flaky = await refineGists(queue, {
  config: cfgOn,
  callModel: async () => {
    calls += 1;
    if (calls === 2) throw new Error('model down');
    if (calls === 3) return '只有一句。';
    return '第一句她记住了。第二句她想了很久。';
  },
});
ok(flaky.refined === 1 && flaky.failed === 2, `单条失败不打断（实际 ${flaky.refined}/${flaky.failed}）`);
ok(Object.keys(flaky.gists).length === 1, '只留成功的那条');
const off = await refineGists(queue, { config: { ...cfgOn, enabled: false }, callModel: fakeCall });
ok(off.refined === 0 && Object.keys(off.gists).length === 0, '关着不调模型');
const noCall = await refineGists(queue, { config: cfgOn });
ok(noCall.failed === 3 && noCall.refined === 0, '无 callModel 全失败不抛');

// ── 6. brainline.setGists 端到端：原地回写 + 跨实例重载 ──────────────────────
const file = path.join(tmp, 'brainline.jsonl');
const fakeNow = (() => { let t = 1795249980000; return () => t; })();
const bl = createBrainline({ file, now: fakeNow, config: { ...cfgOn, enabled: true, minChars: 20 } });
const rawIn = {
  surface: 'qq', kind: 'message', venue: 'private', who: 'private:2021116102',
  text: long, relation: 4, ts: fakeNow(),
};
const r1 = bl.ingest(rawIn, { mood: { V: 0.2 }, now: fakeNow });
ok(r1 && typeof r1.id === 'string', 'ingest 返回 id');
const id = r1.id;
const before = JSON.parse(fs.readFileSync(file, 'utf8').trim());
ok(before.gist === undefined || before.gist === '', '入站时 gist 空');
const written = bl.setGists({ [id]: '她把这事在心里翻来覆去想了好几遍。她决定先记着，别急着下结论。' });
ok(written === 1, 'setGists 改写 1 条');
const after = JSON.parse(fs.readFileSync(file, 'utf8').trim());
ok(after.gist && /翻来覆去/.test(after.gist), 'gist 落盘');
ok(after.ts === before.ts && JSON.stringify(after.e) === JSON.stringify(before.e), '不动 ts/e');
ok(JSON.stringify(after.p) === JSON.stringify(before.p) && JSON.stringify(after.attn) === JSON.stringify(before.attn), '不动 p/attn');
ok(Object.isFrozen(bl.recent()[0]), '快照冻结');
ok(!fs.existsSync(`${file}.1`), '不滚动 .1');
const bl2 = createBrainline({ file, now: fakeNow, config: { ...cfgOn, enabled: true } });
const recent = bl2.recent();
ok(recent.length === 1 && /翻来覆去/.test(recent[0].gist ?? ''), '跨实例重载读到 gist');
ok(bl2.setGists({ [id]: '她把这事在心里翻来覆去想了好几遍。她决定先记着，别急着下结论。' }) === 0, '相同 gist 不重复写');

cleanup();
console.log(`gist tests OK (${pass} assertions)`);
