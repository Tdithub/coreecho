import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'private:123';

async function liveHarness() {
  const h = await bridgeHarness({ config: { socialV2: { agentPreset: 'standard' } } });
  h.setMode('reserved2');
  h.setPresets(['standard']);
  h.setReady(true);
  const sid = await h.ensureSession(KEY);
  return { h, sid };
}

test('review_start 只把整理轮排进当前 DSH 会话，不建新会话、不碰 QQ', async () => {
  const { h, sid } = await liveHarness();
  try {
    const st = h.getSocialV2State(KEY);
    st.recentMessages = [{ time: Date.now(), sender: '土豆', text: '今天有点累。', isSelf: false }];
    const res = await h.startReviewRoundV2(KEY, 'self');
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.sessionId, sid);
    assert.equal(h.calls.created.length, 1, '不能为了整理轮再建一个会话');
    assert.equal(h.isReviewRoundActiveV2(st), true);
    const prompt = h.calls.prompts.at(-1);
    assert.equal(prompt.sessionId, sid);
    assert.equal(prompt.mode, 'queue');
    const text = prompt.content[0].text;
    assert.match(text, /整理轮：你自己发起/);
    assert.match(text, /对 QQ 完全不可见/);
    assert.match(text, /今天有点累/);
    assert.equal(h.calls.sent.length, 0, '发起整理轮本身不得发 QQ');
  } finally { await h.close(); }
});

test('整理轮内 QQ 发送被拒发', async () => {
  const { h, sid } = await liveHarness();
  try {
    const st = h.getSocialV2State(KEY);
    st.recentMessages = [{ time: Date.now(), sender: '土豆', text: '这段想留下。', isSelf: false }];
    const started = await h.startReviewRoundV2(KEY, 'self');
    assert.equal(started.ok, true);
    st.reviewRoundStartedAt = Date.now();
    await assert.rejects(h.sendMessagesV2(KEY, ['偷偷发到 QQ'], []), /整理轮对 QQ 不可见/);
    await h.sendToQQ(KEY, '这条也不能落地');
    assert.equal(h.calls.sent.length, 0);
    assert.equal(h.lastSendSucceeded(KEY), false);
    assert.equal(sid, started.sessionId);
  } finally { await h.close(); }
});

test('整理轮里被拦下的话送回当前 DSH 会话，而不是 QQ', async () => {
  const { h, sid } = await liveHarness();
  try {
    const st = h.getSocialV2State(KEY);
    st.recentMessages = [{ time: Date.now(), sender: '土豆', text: '刚才说到哪了。', isSelf: false }];
    const started = await h.startReviewRoundV2(KEY, 'self');
    assert.equal(started.ok, true);
    st.reviewRoundStartedAt = Date.now();
    const before = h.calls.prompts.length;
    const ok = await h.deliverReviewRoundSpeechV2(KEY, sid, '我想说，其实我还在意那句晚安。');
    assert.equal(ok, true);
    assert.equal(h.calls.prompts.length, before + 1);
    const prompt = h.calls.prompts.at(-1);
    assert.equal(prompt.sessionId, sid);
    assert.equal(prompt.mode, 'queue');
    assert.match(prompt.content[0].text, /【整理轮里你还想说话】/);
    assert.match(prompt.content[0].text, /其实我还在意那句晚安/);
    assert.equal(h.calls.sent.length, 0, '不能改走 QQ 或匿名消息');
    assert.equal(h.calls.created.length, 1);
  } finally { await h.close(); }
});

test('会话已换时，整理轮的话不往旧会话乱送', async () => {
  const { h, sid } = await liveHarness();
  try {
    const st = h.getSocialV2State(KEY);
    st.recentMessages = [{ time: Date.now(), sender: '土豆', text: '嗯。', isSelf: false }];
    assert.equal((await h.startReviewRoundV2(KEY, 'self')).ok, true);
    h.state.sessions[KEY] = 'another-session';
    const before = h.calls.prompts.length;
    const ok = await h.deliverReviewRoundSpeechV2(KEY, sid, '这句不该送走。');
    assert.equal(ok, false);
    assert.equal(h.calls.prompts.length, before);
    assert.equal(h.calls.sent.length, 0);
  } finally { await h.close(); }
});

test('从 QQ 发送工具参数里只取她真正想说的文字', async () => {
  const { h } = await liveHarness();
  try {
    assert.equal(h.extractReviewSendTextV2({ message: '晚安。' }), '晚安。');
    assert.equal(
      h.extractReviewSendTextV2(JSON.stringify({ messages: ['第一句', '第二句'] })),
      '第一句\n第二句',
    );
    assert.equal(
      h.extractReviewSendTextV2({ content: [{ type: 'text', text: '别走。' }] }),
      '别走。',
    );
    assert.equal(h.extractReviewSendTextV2({ messages: ['重复', '重复'] }), '重复');
    assert.equal(h.isReviewSpeechToolNameV2('mcp__snowluma__qq_send_message'), true);
    assert.equal(h.isReviewSpeechToolNameV2('mcp__snowluma__qq_send_voice'), true);
    assert.equal(h.isReviewSpeechToolNameV2('read_diary'), false);
  } finally { await h.close(); }
});

test('review_start 工具：交给本地 startRound，不重复排队', async () => {
  const { registerReview } = await import('../plugins/coreecho-plus/host/review.js');
  const registered = [];
  const ctx = {
    get(name) {
      if (name !== 'tools') return null;
      return { register(tool) { registered.push(tool); return () => {}; } };
    },
  };
  let called = '';
  const dispose = registerReview(ctx, {
    enabled: true,
    log() {},
    startRound(sessionId) { called = sessionId; return { ok: true, sessionId, source: 'self' }; },
  });
  const start = registered.find((t) => t.name === 'review_start');
  assert.ok(start);
  assert.deepEqual(start.parameters, { type: 'object', properties: {}, additionalProperties: false });
  const out = await start.execute({}, { agent: { id: 'session-42' } });
  assert.equal(called, 'session-42');
  assert.equal(out.ok, true);
  await assert.rejects(start.execute({}, {}), /当前 DSH 会话/);
  dispose();
});

test('整理轮接线：turn/end 把拦下的话和收尾文字合并送往当前会话；无 QQ 发送', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8');
  const at = source.indexOf('reviewBlockedSpeech = (reviewRoundBlockedSpeech.get');
  assert.ok(at > 0, '找不到整理轮收尾读取拦下发言的位置');
  const body = source.slice(at, at + 2800);
  assert.match(body, /endedSpeech/);
  assert.match(body, /deliverReviewRoundSpeechV2\(key, targetSession, reviewSpeech\)/);
  assert.match(body, /roundSt\.reviewRoundEndedAt = Date\.now\(\)/);
  assert.ok(!/sendToQQ|sendMessagesV2|auditAndSend/.test(body), '整理轮收尾不能直接发 QQ');
  const guard = source.indexOf('function captureSendGuard');
  assert.ok(guard > 0);
  assert.match(source.slice(guard, guard + 700), /整理轮对 QQ 不可见/);
  const toolCall = source.indexOf('const speech = extractReviewSendTextV2');
  assert.ok(toolCall > 0);
  assert.match(source.slice(toolCall, toolCall + 650), /reviewRoundBlockedSpeech/);
});
