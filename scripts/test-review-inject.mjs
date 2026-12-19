// [localpatch:review-inject] 会话整理的锚点与收尾提示到底有没有进提示词。
//
// [localpatch:review-cue 2026-12-19 用户纠正] 「今天还可以留的」候选清单已删：
//   每次收尾后，下一次唤醒该带上这一段完整对话（reviewCueTranscript），而且只摆一次；
//   debug 现造的提示词只读不消费。锚点（【我写下的印象】）仍由全局段给，桥接不重复。
import assert from 'node:assert/strict';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const MEM = 'dsh/coreecho/memory';
// 状态目录是 ROOT/state，而 harness 的 ROOT = temp（bridge.js 被拷到 temp/src，
// __dirname/.. 就是 temp）——所以是 'state/social-v2.json'，不是 'dsh/coreecho/state/…'。
const SOCIAL = 'state/social-v2.json';
// 注意 createdAt 要留在「今天」之外：store.candidates 看到今天已写过整理稿就返回
// already-done（那天写过了，就不该再催）。写成 12-09 本地时间会被判成今天，候选永远空。
// [2026-12-11] 夹具时间改成**相对 now**：原来写死 12-08/12-09，
// 而候选清单按「今天」过滤 —— 隔两天这条测试自己就红了（时间依赖，不是语义变了）。
const HOUR = 3_600_000;
const PAGE = {
  version: 1,
  pages: [{
    id: 'rev-1', title: '修电脑那晚', body: '他半夜还在弄我的桥接。',
    createdAt: new Date(Date.now() - 2 * HOUR).toISOString(), memberIds: [],
  }],
};
const CARD = {
  records: [{
    id: 'mem-1', text: '撑不住了，想睡一会儿', gist: '撑不住了，想睡一会儿',
    createdAt: new Date(Date.now() - 1 * HOUR).toISOString(), weight: 1.4,
  }],
};
/** 造一个「此刻是睡前那一刻」的会话状态：观察窗已满足，且此后没有新来信。 */
const sleepState = (extra = {}) => {
  const satisfiedAt = Date.now() - 60_000;
  return {
    paused: false,
    conversations: {
      'group:456': {
        wakeConfig: {},
        preSleepWaitSatisfiedAt: satisfiedAt,
        lastIncomingAt: satisfiedAt - 300_000,
        ...extra,
      },
    },
  };
};
/** 造一个「正在聊」的会话状态：刚收到对方消息，还没满足观察窗。 */
const chattingState = () => ({
  paused: false,
  conversations: { 'group:456': { wakeConfig: {}, lastIncomingAt: Date.now() - 5_000 } },
});

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

// ① 触屏时刻（不是睡前）：候选不在（锚点已搬去全局段，见 host/notes.js）。
//    这条是「候选不该全天摆」的护栏——写成断言才防得住回到全天摆。
test('review 开：roleHint 不摆候选（不是睡前那一刻；锚点在全局段）', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001', review: { enabled: true } },
    files: { [`${MEM}/review-pages.json`]: PAGE, [`${MEM}/memory-card.json`]: CARD },
  });
  try {
    const text = h.currentRoleHint('group:456') || '';
    assert.ok(!text.includes('【我写下的印象】'), '锚点该由全局段给，roleHint 别再注入');
    assert.ok(!text.includes('修电脑那晚'), '锚点标题该由全局段给，roleHint 里不该有');
    assert.ok(!text.includes('他半夜还在弄我的桥接'), '锚点不该泄露正文');
    assert.ok(!text.includes('撑不住了'), '候选只在睡前那一刻摆，这里不该有');
  } finally { await h.close(); }
});

// ② 关着（默认）：一个字都不该出现。
test('review 关：roleHint 无锚点', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: { [`${MEM}/review-pages.json`]: PAGE, [`${MEM}/memory-card.json`]: CARD },
  });
  try {
    const text = h.currentRoleHint('group:456') || '';
    assert.ok(!text.includes('【我写下的印象】'), '关了还在注入');
    assert.ok(!text.includes('撑不住了'), '关了还在摆候选');
  } finally { await h.close(); }
});

// ③ [localpatch:notes-global] 2026-12-10 收编：锚点改由 DSH 全局段（host/notes.js）注入，
//    所有会话/场景都看得见；桥接这边**不该再注入一份**（否则 QQ 里同一份标题出现两遍）。
test('review 开：锚点已收归全局段，唤醒提示词不再重复注入', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001', review: { enabled: true } },
    files: { [`${MEM}/review-pages.json`]: PAGE },
  });
  try {
    h.setMode('reserved2');
    const prompt = h.buildWakePromptV2('group:456', 'message') || '';
    assert.ok(!String(prompt).includes('【我写下的印象】'), '唤醒提示词还在注入锚点（与全局段重复）');
  } finally { await h.close(); }
});

// ④ 收尾后挂着的提示：下一次唤醒要带上整段对话，且只摆一次；debug 只读不消费。
const cueAt = Date.now() - 60_000;
const CUE_LINE = '【这段聊完了】如果心里还剩点什么，就随手写两句吧（写进 review_write 就好）';
const CUE_TRANSCRIPT = '[12-19 10:00] 土豆：今天说了很多\n[12-19 10:01] 我：嗯，都在这里';
const cueState = (extra = {}) => ({
  paused: false,
  conversations: {
    'group:456': {
      wakeConfig: {},
      reviewCueAt: cueAt,
      reviewCueShownAt: 0,
      reviewCueLine: CUE_LINE,
      reviewCueTranscript: CUE_TRANSCRIPT,
      ...extra,
    },
  },
});
test('收尾提示：下一次唤醒带整段对话，只摆一次；debug 不消费', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001', review: { enabled: true } },
    files: { [SOCIAL]: cueState() },
  });
  try {
    h.setMode('reserved2');
    const debugPrompt = String(h.buildWakePromptV2('group:456', 'debug') || '');
    assert.ok(debugPrompt.includes('这段聊完了'), 'debug 也该看得到待摆的提示');
    assert.ok(debugPrompt.includes(CUE_TRANSCRIPT), 'debug 提示里应带整段对话');
    const st = h.getSocialV2State('group:456');
    assert.equal(st.reviewCueShownAt, 0, 'debug 不能消费真唤醒该看的提示');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(prompt.includes('这段聊完了'), '收尾提示要在下一次唤醒摆出来');
    assert.ok(prompt.includes('【刚才那段对话】'), '整段对话要跟着提示一起摆出来');
    assert.ok(prompt.includes('土豆：今天说了很多') && prompt.includes('我：嗯，都在这里'), '两个人的话都要在，不能只剩候选条目');
    assert.ok(!prompt.includes('今天还可以留的'), '旧候选清单不该再出现');
    const second = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!second.includes('这段聊完了'), '摆过一次后不该每轮再念');
    assert.ok(!second.includes(CUE_TRANSCRIPT), '整段对话也只随提示摆一次');
  } finally { await h.close(); }
});

// ⑤ 正在聊（没有收尾提示）：不摆候选，也不凭空带对话。
test('正聊着：没有收尾提示，也没有候选清单', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001', review: { enabled: true } },
    files: {
      [`${MEM}/review-pages.json`]: PAGE,
      [`${MEM}/memory-card.json`]: CARD,
      [SOCIAL]: chattingState(),
    },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('【我写下的印象】'), '锚点该由全局段给，桥接别再注入');
    assert.ok(!prompt.includes('今天还可以留的'), '候选清单已删');
    assert.ok(!prompt.includes('【刚才那段对话】'), '没收尾就没有这一段');
  } finally { await h.close(); }
});

// ⑥ 收尾提醒（buildWakeReminderPromptV2）：候选清单已删；还没收尾就不该有收尾后的提示。
test('收尾提醒：不再带候选清单', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001', review: { enabled: true } },
    files: { [`${MEM}/review-pages.json`]: PAGE, [`${MEM}/memory-card.json`]: CARD },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakeReminderPromptV2('group:456') || '');
    assert.ok(!prompt.includes('【我写下的印象】'), '锚点该由全局段给，桥接别再注入');
    assert.ok(!prompt.includes('今天还可以留的'), '候选清单已删，提醒里不该再有');
  } finally { await h.close(); }
});

// ⑦ 新装（没有任何整理稿）：不能炸，也不能摆空块。
test('没有整理稿：不出现空块', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001', review: { enabled: true } } });
  try {
    const text = h.currentRoleHint('group:456') || '';
    assert.ok(!text.includes('【我写下的印象】'), '空 store 摆出了抬头');
  } finally { await h.close(); }
});

let pass = 0;
for (const { name, fn } of cases) {
  try {
    await fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (error) {
    console.log(`✗ ${name}`);
    console.log(`  ${error?.message ?? error}`);
    if (error?.stack) console.log(error.stack.split('\n').slice(1, 4).join('\n'));
  }
}
console.log(`\n${pass}/${cases.length} 通过`);
process.exit(pass === cases.length ? 0 : 1);
