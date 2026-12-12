// [localpatch:prompt-budget] 注入预算分配：把「谁该占多少」变成可算的。
// 真实场景：真机注入 66795 字节里人格 57%、刚才这一会儿 0.9%——没有全局预算。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PROMPT_BUDGET, normalizePromptBudgetConfig, allocatePromptBudget, applyPromptBudget,
  resolvePromptBudget, promptBudgetDigest,
} from '../src/prompt-budget.js';

test('默认配置：每块都有 weight/min/max，recent 受保护', () => {
  const cfg = normalizePromptBudgetConfig({});
  assert.ok(cfg.totalChars > 0);
  for (const id of ['identity', 'persona', 'scene', 'skills', 'memory', 'cognition', 'recent', 'tools', 'misc']) {
    assert.ok(cfg.blocks[id], `${id} 必须在默认块里`);
    assert.ok(cfg.blocks[id].max >= cfg.blocks[id].min, `${id} max ≥ min`);
  }
  assert.equal(cfg.blocks.recent.protected, true, '刚聊到哪儿受保护');
  assert.equal(DEFAULT_PROMPT_BUDGET.blocks.persona.max, 3000, '人格封顶——正是旧注入 57% 的来源');
});

test('核心修复：人格再长也被封顶，recent 拿到保底', () => {
  const r = allocatePromptBudget({
    requests: [
      { id: 'persona', chars: 38000 }, // 真机实测的量级
      { id: 'recent', chars: 610 },
      { id: 'memory', chars: 9400 },
    ],
    config: { totalChars: 12000 },
  });
  const persona = r.stats.find((s) => s.id === 'persona');
  const recent = r.stats.find((s) => s.id === 'recent');
  assert.ok(persona.got <= 3000, `人格被封顶（${persona.got} ≤ 3000）`);
  assert.equal(persona.capped, 'max');
  assert.ok(recent.got >= 500, `recent 拿到保底（${recent.got} ≥ 500）`);
  assert.ok(r.used <= 12000, '不超总量');
});

test('总量不足时：保底按比例缩，不搞「小的全砍掉」', () => {
  const r = allocatePromptBudget({
    requests: [
      { id: 'persona', chars: 3000 },
      { id: 'memory', chars: 3000 },
      { id: 'recent', chars: 3000 },
    ],
    config: { totalChars: 900 }, // 远小于保底之和（600+400+500=1500）
  });
  assert.ok(r.used <= 900, `不超总量（${r.used}）`);
  for (const s of r.stats) {
    assert.ok(s.got > 0, `${s.id} 不该被砍到 0（按比例缩）`);
  }
});

test('预算够时：想要多少给多少，不被权重硬塞', () => {
  const r = allocatePromptBudget({
    requests: [
      { id: 'identity', chars: 200 },
      { id: 'recent', chars: 800 },
    ],
    config: { totalChars: 20000 },
  });
  assert.equal(r.allocations.identity, 200);
  assert.equal(r.allocations.recent, 800);
  assert.equal(r.stats.find((s) => s.id === 'identity').capped, '', '没被压');
});

test('剩余预算重分配：小块的余量给大块，不浪费', () => {
  // persona 想要 300、memory 想要 5000：剩余预算应尽量给 memory（封顶 3000）
  const r = allocatePromptBudget({
    requests: [
      { id: 'persona', chars: 300 },
      { id: 'memory', chars: 5000 },
    ],
    config: { totalChars: 8000 },
  });
  assert.equal(r.allocations.persona, 300, '要多少给多少');
  assert.ok(r.allocations.memory >= 3000, `余量流向大块（memory ${r.allocations.memory}）`);
});

test('未知块归 misc，不丢内容', () => {
  const r = allocatePromptBudget({
    requests: [{ id: '未来的新块', chars: 500 }],
    config: { totalChars: 12000 },
  });
  assert.ok(r.allocations['未来的新块'] > 0, '未知块也有预算');
});

test('空输入与脏输入不炸', () => {
  const r = allocatePromptBudget({});
  assert.equal(r.used, 0);
  assert.deepEqual(r.allocations, {});
  const dirty = allocatePromptBudget({ requests: [null, { id: '', chars: -5 }, { id: 'recent', chars: 'abc' }] });
  assert.ok(dirty.used === 0 || dirty.used >= 0);
});

test('applyPromptBudget：超预算截断并加省略号，未超原样返回', () => {
  const long = '人'.repeat(5000);
  const short = '刚聊到这儿';
  const out = applyPromptBudget(
    { persona: long, recent: short },
    { totalChars: 12000, blocks: { persona: { max: 800, min: 0 }, recent: { max: 3000, min: 100 } } },
  );
  assert.ok(out.blocks.persona.length <= 800, `人格被裁到 ${out.blocks.persona.length}`);
  assert.ok(out.blocks.persona.endsWith('…'), '截断有省略号');
  assert.equal(out.blocks.recent, short, '没超预算的不动');
  assert.ok(out.used <= 12000);
});

test('确定性：同样输入两次结果相同（便于测试与缓存）', () => {
  const req = [
    { id: 'persona', chars: 3000 }, { id: 'memory', chars: 2500 }, { id: 'recent', chars: 1200 },
  ];
  const a = allocatePromptBudget({ requests: req, config: { totalChars: 6000 } });
  const b = allocatePromptBudget({ requests: req, config: { totalChars: 6000 } });
  assert.deepEqual(a.allocations, b.allocations);
});

// ── [localpatch:prompt-observability] 注入体积可观测：T1 验收的数据来源 ──
test('promptBudgetDigest：真机数字不误报；超限才列违规', async () => {
  const m = await import('../src/prompt-budget.js');
  // 真机实测：人格 2055 / 总量 5641 = 36.4% —— 比例超过旧判据 30%，但绝对字数没超
  const real = { allocations: { persona: 2055, misc: 400, skills: 300, memory: 2786, recent: 610, review: 118 }, used: 5641, totalChars: 14000 };
  const d = m.promptBudgetDigest(real);
  assert.deepEqual(d.violations, [], '真机数字不该报违规（比例判据已降级为观测）');
  assert.equal(d.over, false);
  assert.match(d.line, /total=5641\/14000/);
  assert.match(d.line, /persona=36\.4%/, '比例仍打印，供看趋势');
  // 三条硬判据：总字符 / 人格绝对字数 / recent 保底
  const bad = m.promptBudgetDigest({ allocations: { persona: 4000, recent: 100 }, used: 13000, totalChars: 14000 });
  assert.equal(bad.over, true);
  assert.ok(bad.violations.some((v) => v.includes('13000>12000')));
  assert.ok(bad.violations.some((v) => v.includes('persona 4000>3000')));
  assert.ok(bad.violations.some((v) => v.includes('recent 100<500')));
});

test('promptBudgetDigest：预算没开时自报 disabled，不制造假红', async () => {
  const m = await import('../src/prompt-budget.js');
  // 真机实况：config.json 没 promptBudget 段、唤醒侧 personaOnly 提前 return →
  // 人格段从没进过 applyPromptBudget，于是「persona 3860>3000」长期红却没意义
  const real = { allocations: { persona: 3860, recent: 0 }, used: 3860, totalChars: 14000 };
  const off = m.promptBudgetDigest(real, { enabled: false });
  assert.deepEqual(off.violations, [], '没在跑就不判定');
  assert.equal(off.over, false);
  assert.match(off.line, /disabled/);
  // 开着时同样的数字才是真违规
  const on = m.promptBudgetDigest(real, { enabled: true });
  assert.equal(on.over, true);
  assert.ok(on.violations.some((v) => v.includes('persona 3860>3000')));
});

test('promptBudgetDigest：alert 能只抬一项，剩下的默认判据还在', async () => {
  const m = await import('../src/prompt-budget.js');
  // 2026-12-11 真机：主人把总量抬到 20000、人格上限抬到 4000；
  // 只传这两项，`recent` 保底（recentMin 500）必须仍按默认判——不能因为 alert 局部就丢默认。
  const real = { allocations: { persona: 3860, recent: 155 }, used: 8501, totalChars: 20000 };
  const d = m.promptBudgetDigest(real, { alert: { maxTotal: 20000, personaMaxChars: 4000 } });
  assert.match(d.line, /total=8501\/20000/);
  assert.ok(!d.violations.some((v) => v.includes('persona')), '人格 3860 ≤ 4000，不该再报');
  assert.ok(d.violations.some((v) => v.includes('recent 155<500')), 'recent 给了就要判');
});

test('promptBudgetDigest：没给 recent 就不判它（假红回归钉子，2026-12-11）', async () => {
  const m = await import('../src/prompt-budget.js');
  // 真机症状：唤醒提示词里没有「最近聊天记录」块，桥接把 live（116~243 字）当 recent 喂进来，
  // 于是每一轮都 `⚠ recent 243<500`，一整天 11 行全红、没有一次是真的。
  // 现在：live 只观测，recent 缺席即不判（不是当 0 判）。
  const wake = { allocations: { persona: 3860, live: 243, review: 0, memory: 2996 }, used: 12339, totalChars: 20000 };
  const d = m.promptBudgetDigest(wake, { alert: { maxTotal: 20000, personaMaxChars: 6000 } });
  assert.deepEqual(d.violations, [], '没有最近聊天记录块时不该报 recent');
  assert.equal(d.over, false);
  assert.match(d.line, /live=243/);
  assert.doesNotMatch(d.line, /recent=/);
  // 真给了最近聊天记录块且偏短 → 照旧报
  const withRecent = m.promptBudgetDigest(
    { allocations: { ...wake.allocations, recent: 200 }, used: 12339, totalChars: 20000 },
    { alert: { maxTotal: 20000, personaMaxChars: 6000 } },
  );
  assert.ok(withRecent.violations.some((v) => v.includes('recent 200<500')));
});

test('resolvePromptBudget：unified 有就用 unified，两份不一致要出声', () => {
  const both = resolvePromptBudget(
    { totalChars: 20000, personaMaxChars: 6000 },
    { enabled: true, totalChars: 14000, blocks: { skills: { max: 3000 } } },
  );
  assert.equal(both.source, 'unified');
  assert.equal(both.budget.totalChars, 14000);
  assert.match(both.note, /以 unified 为准.*totalChars=14000.*不生效/, '两份都写必须打一行说明谁生效');
  // 只有仓库那份 → 退回 repo，并且不该有噪音
  const repoOnly = resolvePromptBudget({ totalChars: 20000 }, null);
  assert.equal(repoOnly.source, 'repo');
  assert.equal(repoOnly.budget.totalChars, 20000);
  assert.equal(repoOnly.note, '');
  // 两份都没有 → none（不是 undefined 炸出去）
  assert.deepEqual(resolvePromptBudget(undefined, {}), { budget: {}, source: 'none', note: '' });
  // 关键项一致 → 静默（不制造噪音）
  assert.equal(resolvePromptBudget({ enabled: true, totalChars: 14000 }, { enabled: true, totalChars: 14000 }).note, '');
});

test('shouldLogPromptBudget：超阈值 / 首轮基线 / 有变化 / 采样，四种触发', async () => {
  const m = await import('../src/prompt-budget.js');
  assert.equal(m.shouldLogPromptBudget(1, false).log, false, '普通轮次静默');
  assert.equal(m.shouldLogPromptBudget(20, false).log, true, '采样轮打一行');
  assert.equal(m.shouldLogPromptBudget(20, false).reason, 'sample');
  assert.equal(m.shouldLogPromptBudget(3, true).log, true, '超阈值立刻打');
  assert.equal(m.shouldLogPromptBudget(3, true).reason, 'over-threshold');
  assert.equal(m.shouldLogPromptBudget(20, false, { sampleEvery: 5 }).log, true, '采样间隔可调');
  assert.equal(m.shouldLogPromptBudget(7, false, { sampleEvery: 5 }).log, false);
  // 2026-12-10 追加两种触发（与 PC 端口径对齐）
  assert.equal(m.shouldLogPromptBudget(1, false, { first: true }).reason, 'first-baseline', '启动首轮给基线');
  assert.equal(m.shouldLogPromptBudget(5, false, { changed: true }).reason, 'changed', '真有升降/变化立刻打');
});

test('shouldLogPromptBudget：跨天首轮给一个日基线（2026-12-12 增，不动采样节奏）', async () => {
  const m = await import('../src/prompt-budget.js');
  // 跨天且非采样轮也要打：这是「晚上不会整天空着」的保证
  assert.equal(m.shouldLogPromptBudget(3, false, { dayKey: '2026-12-12', lastDayKey: '2026-12-11' }).reason, 'day-baseline');
  assert.equal(m.shouldLogPromptBudget(3, false, { dayKey: '2026-12-12', lastDayKey: '2026-12-11' }).log, true);
  // 同一天内不重复打（基线只给一次，采样规则照旧接管）
  assert.equal(m.shouldLogPromptBudget(3, false, { dayKey: '2026-12-12', lastDayKey: '2026-12-12' }).log, false);
  assert.equal(m.shouldLogPromptBudget(20, false, { dayKey: '2026-12-12', lastDayKey: '2026-12-12' }).reason, 'sample', '同日仍然采样');
  // 不传 dayKey → 与旧版完全一致（老调用方零影响）
  assert.equal(m.shouldLogPromptBudget(3, false, {}).log, false);
  assert.equal(m.shouldLogPromptBudget(1, false, { dayKey: '2026-12-12', lastDayKey: '2026-12-11', first: true }).reason, 'first-baseline', '首轮仍优先于日界');
  assert.equal(m.shouldLogPromptBudget(9, true, { dayKey: '2026-12-12', lastDayKey: '2026-12-11' }).reason, 'over-threshold', '超阈值最高优先');
});
