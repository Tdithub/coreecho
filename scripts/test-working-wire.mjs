// [localpatch:working-wire] 工作台接线（2026-12-10 B）：pendingThoughts → selectWorkingForInjection
//
// 守三件事：
//   1) 桥接确实用了 core 的判据，没留一份自己的 `slice(-10)` 直出（两份口径就漂）
//   2) 映射口径：全映射成 unsaid + 直接透传 expiresAt（过期策略不重新发明）
//   3) 同类覆盖后只剩最新一条——她定的「没说出口的就一句」（2026-12-10 确认）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeWorkingConfig, selectWorkingForInjection } from '../src/working-memory.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSrc = fs.readFileSync(path.join(root, 'src', 'bridge.js'), 'utf8');

/** 复刻桥接那段映射（测试里保持与 bridge 同步的只有这一个函数）。 */
function mapThoughts(thoughts, now) {
  return (Array.isArray(thoughts) ? thoughts : [])
    .filter((t) => t && t.text)
    .map((t) => ({
      id: t.id,
      kind: 'unsaid',
      text: String(t.text) + (t.motivation ? `（${t.motivation}）` : ''),
      at: Number(t.at || t.createdAt) || 0,
      expiresAt: Number(t.expiresAt) || 0,
    }));
}

test('桥接用 core 判据，不留自己那份 slice(-10)', () => {
  assert.match(bridgeSrc, /import \{[^}]*selectWorkingForInjection[^}]*\} from '\.\/working-memory\.js\?rev=/,
    'bridge 必须从 src/working-memory.js 取判据（带 ?rev=）');
  assert.match(bridgeSrc, /selectWorkingForInjection\(/);
  assert.doesNotMatch(bridgeSrc, /thoughts\.slice\(-10\)/, '旧的硬切直出必须已经删掉');
  assert.doesNotMatch(bridgeSrc, /【你想说但还没说的】/, '标题由 core 的 kind 标签承担，别再手写一份');
});

test('开关默认开：只有显式 false 才关（不新增一道静默闸）', () => {
  assert.match(bridgeSrc, /enabled: raw\.enabled !== false/);
  const on = normalizeWorkingConfig({ enabled: true });
  assert.equal(on.enabled, true);
});

test('工作台没进提示词时留原因：disabled / no-pending / pruned', () => {
  assert.match(bridgeSrc, /\[working\] 工作台没进提示词/);
  assert.match(bridgeSrc, /'disabled'/);
  assert.match(bridgeSrc, /'no-pending'/);
  assert.match(bridgeSrc, /'pruned'/);
});

test('同类覆盖：多条 pendingThoughts 只留最新一条，动机仍在文本里', () => {
  const now = 1_760_000_000_000;
  const items = mapThoughts([
    { text: '想问他今天累不累', motivation: 'sociability', at: now - 3000 },
    { text: '本来想说我也怕', motivation: 'curiosity', at: now - 1000 },
  ], now);
  const sel = selectWorkingForInjection(items, { now, config: normalizeWorkingConfig({ enabled: true }) });
  const lines = sel.text.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, '只说没出口的就一句');
  assert.match(lines[0], /没说出口的：本来想说我也怕（curiosity）$/);
  assert.equal(sel.items[0].kind, 'unsaid');
});

test('过期即弃：过期的更新条目不算「最新」', () => {
  const now = 1_760_000_000_000;
  const items = mapThoughts([
    { text: '还活着的', at: now - 5000, expiresAt: now + 60_000 },
    { text: '已经过期的', at: now - 100, expiresAt: now - 1 },
  ], now);
  const sel = selectWorkingForInjection(items, { now, config: normalizeWorkingConfig({ enabled: true }) });
  assert.match(sel.text, /还活着的/);
  assert.doesNotMatch(sel.text, /已经过期的/);
});

test('字数封顶：超长一条被预算挡掉，不会把整块撑爆', () => {
  const now = 1_760_000_000_000;
  const items = mapThoughts([{ text: '很'.repeat(700), at: now }], now);
  const sel = selectWorkingForInjection(items, { now, config: normalizeWorkingConfig({ enabled: true, maxChars: 600 }) });
  assert.equal(sel.text, '', '一条就超 600 字 → 宁可不注入');
  assert.equal(sel.chars, 0);
});

// ── 端到端：真的进了唤醒提示词，且只进一条 ─────────────────────────────
// 单测只证明「判据会对」；这里证明「桥接真调它、且同一 kind 只出一条」。
// harness 把 ROOT 顶到临时目录 → STATE_DIR = temp/state（不是 temp/home/.dsh/...）
// 且文件形状必须是 `{ paused, conversations: { 'group:456': {...} } }`：
// 加载器只遍历 `raw.conversations` 且 key 必须匹配 `^(group|private):\d+$`，
// 少一层 `conversations` 会被静默跳过（我第一版就是这么写的，断言 0 条注入）。
const SOCIAL_STATE_KEY = 'state/social-v2.json';
const now = Date.now();

async function workingPromptIn(text) {
  const { bridgeHarness } = await import('./audit-bridge-harness.mjs');
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: {
      [SOCIAL_STATE_KEY]: {
        paused: false,
        conversations: {
          'group:456': {
            pendingThoughts: [
              { text: '更早的那句', motivation: 'sociability', at: now - 9000, expiresAt: now + 3600000 },
              { text: '最新的一句', motivation: 'curiosity', at: now - 1000, expiresAt: now + 3600000 },
              { text: '已经过期的', motivation: 'curiosity', at: now - 500, expiresAt: now - 1000 },
            ],
          },
          'private:10001': {
            pendingThoughts: [{ text: '单独想跟他说的一句', at: now - 1000, expiresAt: now + 3600000 }],
          },
        },
      },
    },
  });
  try {
    h.setMode('reserved2');
    return String(h.buildWakePromptV2(text, 'question'));
  } finally {
    await h.close();
  }
}

test('端到端：最新一条进提示词，更早的与过期的不进', async () => {
  const text = await workingPromptIn('group:456');
  assert.equal(count(text, '没说出口的：'), 1, '同一 kind 只注入一条（她定的）');
  assert.match(text, /没说出口的：最新的一句（curiosity）/);
  assert.doesNotMatch(text, /更早的那句/);
  assert.doesNotMatch(text, /已经过期的/);
});

const countFor = (text, needle) => String(text).split(needle).length - 1;
function count(text, needle) { return countFor(text, needle); }
