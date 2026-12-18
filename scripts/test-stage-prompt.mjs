// [localpatch:stage-batch-resink] 挂起清单到底有没有进她的提示词 —— 从一个真实坏法立起来的。
//
// 两个教训都固化在这里：
//   ① 作用域：`stagePendingPromptLine()` 在模块顶层引用闭包变量时，`ReferenceError` 会被
//      `catch` 咽成空串 —— 表现是「日志说刷新了 5 条，提示词里一个字没有」。所以断言必须落在
//      **拼好的唤醒提示词**上，不能只测模块渲染。
//   ② 节奏（2026-12-15 主人把口径说完整）：攒批才推——满 5 立刻推；满 3 且最新一条静满 2 小时也推；
//      1～2 条先攒着。推完接着攒下一批。离开清单的那条按条从「念过」摘掉，再沉下来还能进下一批。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { createStagePending } from '../src/bridge/stage-pending.js';

const STATE = 'state/stage-pending.json';
const pendingState = (items, extra = {}) => ({ v: 1, askedAt: 0, items, asked: {}, ...extra });
// kind 必须是 'proposed'：cached() 只认 refresh 自己写的清单，老的 asked 记账没有 kind。
const item = (n, gist, daysLeft = 1) => ({ id: `mem_${n}`, kind: 'proposed', gist, daysLeft });

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

const HOUR = 60 * 60 * 1000;

function makePending(dir, getItems, { now, gate } = {}) {
  let clock = now ?? 1_700_000_000_000;
  const p = createStagePending({
    fs, path, stateDir: dir,
    readStageDemotions: () => ({ notices: [] }),
    requestPending: async () => ({ ok: true, items: getItems() }),
    sendToQQ: async () => {},
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    promptGate: () => gate ?? {},
    now: () => clock,
    log: () => {},
  });
  return { p, setNow: (t) => { clock = t; }, now: () => clock };
}

// 插件查询接口（action='pending'）不带 pendingSince；refresh 走 proposalsFromQuery，
// 「第一次进来」的时刻由 seenAt 记。测试按这个形状喂，别自己塞 pendingSince。
const mem = (id, gist) => ({ id, gist, to: 'quantum' });

// ① 1～2 条先攒着，不推。
test('1～2 条先攒着：不摆', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const items = [mem('mem_1', '大肥鱼这次你真闹大了')];
  const { p } = makePending(dir, () => items);
  try {
    await p.refresh();
    const out = p.promptBlock();
    assert.equal(out.text, '', out.text);
    assert.equal(out.reason, 'below-min');
    // 「念过」是临时事件，不落盘（2026-12-15 主人：不储存，下次一样生效）。
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'stage-pending.json'), 'utf8')).injectedIds, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ② 满 3 条、最新一条还没静满 2 小时：等，不推。
test('满 3 条但最新一条未静满 2 小时：waiting-new', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const t0 = 1_700_000_000_000;
  let items = [mem('mem_1', '甲'), mem('mem_2', '乙')];
  const { p, setNow } = makePending(dir, () => items, { now: t0 });
  try {
    await p.refresh(); // 前两条的 seenAt = t0
    items = [...items, mem('mem_3', '丙')];
    setNow(t0 + HOUR);
    await p.refresh(); // mem_3 的 seenAt = t0+1h
    setNow(t0 + 2 * HOUR); // 最新一条只静了 1 小时
    const out = p.promptBlock();
    assert.equal(out.text, '', out.text || out.reason);
    assert.equal(out.reason, 'waiting-new');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ③ 满 3 条、最新一条静满 2 小时：推，每条带 id，两条路都在。
test('满 3 条且静满 2 小时：held 推送，带 id 和 keep/letgo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const t0 = 1_700_000_000_000;
  const items = [mem('mem_1', '甲'), mem('mem_2', '乙'), mem('mem_3', '丙')];
  const { p, setNow } = makePending(dir, () => items, { now: t0 });
  try {
    await p.refresh();
    setNow(t0 + 2 * HOUR);
    const out = p.promptBlock();
    assert.equal(out.reason, 'held');
    assert.equal(out.count, 3);
    assert.ok(out.text.includes('【有 3 件事在变模糊】'), out.text);
    assert.ok(out.text.includes('mem_1') && out.text.includes('mem_3'), out.text);
    assert.ok(/keep_memory/.test(out.text) && /letgo_memory/.test(out.text));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ④ 攒够 5 条立刻推，不等 2 小时；第 6 条留给下一批。
test('攒够 5 条立刻推：full，剩下的下一批再攒', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const t0 = 1_700_000_000_000;
  const items = Array.from({ length: 6 }, (_, i) => mem(`mem_${i + 1}`, `第${i + 1}件`));
  const { p } = makePending(dir, () => items, { now: t0 });
  try {
    await p.refresh();
    const out = p.promptBlock();
    assert.equal(out.reason, 'full');
    assert.equal(out.count, 5);
    assert.ok(out.text.includes('【有 6 件事在变模糊】'), out.text);
    assert.ok(out.text.includes('……另外还有 1 条'), out.text);
    assert.ok(!out.text.includes('mem_6'), '第 6 条这轮不摆');
    // 记账在拼进提示词之后（markShown），不在 promptBlock() 里。
    p.markShown(out.ids);
    const again = p.promptBlock();
    assert.equal(again.text, '', '推过的 5 条不该立刻再念：' + again.reason);
    assert.equal(again.reason, 'below-min');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'stage-pending.json'), 'utf8'));
    assert.equal(saved.injectedIds, undefined, '「念过」不该写进文件');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ④a 叫醒窗口：满 5 条时 promptBlock() 只挑不记账。
//   叫醒要晚几秒才发出，记账若在 promptBlock() 里，到她真醒来时这段已经是「念过」。
//   所以同一批连续调两次，reason 都还是 full；markShown()（拼进提示词之后才调用）之后才变成念过。
test('满 5 条：promptBlock 不记账，markShown 之后才算念过', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const t0 = 1_700_000_000_000;
  const items = Array.from({ length: 5 }, (_, i) => mem(`mem_${i + 1}`, `第${i + 1}件`));
  const { p } = makePending(dir, () => items, { now: t0 });
  try {
    await p.refresh();
    const first = p.promptBlock();
    assert.equal(first.reason, 'full');
    assert.deepEqual(first.ids, ['mem_1', 'mem_2', 'mem_3', 'mem_4', 'mem_5']);
    const second = p.promptBlock();
    assert.equal(second.reason, 'full', '没 markShown 之前不该变成念过：' + second.reason);
    p.markShown(first.ids);
    const after = p.promptBlock();
    assert.equal(after.text, '', '记过的这批不该再摆：' + after.reason);
    assert.notEqual(after.reason, 'full');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ④b 重启即清空：新进程不记得上一轮念过什么，这批重新算（主人：不储存，下次一样生效）。
test('重启即清空：「念过」不跟着文件走，新进程重新算这批', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const t0 = 1_700_000_000_000;
  const items = [mem('mem_1', '甲'), mem('mem_2', '乙'), mem('mem_3', '丙')];
  const first = makePending(dir, () => items, { now: t0 });
  try {
    await first.p.refresh();
    first.setNow(t0 + 2 * HOUR);
    assert.equal(first.p.promptBlock().reason, 'held');
    const second = makePending(dir, () => items, { now: t0 + 2 * HOUR });
    await second.p.refresh();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'stage-pending.json'), 'utf8'));
    assert.equal(saved.seenAt.mem_1, t0, '重启不该重记已经在清单里的条目');
    const out = second.p.promptBlock();
    assert.equal(out.reason, 'held', '新进程不该记得上一轮念过：' + out.reason);
    assert.ok(out.text.includes('mem_1'), out.text);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ⑤ 推完之后接着攒：剩下的加上新来的再满 3、静满 2 小时，推下一批。
test('推完接着攒下一批：新满 3 且静满才再推', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const t0 = 1_700_000_000_000;
  let items = Array.from({ length: 5 }, (_, i) => mem(`mem_${i + 1}`, `第${i + 1}件`));
  const { p, setNow } = makePending(dir, () => items, { now: t0 });
  try {
    await p.refresh();
    const first = p.promptBlock();
    assert.equal(first.reason, 'full');
    p.markShown(first.ids);
    items = [...items, mem('mem_6', '第6件'), mem('mem_7', '第7件')];
    setNow(t0 + HOUR);
    await p.refresh(); // mem_6 / mem_7 的 seenAt = t0+1h
    const early = p.promptBlock();
    assert.equal(early.text, '', '新来的只有 2 条，先攒着：' + early.reason);
    assert.equal(early.reason, 'below-min');
    items = [...items, mem('mem_8', '第8件')];
    setNow(t0 + 2 * HOUR);
    await p.refresh(); // mem_8 的 seenAt = t0+2h，前两条已经静了 1 小时
    const mid = p.promptBlock();
    assert.equal(mid.text, '', '满 3 条但最新一条刚来：' + mid.reason);
    assert.equal(mid.reason, 'waiting-new');
    setNow(t0 + 4 * HOUR); // mem_8 静满 2 小时
    const next = p.promptBlock();
    assert.equal(next.reason, 'held');
    assert.ok(next.text.includes('mem_6') && next.text.includes('mem_8'), next.text);
    assert.ok(!next.text.includes('mem_1'), '上一批念过的不该再念');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ⑥ 同批里一条离开清单（晋升）再沉回来：算新的一次，能进下一批；还挂着的不重复念。
test('再沉下来算新的一次：离开再回来能进下一批，另一条不重复念', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-batch-'));
  const t0 = 1_700_000_000_000;
  let items = [mem('mem_1', '甲'), mem('mem_2', '乙'), mem('mem_3', '丙')];
  const { p, setNow } = makePending(dir, () => items, { now: t0 });
  try {
    await p.refresh();
    setNow(t0 + 2 * HOUR);
    const held = p.promptBlock();
    assert.equal(held.reason, 'held');
    p.markShown(held.ids);
    items = [mem('mem_2', '乙'), mem('mem_3', '丙')];
    await p.refresh(); // mem_1 离开清单，injectedIds 按条摘掉
    items = [mem('mem_2', '乙'), mem('mem_3', '丙'), mem('mem_1', '甲')];
    setNow(t0 + 3 * HOUR);
    await p.refresh(); // mem_1 再沉下来，seenAt = t0+3h
    const early = p.promptBlock();
    assert.equal(early.text, '', 'mem_1 刚回来，这一批只有 1 条，先攒着：' + early.reason);
    assert.equal(early.reason, 'below-min');
    items = [mem('mem_2', '乙'), mem('mem_3', '丙'), mem('mem_1', '甲'), mem('mem_4', '丁'), mem('mem_5', '戊')];
    setNow(t0 + 4 * HOUR);
    await p.refresh(); // mem_4 / mem_5 的 seenAt = t0+4h
    const mid = p.promptBlock();
    assert.equal(mid.text, '', '凑满 3 条但最新两条刚来：' + mid.reason);
    assert.equal(mid.reason, 'waiting-new');
    setNow(t0 + 6 * HOUR);
    const again = p.promptBlock();
    assert.ok(again.text.includes('mem_1'), '重新沉回来的 mem_1 该进下一批：' + (again.text || again.reason));
    assert.ok(!again.text.includes('mem_2') && !again.text.includes('mem_3'), '还挂着的不该再念：' + again.text);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ⑦ 空清单 / 坏 JSON：整段消失，唤醒提示词还在。
test('空清单：不出现该段，唤醒提示词照常', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001' } });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '空清单摆了抬头');
    assert.ok(prompt.includes('【唤醒】'), '别把整条提示词弄没了');
  } finally { await h.close(); }
});

test('清单是坏 JSON：整段消失、提示词照常', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001' }, files: { [STATE]: '{ 这不是 json' } });
  try {
    h.setMode('reserved2');
    h.appendSocialV2Message('group:456', '群友A', '大肥鱼又来了', '大肥鱼又来了', false, false, 'g1');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '坏文件也摆了抬头');
    assert.ok(prompt.includes('【唤醒】'), '坏文件不该影响唤醒提示词');
  } finally { await h.close(); }
});

// ⑧ 作用域回归：攒够 5 条时，拼好的唤醒提示词里真有这段（不是只测模块渲染）。
//   [localpatch:stage-owner-only] 只在主人私聊里摆。群聊先拼到会把这批记成「念过」，
//   私聊晚到一步看到的就是空的（2026-12-16 真机）。
test('接线：攒够 5 条时，只在主人私聊的唤醒提示词里有这段', async () => {
  const items = Array.from({ length: 5 }, (_, i) => item(i + 1, `周末去看海第${i + 1}次`));
  const h = await bridgeHarness({ config: { ownerQQ: '10001' }, files: { [STATE]: JSON.stringify(pendingState(items)) } });
  try {
    h.setMode('reserved2');
    // 群聊先拼：不该出现，也不该把账记掉。
    const group = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!group.includes('件事在变模糊'), '群聊不该摆挂起清单');
    assert.ok(group.includes('【唤醒】'), '别把群聊提示词弄没了');
    // 别人的私聊也不摆。
    const other = String(h.buildWakePromptV2('private:99999', 'message') || '');
    assert.ok(!other.includes('件事在变模糊'), '非主人私聊不该摆挂起清单');
    // 主人私聊后到：这批还在，没被前面两次唤醒记成「念过」。
    const prompt = String(h.buildWakePromptV2('private:10001', 'message') || '');
    assert.ok(prompt.includes('【有 5 件事在变模糊】'), '攒够 5 条却没进主人私聊的提示词（ReferenceError 被咽掉就是这个样子）');
    assert.ok(prompt.includes('mem_1') && prompt.includes('mem_5'), prompt.slice(0, 200));
    assert.ok(/keep_memory/.test(prompt) && /letgo_memory/.test(prompt));
  } finally { await h.close(); }
});

let pass = 0;
for (const { name, fn } of cases) {
  try {
    await fn();
    pass += 1;
    console.log(`ok  ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}\n     ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}
console.log(`\n${pass}/${cases.length} 通过`);
if (pass !== cases.length) process.exit(1);
