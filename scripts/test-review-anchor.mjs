// [localpatch:review-anchor] 睡前整理 + 锚点：只注入标题、正文按需展开、超量给合并建议。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REVIEW_CONFIG, normalizeReviewConfig, normalizeReviewPage,
  selectReviewAnchors, expandReviewAnchor, planReviewRetention,
} from '../src/review-anchor.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T23:00:00+08:00');
const page = (id, title, at, body = '整理后的上下文正文'.repeat(10)) => ({ id, title, at, body, period: '2026-12-0' });

test('默认关：关着不注入任何锚点（灰度纪律）', () => {
  assert.equal(DEFAULT_REVIEW_CONFIG.enabled, false);
  const r = selectReviewAnchors({ pages: [page('p1', '关于边界', T0)] });
  assert.deepEqual(r.lines, []);
  assert.equal(r.chars, 0);
});

test('锚点只给标题：100 篇也只占一行行，不挤记忆卡', () => {
  const pages = Array.from({ length: 100 }, (_, i) => page(`p${i}`, `第${i}篇整理`, T0 + i * DAY));
  const r = selectReviewAnchors({ pages, config: { enabled: true } });
  assert.equal(r.used.length, 12, '默认一次最多 12 个锚点');
  assert.equal(r.omitted.length, 88);
  assert.ok(r.chars < 300, `100 篇整理只占 ${r.chars} 字（正文一个字都没进注入）`);
  // 新的在前
  assert.match(r.lines[0], /第99篇整理/);
});

test('标题超长截断；缺标题/缺正文/缺 id 直接拒', () => {
  const long = normalizeReviewPage({ id: 'x', title: '一'.repeat(40), body: '正文' });
  assert.equal(long.ok, true);
  assert.ok(long.page.title.length <= 24);
  assert.ok(long.page.title.endsWith('…'));
  assert.equal(normalizeReviewPage({ id: 'x', body: '正文' }).reason, 'missing-title');
  assert.equal(normalizeReviewPage({ id: 'x', title: 't', body: '  ' }).reason, 'empty-body');
  assert.equal(normalizeReviewPage({ title: 't', body: 'b' }).reason, 'missing-id');
});

test('打开锚点：按需返回正文，支持分段，找不到报错', () => {
  const body = 'A'.repeat(100) + 'B'.repeat(100);
  const pages = [{ id: 'p1', title: '关于边界', at: T0, body }];
  const all = expandReviewAnchor({ pages, id: 'p1', config: { enabled: true } });
  assert.equal(all.ok, true);
  assert.equal(all.text.length, 200, '默认一次给够（没超 expandLimit）');
  assert.equal(all.totalChars, 200);
  assert.equal(all.nextOffset, 0, '一次读完没有下一页');
  const part = expandReviewAnchor({ pages, id: 'p1', offset: 150, limit: 100, config: { enabled: true } });
  assert.equal(part.text, 'B'.repeat(50), '从 150 开始只剩 50');
  assert.equal(expandReviewAnchor({ pages, id: '不存在', config: { enabled: true } }).reason, 'not-found');
  assert.equal(expandReviewAnchor({ pages, id: 'p1' }).ok, true, '展开不受 enabled 开关限制（她主动看）');
});

test('展开有硬上限：不会一次倒出整本', () => {
  const body = 'x'.repeat(50000);
  const r = expandReviewAnchor({ pages: [{ id: 'big', title: '巨篇', body }], id: 'big', limit: 99999, config: { enabled: true } });
  assert.equal(r.text.length, DEFAULT_REVIEW_CONFIG.expandHardLimit, '钳到 expandHardLimit');
  assert.ok(r.nextOffset > 0, '还有下一页');
});

test('超量保留策略：不是删，而是给出可合并候选', () => {
  const pages = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, at: T0 + i * DAY, title: `t${i}` }));
  const r = planReviewRetention(pages, { config: { enabled: true, maxPages: 6 } });
  assert.equal(r.keep.length, 6);
  assert.equal(r.mergeCandidates.length, 4);
  assert.deepEqual(r.mergeCandidates, ['p3', 'p2', 'p1', 'p0'], '最旧的 4 篇建议下次合并');
  assert.equal(r.overflow, 4);
  // 不限条数时全部保留
  assert.equal(planReviewRetention(pages, { config: { enabled: true } }).mergeCandidates.length, 0);
});

test('端到端：整理稿 → 锚点 → 打开，正文全程没进注入', () => {
  const body = '那天他说边界这件事，我后来想明白了：不是他设的墙，是我们之间的约定。'.repeat(5);
  const pages = [{ id: 'r1', title: '关于边界', period: '2026-12-08', at: T0, body }];
  const inj = selectReviewAnchors({ pages, config: { enabled: true } });
  assert.equal(inj.lines.length, 1);
  assert.ok(!inj.lines[0].includes('约定'), '注入里没有正文');
  const open = expandReviewAnchor({ pages, id: 'r1', config: { enabled: true } });
  assert.ok(open.text.includes('约定'), '打开才有正文');
  assert.equal(open.totalChars, body.length);
});
