// stage-pending 纯逻辑 / 触发侧单测（离线，零网络）。
// 覆盖：挑提议（只问 proposed、去重、上限）、渲染、解析表态（逐条/整批/解析不了）、
//       提问记账（只问一次）、回答落地（keep / let-go 调通路 + 剩余清账）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  pendingProposals, renderPendingAsk, renderPendingSelfPrompt, classifyReply, createStagePending, proposalsFromQuery, PENDING_MAX_PER_ROUND,
} from '../src/bridge/stage-pending.js';

let pass = 0;
let fail = 0;
// 异步用例必须 await：不等的话后面的用例会和前面的抢同一份 state 文件（测出来是假绿）。
// 同步用例不走 await，保持逐条打印的顺序。
const t = async (name, fn) => {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') await r;
    pass += 1; console.log(`  ✅ ${name}`);
  } catch (e) { fail += 1; console.log(`  ❌ ${name}: ${e?.message ?? e}`); }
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
  requestPending: opts.requestPending,
  stateDir: opts.stateDir || dir,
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
await t('问过还没答：主人回「1 留着 2 放了吧」→ 调 keep/let-go 并清账', async () => {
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
  eq(res.reason, 'nothing-pending');
});
await t('不是表态的消息不被吞', async () => {
  const p = make();
  const res = await p.handleReply('今天好累');
  eq(res.handled, false);
});
await t('没问过主人（3e 之后的真实状态）：清单在，「再看看」「都留着吧」都不吞消息、不动清单', async () => {
  const gd = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-gate-'));
  const acts = [];
  const box = [];
  const g = createStagePending({
    fs, path, stateDir: gd,
    readStageDemotions: () => ({ notices }),
    sendToQQ: async (_k, msg) => { box.push(msg); },
    applyAction: async (action, payload) => { acts.push({ action, payload }); return { ok: true }; },
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    now: () => clock,
    log: () => {},
  });
  // 生产路径：refresh 把清单写进 state.items，但从不问主人 → askedAt 恒为 0
  await g.refresh();
  eq(JSON.parse(fs.readFileSync(path.join(gd, 'stage-pending.json'), 'utf8')).items.length, 2);
  for (const text of ['那些之后再看看', '宝宝再看看', '都留着吧', '1 留着 2 放了吧']) {
    const res = await g.handleReply(text);
    eq(res.handled, false, `「${text}」不该被当成对清单的表态`);
  }
  eq(acts.length, 0, '没问过就不许动清单');
  eq(box.length, 0, '没问过就不许替她回话');
  const st = JSON.parse(fs.readFileSync(path.join(gd, 'stage-pending.json'), 'utf8'));
  eq(st.askedAt, 0);
  eq(st.items.length, 2, '清单原样留着，等她自己在会话里处置');
  fs.rmSync(gd, { recursive: true, force: true });
});
await t('问过但过了 24 小时：窗口关了，回话不再当表态（清单原样）', async () => {
  const sd = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-gate-stale-'));
  const acts = [];
  let c = 6_000_000;
  const mk = () => createStagePending({
    fs, path, stateDir: sd,
    readStageDemotions: () => ({ notices }),
    sendToQQ: async () => {},
    applyAction: async (action, payload) => { acts.push({ action, payload }); return { ok: true }; },
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    now: () => c,
    log: () => {},
  });
  eq((await mk().maybeAsk()).asked, 2);
  c += 25 * 3600 * 1000;
  const res = await mk().handleReply('再看看');
  eq(res.handled, false);
  eq(acts.length, 0);
  eq(JSON.parse(fs.readFileSync(path.join(sd, 'stage-pending.json'), 'utf8')).items.length, 2, '过了窗口不清账、不顺延，清单原样');
  fs.rmSync(sd, { recursive: true, force: true });
});
await t('24 小时后重问也只为「还没答的」记录一次（同挂起仍不问)', async () => {
  const d24 = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-24h-'));
  const box = [];
  const mk = () => createStagePending({
    fs, path, stateDir: d24,
    readStageDemotions: () => ({ notices }),
    sendToQQ: async (_k, msg) => { box.push(msg); },
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    now: () => clock,
    log: () => {},
  });
  clock += 25 * 3600 * 1000;
  eq((await mk().maybeAsk()).asked, 2);
  clock += 1 * 3600 * 1000;
  eq((await mk().maybeAsk()).reason, 'awaiting-answer', '答话窗口内不催');
  clock += 24 * 3600 * 1000;
  box.length = 0;
  const res = await mk().maybeAsk();
  // asked 记的是 id+pendingSince，所以即便过了重问窗口，同一次挂起也不再问
  eq(res.asked, 0);
  eq(res.reason, 'deferred');
  eq(box.length, 0);
  fs.rmSync(d24, { recursive: true, force: true });
});

console.log('\n[classifyReply] 「再看看」（[localpatch:stage-postpone]）');
t('不带编号 → 整批 postpone', () => {
  const r = classifyReply('再看看', items);
  eq(r.postpone, ['a', 'b', 'c']);
  eq(r.keep, []);
  eq(r.letGo, []);
});
t('带编号只推那一条，同一句里别的表态照旧', () => {
  const r = classifyReply('1 再看看，2 留着', items);
  eq(r.postpone, ['a']);
  eq(r.keep, ['b']);
});
t('「再想想吧」「过几天再说」也认', () => {
  eq(classifyReply('再想想吧', items).postpone.length, 3);
  eq(classifyReply('过几天再说，今天先这样', items).postpone.length, 3);
});

console.log('\n[createStagePending] 再看看 = 顺延窗口、不清账、到点再问');
const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-postpone-'));
let pclock = 2_000_000;
const pacts = [];
const pmake = (opts = {}) => createStagePending({
  fs, path, stateDir: opts.dir || pdir,
  readStageDemotions: () => ({ notices }),
  sendToQQ: async () => {},
  applyAction: async (action, payload) => {
    pacts.push({ action, payload });
    if (action === 'postpone') {
      return opts.limit ? { ok: false, code: 'POSTPONE_LIMIT', error: '推满了' } : { ok: true, daysLeft: 4 };
    }
    return { ok: true };
  },
  ownerKey: () => 'private:10001',
  backlogAllowed: () => true,
  now: () => pclock,
  log: () => {},
});
await t('「再看看」→ 调 postpone、条目留着、回「过几天再问你」', async () => {
  const p = pmake();
  await p.maybeAsk();
  pacts.length = 0;
  const res = await p.handleReply('再看看');
  eq(res.handled, true);
  eq(res.postpone, 2);
  eq(pacts.filter((x) => x.action === 'postpone').length, 2);
  assert(res.reply.includes('过几天再问你'), res.reply);
});
await t('顺延期内不再问（deferred，零消息）', async () => {
  pclock += 3600_000;
  const res = await pmake().maybeAsk();
  eq(res.asked, 0);
  eq(res.reason, 'deferred');
});
await t('到点后重新问（不会被「问过」账永久吞掉）', async () => {
  pclock += 4 * 24 * 3600 * 1000;
  const res = await pmake().maybeAsk();
  eq(res.asked, 2);
});
await t('推满两次：插件回 POSTPONE_LIMIT → 回「得给个准话」，条目不丢', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-limit-'));
  const p = pmake({ dir: d, limit: true });
  await p.maybeAsk();
  const res = await p.handleReply('再看看');
  eq(res.handled, true);
  assert(res.reply.includes('得给个准话'), res.reply);
  // 还在清单里：下一句「留着/放了吧」仍然有效
  const next = await p.handleReply('都留着');
  eq(next.keep, 2);
  fs.rmSync(d, { recursive: true, force: true });
});
await t('安静时段/机器模式不打扰', async () => {
  const res = await make({ allowed: false }).maybeAsk();
  eq(res.asked, 0);
  eq(res.reason, 'not-allowed');
});


console.log('\n[proposalsFromQuery] 插件查询接口（跨 tick 的挂起清单）');
t('归一：保留 id/gist/to，daysLeft 反推去重键', () => {
  const now = Date.UTC(2026, 11, 8);
  const out = proposalsFromQuery({
    ok: true,
    items: [
      { id: 'a', gist: '楼下的猫', from: 'staging', to: 'quantum', daysLeft: 2 },
      { id: '', gist: '没有 id 的脏数据' },
      { id: 'b', gist: '旧事', from: 'long', to: 'staging', daysLeft: 6 },
    ],
  }, { now });
  eq(out.map((i) => i.id), ['a', 'b'], '空 id 丢掉');
  eq(out[0].gist, '楼下的猫');
  eq(out[0].to, 'quantum');
  assert(Number(out[0].pendingSince) > 0, '去重键必须非零');
  assert(out[1].pendingSince > out[0].pendingSince, '剩余天数多的排后（键更大）');
});
t('core 给了真实挂起时刻就用它，不拿剩余天数反推', () => {
  const now = Date.UTC(2026, 11, 8);
  const at = now - 5 * 3600_000;
  const out = proposalsFromQuery({ items: [{ id: 'a', gist: '猫', to: 'quantum', daysLeft: 2, pendingSince: at }] }, { now });
  eq(out[0].pendingSince, at, '真实时刻原样保留');
  eq(out[0].enteredAt, at, '攒批闸用 enteredAt 算静默');
});
t('同一条提议在同一天算出的键稳定（不会反复问）', () => {
  const now = Date.UTC(2026, 11, 8);
  const a = proposalsFromQuery({ items: [{ id: 'a', daysLeft: 2 }] }, { now });
  const b = proposalsFromQuery({ items: [{ id: 'a', daysLeft: 2 }] }, { now: now + 3 * 3600_000 });
  eq(a[0].pendingSince, b[0].pendingSince, '同一天内不漂，避免重复问');
});
t('查询结果能直接被 pendingProposals 去重', () => {
  const now = Date.UTC(2026, 11, 8);
  const items = proposalsFromQuery({ items: [{ id: 'a', gist: '猫', to: 'quantum', daysLeft: 2 }] }, { now });
  eq(pendingProposals(items, { asked: { a: items[0].pendingSince } }).length, 0, '问过的同一提议不再问');
});
// [localpatch:stage-pending-query-kind] 回归：查询条目必须能活着走到问话。
// 之前 proposalsFromQuery 不带 kind，而 pendingProposals 首行就 `n.kind !== 'proposed' → continue`，
// 结果是「查询成功 = 一条都不问」——真机上 17 条挂起从 2026-12-09 起就没再被问过。
t('查询条目没被问过时必须问得出来（kind 回归）', () => {
  const now = Date.UTC(2026, 11, 8);
  const items = proposalsFromQuery({ ok: true, items: [{ id: 'q1', gist: '只存在查询里的', to: 'quantum', daysLeft: 1 }] }, { now });
  eq(items[0].kind, 'proposed', '查询归一必须标 kind=proposed');
  eq(pendingProposals(items, { asked: {} }).length, 1, '没问过的条目要被留下来');
  eq(renderPendingAsk(items).includes('只存在查询里的'), true, '最终能渲染进问话正文');
});

console.log('\n[collectPending] 优先查询、失败回退事件流');
const qdir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));
await t('插件查询成功：连事件流里没有的提议也能问出来', async () => {
  const d = qdir('stage-q1-');
  const box = [];
  const p = createStagePending({
    fs, path, stateDir: d,
    readStageDemotions: () => ({ notices: [] }),
    requestPending: async () => ({ ok: true, items: [{ id: 'q1', gist: '只存在查询里的', to: 'quantum', daysLeft: 1 }] }),
    sendToQQ: async (_k, msg) => { box.push(msg); },
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    now: () => clock,
    log: () => {},
  });
  const res = await p.maybeAsk();
  eq(res.asked, 1);
  assert(box[0].includes('只存在查询里的'), box[0]);
  fs.rmSync(d, { recursive: true, force: true });
});
await t('查询失败回退事件流（接口挂了也不能不问）', async () => {
  const d = qdir('stage-q2-');
  const box = [];
  const p = createStagePending({
    fs, path, stateDir: d,
    readStageDemotions: () => ({ notices }),
    requestPending: async () => ({ ok: false, code: 'HTTP_500', error: '插件炸了' }),
    sendToQQ: async (_k, msg) => { box.push(msg); },
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    now: () => clock,
    log: () => {},
  });
  const res = await p.maybeAsk();
  eq(res.asked, 2, '回退事件流后照样问那两条 proposed');
  assert(box[0].includes('一起看的电影'), box[0]);
  fs.rmSync(d, { recursive: true, force: true });
});
await t('查询抛异常也回退，不中断 tick', async () => {
  const d = qdir('stage-q3-');
  const p = createStagePending({
    fs, path, stateDir: d,
    readStageDemotions: () => ({ notices }),
    requestPending: async () => { throw new Error('boom'); },
    sendToQQ: async () => {},
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    now: () => clock,
    log: () => {},
  });
  const res = await p.maybeAsk();
  eq(res.asked, 2);
  fs.rmSync(d, { recursive: true, force: true });
});

console.log('\n[自身清单] 让她自己决定（[localpatch:stage-self-decide]）');
t('清单带 id、剩余天数、两个工具名', () => {
  const text = renderPendingSelfPrompt([
    { id: 'mem_a', gist: '楼下的猫', daysLeft: 1.25 },
    { id: 'mem_b', gist: '那天的话' },
  ]);
  assert(text.includes('【有 2 件事在变模糊】'), text);
  assert(text.includes('楼下的猫（mem_a，还剩 1.3 天）'), text);
  assert(text.includes('（mem_b）'), '没有天数时不硬编天数');
  assert(text.includes('keep_memory') && text.includes('letgo_memory'), '要给出两个工具');
  assert(text.includes('我要是'), '第一人称：这是她的脑子，不是别人下的命令');
  assert(!/你自己|别硬扛|怎么处置/.test(text), '不许出现「对她说」的命令口气：' + text);
  assert(!text.includes('回「1 留着」'), '这条不是问主人的那种格式');
  eq(renderPendingSelfPrompt([]), '');
});
t('超过上限时标题报总数，多的另说一句', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `mem_${i}`, gist: `第 ${i + 1} 件` }));
  const text = renderPendingSelfPrompt(many);
  assert(text.includes('【有 10 件事在变模糊】'), text);
  assert(text.includes('6. 第 6 件') === false, '默认只列 5 条');
  assert(text.includes('……另外还有 5 条沉得更深的'), '多的不该消失');
});
await t('refresh 只抓清单：不发消息、不动 askedAt', async () => {
  const d = qdir('stage-self-');
  const box = [];
  const p = createStagePending({
    fs, path, stateDir: d,
    readStageDemotions: () => ({ notices: [] }),
    requestPending: async () => ({ ok: true, items: [{ id: 'q1', gist: '只存在查询里的', to: 'quantum', daysLeft: 2 }] }),
    sendToQQ: async (_k, msg) => { box.push(msg); },
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    now: () => clock,
    log: () => {},
  });
  const items = await p.refresh();
  eq(items.length, 1);
  eq(box.length, 0, 'refresh 不许给人发消息');
  eq(p.cached().length, 1, '缓存里要有，提示词同步读它');
  const st = JSON.parse(fs.readFileSync(path.join(d, 'stage-pending.json'), 'utf8'));
  eq(st.askedAt, 0, 'refresh 不写 askedAt（那是问话记账）');
  eq(st.items.length, 1, '清单本身落盘，重启后也能读到');
  fs.rmSync(d, { recursive: true, force: true });
});

fs.rmSync(dir, { recursive: true, force: true });fs.rmSync(pdir, { recursive: true, force: true });
console.log(`\n结果：${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
