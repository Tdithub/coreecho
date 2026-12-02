// 全注入、零真实请求：模型调用由假 llmLine 提供，断言重点不是「模型答得对不对」，
// 而是三条红线（默认只发小节 / 绝不自动跑 / 只回结果不落盘）在代码里是否真的成立。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REVIEW_LINE_VERSION, REVIEW_MAX_CARD_CHARS, createReviewLine } from '../src/bridge/review-line.js';

const CARD = ['# 角色', '', '## 价值立场', '- 独立: 0.8', '- 关怀: 0.7', '', '## 禁忌', '不可提及那段旧事', ''].join('\n');

function harness(opts = {}) {
  const state = { calls: [], jsonCalls: [], logs: [], ready: opts.ready !== false };
  const llmLine = {
    available: () => state.ready,
    describe: () => ({ provider: 'fake', model: 'fake-1', candidates: 1 }),
    complete: async (payload) => {
      state.calls.push(payload);
      if (opts.completeThrows) throw new Error('boom');
      return typeof opts.reply === 'function' ? opts.reply(payload) : opts.reply ?? '{}';
    },
    completeJson: async (payload) => {
      state.jsonCalls.push(payload);
      if (opts.jsonThrows) throw new Error('boom');
      return opts.json ?? { journal: '我在改缓存', intent: '换缓存', quotes: [] };
    },
  };
  const line = createReviewLine({ llmLine, log: (m) => state.logs.push(String(m)), appendBridgeLog: (m) => state.logs.push(String(m)) });
  return { line, state };
}

const reviewReply = (quote) => JSON.stringify({
  candidates: [{ id: 'c1', kind: 'care', interpretation: '重视独立判断', quote }],
  tensions: [],
});

test('版本号固定', () => {
  assert.equal(REVIEW_LINE_VERSION, 1);
  assert.equal(REVIEW_MAX_CARD_CHARS, 30000);
});

test('默认范围只发「价值立场」小节：禁忌段不出本机', async () => {
  const { line, state } = harness({ reply: reviewReply('- 独立: 0.8') });
  const out = await line.reviewPersonaCard({ text: CARD });
  assert.equal(out.ok, true);
  assert.equal(out.scope, 'stance');
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].tag, 'persona-review');
  assert.match(state.calls[0].text, /## 价值立场/);
  assert.match(state.calls[0].text, /独立: 0\.8/);
  // 红线：默认外发范围之外的段落一个字都不许走。
  assert.ok(!state.calls[0].text.includes('禁忌'));
  assert.ok(!state.calls[0].text.includes('旧事'));
  assert.ok(out.chars < out.cardChars);
});

test('卡片没有价值立场小节就拒绝，绝不退化成发全文', async () => {
  const { line, state } = harness({ reply: '{}' });
  const out = await line.reviewPersonaCard({ text: '# 角色\n\n只是一段自述' });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'no-stance-section');
  assert.equal(state.calls.length, 0);
});

test('整份卡片必须 scope:full 与 confirm:true 同时给，缺一个就零请求', async () => {
  const a = harness({ reply: reviewReply('- 独立: 0.8') });
  const denied = await a.line.reviewPersonaCard({ text: CARD, scope: 'full' });
  assert.equal(denied.code, 'confirm-required');
  assert.equal(a.state.calls.length, 0);
  const b = harness({ reply: reviewReply('- 独立: 0.8') });
  const alsoDenied = await b.line.reviewPersonaCard({ text: CARD, scope: 'full', confirm: 'yes' });
  assert.equal(alsoDenied.code, 'confirm-required');
  assert.equal(b.state.calls.length, 0);
  const c = harness({ reply: reviewReply('- 独立: 0.8') });
  const allowed = await c.line.reviewPersonaCard({ text: CARD, scope: 'full', confirm: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.scope, 'full');
  assert.equal(c.state.calls[0].text, CARD);
});

test('模型不可用时零请求，不打空转', async () => {
  const { line, state } = harness({ ready: false, reply: '{}' });
  const out = await line.reviewPersonaCard({ text: CARD });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'model-unavailable');
  assert.equal(state.calls.length, 0);
});

test('假引文被丢弃：候选必须逐字来自卡片', async () => {
  const { line } = harness({ reply: reviewReply('这句卡片里没有') });
  const out = await line.reviewPersonaCard({ text: CARD });
  assert.equal(out.result.candidates.length, 0);
  assert.equal(out.result.rejected, 1);
});

test('真引文通过，候选状态是 unreviewed（推测不下结论）', async () => {
  const { line } = harness({ reply: reviewReply('- 关怀: 0.7') });
  const out = await line.reviewPersonaCard({ text: CARD });
  assert.equal(out.result.candidates.length, 1);
  assert.equal(out.result.candidates[0].status, 'unreviewed');
  assert.equal(out.result.candidates[0].kind, 'care');
});

test('空卡片与超长卡片都在本地拒绝', async () => {
  const { line, state } = harness({ reply: '{}' });
  assert.equal((await line.reviewPersonaCard({ text: '   ' })).code, 'no-source');
  const long = await line.reviewPersonaCard({ text: 'x'.repeat(REVIEW_MAX_CARD_CHARS + 1) });
  assert.equal(long.code, 'too-long');
  assert.equal(state.calls.length, 0);
});

test('注入点抛错不外溢：审阅失败不影响主链路', async () => {
  const { line } = harness({ completeThrows: true });
  const out = await line.reviewPersonaCard({ text: CARD });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'model-error');
});

test('日志只记长度与状态，绝不记卡片正文', async () => {
  const { line, state } = harness({ reply: reviewReply('- 独立: 0.8') });
  await line.reviewPersonaCard({ text: CARD });
  const joined = state.logs.join('\n');
  assert.match(joined, /scope=stance/);
  assert.match(joined, /chars=\d+/);
  assert.ok(!joined.includes('禁忌'));
  assert.ok(!joined.includes('独立: 0.8'));
});

test('上下文压缩走异步入口：引文逐字校验、假引文丢弃、摘要不含时间线', async () => {
  const { line, state } = harness({ json: { journal: '我们在换缓存', intent: '换缓存', quotes: ['换成新的缓存', '原文没有这句'] } });
  const out = await line.compressTurns({ turns: [{ role: 'user', text: '把缓存换成新的缓存' }, { role: 'assistant', text: '好' }], sessionKey: 's1' });
  assert.equal(out.ok, true);
  assert.equal(out.status, 'ok');
  assert.equal(out.turnCount, 2);
  assert.equal(out.summary.quotes.length, 1);
  assert.equal(out.summary.quotes[0].text, '换成新的缓存');
  assert.equal(out.summary.quotes[0].verified, true);
  assert.equal(out.checked.droppedQuotes, 1);
  assert.equal(out.summary.journal.kind, 'compressed-self-report');
  assert.equal(out.summary.intent.kind, 'task-hypothesis');
  assert.equal('archive' in out, false);
  assert.equal(state.jsonCalls[0].tag, 'context-compress');
  // 摘要带来源轮数，方便调用方判断覆盖范围。
  assert.equal(out.checked.sourceTurnCount, 2);
});

test('上下文压缩的边界：无 turns、无正文、模型不可用、模型抛错', async () => {
  const { line } = harness();
  assert.equal((await line.compressTurns({ turns: [] })).code, 'no-turns');
  assert.equal((await line.compressTurns({ turns: [{ role: 'user', text: '  ' }] })).code, 'no-turns');
  const off = harness({ ready: false });
  assert.equal((await off.line.compressTurns({ turns: [{ role: 'user', text: 'hi' }] })).code, 'model-unavailable');
  assert.equal(off.state.jsonCalls.length, 0);
  const boom = harness({ jsonThrows: true });
  const out = await boom.line.compressTurns({ turns: [{ role: 'user', text: 'hi' }] });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'model-error');
});

test('turns 超过上限时只取最近 200 条', async () => {
  const { line, state } = harness({ json: { journal: 'j', intent: '', quotes: [] } });
  const turns = Array.from({ length: 260 }, (_, i) => ({ role: 'user', text: 'm' + i }));
  const out = await line.compressTurns({ turns });
  assert.equal(out.turnCount, 200);
  const sent = JSON.parse(state.jsonCalls[0].text);
  assert.equal(sent.length, 200);
  assert.equal(sent[0].text, 'm60');
});

test('stats 只累计计数，不泄漏内容', async () => {
  const { line } = harness({ reply: reviewReply('- 独立: 0.8') });
  await line.reviewPersonaCard({ text: '无小节' });
  await line.reviewPersonaCard({ text: CARD });
  const s = line.stats();
  assert.deepEqual({ version: s.version, reviews: s.reviews, refused: s.refused, ready: s.modelReady }, { version: 1, reviews: 1, refused: 1, ready: true });
});
