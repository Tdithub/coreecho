// [localpatch:review-wake] 睡前整理（锚点 + 候选）到底有没有进提示词。
//
// 为什么单开一个测试：reviewPromptBlock() 把异常 catch 成一行日志就返回空串，
// 「配置写了但读不到」「harness 漏注入」两种坏法都表现成**静默少一段**，
// 只看 unit test（store/core 都绿）永远发现不了。这里从提示词那一端反查。
//
// [localpatch:pre-sleep-moment] 2026-12-10 改口径：候选只在「睡前那一刻」摆。
//   「睡前」= 每次休眠（这一轮聊完要收尾/潜水），不是 20:00–05:00 的钟点。
//   所以这里的用例分两半：锚点任何时刻都在；候选只在那一个时刻在。
import assert from 'node:assert/strict';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const MEM = 'dsh/coreecho/memory';
// 状态目录是 ROOT/state，而 harness 的 ROOT = temp（bridge.js 被拷到 temp/src，
// __dirname/.. 就是 temp）——所以是 'state/social-v2.json'，不是 'dsh/coreecho/state/…'。
const SOCIAL = 'state/social-v2.json';
// 注意 createdAt 要留在「今天」之外：store.candidates 看到今天已写过整理稿就返回
// already-done（那天写过了，就不该再催）。
// [localpatch:test-rot] 2026-12-11 00:07：原来这里写死 '2026-12-08T23:10Z'，
//   跨过零点（12-11 00:00）后 page 不再是「今天」没问题，但 CARD 那条写死 12-09 就会被
//   候选的 since（今天 00:00）挡掉 → 候选空 → 两条例假红。改成相对时间戳，永不跨日失效。
const hoursAgo = (n) => new Date(Date.now() - n * 3600_000).toISOString();
const PAGE = {
  version: 1,
  pages: [{
    id: 'rev-1', title: '修电脑那晚', body: '他半夜还在弄我的桥接。',
    createdAt: hoursAgo(36), memberIds: [],
  }],
};
const CARD = {
  records: [{
    id: 'mem-1', text: '撑不住了，想睡一会儿', gist: '撑不住了，想睡一会儿',
    createdAt: hoursAgo(0.1), lastSeenAt: Date.now() - 6 * 60_000, weight: 1.4,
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
    assert.ok(!text.includes('【我整理过的】'), '锚点该由全局段给，roleHint 别再注入');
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
    assert.ok(!text.includes('【我整理过的】'), '关了还在注入');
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
    assert.ok(!String(prompt).includes('【我整理过的】'), '唤醒提示词还在注入锚点（与全局段重复）');
  } finally { await h.close(); }
});

// ④ 睡前那一刻：唤醒提示词里既有锚点也有候选（这才是她夜里要挑的原料）。
test('睡前那一刻：唤醒提示词摆候选清单', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001', review: { enabled: true } },
    files: {
      [`${MEM}/review-pages.json`]: PAGE,
      [`${MEM}/memory-card.json`]: CARD,
      [SOCIAL]: sleepState(),
    },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakePromptV2('group:456', 'message') || '');
    assert.ok(!prompt.includes('【我整理过的】'), '锚点该由全局段给，桥接别再注入');
    assert.ok(prompt.includes('撑不住了'), '睡前那一刻应摆出候选');
  } finally { await h.close(); }
});

// ⑤ 正在聊（刚收到消息）：同一个提示词里不摆候选——不催她写字数。
test('正聊着：唤醒提示词不摆候选', async () => {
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
    assert.ok(!prompt.includes('【我整理过的】'), '锚点该由全局段给，桥接别再注入');
    assert.ok(!prompt.includes('撑不住了'), '正聊着不该摆候选');
  } finally { await h.close(); }
});

// ⑥ 收尾提醒（buildWakeReminderPromptV2）就是睡前那一刻：锚点 + 候选都该在。
//    那条提醒是「你还没收尾」时发的，正是她要决定潜水/整理的那一刻。
test('收尾提醒：带候选清单（这才是真正的睡前那一刻）', async () => {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001', review: { enabled: true } },
    files: { [`${MEM}/review-pages.json`]: PAGE, [`${MEM}/memory-card.json`]: CARD },
  });
  try {
    h.setMode('reserved2');
    const prompt = String(h.buildWakeReminderPromptV2('group:456') || '');
    assert.ok(!prompt.includes('【我整理过的】'), '锚点该由全局段给，桥接别再注入');
    assert.ok(prompt.includes('撑不住了'), '收尾提醒缺候选（睡前那一刻必须摆）');
  } finally { await h.close(); }
});

// ⑦ 新装（没有任何整理稿）：不能炸，也不能摆空块。
test('没有整理稿：不出现空块', async () => {
  const h = await bridgeHarness({ config: { ownerQQ: '10001', review: { enabled: true } } });
  try {
    const text = h.currentRoleHint('group:456') || '';
    assert.ok(!text.includes('【我整理过的】'), '空 store 摆出了抬头');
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

