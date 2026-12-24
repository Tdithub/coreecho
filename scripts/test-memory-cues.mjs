#!/usr/bin/env node
// test-memory-cues.mjs — 开发侧 2026-12-11 任务 2/3/4 的回归钉子。
//
// 三件事，共同点都是「该说一句的时候说一句，其余时候闭嘴」：
//   任务 2 会话收尾 → sessionCloseReviewCue（挂在 closeConversationV2，不是 preSleep）
//   任务 3 跨天     → dayRolloverDiaryCue（按天补漏，同一天只提一次）
//   任务 4 记忆钩子 → composeAnchorLines 并行进 review 档 + anchorDensityDigest 记一行
//
// 为什么要这些钉子：三个都是「判据在 core、接线在 bridge」。core 侧写对但没接线，
// 表现和「判据说不用提」一模一样——都是提示词里没有那行字，日志里也没有原因。
// 所以每个都断言两件事：① core 判据对；② 接线确实存在（读源码断言调用点）。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { renderNotes } from '../plugins/coreecho-plus/host/notes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOUR = 3_600_000;
const BRIDGE = fs.readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8');
const NOTES = fs.readFileSync(path.join(ROOT, 'plugins/coreecho-plus/host/notes.js'), 'utf8');

// ── 任务 2：会话收尾提示 ──
test('sessionCloseReviewCue：每次收尾都提；只有写过/没收尾才不提（不限频）', async () => {
  const m = await import('../src/review-anchor.js');
  const now = Date.now();
  const base = { closedAt: now, lastReviewAt: now - 2 * HOUR, now };
  const yes = m.sessionCloseReviewCue(base);
  assert.equal(yes.cue, true);
  assert.equal(yes.reason, 'session-closed');
  assert.match(yes.line, /这段聊完了/);
  // 不列条目：提示语里不能出现「今天聊了什么」这类布置作业的写法
  assert.doesNotMatch(yes.line, /今天聊了|明白了什么|没说出口/);

  assert.equal(m.sessionCloseReviewCue({ ...base, lastReviewAt: now }).reason, 'already-reviewed');
  // 旧字段不再拦人：两次收尾挨得很近、今天已提示很多次，下一次照样提
  assert.equal(m.sessionCloseReviewCue({ ...base, lastCueAt: now - 60_000, cuesToday: 99 }).reason, 'session-closed');
  assert.equal(m.sessionCloseReviewCue({ ...base, closedAt: 0 }).reason, 'no-close');
});

test('接线：静默满 10 分钟挂记忆锚点提示；写/不写分岔接好，提示只摆一次', async () => {
  const at = BRIDGE.indexOf('function closeConversationV2(');
  assert.ok(at > 0, '找不到 closeConversationV2');
  const body = BRIDGE.slice(at, BRIDGE.indexOf('\n  }\n', at));
  // [localpatch:memory-hold] 2026-12-19 用户改：收尾不再立刻 arm；先静默缓冲 10 分钟，
  // 没人说话、原文写进 memory-inbox 时由 flushMemoryHoldV2 统一 arm 并唤醒（memory-idle）。
  assert.doesNotMatch(body, /armReviewCueV2\(/, '收尾接口不能立刻 arm 整理提示（要先过 10 分钟静默缓冲）');

  const flush = BRIDGE.indexOf('function flushMemoryHoldV2(');
  assert.ok(flush > 0, '找不到 flushMemoryHoldV2');
  const flushBody = BRIDGE.slice(flush, BRIDGE.indexOf('function saveSocialV2State(', flush));
  assert.match(flushBody, /armReviewCueV2\(key, st, last, prevCursor\)/, '静默到点必须 arm 记忆锚点提示（带上一回游标）');
  assert.match(flushBody, /if \(isMemoryChoicePendingV2\(st\)\) return/, '上一段分岔没落定时不能开下一段');
  assert.match(flushBody, /st\.memoryChoiceAt = now/, '挂上提示后要进入等她写/不写的分岔');
  assert.match(flushBody, /st\.memoryChoiceRaw = pending/, '原文要先冻结在分岔缓冲里，不能提前进感时');
  assert.match(flushBody, /scheduleWakeV2\(key, 'memory-idle'\)/, '记忆锚点提示挂上后必须用 memory-idle 唤醒一次');
  assert.doesNotMatch(flushBody, /appendMemoryInboxEvent\(MEMORY_CARD_PATHS/, '还没落定写/不写，flush 不能写进 inbox');

  const writeOrd = BRIDGE.indexOf('function writeOrdinaryMemoryV2(');
  assert.ok(writeOrd > 0, '找不到 writeOrdinaryMemoryV2');
  const writeBody = BRIDGE.slice(writeOrd, BRIDGE.indexOf('function resolveMemoryChoiceV2(', writeOrd));
  assert.match(writeBody, /appendMemoryInboxEvent\(MEMORY_CARD_PATHS, payload\)/, '没写印象的原文才进普通记忆 inbox');
  assert.match(writeBody, /st\.pendingMemory = failed\.concat/, '写盘失败要把原文留在缓冲里，不能丢');
  assert.match(writeBody, /scheduleMemoryHoldTimerV2\(key\)/, '写盘失败要重排定时器');
  assert.match(writeBody, /callPluginMemoryAction\('maintain'\)/, '落进 inbox 后要立刻请插件摄取一次，不等下一个 tick');

  const res = BRIDGE.indexOf('function resolveMemoryChoiceV2(');
  assert.ok(res > 0, '找不到 resolveMemoryChoiceV2');
  const resBody = BRIDGE.slice(res, BRIDGE.indexOf('function maybeResolveMemoryChoiceAtTurnEndV2(', res));
  assert.match(resBody, /if \(!written\)/, '只有没写才走普通记忆');
  assert.match(resBody, /writeOrdinaryMemoryV2\(key, st, raw, 'choice'\)/, '没写：冻结原文进普通记忆');
  assert.doesNotMatch(resBody, /appendMemoryInboxEvent\(MEMORY_CARD_PATHS/, '写了就整段不进 inbox，不能在分岔里直接写');
  assert.match(resBody, /clearReviewChoiceV2\(key, st\)/, '分岔落定要清掉冻结原文和一次性提示');
  const clearAt = BRIDGE.indexOf('function clearReviewChoiceV2(');
  assert.ok(clearAt > 0, '找不到 clearReviewChoiceV2');
  const clearBody = BRIDGE.slice(clearAt, BRIDGE.indexOf('\n  }\n', clearAt));
  assert.match(clearBody, /st\.reviewCueAt = 0/, '分岔落定后一次性提示退休');
  assert.match(BRIDGE, /if \(!resultError && key && currentMode === 'reserved2' && isReviewWriteToolName\(toolName\)\)/, 'review_write 成功要落定分岔');
  assert.match(BRIDGE, /resolveMemoryChoiceV2\(key, st, \{ written: true, reason: 'review-write' \}\)/, '工具结果接写分岔');
  assert.match(BRIDGE, /maybeResolveMemoryChoiceAtTurnEndV2\(key\)/, '回合结束按没写落定');
  assert.match(BRIDGE, /const MEMORY_HOLD_DEFAULT_MS = 10 \* 60 \* 1000/, '静默阈值默认 10 分钟');
  assert.match(BRIDGE, /pendingMemory: \(Array\.isArray\(val\.pendingMemory\)/, '没入库的缓冲要跨重启读回');
  assert.match(BRIDGE, /pendingMemory: Array\.isArray\(st\.pendingMemory\)/, '没入库的缓冲要落盘');
  assert.match(BRIDGE, /memoryChoiceAt: Number\(val\.memoryChoiceAt\) \|\| 0/, '分岔状态要跨重启读回');
  assert.match(BRIDGE, /memoryChoiceRaw: \(Array\.isArray\(val\.memoryChoiceRaw\)/, '冻结原文要读回');
  assert.match(BRIDGE, /memoryChoiceRaw: Array\.isArray\(st\.memoryChoiceRaw\)/, '冻结原文要落盘');
  assert.match(BRIDGE, /scheduleMemoryHoldTimerV2\(key\);\s*\n\s*\/\/ 重启后从已持久化的消息/, '加载会话后要重新挂上静默定时器');
  assert.match(BRIDGE, /clearSocialV2Timers\(key, \{ keepMemoryHold: true \}\)/, '退役会话不能把未入库的静默缓冲定时器一起清掉');

  const fn = BRIDGE.indexOf('function reviewCuePromptLine(');
  assert.ok(fn > 0, '找不到 reviewCuePromptLine');
  const fnBody = BRIDGE.slice(fn, BRIDGE.indexOf('\n}\n', fn));
  assert.match(fnBody, /reviewCueShownAt = at/, '摆过一次要记 shownAt，否则每次唤醒都念一遍');

  // [localpatch:review-cue-cfg] armReviewCueV2 是顶层函数，够不着 main() 里那份 cfg。
  // 2026-12-15 真机四次收尾全抛 ReferenceError（cfg is not defined），提示一次都没挂上。
  const arm = BRIDGE.indexOf('function armReviewCueV2(');
  assert.ok(arm > 0, '找不到 armReviewCueV2');
  // 切到函数自己的闭合括号为止。arm 后面紧跟的几个顶层函数之间没有 `\n}\n`
  // （注释隔开），用那个边界会把后面文件里别处的 cfg.review 也包进来。
  const armBody = BRIDGE.slice(arm, BRIDGE.indexOf('function reviewCuePromptLine(', arm));
  assert.doesNotMatch(armBody, /\bcfg\.review\b/, '顶层函数不能读 main() 里的 cfg.review');
  assert.match(armBody, /readUnifiedReviewConfig\(\)/, 'review 段要在顶层自己读');

  // [localpatch:review-cue-scope] 2026-12-17 真机起每次收尾都抛
  // 「readReviewPagesForHooks is not defined」：armReviewCueV2 是模块级函数，
  // 但读页函数还在 main() 里（:12449），够不着——和 diary-cue 同一个坑。
  // 钉两条：① arm 调的是模块级那份；② 全文件只有一处定义，模块作用域在 arm 之前。
  assert.match(armBody, /readReviewPagesForHooks\(\)/, 'arm 必须读整理稿页算 lastReviewAt');
  // [2026-12-19 用户纠正] 不再挑候选：本次收尾带的是上一回收尾之后、这一回收尾之前的全部对话。
  // 主来源是 reviewDialogue 整段缓冲（不随 recentMessages 的 100 条窗口截断），
  // recentMessages 只做部署前已开始那一段的兜底；两者按时间/发送人/文字去重后切。
  assert.match(armBody, /formatReviewTranscript\(dialogue, \{ since: prevClosedAt \}\)/, '必须按上一回收尾时间切出整段对话');
  assert.match(armBody, /st\.reviewCueTranscript = transcript/, '整段对话要随提示一起存下');
  assert.match(armBody, /st\.reviewDialogue = \[\]/, '收尾读完清空本段缓冲');
  assert.equal((BRIDGE.match(/(?<!function )rememberReviewDialogueV2\(st, (msg|entry)\)/g) || []).length, 4,
    '入站、拍一拍、文字回复、语音四个写入口都要记进整段缓冲');
  assert.equal((BRIDGE.match(/noteMemoryActivityV2\(key, st\)/g) || []).length, 5,
    '入站、拍一拍、文字回复（recordSent）、语音、队列五处活动都要把静默计时归零');
  assert.match(BRIDGE, /'memory-idle'/g, 'WAKE_PRIORITY / TIMER_WAKE_REASONS / replay / 唤醒调度要接 memory-idle');
  assert.match(BRIDGE, /queueMemoryInboxEventV2\(conversationKey, \{/, 'recordMemoryInboxEvent 必须先入静默缓冲，不能直接写 inbox');
  assert.match(BRIDGE, /queueMemoryInboxEventV2\(key, \{/, 'recordSelfMemoryEvent 必须先入静默缓冲，不能直接写 inbox');
  assert.doesNotMatch(armBody, /cuesToday|reviewCueDay|lastCueAt/, '旧的时间配额字段不能再影响提示');
  const defs = [...BRIDGE.matchAll(/function readReviewPagesForHooks\s*\(/g)].map((m) => m.index);
  assert.equal(defs.length, 1, 'readReviewPagesForHooks 只能有一处定义（别再在 main() 里留同名版本）');
  assert.ok(defs[0] < arm, '定义必须在 armReviewCueV2 之前（模块作用域，main 之外）');
  const mainAt = BRIDGE.indexOf('async function main(');
  assert.ok(mainAt > defs[0], '定义必须在 main() 之外，否则模块级 arm 仍够不着');
});

// ── 任务 3：跨天补写日记 ──
test('dayRolloverDiaryCue：昨天空着就提，且带她自己写过的标题当线索', async () => {
  const m = await import('../src/self-memory.js');
  const now = new Date(2026, 11, 24, 1, 15).getTime();
  const yesterday = new Date(2026, 11, 23, 12);
  const p = (n) => String(n).padStart(2, '0');
  const yKey = `${yesterday.getFullYear()}-${p(yesterday.getMonth() + 1)}-${p(yesterday.getDate())}`;
  const pages = [{ title: '修电脑那晚', createdAt: yesterday.toISOString() }];

  const yes = m.dayRolloverDiaryCue({ now, entries: [], pages });
  assert.equal(yes.cue, true);
  assert.equal(yes.reason, 'missing-day');
  assert.equal(yes.day, yKey);
  assert.deepEqual(yes.hints, ['修电脑那晚']);
  assert.match(yes.line, /还空着/);
  // 不是任务：提示语不能变成「请写一篇日记」
  assert.doesNotMatch(yes.line, /请写|必须写|今天要写/);

  // 写过了就不提
  const entries = [{ at: yesterday.toISOString(), text: '那天的事' }];
  assert.equal(m.dayRolloverDiaryCue({ now, entries, pages }).reason, 'all-written');
  // 同一天提过一次就不再提
  assert.equal(m.dayRolloverDiaryCue({ now, entries: [], pages, lastCueAt: now - HOUR }).reason, 'already-cued-today');
});

test('接线：跨天提示进提示词，且按天记 diaryCueDay 防重复', async () => {
  const fn = BRIDGE.indexOf('function diaryRolloverCueLine(');
  assert.ok(fn > 0, '找不到 diaryRolloverCueLine');
  // 切函数体：用「下一个顶层 function」当右边界——里面还有嵌套花括号，
  // 拿 '\n}\n' 当边界会切歪（第一版就这样，断言读到了别的函数的代码）。
  const nextFn = BRIDGE.indexOf('\nfunction ', fn + 10);
  const fnBody = BRIDGE.slice(fn, nextFn > 0 ? nextFn : fn + 3000);
  assert.match(fnBody, /diaryCueDay === day/, '同一天必须短路，否则每次唤醒都念');
  assert.match(fnBody, /dayRolloverDiaryCue\(/, '判据必须走 core');
  // [2026-12-11 真机] 第一版这里调了 main() 作用域里的 readReviewPagesForHooks，
  //   模块级函数看不见它 → ReferenceError 被 catch 咽成「[diary-cue] 跳过」，
  //   和「今天不用补」长得一模一样。模块级只能调模块级。
  assert.doesNotMatch(fnBody, /readReviewPagesForHooks\(/, '模块级函数不能调 main() 作用域里的东西（会被 catch 咽掉）');
  assert.match(fnBody, /readReviewPagesForDigest\(/, '要用模块作用域那份读页');
  assert.match(BRIDGE, /\+ pendingLine \+ reviewCueLine \+ diaryCueLine;/, '两条提示都要进 base 拼装');
});

// ── 任务 4：记忆钩子并行跑 ──
test('composeAnchorLines：记忆与记忆锚点各出一行，来源可分辨', async () => {
  const m = await import('../src/review-anchor.js');
  const now = Date.now();
  const out = m.composeAnchorLines({
    pages: [{ title: '修电脑那晚', at: now - 2 * HOUR }],
    records: [{
      id: 'mem-1', text: '撑不住了，想睡一会儿', weight: 1.4, stage: 'staging',
      createdAt: new Date(now - HOUR).toISOString(), conversationKey: 'private:10001',
    }],
    now,
  });
  assert.ok(out.lines.length >= 1, '钩子行不该为空');
  const joined = out.lines.join('\n');
  assert.match(joined, /【记忆锚点】/, '锚点页兜底走「记忆锚点」分组');
  assert.match(joined, /（记忆锚点）/, '锚点页来源标「记忆锚点」');
  assert.ok(!joined.includes('【我写下的印象】'), '旧分组名不该再出现');
  assert.ok(!joined.includes('原文'), '不再贴「原文」标签——锚点直接给原话本身');
  assert.match(joined, /撑不住了/, '记忆行是原文开头，不是系统编的标题');
  assert.ok(out.chars > 0 && out.chars <= 1200, '受 maxChars 预算约束');
  // 太轻的事不进索引
  const light = m.composeAnchorLines({
    records: [{ id: 'x', text: '随手一句', weight: 0.1, stage: 'staging', createdAt: new Date(now).toISOString() }],
    now,
  });
  assert.equal(light.lines.length, 0, 'W 低于 minWeight 不该占一行');
});

test('anchorDensityDigest：密度行可读，太多太少都报', async () => {
  const m = await import('../src/review-anchor.js');
  // 2026-12-11 真机校准后：判据改为只限原文钩子 records ≤ 16；整理稿不占上限
  const few = m.anchorDensityDigest({ lines: ['· 12-09 一件'], chars: 12, used: { pages: 1, records: 0 }, omitted: 0 });
  assert.match(few.line, /^\[anchors\] lines=1 content=1/);
  assert.equal(few.over, true, '只有 1 行 = 太少，要报');
  const many = m.anchorDensityDigest({
    lines: Array.from({ length: 60 }, (_, i) => `· 12-09 第${i}件`),
    chars: 900, used: { pages: 0, records: 60 }, omitted: 0,
  });
  assert.equal(many.over, true, '60 行 = 太多，要报');
  const good = m.anchorDensityDigest({
    lines: Array.from({ length: 20 }, (_, i) => `· 12-09 第${i}件`),
    chars: 400, used: { pages: 5, records: 15 }, omitted: 3,
  });
  assert.equal(good.over, false, 'records 15 ≤ 16，在判据区间内');
});

test('接线：记忆索引只有一个出生地（notes），桥接不再自己拼', async () => {
  // [2026-12-11 全局统一] 用户原话「都分开吧，全局统一，要不每个都得改」：
  //   两个块（记忆锚点/【这几件还记得】）此前各写一份（桥接一份 + notes 一份），
  //   真机后果就是「群里没有记忆锚点」——那份只在 notes 里生成，而 QQ 群不走全局段。
  //   [2026-12-19 v45] 记忆锚点改成短时记忆里的普通记录、由记忆卡注入；notes 只在 DSH 全局段
  //   给未同步的锚点页兜底，QQ 场景不再重复。桥接侧旧候选清单（reviewPromptBlock）已删。
  assert.ok(!BRIDGE.includes('function reviewPromptBlock('), '桥接不该再有「今天还可以留的」候选块');
  assert.doesNotMatch(BRIDGE, /reviewPromptBlock\(\{/, '桥接不该再调候选块');
  assert.match(BRIDGE, /renderNotes\(\{/, 'notes 在唤醒提示词里必须被调用（QQ 场景靠它，不是靠全局段）');

  // 出生地断言：notes 里既算两块又打密度行
  assert.match(NOTES, /composeAnchorLines\(/, '两块由 notes 一处生成');
  assert.match(NOTES, /anchorDensityDigest\(/, '密度行跟着出生地打');

  // 行为断言：QQ 场景锚点归记忆卡、notes 不再重复；DSH 全局段仍保留未同步锚点页的兜底。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-idx-'));
  try {
    fs.writeFileSync(path.join(dir, 'review-pages.json'), JSON.stringify({
      pages: [{ id: 'rv-1', title: '修电脑那晚', body: '正文不该出现', createdAt: new Date().toISOString() }],
    }), 'utf8');
    fs.writeFileSync(path.join(dir, 'memory-card.json'), JSON.stringify({
      records: [{
        id: 'mem_1', text: '他说桥接是他自己的事，叫我别管', stage: 'staging', weight: 2.5,
        at: Date.now() - 3600_000, platform: 'qq', conversationKey: 'private:1',
      }, {
        id: 'mem_anchor_1', source: 'review-anchor', kind: 'review-anchor', sourceId: 'rv-1',
        title: '修电脑那晚', text: '修电脑那晚', stage: 'staging', weight: 2.2,
        createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(),
        private: false, isPrivate: false,
      }],
    }), 'utf8');
    const out = renderNotes({ memoryDir: dir, reviewConfig: { enabled: true }, scene: 'qq-group', now: Date.now() });
    assert.equal(out.split('【记忆锚点】').length - 1, 0, 'QQ 场景锚点走记忆卡，notes 不重复');
    assert.equal(out.split('【这几件还记得】').length - 1, 1, '钩子块只一份（群里也给）');
    assert.ok(out.includes('他说桥接是他自己的事'));
    assert.ok(!out.includes('正文不该出现'), '提醒：这里验证的是 notes；记忆卡同样只拿标题');
    const dsh = renderNotes({ memoryDir: dir, reviewConfig: { enabled: true }, scene: 'dsh', now: Date.now() });
    assert.equal(dsh.split('【记忆锚点】').length - 1, 1, 'DSH 全局段保留未同步锚点页兜底且只一份');
    assert.ok(dsh.includes('修电脑那晚'));
    assert.ok(!dsh.includes('正文不该出现'), '进提示词的只有标题，锚点正文一个字都不进');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
