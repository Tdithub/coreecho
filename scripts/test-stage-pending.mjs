// stage-pending 纯逻辑 / 触发侧单测（离线，零网络）。
// 覆盖：挑提议（只问 proposed、去重、上限）、渲染、解析表态（逐条/整批/解析不了）、
//       提问记账（只问一次）、回答落地（keep / let-go 调通路 + 剩余清账）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  pendingProposals, renderPendingAsk, classifyReply, createStagePending, PENDING_MAX_PER_ROUND,
} from '../src/bridge/stage-pending.js';

let pass = 0;
let fail = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); } catch (e) { fail += 1; console.log(`  ❌ ${name}: ${e?.message ?? e}`); }
};
const eq = (a, b, msg) => {
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  if (ja !== jb) throw new Error(`${msg || ''} 期望 ${jb}，实际 ${ja}`);
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg || '断言失败'); };

console.log('\n[pendingProposals]');
t('只挑 proposed（confirmed 不重问）', () => {
  const items = pendingProposals([
    { kind: 'confirmed', id: 'a', gist: 'x' },
    { kind: 'proposed', id: 'b', gist: 'y', pendingSince: 100 },
    { id: 'c', gist: '旧行没 kind' },
  ]);
  eq(items.map((i) => i.id), ['b']);
});
t('同一提议反复出现只算一条（取最新挂起）', () => {
  const items = pendingProposals([
    { kind: 'proposed', id: 'a', pendingSince: 100, gist: '旧' },
    { kind: 'proposed', id: 'a', pendingSince: 200, gist: '新' },
  ]);
  eq(items.length, 1);
  eq(items[0].gist, '新');
  eq(items[0].pendingSince, 200);
});
t('问过同一次挂起不再问；出现新挂起可以再问', () => {
  const notices = [{ kind: 'proposed', id: 'a', pendingSince: 100 }];
  eq(pendingProposals(notices, { asked: { a: 100 } }).length, 0);
  eq(pendingProposals(notices, { asked: { a: 50 } }).length, 1);
});
t(`一轮最多 ${PENDING_MAX_PER_ROUND} 条`, () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ kind: 'proposed', id: `m${i}`, pendingSince: 1 }));
  eq(pendingProposals(many).length, PENDING_MAX_PER_ROUND);
});

console.log('\n[renderPendingAsk]');
t('编号 + 方向 + 回法都在', () => {
  const text = renderPendingAsk([
    { id: 'a', gist: '她第一次叫我名字', to: 'quantum' },
    { id: 'b', gist: '半夜吵架那回', to: 'staging' },
  ]);
  assert(text.includes('1. 她第一次叫我名字'), text);
  assert(text.includes('2. 半夜吵架那回'), text);
  assert(text.includes('快变模糊了') && text.includes('快想不起来了'), text);
  assert(text.includes('都留着'), text);
});
t('空批次渲染成空串', () => { eq(renderPendingAsk([]), ''); });

console.log('\n[classifyReply]');
const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
t('逐条：1 留着 2 放了吧', () => {
  const r = classifyReply('1 留着，2 放了吧', items);
  eq(r.keep, ['a']);
  eq(r.letGo, ['b']);
});
t('逐条：第3条留着', () => {
  const r = classifyReply('第3条留着吧', items);
  eq(r.keep, ['c']);
});
t('整批：都留着', () => {
  const r = classifyReply('都留着', items);
  eq(r.keep, ['a', 'b', 'c']);
  eq(r.all, 'keep');
});
t('整批：全都放了吧', () => {
  const r = classifyReply('全都放了吧', items);
  eq(r.letGo, ['a', 'b', 'c']);
});
t('不是表态 → 两个都空（消息继续走正常流程）', () => {
  const r = classifyReply('今天好累啊', items);
  eq(r.keep, []);
  eq(r.letGo, []);
});
t('编号越界不算', () => {
  const r = classifyReply('7 留着', items);
  eq(r.keep, []);
});

console.log('\n[createStagePending]');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-pending-'));
let clock = 1_000_000;
const sent = [];
const applied = [];
const notices = [
  { kind: 'proposed', id: 'a', gist: '一起看的电影', to: 'quantum', pendingSince: 500, reason: 'silence', weight: 0.5 },
  { kind: 'proposed', id: 'b', gist: '她说别忘的事', to: 'staging', pendingSince: 500, reason: 'silence', weight: 0.6 },
  { kind: 'confirmed', id: 'z', gist: '已经落档的' },
];
const make = (opts = {}) => createStagePending({
  fs, path, stateDir: dir,
  readStageDemotions: () => ({ notices }),
  sendToQQ: async (key, msg) => { sent.push({ key, msg }); },
  applyAction: async (action, payload) => { applied.push({ action, payload }); return { ok: true }; },
  ownerKey: () => 'private:10001',
  backlogAllowed: () => opts.allowed !== false,
  now: () => clock,
  log: () => {},
  appendBridgeLog: () => {},
});

await t('第一次问：只问 2 条 proposed，一条消息带编号', async () => {
  sent.length = 0;
  const res = await make().maybeAsk();
  eq(res.asked, 2);
  eq(sent.length, 1);
  eq(sent[0].key, 'private:10001');
  assert(sent[0].msg.includes('1. 一起看的电影') && sent[0].msg.includes('2. 她说别忘的事'), sent[0].msg);
});
await t('同一批再问：不重复轰炸（awaiting-answer）', async () => {
  sent.length = 0;
  const res = await make().maybeAsk();
  eq(res.asked, 0);
  eq(res.reason, 'awaiting-answer');
  eq(sent.length, 0);
});
await t('24 小时后重问也只为「还没答的」记录一次（同挂起仍不问)', async () => {
  clock += 25 * 3600 * 1000;
  sent.length = 0;
  const res = await make().maybeAsk();
  // asked 记的是 id+pendingSince，所以即便过了重问窗口，同一次挂起也不再问
  eq(res.asked, 0);
  eq(sent.length, 0);
});
await t('主人回「1 留着 2 放了吧」→ 调 keep/let-go 并清账', async () => {
  applied.length = 0;
  const p = make();
  const res = await p.handleReply('1 留着 2 放了吧');
  eq(res.handled, true);
  eq(res.keep, 1);
  eq(res.letGo, 1);
  eq(applied[0].action, 'keep');
  eq(applied[0].payload.id, 'a');
  eq(applied[1].action, 'let-go');
  eq(applied[1].payload.id, 'b');
  assert(res.reply.includes('留住了 1 条') && res.reply.includes('放下了 1 条'), res.reply);
});
await t('答完清账：下一轮没东西可问', async () => {
  const res = await make().maybeAsk();
  eq(res.asked, 0);
  eq(res.reason, 'awaiting-answer'); // 账清了但 core 还没落档 → 仍有 items? 清账后 items 为空
});
await t('不是表态的消息不被吞', async () => {
  const p = make();
  const res = await p.handleReply('今天好累');
  eq(res.handled, false);
});
await t('安静时段/机器模式不打扰', async () => {
  const res = await make({ allowed: false }).maybeAsk();
  eq(res.asked, 0);
  eq(res.reason, 'not-allowed');
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n结果：${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
