// 脑线宿主接线测试（[localpatch:brainline-wire]）。
//
// 守的是「接线层」，不是能力层：
//   · 默认关时**零落盘**（enabled:false 整条不收）；
//   · 打开后记忆卡新增记录 → perceive → brainline 落盘，字段映射正确；
//   · 切角色换文件（不同角色不共用一个账本）；
//   · seed 只导重要记忆且幂等；
//   · 脏数据/写失败不把记忆卡整理带崩。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBrainlineHost, BRAINLINE_HOST_VERSION } from '../plugins/coreecho/lib/core-brainline-host.js';

let passed = 0;
const pending = [];
const ok = (label, fn) => {
  const run = async () => {
    try { await fn(); passed += 1; } catch (error) { console.error(`FAIL: ${label}`); console.error(error?.stack ?? error); process.exitCode = 1; }
  };
  // 保持既有同步断言即时执行；async 用例排队，避免共享 fixture 相互踩写。
  if (fn.constructor.name === 'AsyncFunction') pending.push(run());
  else {
    try { fn(); passed += 1; } catch (error) { console.error(`FAIL: ${label}`); console.error(error?.stack ?? error); process.exitCode = 1; }
  }
};

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-host-'));
const dirA = path.join(tmpRoot, 'char-a', 'memory');
const dirB = path.join(tmpRoot, 'char-b', 'memory');
fs.mkdirSync(dirA, { recursive: true });
fs.mkdirSync(dirB, { recursive: true });

const NOW = Date.parse('2026-11-21T10:00:00.000Z');
const fixedNow = () => NOW;

const mkRec = (over = {}) => ({
  platform: 'qq', private: false, conversationKey: 'group:456', speaker: '群友A',
  text: '今晚一起吃火锅吗，好久没聚了', personTier: 1, importance: 30,
  messageTs: NOW - 1000,
  eValence: 0.4, eValencePos: 0.4, eValenceNeg: 0, eArousal: 0.3, eIntensity: 0.4, eRelevance: 0.5, eLabel: '正面',
  ...over,
});

const closedLogs = [];
const mkHost = (opts = {}) => createBrainlineHost({
  log: (...a) => closedLogs.push(a.join(' ')),
  config: () => ({ enabled: true, seedOnStart: false }),
  paths: () => ({ dir: dirA }),
  now: fixedNow,
  ...opts,
});

const fileA = path.join(dirA, 'brainline.jsonl');
const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// ── ① 常量 + 默认关零落盘 ──
ok('版本号是 1', () => assert.equal(BRAINLINE_HOST_VERSION, 1));
ok('默认关时不入流、不建文件', () => {
  const host = mkHost({ config: () => ({}) });
  assert.equal(host.observe([mkRec()]), 0);
  assert.equal(fs.existsSync(fileA), false);
});
ok('默认关时 stats 报告 enabled:false', () => {
  const host = mkHost({ config: () => ({}) });
  assert.equal(host.stats().enabled, false);
});

// ── ② 打开后入流 + 字段映射 ──
ok('私聊记录 → venue private 且落盘一条', () => {
  const host = mkHost();
  const n = host.observe([mkRec({ private: true, conversationKey: 'private:2021116102', text: '你还记得我是谁不' })]);
  assert.equal(n, 1);
  const lines = linesOf(fileA);
  assert.equal(lines.length, 1);
  const r = lines[0];
  assert.equal(r.dir, 'in');
  assert.equal(r.surface, 'qq');
  assert.equal(r.venue, 'private');
  assert.equal(r.who, '群友A');
  assert.equal(r.relation, 1);
  assert.equal(r.text, '你还记得我是谁不');
  assert.ok(r.attn && typeof r.attn.p === 'number', '要有 attention 打分');
  assert.ok(['act', 'maybe', 'quiet'].includes(r.attn.verdict));
  assert.ok(r.p && typeof r.p.salience === 'number', '要有 perceive 显著性');
  assert.equal(r.ref.conversationKey, 'private:2021116102');
});
ok('群聊记录 → venue semi-public', () => {
  const host = mkHost();
  host.observe([mkRec({ text: '明天几点集合呀' })]);
  const r = linesOf(fileA).at(-1);
  assert.equal(r.venue, 'semi-public');
});
ok('未知平台 → ext: 前缀 surface', () => {
  const host = mkHost();
  host.observe([mkRec({ platform: 'tieba', text: '贴吧里有人提到你了' })]);
  const r = linesOf(fileA).at(-1);
  assert.equal(r.surface, 'ext:tieba');
});
ok('空文本记录跳过不落盘', () => {
  const host = mkHost();
  const before = linesOf(fileA).length;
  const n = host.observe([mkRec({ text: '   ' })]);
  assert.equal(n, 0);
  assert.equal(linesOf(fileA).length, before);
});

// ── ③ 脱敏闸门：严重命中整条丢（text 置空 still 落盘但 textDropped）──
ok('PII 严重命中不落原文', () => {
  const host = mkHost();
  const before = linesOf(fileA).length;
  const n = host.observe([mkRec({ text: '我的手机号是 13812345678，密码是 hunter2，记住啊' })]);
  assert.equal(n, 1, '仍入流（只是正文被丢）');
  const lines = linesOf(fileA);
  assert.equal(lines.length, before + 1);
  const r = lines.at(-1);
  assert.equal(r.text, '');
  // textDropped 是**原因字符串**（'' = 正常），不是布尔
  assert.ok(typeof r.textDropped === 'string' && r.textDropped.length > 0, 'textDropped 该记原因');
  assert.ok(!JSON.stringify(r).includes('13812345678'), '不许落手机号');
  assert.ok(!JSON.stringify(r).includes('hunter2'), '不许落密码');
});

// ── ④ 切角色换文件 ──
ok('paths 变化 → 换实例、写新角色文件', () => {
  let cur = dirA;
  const host = mkHost({ paths: () => ({ dir: cur }) });
  host.observe([mkRec({ text: '角色A的一条' })]);
  const aCount = linesOf(path.join(dirA, 'brainline.jsonl')).length;
  cur = dirB;
  host.observe([mkRec({ text: '角色B的一条' })]);
  const bFile = path.join(dirB, 'brainline.jsonl');
  assert.equal(fs.existsSync(bFile), true, '新角色文件应被创建');
  assert.equal(linesOf(bFile).length, 1);
  assert.equal(linesOf(path.join(dirA, 'brainline.jsonl')).length, aCount, '旧角色文件不应被追加');
  assert.ok(host.file().includes('char-b'));
});

// ── ⑤ seed ──
ok('seed 只导 pinned/anchor/importance>=60 且幂等', () => {
  const dirC = path.join(tmpRoot, 'char-c', 'memory');
  fs.mkdirSync(dirC, { recursive: true });
  const host = createBrainlineHost({
    log: () => {}, config: () => ({ enabled: true, seedOnStart: true }),
    paths: () => ({ dir: dirC }), now: fixedNow,
  });
  const recs = [
    mkRec({ id: 'mem_p1', text: '置顶的一件事', pinned: true, importance: 20 }),
    mkRec({ id: 'mem_p2', text: '锚点的一件事', anchor: true, importance: 20 }),
    mkRec({ id: 'mem_p3', text: '很重的一件事', importance: 70 }),
    mkRec({ id: 'mem_p4', text: '普通的一件事', importance: 10 }),
  ];
  assert.equal(host.seed(recs), 3, '应导入 3 条重要记忆');
  const lines = linesOf(path.join(dirC, 'brainline.jsonl'));
  assert.equal(lines.filter((r) => r.dir === 'seed').length, 3);
  assert.equal(host.seed(recs), 0, '第二次 seed 幂等返回 0');
});
ok('seedOnStart:false 时 seed 不导入', () => {
  const dirD = path.join(tmpRoot, 'char-d', 'memory');
  fs.mkdirSync(dirD, { recursive: true });
  const host = createBrainlineHost({
    log: () => {}, config: () => ({ enabled: true, seedOnStart: false }),
    paths: () => ({ dir: dirD }), now: fixedNow,
  });
  assert.equal(host.seed([mkRec({ id: 'mem_s1', text: '置顶', pinned: true })]), 0);
  assert.equal(fs.existsSync(path.join(dirD, 'brainline.jsonl')), false);
});

// ── ⑥ 失败静默：落盘坏了 / 路径解析炸了，都不能把记忆卡整理带崩 ──
ok('落盘不可写：内存态继续、不外抛、我的接线层不重复报错', () => {
  const dirE = path.join(tmpRoot, 'char-e', 'memory');
  fs.mkdirSync(dirE, { recursive: true });
  // 把 brainline.jsonl 建成目录 → 读/写都会 EISDIR
  fs.mkdirSync(path.join(dirE, 'brainline.jsonl'), { recursive: true });
  const logs = [];
  const host = createBrainlineHost({
    log: (...a) => logs.push(a.join(' ')), config: () => ({ enabled: true, seedOnStart: false }),
    paths: () => ({ dir: dirE }), now: fixedNow,
  });
  let n = 0;
  assert.doesNotThrow(() => { n = host.observe([mkRec({ text: '写不进去的一条' })]); });
  assert.equal(n, 1, '落盘失败时 brainline 按内存态继续（它的既定降级），仍算入流');
  // 那两条 EISDIR 日志是 brainline 自己的防御日志（读盘/落盘降级），接线层不该再叠一层
  assert.equal(logs.filter((l) => l.includes('单条入流失败')).length, 0, '单条失败不该走我的兜底');
  assert.equal(logs.filter((l) => l.includes('脑线入流失败（已停用')).length, 0, '不该整体停用');
});
ok('paths() 抛错：静默返回 0、只报一次、后续不再刷屏', () => {
  const logs = [];
  let boom = true;
  const host = createBrainlineHost({
    log: (...a) => logs.push(a.join(' ')), config: () => ({ enabled: true, seedOnStart: false }),
    paths: () => { if (boom) throw new Error('磁盘没挂载'); return { dir: dirA }; }, now: fixedNow,
  });
  assert.doesNotThrow(() => host.observe([mkRec({ text: '路径炸了也要静默' })]));
  assert.equal(logs.filter((l) => l.includes('脑线入流失败（已停用')).length, 1, '只报一次');
  boom = false;
  const before = logs.length;
  assert.equal(host.observe([mkRec({ text: '第二条不该再报' })]), 0);
  assert.equal(logs.length, before, '停用后不再重复报');
});

// ── ⑦ 不动入参 + 冻结 ──
ok('observe 不改传入记录', () => {
  const host = mkHost();
  const rec = mkRec({ text: '不该被改的一条' });
  const snapshot = JSON.stringify(rec);
  host.observe([rec]);
  assert.equal(JSON.stringify(rec), snapshot);
});
ok('返回面冻结', () => {
  const host = mkHost();
  assert.equal(Object.isFrozen(host), true);
});

// ── ⑧ 无角色（paths 返回空 dir）时不炸 ──
ok('没有角色目录时 observe 静默返回 0', () => {
  const host = mkHost({ paths: () => ({ dir: '' }) });
  assert.equal(host.observe([mkRec()]), 0);
  assert.equal(host.file(), '');
});

// ── ⑩ 配置从关到开（宿主每次现读，不重启）──
// 真实踩过的坑：brainline 实例构造时把 config 收下了。若先前被 stats() 建过一个
// enabled:false 的实例，之后把配置打开，observe 的闸门会过、但 ingest 仍按旧配置
// 返回 null —— 静默什么都不写。ensure() 必须按 enabled 重建实例。
ok('先关后开能真正落盘（不复用构造时的旧实例）', () => {
  const holder = { enabled: false };
  const host = mkHost({ config: () => ({ ...holder, seedOnStart: false }) });
  assert.equal(host.stats().enabled, false, '关着时如实报告');
  assert.equal(host.observe([mkRec({ text: '关着的时候这条不该进' })]), 0);
  holder.enabled = true;
  assert.equal(host.stats().enabled, true, '打开后如实报告');
  assert.equal(host.observe([mkRec({ text: '打开后这条要进来' })]), 1, '打开后必须真的入流');
  const lines = linesOf(fileA);
  assert.equal(lines[lines.length - 1].text, '打开后这条要进来');
  // 反过来：开→关也必须立刻停
  holder.enabled = false;
  const before = linesOf(fileA).length;
  assert.equal(host.observe([mkRec({ text: '又关上了不该进' })]), 0);
  assert.equal(linesOf(fileA).length, before, '关上后不许再落盘');
});

// ── ⑨ 金丝雀：接线层里不许出现行为驱动 ──
ok('接线模块不含任何行为驱动代码', () => {
  const src = fs.readFileSync(new URL('../plugins/coreecho/lib/core-brainline-host.js', import.meta.url), 'utf8');
  for (const bad of ['sendMessage', 'qq_send', 'startActivation', 'callBridge', 'bili.', 'wake']) {
    assert.ok(!src.includes(bad), `接线层不许出现 ${bad}`);
  }
});

// ── ⑪ gist 后台接线：默认关、原文不动、慢请求不并发、失败可下轮重试 ──
ok('gist 默认关：不读事件、不建文件、不调模型', async () => {
  const dir = path.join(tmpRoot, 'gist-off', 'memory');
  fs.mkdirSync(dir, { recursive: true });
  let calls = 0;
  const host = createBrainlineHost({
    log: () => {}, config: () => ({ enabled: true, seedOnStart: false }),
    paths: () => ({ dir }), now: fixedNow,
    callModel: async () => { calls += 1; return '不该被调用。真的不该。'; },
  });
  const result = await host.runGists();
  assert.equal(result.enabled, false);
  assert.equal(calls, 0);
  assert.equal(fs.existsSync(path.join(dir, 'brainline.jsonl')), false);
  assert.equal(host.stats().gist.enabled, false);
});
ok('gist 独立开启：补写主观概括，保留原文和变量，带近邻情境', async () => {
  const dir = path.join(tmpRoot, 'gist-on', 'memory');
  fs.mkdirSync(dir, { recursive: true });
  const prompts = [];
  const host = createBrainlineHost({
    log: () => {}, config: () => ({ enabled: true, seedOnStart: false }),
    gistConfig: () => ({ enabled: true, minChars: 20, batch: 2 }),
    paths: () => ({ dir }), now: fixedNow, gistNow: fixedNow,
    callModel: async (prompt) => { prompts.push(prompt); return '她把这件事放在了心上。她还想慢慢记住。'; },
  });
  host.observe([
    mkRec({ text: '前面的短消息', messageTs: NOW - 2000 }),
    mkRec({ text: '这是一段足够长的真实经历，需要她在闲时慢慢概括成自己的话，而不是机械地重复。', messageTs: NOW - 1000 }),
  ]);
  const before = linesOf(path.join(dir, 'brainline.jsonl')).find((r) => r.text.includes('足够长'));
  assert.ok(before, '长文本应先由真实 observe/perceive/ingest 链入流');
  const result = await host.runGists();
  assert.equal(result.queued, 1);
  assert.equal(result.refined, 1);
  assert.equal(result.written, 1);
  const after = linesOf(path.join(dir, 'brainline.jsonl')).find((r) => r.id === before.id);
  assert.equal(after.text, before.text, '原文绝不能被概括覆盖');
  assert.deepEqual(after.e, before.e);
  assert.deepEqual(after.attn, before.attn);
  assert.equal(after.gist, '她把这件事放在了心上。她还想慢慢记住。');
  assert.match(prompts[0].user, /前面刚发生过/);
  assert.match(prompts[0].user, /前面的短消息/);
  assert.equal(host.stats().gist.lastRunAt, NOW);
  assert.equal((await host.runGists()).queued, 0, '已有 gist 不重复生成');
});
ok('gist 重入共享同一批 Promise，不重复请求模型', async () => {
  const dir = path.join(tmpRoot, 'gist-lock', 'memory');
  fs.mkdirSync(dir, { recursive: true });
  let release;
  let calls = 0;
  const host = createBrainlineHost({
    log: () => {}, config: () => ({ enabled: true, seedOnStart: false }),
    gistConfig: () => ({ enabled: true, minChars: 1 }),
    paths: () => ({ dir }), now: fixedNow,
    callModel: () => { calls += 1; return new Promise((resolve) => { release = () => resolve('第一句内心话。第二句内心话。'); }); },
  });
  host.observe([mkRec({ text: '等待中的长事件' })]);
  const a = host.runGists();
  const b = host.runGists();
  assert.equal(a, b);
  assert.equal(host.stats().gist.running, true);
  release();
  const results = await Promise.all([a, b]);
  assert.equal(calls, 1);
  assert.equal(results[0].written, 1);
});
ok('gist 模型失败不删原文、不外抛，修好模型后可重试', async () => {
  const dir = path.join(tmpRoot, 'gist-retry', 'memory');
  fs.mkdirSync(dir, { recursive: true });
  let good = false;
  const host = createBrainlineHost({
    log: () => {}, config: () => ({ enabled: true, seedOnStart: false }),
    gistConfig: () => ({ enabled: true, minChars: 1 }),
    paths: () => ({ dir }), now: fixedNow,
    callModel: async () => good ? '现在能够概括了。她把话留在心里。' : '只有一句。',
  });
  host.observe([mkRec({ text: '模型失败也不能丢的原文' })]);
  const first = await host.runGists();
  assert.equal(first.failed, 1);
  assert.equal(first.written, 0);
  assert.equal(linesOf(path.join(dir, 'brainline.jsonl'))[0].text, '模型失败也不能丢的原文');
  good = true;
  assert.equal((await host.runGists()).written, 1);
  assert.equal(linesOf(path.join(dir, 'brainline.jsonl'))[0].gist, '现在能够概括了。她把话留在心里。');
});

for (const job of pending) await job;
fs.rmSync(tmpRoot, { recursive: true, force: true });
if (process.exitCode !== 1) console.log(`brainline host tests OK (${passed} passed)`);