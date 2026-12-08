// 沉睡前观察窗（judgeRest）三条契约：
//   ① 观察时长只有一个口径：core judgeRest 的 observeMs（不再是三处各写 300000）
//   ② 连续被拒计数由拦截处 +1 并落盘（judgeRest 据此放行）
//   ③ 提示词渲染的是 observeMs，且 canRest 时不再让模型干等
// 其中 ①②③ 的黑盒面通过真实 bridge.js 的提示词渲染验证（VM 夹具，不连真 QQ）。
import assert from 'node:assert/strict';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { judgeRest, detectConversationClose, DEFAULT_CONVERSATION_END } from '../core/wake-rhythm.js';

let failures = 0;
function unit(name, fn) {
  try {
    fn();
    console.log('PASS', name);
  } catch (error) {
    failures += 1;
    console.error('FAIL', name, error.message);
  }
}
async function wired(name, run, options) {
  const h = await bridgeHarness(options);
  try {
    h.setMode('reserved2');
    await run(h);
    console.log('PASS', name);
  } catch (error) {
    failures += 1;
    console.error('FAIL', name, error.message);
  } finally {
    await h.close();
  }
}

// ── core 判据 ───────────────────────────────────────────────────────────
unit('judgeRest：默认口径仍是 5 分钟观察', () => {
  const r = judgeRest({ text: '今天吃啥呢' });
  assert.equal(r.canRest, false);
  assert.equal(r.observeMs, DEFAULT_CONVERSATION_END.observeMs);
  assert.equal(r.observeMs, 300000);
  assert.equal(r.reason, 'observe');
});

unit('judgeRest：对方明确收尾 → canRest，时长取 observeMsAfterClose', () => {
  assert.equal(detectConversationClose('晚安啦').closed, true);
  assert.equal(detectConversationClose('回头见').closed, true);
  assert.equal(detectConversationClose('我先忙去了').closed, true);
  const r = judgeRest({ text: '晚安' });
  assert.equal(r.canRest, true);
  assert.equal(r.observeMs, 0);
  assert.equal(r.closed, true);
});

unit('judgeRest：连续被拒 ≥2 次 → canRest，不再干等', () => {
  assert.equal(judgeRest({ text: '嗯嗯', rejectedStreak: 0 }).canRest, false);
  assert.equal(judgeRest({ text: '嗯嗯', rejectedStreak: 1 }).canRest, false);
  const r = judgeRest({ text: '嗯嗯', rejectedStreak: 2 });
  assert.equal(r.canRest, true);
  assert.equal(r.observeMs, 0);
  assert.match(r.reason, /rejected-streak:2/);
});

unit('judgeRest：配置可改时长（后台 preSleepWaitMs 是唯一数值来源）', () => {
  const r = judgeRest({ text: '嗯嗯', config: { observeMs: 60000 } });
  assert.equal(r.canRest, false);
  assert.equal(r.observeMs, 60000);
  // 收尾时用的是另一个数，不该被 observeMs 带跑
  const c = judgeRest({ text: '晚安', config: { observeMs: 60000, observeMsAfterClose: 0 } });
  assert.equal(c.observeMs, 0);
});

// ── 真实 bridge 渲染 ─────────────────────────────────────────────────────
function seed(h, texts) {
  const key = 'private:123';
  let i = 0;
  for (const t of texts) {
    i += 1;
    h.appendSocialV2Message(key, '主人', t, t, false, true, `m${i}`);
  }
  return h.getSocialV2State(key);
}

await wired('契约①③：提示词里的观察时长来自配置，不是写死 300000', async (h) => {
  seed(h, ['今天好累啊']);
  const prompt = h.buildWakePromptV2('private:123', 'replyCheck');
  assert.match(prompt, /qq_wait_for_messages\(timeoutMs=60000\)/, '应渲染配置里的 60000');
  assert.match(prompt, /1 分钟内没人说话/, '分钟数应随配置换算');
  assert.doesNotMatch(prompt, /timeoutMs=300000/);
}, { config: { socialV2: { wake: { preSleepWaitMs: 60000 } } } });

await wired('契约③：对方已明确收尾 → 提示词不再要求干等', async (h) => {
  seed(h, ['今天先这样吧', '晚安']);
  const prompt = h.buildWakePromptV2('private:123', 'replyCheck');
  assert.match(prompt, /这次不必等观察窗/);
  assert.doesNotMatch(prompt, /必须先调用 qq_wait_for_messages/, '已经放行了就别再让模型守着秒表');
});

await wired('契约③：连着被拒两次 → 提示词放行，并说明原因', async (h) => {
  const st = seed(h, ['嗯嗯']);
  st.rejectedStreak = 2;
  const prompt = h.buildWakePromptV2('private:123', 'replyCheck');
  assert.match(prompt, /这次不必等观察窗/);
  assert.match(prompt, /连着被拒/);
  assert.match(prompt, /rejected-streak:2/);
});

await wired('契约③：正常闲聊时仍要求 5 分钟观察', async (h) => {
  seed(h, ['你今天干嘛去了']);
  const prompt = h.buildWakePromptV2('private:123', 'replyCheck');
  assert.match(prompt, /【沉睡前强制等待】/);
  assert.match(prompt, /必须先调用 qq_wait_for_messages\(timeoutMs=300000\)/);
});

await wired('契约③：收尾提醒也走同一口径，放行时不再催它等', async (h) => {
  const st = seed(h, ['晚安']);
  const reminder = h.buildWakeReminderPromptV2('private:123');
  assert.match(reminder, /不必再等观察窗/);
  assert.doesNotMatch(reminder, /qq_wait_for_messages\(timeoutMs=300000\)/);
  assert.ok(st);
});

console.log(`\n${failures ? 'FAILED' : 'OK'}（pree-sleep contract）`);
process.exitCode = failures ? 1 : 0;
