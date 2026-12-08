// 目的机制接线：真实 bridge.js 的配置/预览/投递/发送回执/回合回执（VM 夹具，不连真 QQ）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const ROOT = process.cwd();

let failures = 0;
async function test(name, run, options) {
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

function seedOwner(h) {
  h.appendSocialV2Message('private:123', '主人', '明天面试有点紧张', '明天面试有点紧张', false, true, 'm1');
  h.appendSocialV2Message('private:123', '主人', '你最近在忙什么', '你最近在忙什么', false, true, 'm2');
}

await test('配置默认开、owner 回退到 config.ownerQQ', async (h) => {
  assert.equal(h.cfg.purpose.enabled, true);
  assert.equal(h.cfg.purpose.ownerUin, '123');
  assert.ok(h.cfg.purpose.quietStart);
  assert.ok(h.cfg.purpose.quietEnd);
});

await test('只读预览：会读素材/拼提示词，但不建会话、不投递、不改状态', async (h) => {
  seedOwner(h);
  const before = JSON.stringify(h.purposeState);
  const r = await h.runPurpose({ preview: true });
  assert.equal(r.ok, true);
  assert.equal(r.preview, true);
  assert.ok(r.materials.length >= 2);
  assert.ok(r.prompt.includes('【主动找主人 · 目的回合】'));
  assert.ok(r.prompt.includes('qq_send_private_message'));
  assert.ok(r.prompt.includes('明天面试有点紧张'));
  assert.equal(h.calls.prompts.length, 0);
  assert.equal(h.calls.created.length, 0);
  assert.equal(JSON.stringify(h.purposeState), before);
});

await test('强制投递：落到 private:owner，状态先记 pending', async (h) => {
  seedOwner(h);
  const r = await h.runPurpose({ force: true });
  assert.equal(r.ok, true);
  assert.equal(r.delivered, true);
  assert.equal(h.calls.prompts.length, 1);
  assert.equal(h.calls.prompts[0].sessionId, h.state.sessions['private:123']);
  assert.equal(h.purposeState.countToday, 1);
  assert.equal(h.purposeState.lastOutcome, 'pending');
  assert.equal(h.purposeState.nextFireAt, 0);
  assert.ok(r.selected?.text);
});

await test('回合回执：真发了 = sent；内部备忘的「待续」进 pending', async (h) => {
  seedOwner(h);
  const r = await h.runPurpose({ force: true });
  assert.equal(r.ok, true);
  const sid = h.state.sessions['private:123'];
  h.notePurposeOutbound('private:123', ['主人，明天面试的事……']);
  h.notePurposeTurnEnded(sid, {
    reason: { kind: 'completed' },
    text: '【目的】关心一下面试\n【类型】关心\n【状态】待续\n【待续】面试结果出来再问一次',
  }, true);
  assert.equal(h.purposeState.lastOutcome, 'sent');
  assert.equal(h.purposeState.attempts, 0);
  assert.ok(h.purposeState.lastSentAt > 0);
  assert.ok(h.purposeState.nextFireAt > Date.now());
  assert.equal(h.purposeState.history.at(-1).outcome, 'sent');
  assert.equal(h.purposeState.pending.length, 1);
  assert.equal(h.purposeState.pending[0].text, '面试结果出来再问一次');
});

await test('回合回执：没发消息且正常结束 = silent，不重试', async (h) => {
  seedOwner(h);
  const r = await h.runPurpose({ force: true });
  const sid = h.state.sessions['private:123'];
  h.notePurposeTurnEnded(sid, { reason: { kind: 'completed' }, text: '【目的】无【状态】跳过' }, false);
  assert.equal(r.ok, true);
  assert.equal(h.purposeState.lastOutcome, 'silent');
  assert.equal(h.purposeState.attempts, 0);
  assert.ok(h.purposeState.nextFireAt > Date.now());
});

const pad2 = (n) => String(n).padStart(2, '0');
const clockOf = (ms) => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
await test('安静时段：非强制不投递；force 仍可手动试一次', async (h) => {
  seedOwner(h);
  h.purposeState.nextFireAt = 0;
  const quiet = await h.runPurpose({});
  assert.equal(quiet.ok, false);
  assert.equal(quiet.reason, 'quiet');
  assert.equal(h.calls.prompts.length, 0);
  const r = await h.runPurpose({ force: true });
  assert.equal(r.ok, true);
  assert.equal(h.calls.prompts.length, 1);
}, {
  config: {
    purpose: {
      quietStart: clockOf(Date.now() - 60 * 60 * 1000),
      quietEnd: clockOf(Date.now() + 60 * 60 * 1000),
    },
  },
});

await test('启动预热：不投递，但把人格/记忆/群聊素材变成 goals 写进状态', async (h) => {
  seedOwner(h);
  h.appendSocialV2Message('group:456', '群友', '那个养鱼游戏怎么玩啊', '那个养鱼游戏怎么玩啊', false, false, 'm3');
  await h.warmPurposeState();
  assert.ok(h.purposeState.goals.length >= 1, '预热后应有目标假设');
  assert.ok(h.purposeState.drives.connect >= 0, '预热后驱动应落盘');
  assert.ok(h.purposeState.observations.length >= 1, '预热后观察账本应有条目');
  assert.ok(h.purposeState.lastCandidateCount >= 1, '预热后应能算出候选');
  assert.equal(h.calls.prompts.length, 0, '预热不能投递');
});

await test('关掉总开关：非强制不投递；模式不对也不投递', async (h) => {
  seedOwner(h);
  h.cfg.purpose.enabled = false;
  const r = await h.runPurpose({});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'disabled');
  h.cfg.purpose.enabled = true;
  h.setMode('chat');
  const r2 = await h.runPurpose({});
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'mode');
});

await test('主动搭话走 cognize：真投递后落 state/purpose-feedback.json（等主人回应的认知快照）', async (h) => {
  seedOwner(h);
  const r = await h.runPurpose({ force: true });
  assert.equal(r.ok, true);
  assert.equal(r.delivered, true);
  const pendingFile = path.join(h.temp, 'state', 'purpose-feedback.json');
  assert.equal(fs.existsSync(pendingFile), true, '投递后必须留下本轮认知快照，否则反馈无处可挂');
  const pending = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
  assert.equal(pending.key, 'private:123');
  assert.ok(pending.runId, '快照要带 runId 才能追溯');
  assert.ok(pending.cognition && typeof pending.cognition === 'object', 'cognizeOutreach 必须真的跑过（harness 注入缺了这里就是 null）');
  assert.ok(String(pending.cognition.lean ?? '').length > 0, '认知结果至少有 lean');
  assert.equal(typeof pending.cognition.conclusion, 'object', 'conclusion 必须随快照留存');
});

await test('反馈入口接在主人回应上：源码里必须真的调 settleOutreachFeedback', async (h) => {
  const src = fs.readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8');
  assert.match(src, /if \(isOwner && kind === 'private'\) settleOutreachFeedback\(text\);/,
    '主人私聊回应 → 算好感 delta 的那一行不能丢');
  assert.match(src, /noteOutreachFeedback\(pending\.cognition,/, '必须把认知快照喂给 noteOutreachFeedback');
  assert.match(src, /import \{ cognizeOutreach, cooledFeedbackRecord, frustrationOf, noteOutreachFeedback \} from '\.\/outreach-cognition\.js\?rev=/,
    'import 必须带 rev（VM harness 靠它剥 import，裸写会被 rev-sync 判 drift）');
});

// ── [localpatch:purpose-cooled-wire] 3g：被晾三件套（规则判定 / 好感轻伤 / 沉淀记忆）──
const ownerPrivateEvent = (text) => ({
  post_type: 'message', message_type: 'private', user_id: 123, self_id: 1, message_id: 3000 + text.length,
  sender: { user_id: 123, nickname: '主人' },
  message: [{ type: 'text', data: { text } }],
});

await test('被晾：主人单字敷衍 → cooled，连冷 +1，排程走退避而不是 15 分钟重试', async (h) => {
  seedOwner(h);
  const r = await h.runPurpose({ force: true });
  assert.equal(r.ok, true);
  const sid = h.state.sessions['private:123'];
  h.notePurposeOutbound('private:123', ['主人，明天面试的事……']);
  h.notePurposeTurnEnded(sid, { reason: { kind: 'completed' }, text: '' }, true);
  assert.equal(h.purposeState.lastOutcome, 'sent');
  assert.equal(h.purposeState.coolStreak, 0);

  await h.handleIncoming('private', '123', ownerPrivateEvent('哦'), h.cfg);

  assert.equal(h.purposeState.lastOutcome, 'cooled', '单字敷衍算被晾');
  assert.equal(h.purposeState.coolStreak, 1, '冷落连击 +1');
  assert.ok(h.purposeState.nextFireAt > Date.now() + h.cfg.purpose.retryMs,
    `排程必须退避（${Math.round((h.purposeState.nextFireAt - Date.now()) / 60000)} 分钟），不能 15 分钟又来`);
  assert.equal(h.purposeState.history.at(-1).outcome, 'cooled', '历史里要能复盘这次被晾');
});

await test('被晾：有内容的回应 → 不判冷（连击保持清零）', async (h) => {
  seedOwner(h);
  await h.runPurpose({ force: true });
  const sid = h.state.sessions['private:123'];
  h.notePurposeOutbound('private:123', ['主人，明天面试的事……']);
  h.notePurposeTurnEnded(sid, { reason: { kind: 'completed' }, text: '' }, true);

  await h.handleIncoming('private', '123', ownerPrivateEvent('我在呢，刚忙完，面试有点慌'), h.cfg);

  assert.equal(h.purposeState.lastOutcome, 'sent', '理睬了就不该改判冷落');
  assert.equal(h.purposeState.coolStreak, 0);
});

await test('被晾：写卡走正式入库口子（ingest-record 接在插件动作上）', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8');
  const plugin = fs.readFileSync(path.join(ROOT, 'plugins/coreecho/lib/memory-card.js'), 'utf8');
  assert.match(src, /callPluginMemoryAction\('ingest-record'/, '桥接要调 ingest-record');
  assert.match(src, /purposeMemoryRecord\(\{ outcome: 'cooled'/, '记忆条目出自 purposeMemoryRecord');
  assert.match(src, /frustrationOf\(purposeState\.coolStreak\)/, '3g-A：挫败感要压 V_cur');
  assert.match(src, /cooledFeedbackRecord\(\{ now, coolStreak: streak, topic \}\)/, '3g-B：好感轻伤');
  assert.match(plugin, /action === 'ingest-record'/, '插件侧要真的接住 ingest-record');
  assert.match(plugin, /addMemoryRecord\(card, record, config, now\)/, '入库必须走 addMemoryRecord，不另造捷径');
});

await test('被晾：连续两枪时观察要跟着最新这枪走，同一次搭话只建一次', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8');
  // 早先写的是 `sent && !cooledCheck`：第一枪建了观察，第二枪就再也建不上——
  // 第二句要是被晾，永远没人判。现在无条件调用，靠 runId 去重。
  assert.match(src, /if \(sent\) startCoolWatch\(\);/, '发送端点：真发了就必须建观察');
  assert.match(src, /if \(outcome === 'sent'\) startCoolWatch\(run\);/, '回合收尾兜底同理');
  assert.match(src, /if \(cooledCheck\?\.runId === run\.runId\) return;/, '同一次搭话只建一次（streakBefore 取发送时的真值）');
});

console.log(`\n${failures ? 'FAILED' : 'OK'}（purpose wiring）`);
process.exitCode = failures ? 1 : 0;
