// [localpatch:stage-self-decide] 挂起清单到底有没有进她的提示词。
//
// 为什么要从提示词这一端反查：stagePendingPromptLine() 把任何异常 catch 成空串，
// 而「清单对象在闭包里够不着」这种坏法，表现正是**日志说刷新了 5 条、提示词里一个字没有**
// —— 2026-12-10 真机就这么哑了一轮，单测（stage-pending 模块）全绿也发现不了。
//
// 守三件事：① 有清单就必须出现在唤醒提示词里；② 超过 max 只摆 max 条并说明还剩几条；
// ③ 没有清单 / 清单坏了，整段安静消失且不影响别的段。
import assert from 'node:assert/strict';
import { bridgeHarness } from './audit-bridge-harness.mjs';

// 状态目录是 ROOT/state，harness 的 ROOT = temp（bridge.js 被拷到 temp/src），
// 所以这里是 'state/stage-pending.json'。
const STATE = 'state/stage-pending.json';
const pendingState = (items) => ({ v: 1, askedAt: 0, items, asked: {}, updatedAt: Date.now() });
const item = (n, daysLeft) => ({ id: `mem_${n}`, kind: 'proposed', gist: `第${n}件小事`, daysLeft });

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

// ① 有清单：块必须在，且带编号、id、剩余天数。
test('清单在：唤醒提示词里出现【有 N 件事在变模糊】', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: { [STATE]: pendingState([item(1, 2.5), item(2, 1)]) },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(prompt.includes('【有 2 件事在变模糊】'), '清单没进提示词（这就是 ReferenceError 被咽掉的样子）');
    assert.ok(prompt.includes('mem_1'), '条目缺 id');
    assert.ok(prompt.includes('还剩 2.5 天'), '条目缺剩余天数');
    assert.ok(/keep_memory/.test(prompt) && /letgo_memory/.test(prompt), '两条路都得交给她');
  } finally { await h.close(); }
});

// ② 超过 8 条：只摆 8 条，并把「还有几条」说清楚（数量按真实总数报，不是按切片数）。
test('超过 8 条：摆 8 条 + 说明还剩几条', async () => {
  const items = Array.from({ length: 9 }, (_, i) => item(i + 1, 1));
  const h = await bridgeHarness({ config: { ownerQQ: '10001' }, files: { [STATE]: pendingState(items) } });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(prompt.includes('【有 9 件事在变模糊】'), '抬头该报真实总数 9');
    assert.ok(prompt.includes('……另外还有 1 条'), '没说明剩下几条');
    assert.ok(!prompt.includes('mem_9（'), '第 9 条不该摆出来');
  } finally { await h.close(); }
});

// ③ 没有清单：整段不出现，别的段照常。
test('没有清单：不出现该段', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001' } });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '空清单摆了抬头');
    assert.ok(prompt.includes('【唤醒】'), '别把整条提示词弄没了');
  } finally { await h.close(); }
});

// ④ 清单文件坏了：整段安静消失，提示词还在（坏数据不能弄坏主链路）。
test('清单是坏 JSON：整段消失、提示词照常', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001' }, files: { [STATE]: '{ 这不是 json' } });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('件事在变模糊'), '坏文件也摆了抬头');
    assert.ok(prompt.includes('【唤醒】'), '坏文件不该影响唤醒提示词');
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
