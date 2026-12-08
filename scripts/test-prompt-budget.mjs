// [localpatch:prompt-budget] 注入预算分配：把「谁该占多少」变成可算的。
// 真实场景：真机注入 66795 字节里人格 57%、刚才这一会儿 0.9%——没有全局预算。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PROMPT_BUDGET, normalizePromptBudgetConfig, allocatePromptBudget, applyPromptBudget,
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
