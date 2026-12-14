// [localpatch:stage-self-decide] 挂起清单到底有没有进她的提示词 —— 从一个真实坏法立起来的。
//
// 两个教训都固化在这里：
//   ① 作用域：`stagePendingPromptLine()` 在模块顶层引用闭包变量时，`ReferenceError` 会被
//      `catch` 咽成空串 —— 表现是「日志说刷新了 5 条，提示词里一个字没有」。所以断言必须落在
//      **拼好的唤醒提示词**上，不能只测模块渲染。
//   ② 节奏（[localpatch:stage-prompt-gate]）：设计稿口径是「攒够几件一起推，平时不注入」，
//      不是每轮都摆同一批。攒够才摆 / 念过不再念 / 有新提议才再念 / 到窗口才重提。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { createStagePending } from '../src/bridge/stage-pending.js';

// 状态目录是 ROOT/state，harness 的 ROOT = temp（bridge.js 被拷到 temp/src）。
const STATE = 'state/stage-pending.json';
const DAY = 24 * 60 * 60 * 1000;
const pendingState = (items, extra = {}) => ({ v: 1, askedAt: 0, items, asked: {}, ...extra });
const item = (n, daysLeft = 1) => ({ id: `mem_${n}`, kind: 'proposed', gist: `第${n}件小事`, daysLeft });

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

// ① 攒够了（≥3）：块必须在，且带编号、id、剩余天数、两条路。
test('攒够了：唤醒提示词里出现【有 N 件事在变模糊】', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: { [STATE]: pendingState([item(1, 2.5), item(2, 1), item(3, 0.5)]) },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(prompt.includes('【有 3 件事在变模糊】'), '攒够了却没进提示词（ReferenceError 被咽掉就是这个样子）');
    assert.ok(prompt.includes('mem_1'), '条目缺 id');
    assert.ok(prompt.includes('还剩 2.5 天'), '条目缺剩余天数');
    assert.ok(/keep_memory/.test(prompt) && /letgo_memory/.test(prompt), '两条路都得交给她');
  } finally { await h.close(); }
});

// ② 没攒够（<3）：先攒着，不摆 —— 「平时没有注入」。
test('没攒够：静默攒着，不注入', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: { [STATE]: pendingState([item(1), item(2)]) },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '只有 2 条就摆了');
    assert.ok(prompt.includes('【唤醒】'), '别把整条提示词弄没了');
  } finally { await h.close(); }
});

// ③ 同一批念过之后：下一轮不再念（问过就不再念）。
test('念过就不再念：同批第二次唤醒不摆', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: { [STATE]: pendingState([item(1), item(2), item(3)]) },
  });
  try {
    h.setMode('reserved2');
    const first = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(first.includes('件事在变模糊'), '第一次该摆');
    const second = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!second.includes('件事在变模糊'), '同一批又念了一遍（会把她训练成无视这一块）');
  } finally { await h.close(); }
});

// ④ 只来 1 条新的：还不够一批，先攒着 —— 2026-12-11 主人改口径后，
//    「一有新提议就再摆」被撤掉了（那样等于每来一条就打断她一次，还是在堆积）。
test('只来 1 条新的：先攒着，不摆', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: {
      [STATE]: pendingState([item(1), item(2), item(3), item(4)], {
        injectedIds: ['mem_1', 'mem_2', 'mem_3'],
        injectedAt: Date.now(),
        seenAt: { mem_1: Date.now() - 5 * 60 * 60 * 1000, mem_2: Date.now() - 5 * 60 * 60 * 1000, mem_3: Date.now() - 5 * 60 * 60 * 1000, mem_4: Date.now() },
      }),
    },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '只有 1 条新的就摆了（该等攒够 3 条）');
  } finally { await h.close(); }
});

// ④b 新的攒够 3 条、且「最新那条」已经 2 小时没有新的：该推了。
test('新的攒够 3 条且静了 2 小时：推一批（最多 5 条）', async () => {
  const old = Date.now() - 3 * 60 * 60 * 1000;
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: {
      [STATE]: pendingState([item(1), item(2), item(3), item(4), item(5), item(6), item(7)], {
        injectedIds: ['mem_1', 'mem_2'],
        injectedAt: Date.now() - 10 * 60 * 60 * 1000,
        seenAt: { mem_3: old, mem_4: old, mem_5: old, mem_6: old, mem_7: old },
      }),
    },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(prompt.includes('件事在变模糊'), '攒够了又静了 2 小时，该推');
    assert.ok(prompt.includes('……另外还有'), '未念过的 5 条只摆 5 条，多的另说一句');
  } finally { await h.close(); }
});

// ④c 新的刚进来（不满 2 小时）：先压着 —— 「2 小时没有新的就推」。
test('新的刚进来不满 2 小时：压着不推', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: {
      [STATE]: pendingState([item(1), item(2), item(3)], {
        injectedIds: [],
        injectedAt: 0,
        seenAt: { mem_1: Date.now() - 3 * 60 * 60 * 1000, mem_2: Date.now() - 3 * 60 * 60 * 1000, mem_3: Date.now() - 10 * 60 * 1000 },
      }),
    },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '最新一条才 10 分钟就推了（该等 2 小时）');
  } finally { await h.close(); }
});

// ⑤ 循环口径（2026-12-11 主人：「推完之后接着攒下一批，不用等 24 小时」）：
//    这一批念过就永久记成念过，接着攒下一批；默认不再重提。
test('念过就不重提：过了 24 小时也不摆（循环口径，不是一天一通告）', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: {
      [STATE]: pendingState([item(1), item(2), item(3)], {
        injectedIds: ['mem_1', 'mem_2', 'mem_3'],
        injectedAt: Date.now() - (3 * DAY),
      }),
    },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '默认不该重提（resurfaceHours=0 才是循环口径）');
  } finally { await h.close(); }
});

// ⑥ 超过 5 条：只摆 5 条，抬头报真实总数，多的另说一句。
test('超过 5 条：摆 5 条 + 说明还剩几条', async () => {
  const items = Array.from({ length: 9 }, (_, i) => item(i + 1));
  const h = await bridgeHarness({ config: { ownerQQ: '10001' }, files: { [STATE]: pendingState(items) } });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(prompt.includes('【有 9 件事在变模糊】'), '抬头该报真实总数 9');
    assert.ok(prompt.includes('……另外还有 4 条'), '没说明剩下几条');
    assert.ok(!prompt.includes('6. '), '第 6 条不该摆出来');
  } finally { await h.close(); }
});

// ⑦ 没有清单：整段不出现，别的段照常。
test('没有清单：不出现该段', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001' } });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '空清单摆了抬头');
    assert.ok(prompt.includes('【唤醒】'), '别把整条提示词弄没了');
  } finally { await h.close(); }
});

// ⑧ 清单文件坏了：整段安静消失，提示词还在（坏数据不能弄坏主链路）。
test('清单是坏 JSON：整段消失、提示词照常', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001' }, files: { [STATE]: '{ 这不是 json' } });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '坏文件也摆了抬头');
    assert.ok(prompt.includes('【唤醒】'), '坏文件不该影响唤醒提示词');
  } finally { await h.close(); }
});

// ⑨ 循环：推一批 → 接着攒下一批 → 再推。念过的不会回头。
test('循环：推一批、接着攒、再推下一批（念过的不回头）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-loop-'));
  let clock = 1_700_000_000_000;
  let pending = [1, 2, 3].map((n) => ({ id: `mem_${n}`, gist: `第${n}件小事`, daysLeft: 2 }));
  const p = createStagePending({
    fs, path, stateDir: dir,
    readStageDemotions: () => ({ notices: [] }),
    requestPending: async () => ({ ok: true, items: pending.map((x) => ({ ...x, to: 'quantum' })) }),
    sendToQQ: async () => {},
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    promptGate: () => ({}),
    now: () => clock,
    log: () => {},
  });
  try {
    await p.refresh();
    clock += 2 * 60 * 60 * 1000; // 静满 2 小时
    const first = p.promptBlock();
    assert.ok(first.text.includes('【有 3 件事在变模糊】'), first.text || first.reason);

    // 下一批：先来 2 条新的 → 不够一批，攒着
    pending = [...pending, { id: 'mem_4', gist: '第4件小事' }, { id: 'mem_5', gist: '第5件小事' }];
    await p.refresh();
    assert.equal(p.promptBlock().text, '', '新的才 2 条，该攒着');

    // 再来 1 条 → 够 3 条，但刚进来 → 压着
    pending = [...pending, { id: 'mem_6', gist: '第6件小事' }];
    await p.refresh();
    assert.equal(p.promptBlock().text, '', '刚进来不满 2h，该压着');

    clock += 2 * 60 * 60 * 1000;
    const second = p.promptBlock();
    assert.ok(second.text.includes('【有 6 件事在变模糊】'), '第二批该推，抬头报全量 6：' + (second.text || second.reason));
    assert.ok(second.text.includes('mem_4') && second.text.includes('mem_6'), '新的三条要摆出来');
    assert.ok(!second.text.includes('mem_1'), '念过的别回头再念');
    assert.equal(p.promptBlock().text, '', '这一批也念过了，接着静默等下一批');

    // 同一条浮上来再沉下去：id 还是 mem_1，core 新挂了一次 pendingDemotion。
    // injectedIds 只活在上一批，推完就清，这一次当新的再推。
    // 中间隔开：mem_1 先离开清单，injectedIds 里它的位置空出来，再沉回来才算新的一次。
    pending = [7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => ({ id: `mem_${n}`, gist: `第${n}件` }));
    await p.refresh();
    pending = [
      { id: 'mem_1', gist: '第1件又沉了' },
      ...[7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => ({ id: `mem_${n}`, gist: `第${n}件` })),
    ];
    await p.refresh();
    clock += 2 * 60 * 60 * 1000;
    const again = p.promptBlock();
    assert.ok(again.text.includes('mem_1'), '同一条再沉下来，当新的一次推：' + (again.text || again.reason));
    assert.ok(again.text.includes('mem_7') && again.text.includes('mem_8'), '同批的新条目一起推');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ⑩ 只剩 1~2 条凑不满一批：等满 24h 兜底推一次（别让它们烂在清单里）。
test('凑不满一批但等太久：兜底推（stale）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-stale-'));
  const clock = 1_700_000_000_000;
  const pending = [{ id: 'mem_a', gist: '只来了这一件' }, { id: 'mem_b', gist: '还有这一件' }];
  const p = createStagePending({
    fs, path, stateDir: dir,
    readStageDemotions: () => ({ notices: [] }),
    requestPending: async () => ({ ok: true, items: pending.map((x) => ({ ...x, to: 'quantum' })) }),
    sendToQQ: async () => {},
    applyAction: async () => ({ ok: true }),
    ownerKey: () => 'private:10001',
    backlogAllowed: () => true,
    promptGate: () => ({ staleMs: 24 * 60 * 60 * 1000 }),
    now: () => clock,
    log: () => {},
  });
  try {
    await p.refresh();
    assert.equal(p.promptBlock().text, '', '才 2 条、刚进来，先攒着');
    // 把「第一次进清单」的时刻往前推 25 小时（模拟一直没凑够第三条）
    const file = path.join(dir, 'stage-pending.json');
    const st = JSON.parse(fs.readFileSync(file, 'utf8'));
    st.seenAt = { mem_a: clock - 25 * 3600 * 1000, mem_b: clock - 25 * 3600 * 1000 };
    fs.writeFileSync(file, JSON.stringify(st), 'utf8');
    const out = p.promptBlock();
    assert.ok(out.text.includes('【有 2 件事在变模糊】'), '等太久该兜底推：' + (out.text || out.reason));
    assert.equal(out.reason, 'stale');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
