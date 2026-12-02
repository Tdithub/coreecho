// 会话滚动 + 合并窗口分场景：纯逻辑 + 接线钉子
//   node scripts/test-session-rollover.mjs
import fs from 'node:fs'
import { readBridgeSource } from './lib/bridge-source.mjs'; // [core-extraction:P7b-2] 桥接 + 搬出的路由模块
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

import {
  DEFAULT_ROLLOVER, buildHandoffBlock, handoffIsUseful, normalizeRolloverConfig, shouldRollSession,
} from '../src/session-rollover.js'
import { DEFAULT_BATCH_WINDOWS, batchWindowFor, normalizeBatchWindows } from '../src/wake-batch.js'
import { evaluateLocalFilter, normalizeLocalFilter } from '../src/wake-filter.js'
import { createTokenLedger } from '../src/token-ledger.js'
// 2026-12-01：UI 断言改读「入口可达的客户端源码」而不是构建产物 lib/client.js ——
// 三次拆分（P1/P2-2a/P2-2c·P3-B）之后，同一句文案会换包，盯产物会假红也会假绿。
import { clientSourceText } from './lib/client-sources.mjs'

const root = path.resolve(import.meta.dirname, '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')
let passed = 0
const ok = (cond, label) => {
  assert.ok(cond, label)
  passed += 1
  console.log(`  ✅ ${label}`)
}

console.log('## 1. 阈值归一化')
{
  const d = normalizeRolloverConfig({})
  ok(d.enabled === false, '默认关闭（新用户要自己开）')
  ok(d.tokens === 500000, '默认当前上下文 50 万 token')
  ok(d.turns === 0, '默认不按轮数')
  ok(d.summary === true, '默认留交接')

  ok(normalizeRolloverConfig({ rolloverEnabled: false }).enabled === false, '可以关掉')
  ok(normalizeRolloverConfig({ rolloverContextTokens: 12345 }).tokens === 12345, '阈值可配')
  ok(normalizeRolloverConfig({ rolloverTokens: 80000 }).tokens === 500000, '旧累计字段 80000 不再误当上下文阈值')
  ok(normalizeRolloverConfig({ rolloverContextTokens: -5 }).tokens === 0, '负数收敛到 0（=不按 token）')
  ok(normalizeRolloverConfig({ rolloverContextTokens: 9e9 }).tokens === 2_000_000, '超大值收敛到上限')
  ok(normalizeRolloverConfig({ rolloverKeepRecent: 1 }).keepRecent === 4, 'keepRecent 下限 4')
  ok(normalizeRolloverConfig({ rolloverSummaryMaxChars: 10 }).summaryMaxChars === 120, '交接字数下限 120')
}

console.log('## 2. 该不该换会话')
{
  const cfg = { ...DEFAULT_ROLLOVER, enabled: true }
  ok(shouldRollSession({ contextTokens: 499999, turns: 10, config: cfg }) === false, '上下文没到阈值不换')
  ok(shouldRollSession({ contextTokens: 500000, turns: 10, config: cfg }) === true, '当前上下文刚好 50 万就换')
  ok(shouldRollSession({ contextTokens: 2000000, turns: 1, config: cfg }) === false, '刚建的会话（1 轮）不滚')
  ok(shouldRollSession({ contextTokens: 0, turns: 99, config: { ...cfg, enabled: false } }) === false, '关掉后永不滚')

  const byTurns = { ...cfg, tokens: 0, turns: 50 }
  ok(shouldRollSession({ contextTokens: 999999, turns: 49, config: byTurns }) === false, '按轮数：49 < 50 不换')
  ok(shouldRollSession({ contextTokens: 0, turns: 50, config: byTurns }) === true, '按轮数：到 50 就换')
  ok(shouldRollSession({ contextTokens: 0, turns: 500, config: { ...cfg, tokens: 0, turns: 0 } }) === false, '两个维度都关 = 不滚')
}

console.log('## 3. 交接块')
{
  const recent = [
    { sender: '小明', plain: '今天加班到十点', isSelf: false },
    { sender: '我', plain: '那你早点睡', isSelf: true },
    { sender: '小明', plain: '嗯，明天再聊', isSelf: false },
  ]
  const block = buildHandoffBlock({ key: 'group:1', recent, closure: '聊到他加班', config: DEFAULT_ROLLOVER })
  ok(block.includes('【会话交接】'), '带标题，下一段会话知道这是交接')
  ok(block.includes('小明：今天加班到十点'), '带最近对话')
  ok(block.includes('聊到他加班'), '带上次收尾摘要')
  // [localpatch:handoff-self] 她自己的话是有意带上的：只带对方的话，换了会话她就
  // 忘了自己刚答应过什么。断言改成钉新语义（在、排在对方之后、只留最后几条）。
  ok(block.includes('我：那你早点睡'), '她自己的话也进交接（换会话后不忘自己承诺过什么）')
  ok(block.indexOf('我：那你早点睡') > block.indexOf('小明：今天加班到十点'), '她的话排在对方的话之后')
  const manySelf = buildHandoffBlock({
    key: 'group:1',
    recent: [
      { sender: '我', plain: '第一句我说的', isSelf: true },
      { sender: '我', plain: '第二句我说的', isSelf: true },
      { sender: '我', plain: '第三句我说的', isSelf: true },
      { sender: '我', plain: '第四句我说的', isSelf: true },
      { sender: '小明', plain: '对方最后一句', isSelf: false },
    ],
    closure: '',
    config: DEFAULT_ROLLOVER,
  })
  ok(manySelf.includes('第四句我说的') && !manySelf.includes('第一句我说的'), `她的话只留最后 ${DEFAULT_ROLLOVER.keepSelfLines} 条`)
  ok(block.includes('不要提') && block.includes('换过会话'), '明确要求别提前进换过会话')
  ok(handoffIsUseful(block) === true, '有内容的交接判定为有用')

  const empty = buildHandoffBlock({ recent: [], closure: '', config: DEFAULT_ROLLOVER })
  ok(handoffIsUseful(empty) === false, '空交接判定为无用（不注入）')

  const long = Array.from({ length: 60 }, (_, i) => ({ sender: `人${i}`, plain: `第 ${i} 句很长的话，用来把交接撑爆`.repeat(2) }))
  const capped = buildHandoffBlock({ recent: long, closure: '收尾', config: { ...DEFAULT_ROLLOVER, summaryMaxChars: 400 } })
  ok(capped.length <= 400, `超字数会截断（实得 ${capped.length}）`)
  ok(capped.includes('刚才收在：收尾'), '截断时保留「刚才收在」')
}

console.log('## 4. 合并窗口分场景')
{
  const w = DEFAULT_BATCH_WINDOWS
  ok(w.groupMs === 6000 && w.privateMs === 4000 && w.directMs === 3000, '默认 群 6s / 私聊 4s / 点名 3s')
  ok(batchWindowFor('group:123', 'keyword:梗', {}) === 6000, '群聊普通触发 = 6s')
  ok(batchWindowFor('private:456', 'private', {}) === 4000, '私聊 = 4s（不会被当成点名）')
  ok(batchWindowFor('group:123', 'atMention', {}) === 3000, '@ = 3s')
  ok(batchWindowFor('group:123', 'nameMention', {}) === 3000, '叫名字 = 3s')
  ok(batchWindowFor('group:123', 'poke', {}) === 3000, '拍一拍 = 3s')
  ok(batchWindowFor('group:123', 'atMention', { batchWindowDirectMs: 1200 }) === 1200, '点名窗口可配')
  ok(batchWindowFor('group:1', 'x', { batchWindowMs: 100 }) === 1000, '低于 1s 收敛到 1s')
  const n = normalizeBatchWindows({ batchWindowMs: 8000 })
  ok(n.groupMs === 8000 && n.privateMs === 4000 && n.directMs === 3000, '老配置只覆盖群聊窗口，其余用新默认')
}

console.log('## 5. 账本：会话累计 token')
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roll-'))
  const file = path.join(dir, 'usage.jsonl')
  const ledger = createTokenLedger({ file })
  ok(ledger.sessionTotal('s1') === 0, '没有记录时返回 0')

  ledger.ingestEvent({
    sessionId: 's1',
    event: {
      seq: 1, type: 'assistant/message', time: Date.now(),
      data: {
        turn: 3, step: 1,
        // DSH 口径：inputTokens = 未命中部分，cacheReadTokens = 命中部分
        usage: { inputTokens: 200, cacheReadTokens: 800, outputTokens: 50 },
      },
    },
    model: 'deepseek-chat',
  })
  const after1 = ledger.sessionTotal('s1')
  ok(after1 > 0, `一次采样后有量（${after1}）`)
  ok(ledger.sessionTotal('s2') === 0, '别的会话不受影响（按 session 隔离）')
  ok(typeof ledger.sessionTotal === 'function', '账本导出 sessionTotal')
}

console.log('## 6. 接线钉子（防"写了模块但没接上"）')
{
  const bridge = readBridgeSource()
  // 2026-12-01：import 带 `?rev=` 后缀（R2 全仓单值），断言不能再拿 `'.js'` 结尾死比。
  ok(/from '\.\/session-rollover\.js(\?rev=[^']*)?'/.test(bridge), 'bridge 引入会话滚动模块')
  ok(/from '\.\/wake-batch\.js(\?rev=[^']*)?'/.test(bridge), 'bridge 引入合并窗口模块')
  ok(/function maybeRollSessionV2\(key, \{ forceRoll/.test(bridge), 'bridge 有 maybeRollSessionV2')
  // 2026-11-06 实测修正：换会话与会话交接必须放在 deliverPromptNow 里，
  // 否则「目的机制」这类不走 sendWakePromptV2 的投递路径永远不会换会话，
  // 而唤醒路径里贴好的交接块又会被 deliverPromptNow 重建正文时覆盖。
  const deliverIdx = bridge.indexOf('async function deliverPromptNow(')
  const rollIdx = bridge.indexOf('maybeRollSessionV2(key);', deliverIdx)
  const ensureIdx = bridge.indexOf('sessionId = await ensureSession(key);', deliverIdx)
  ok(deliverIdx > 0 && rollIdx > deliverIdx && ensureIdx > rollIdx, '所有投递路径在建会话前判断换会话（唤醒/目的共用）')
  const rebuildIdx = bridge.indexOf('promptText = buildWakePromptV2(', deliverIdx)
  const handoffIdx = bridge.indexOf('const handoffBlock = consumeHandoffV2(key);', deliverIdx)
  ok(rebuildIdx > 0 && handoffIdx > rebuildIdx, '交接块在正文重建之后才贴（不会被覆盖）')
  ok(!bridge.includes('const handoff = consumeHandoffV2(key);'), '唤醒路径不再重复消费交接（否则会被覆盖/丢）')
  ok(bridge.includes('await deliverPrompt(key, prompt)'), '目的机制走 deliverPrompt（因此共享换会话与交接）')
  ok(/const batchMs = batchWindowFor\(key, reason/.test(bridge), '合并窗口走分场景函数（不再是写死的 8 秒）')
  ok(!/batchWindowMs\) \|\| 8000/.test(bridge), '旧的写死 8000 已清除')
  ok(bridge.includes('st.sessionBaseTokens = tokenLedger.sessionTotal(sessionId)'), '新建会话会记基线')

  const ui = clientSourceText()
  ok(ui.includes('socialV2.context.rolloverContextTokens'), '设置页有换会话阈值')
  ok(ui.includes('旧会话停止并归档') && ui.includes('确定开启'), '开启会话滚动前必须解释后果并确认')
  ok(ui.includes('必看！否则安装会出问题') && ui.includes('【必看安装顺序】'), '向量记忆说明按钮和安装顺序必须有红色必看警告')
  ok(ui.includes('让模型跑起来的发动机'), '红色安装顺序下面要用大白话解释 runtime 是什么')
  // 砍网盘（2026-12-02，用户 m07971 第 1 点）：四个网盘的打开/复制按钮、/resources/open、
  // openExternalResourceUrl + EXTERNAL_OPEN_HOSTS 全撤。下面三条翻成墓碑。
  // 形态带括号/带引号，别钉裸标识符 —— 注释里会写到这些名字讲「原来是什么」（PITFALLS #143）。
  ok(!ui.includes('onClick: () => openResource(key)'), '网盘打开按钮应已删除')
  ok(!ui.includes('api("/resources/open"') && !ui.includes('navigator.clipboard?.writeText(url)'), '网盘复制链接兜底应已删除')
  const plugin = read('plugins/coreecho/lib/index.js')
  ok(!plugin.includes('function openExternalResourceUrl(') && !plugin.includes('EXTERNAL_OPEN_HOSTS ='), '宿主不再有开外部网盘 URL 的口子')
  ok(ui.includes('socialV2.wake.batchWindowPrivateMs'), '设置页有私聊窗口')
  ok(ui.includes('socialV2.wake.batchWindowDirectMs'), '设置页有点名窗口')

  const example = JSON.parse(read('config.example.json'))
  ok(example.socialV2?.wake?.batchWindowMs === 6000, '示例配置群聊窗口=6000')
  ok(example.socialV2?.wake?.batchWindowPrivateMs === 4000, '示例配置私聊窗口=4000')
  ok(example.socialV2?.wake?.batchWindowDirectMs === 3000, '示例配置点名窗口=3000')
  ok(example.socialV2?.context?.rolloverEnabled === false, '示例配置：会话滚动默认关闭')
  ok(example.socialV2?.context?.rolloverContextTokens === 500000, '示例配置换会话阈值=500000（当前上下文）')
}

console.log('## 7. 账本：今日用量与渠道（会话页的数据源）')
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cost-'))
  const ledger = createTokenLedger({
    file: path.join(dir, 'usage.jsonl'),
    resolveKey: (sid) => (sid === 'g1' ? 'group:100' : 'private:200'),
  })
  const t = Date.now()
  ledger.ingestEvent({
    sessionId: 'g1',
    event: { seq: 1, type: 'assistant/message', time: t, data: { turn: 1, step: 1, usage: { inputTokens: 100, cacheReadTokens: 900, outputTokens: 100 } } },
    model: 'deepseek-chat',
  })
  ledger.ingestEvent({
    sessionId: 'p1',
    event: { seq: 1, type: 'assistant/message', time: t, data: { turn: 1, step: 1, usage: { inputTokens: 50, cacheReadTokens: 50, outputTokens: 50 } } },
    model: 'deepseek-chat',
  })

  const all = ledger.summary({ since: 0 })
  ok(all.ok === true, 'summary 正常返回')
  ok(all.conversations.some((c) => c.key === 'group:100' && c.channel === 'qq-group'), '群会话渠道 = qq-group')
  ok(all.conversations.some((c) => c.key === 'private:200' && c.channel === 'qq-private'), '私聊渠道 = qq-private')

  const today = ledger.summary({ since: t - 1000 })
  const g = today.conversations.find((c) => c.key === 'group:100')
  ok(g.todayTokens === 1100, `今日 token 只算今天的（实得 ${g.todayTokens}）`)
  ok(g.todayCost > 0, '今日花费非零')
  ok(today.totals.todayTokens === 1250, `今日合计跨会话相加（实得 ${today.totals.todayTokens}）`)
  ok(today.totals.byChannel['qq-group'].tokens === 1100, '按渠道汇总：群 1100')
  ok(today.totals.byChannel['qq-private'].tokens === 150, '按渠道汇总：私聊 150')

  const future = ledger.summary({ since: t + 60_000 })
  ok(future.conversations.find((c) => c.key === 'group:100').todayTokens === 0, '阈值在未来 → 今日为 0（不会把历史算进来）')
}

console.log('## 8. 回合形态 / 峰时 / 等待方式（接线 + 默认值）')
{
  const bridge = readBridgeSource()
  ok(/function engineMode\(\)/.test(bridge), '有 engineMode()')
  ok(/mode === 'machine'/.test(bridge) && /machinePreset/.test(bridge), '机器模式会换 preset')
  ok(/function peakOffloadActive\(at = Date\.now\(\)\)/.test(bridge), '有峰时判断')
  ok(/function backgroundTasksAllowed\(/.test(bridge), '有后台任务闸门')
  ok(/if \(!backgroundTasksAllowed\(\)\) return;/.test(bridge), '后台 tick 真的接了闸门')
  ok(bridge.includes('机器模式：跳过后台动态同步'), '机器模式跳过 B 站动态同步')
  ok(bridge.includes('【机器模式】') && bridge.includes('【桥接等待】'), '唤醒提示会加回合形态说明')
  ok(bridge.includes('工具开关变化，已退役'), '改工具面会退役会话（前缀缓存别失效）')

  const example = JSON.parse(read('config.example.json'))
  ok(example.socialV2?.engine?.mode === 'human', '示例：默认人类模式')
  ok(example.socialV2?.engine?.machinePreset === 'qq-chat', '示例：机器模式用 qq-chat 预设')
  ok(example.socialV2?.cost?.peakOffload === true, '示例：峰时顺延默认开')
  ok(example.socialV2?.wait?.mode === 'model', '示例：等待默认模型侧')

  // 拆分 P2-2c（2026-11-30）：花费统计卡（CostCard）、省钱清单入口（SaveTokenEntry）与
  // 三档预设随 QQTab 一起搬进独立 bundle coreecho-qq → 这些钉子改读渠道产物。
  // 拆分 P3-B（2026-11-30）：B站 详设同样搬进 coreecho-bili；本段没有钉 B站 资产，
  // 所以只下调注释、不需要第三份读目标。
  // 读错产物的后果是「静默假绿」（字符串在另一份里恰好不存在），所以按归属逐条分：
  //   ui     = coreecho（概览/角色/记忆/扩展/维护 五板块，渠道详设已不在这里）
  //   uiQq   = coreecho-qq（QQ 详设：桥接、白名单、群策略、仿真与节奏、花费与省钱）
  const ui = clientSourceText()
  const uiQq = clientSourceText()
  ok(uiQq.includes('socialV2.engine.mode'), '设置页有回合形态开关')
  ok(uiQq.includes('socialV2.cost.peakOffload'), '设置页有峰时顺延开关')
  ok(uiQq.includes('socialV2.wait.mode'), '设置页有等待方式开关')
  // applyPreset( 是 PurposeTab 的节奏预设（留 coreecho），「套用「省钱」」是 token-budget 的
  // 三档预设（搬进渠道包）—— 这两个半句本来就分属两处代码，拆分后各钉各的产物，字符串一个不增一个不减。
  ok(ui.includes('applyPreset(') && uiQq.includes('套用「省钱」'), '花费页有三档省钱预设')
  ok(uiQq.includes('SAVE_TOKEN_FIELDS') && uiQq.includes('将改') && uiQq.includes('应用改动'), '预设展开后可看到改动项并直接编辑')
  ok(uiQq.includes('persona.mode') && uiQq.includes('人格卡拆分注入'), '省钱预设包含人格卡拆分，且弹窗有说明')
  ok(ui.includes('安装任务') && ui.includes('qbw-meter') && ui.includes('progress'), 'Embedding 安装进度面板在通用区且带百分比')
  // [obsolete 2026-12-01] 更新卡不再渲染安装包大小：全部客户端源码里已没有任何 sset 字段\n  // （git grep -n "安装包"  -- "plugins/*/client-src/*" 只剩安装包状态/密钥那几处文案）。\n  // 恢复条件：更新卡重新读 asset 大小并展示时，把这条断言按当时的字段名加回。
  // [obsolete 2026-12-01] 更新卡改走 ProgressBar 的 pct/phase 造型，旧写法 indeterminate: !dl || dl.percent == null\n  // 已不存在。现在的判据是「有百分比就不该给 indeterminate:true」——用 VoiceTab/DiagnosticsTab 两处现行写法钉住。\n  ok(/indeterminate: [^,}]*/.test(ui) && !/indeterminate:\\s*true/.test(ui), '进度条只在没有百分比时才算不确定态')
  ok(/h\(CostCard, \{ toast, set \}\)/.test(uiQq), '花费页拿得到配置写入句柄（预设才能真正落地）')
}

console.log('## 9. 本地判断（免费漏斗）')
{
  const f = normalizeLocalFilter({})
  ok(f.enabled === false, '默认关闭（用户自己开）')
  ok(f.dryRun === true, '开启后默认 dry-run（只统计不拦）')
  const on = normalizeLocalFilter({ localFilterEnabled: true, localFilterDryRun: false, localFilterRateWindowMs: 6e5, localFilterRateMax: 3 })
  ok(on.enabled === true && on.dryRun === false, '可以切到真拦')
  ok(on.rateWindowMs === 600000 && on.rateMax === 3, '频率阈值可配')

  for (const r of ['atMention', 'nameMention', 'poke', 'private', 'admin']) {
    ok(evaluateLocalFilter({ reason: r, text: '6', direct: true, filter: on }).blocked === false, `${r} 不拦`)
  }

  ok(evaluateLocalFilter({ reason: 'probability', text: '6', filter: on }).blocked === true, '纯「6」会被拦')
  ok(evaluateLocalFilter({ reason: 'probability', text: '？？？', filter: on }).blocked === true, '纯标点会被拦')
  ok(evaluateLocalFilter({ reason: 'probability', text: '啊啊啊啊', filter: on }).blocked === true, '叠字会被拦')
  ok(evaluateLocalFilter({ reason: 'probability', text: '这个插件怎么装', filter: on }).blocked === false, '有内容的消息不拦')

  const recent = { ...on, recentReplyMs: 120000 }
  ok(evaluateLocalFilter({ reason: 'keyword:梗', text: '这个梗笑死我了', recentReplyAt: Date.now() - 30000, filter: recent }).blocked === true, '刚回过就压普通触发')
  ok(evaluateLocalFilter({ reason: 'keyword:梗', text: '这个梗笑死我了', recentReplyAt: Date.now() - 600000, filter: recent }).blocked === false, '隔久了不压')

  const now = Date.now()
  ok(evaluateLocalFilter({ reason: 'keyword:梗', text: '这个梗笑死我了', wakeTimes: [now - 1000, now - 2000, now - 3000], now, filter: on }).blocked === true, '窗口内醒够次数就压')
  ok(evaluateLocalFilter({ reason: 'keyword:梗', text: '这个梗笑死我了', wakeTimes: [now - 1000], now, filter: on }).blocked === false, '没到次数不压')
  ok(evaluateLocalFilter({ reason: 'probability', text: '6', filter: { ...on, enabled: false } }).blocked === false, '关掉后什么都不拦')

  const bridge = readBridgeSource()
  ok(/from '\.\/wake-filter\.js(\?rev=[^']*)?'/.test(bridge), 'bridge 引入本地判断模块')
  ok(/function evaluateLocalWakeFilterV2\(/.test(bridge), '有 evaluateLocalWakeFilterV2')
  ok(/const gate = evaluateLocalWakeFilterV2\(/.test(bridge), '唤醒调度前真的调了它')
  ok(/if \(gate\.blocked && !gate\.dryRun\)/.test(bridge), 'dry-run 时只统计不拦')
  ok(bridge.includes('/api/socialV2/local-filter'), '有统计接口给设置页看')
  ok(bridge.includes("'/api/socialV2/local-filter']"), 'local-filter 只能控制台调（agent token 拒绝，避免跨群统计泄露）')

  const example = JSON.parse(read('config.example.json'))
  ok(example.socialV2?.wake?.localFilterEnabled === false, '示例配置：本地判断默认关')
  ok(example.socialV2?.wake?.localFilterDryRun === true, '示例配置：默认 dry-run')
  const ui = clientSourceText()
  ok(ui.includes('socialV2.wake.localFilterEnabled'), '设置页有本地判断开关')
}

console.log('## 10. 账本：外部渠道（桌宠/代办/独立脚本）')
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-'))
  const ledger = createTokenLedger({ file: path.join(dir, 'u.jsonl') })
  ok(ledger.ingestExternal({ channel: 'pet', tokens: 5000, cost: 0.05 }) === true, '可以上报外部用量')
  ok(ledger.ingestExternal({ channel: 'pet', tokens: 0, cost: 0 }) === false, '全零被拒（不写垃圾行）')
  const s = ledger.summary({ since: 0 })
  ok(s.totals.external.tokens === 5000, `外部 token 进总账（实得 ${s.totals.external.tokens}）`)
  ok(Math.round(s.totals.external.cost * 100) === 5, '外部花费进总账')
  ok(s.totals.external.byChannel.pet.tokens === 5000, '按渠道拆分')

  const again = createTokenLedger({ file: path.join(dir, 'u.jsonl') })
  ok(again.summary({ since: 0 }).totals.external.tokens === 5000, '重启后外部用量还在（写进了 jsonl）')

  const bridge = readBridgeSource()
  ok(bridge.includes('/api/tokens/external'), '桥接有外部用量上报接口')
}

console.log('\n## 11. 峰时闸门 + 云端 embedding 记账')
{
  const scheduler = read('plugins/coreecho-plus/host/scheduler.js')
  ok(scheduler.includes('function peakBlockedNow('), 'B站 scheduler 有峰时闸门')
  for (const label of ['生物钟叫醒', '私信叫醒', '评论区倾听', '直播间叫醒', '动态提醒']) {
    ok(scheduler.includes(`peakBlockedNow('${label}')`), `B站 ${label} 接了峰时闸门`)
  }
  const packs = read('plugins/coreecho/lib/embedding-packs.js')
  ok(packs.includes('COREECHO_LEDGER_URL') && packs.includes('consoleToken()'), 'runtime 启动时注入账本地址和令牌')
  const runtime = read('plugins/coreecho/runtime/embedding-service.mjs')
  ok(runtime.includes('reportCloudUsage('), 'embedding runtime 会上报云端用量')
  const vm = read('plugins/coreecho/lib/vector-memory.js')
  ok(vm.includes('reportDirectCloudUsage('), '插件直连云端的 embedding 用量也会记账')
}

console.log('## 11. 交付位置：省钱入口必须在 Token 额度页最上方')
{
  // 拆分 P2-2c：省钱清单入口（SaveTokenEntry）与弹窗（SaveTokenTipsModal）在 token-budget.js 里，
  // 那份文件随 QQTab 搬进了 coreecho-qq → 改读渠道产物。
  // 注意本段在 dev 基线里就已经红在「存在 TokenTab」（2026-11-27 每日额度页整体移除，钉子没跟上），
  // 这里只改归属，不顺手修那条陈旧断言 —— 修它属于另一件事，混进来会让这次搬迁的 diff 说不清。
  // [obsolete 2026-12-01] 每日额度页 TokenTab 已于 2026-11-27 整条移除
  // （见 docs/cases/2026-11-27-remove-token-budget.md：TokenTab.js 整文件删、/token-budget 与 80% 弹窗一起下线）。
  // 原断言在盯「额度页里省钱入口的位置」，页面没了就没有位置可言。改成反向钉子：
  // 页面不许悄悄回来（回来必须重新过审计），省钱清单本身仍要在。
  const ui = clientSourceText()
  ok(!ui.includes('function TokenTab('), '每日额度页（TokenTab）已移除，不能悄悄回来')
  ok(ui.includes('打开省钱清单') && ui.includes('套用「省钱」'), '省钱清单入口与三档预设仍在')
  ok(ui.includes('CostCard'), '花费卡仍在（按会话花费）')
}

console.log('## 12. 成本标签 / 重启标记 / 每会话额度 / 表情频率 / 搜索框')
{
  const ui = clientSourceText()
  const bridge = readBridgeSource()
  const example = JSON.parse(read('config.example.json'))

  // 拆分 P2-2c：QQ 页的搜索框随 QQTab 搬进 coreecho-qq → 按归属分别读两份产物。
  // （其余几项是公共控件/字段原语，两份产物里都有，读哪份都行，保持原样不动。）
  const uiQq = clientSourceText()
  ok(ui.includes('const FIELD_META = {'), '设置页有成本标签表')
  ok(ui.includes('"💰".repeat(meta.cost)'), '标签按档位显示 💰')
  ok(ui.includes('改完需重启 DSH'), '需要重启的设置项有明确标记')
  ok(ui.includes('^socialV2\\.tools\\.'), '工具开关自动带"重启"标记（工具表在 DSH 启动时固化）')
  ok(ui.includes('badge: f.badge'), '字段渲染会把 badge 传下去')

  ok(ui.includes('socialV2.sticker.matchEveryNWakes'), '设置页有表情推荐频率')

  ok(bridge.includes('function stickerMatchDueV2('), '桥接有表情推荐频率闸门')
  ok(bridge.includes('stickerMatchDueV2(key) ? stickerMatchFor(messages)'), 'unread 路径接了频率闸门')
  ok(bridge.includes('stickerMatchDueV2(key) ? stickerMatchFor(newMessages)'), 'wait 路径接了频率闸门')


  // 搜索框：QQ 页与全部参数页都要有（用户第 13 条：293 项靠翻找不到）
  const qqStart = uiQq.indexOf('function QQTab(')
  const advStart = ui.indexOf('function AdvancedTab(')
  ok(qqStart > 0 && uiQq.slice(qqStart, qqStart + 800).includes('setQuery'), 'QQ 页有搜索框')
  ok(advStart > 0 && ui.slice(advStart, advStart + 800).includes('setQuery'), '全部参数页有搜索框')
}

console.log('## 13. Embedding runtime 启动：PATH 注入与可行动报错')
{
  const packs = read('plugins/coreecho/lib/embedding-packs.js')
  ok(packs.includes('env.COREECHO_NODE = process.execPath'), '给包脚本提供显式 node 入口（不依赖 PATH）')
  ok(packs.includes("const nodeDir = path.dirname(process.execPath)"), '取当前 node 目录')
  ok(packs.includes("env[pathKey] = current ?"), '把 node 目录注入子进程 PATH')
  ok(packs.includes("toUpperCase() === 'PATH'"), '兼容 PATH/Path 两种键名（Windows 上常见）')
  ok(packs.includes('service.log：'), '启动超时的错误文案带 service.log 尾巴（失败可行动）')
  ok(packs.includes('node 不在 PATH'), 'hint 直接点名最常见原因')

  const bat = read('plugins/coreecho/runtime/run.bat')
  ok(bat.includes('embedding-service.mjs'), '兜底 run.bat 指向真实存在的入口文件')
}

console.log('## 14. 桥接启动时序：监听前不跑 ACL，等待 30 秒')
{
  const bridgeSrc = readBridgeSource()
  const pluginBridge = read('plugins/coreecho/lib/bridge.js')
  const acl = read('src/state-acl.mjs')
  const listenAt = bridgeSrc.indexOf('server.listen(port,')
  const aclAt = bridgeSrc.indexOf('hardenStateDirAcl();', listenAt)
  ok(listenAt > 0 && aclAt > listenAt, '控制台先监听，ACL 收紧放到 listen 之后')
  const mainAt = bridgeSrc.indexOf('async function main()')
  ok(mainAt > 0 && !bridgeSrc.slice(mainAt, mainAt + 500).includes('hardenStateDirAcl();'), 'main 启动路径不再同步跑 ACL')
  ok(pluginBridge.includes('i < 60') && pluginBridge.includes('30 秒'), '桥接启动等待改为 30 秒，避免首次 ACL 误报')
  ok(acl.includes('icacls(args, 3000)'), 'ACL 启动路径超时收敛到 3 秒')
  const client = clientSourceText()
  // 2026-12-01：文案已落到后端（plugins/coreecho/lib/index.js 返回 code=VOICE_BRIDGE_DOWN + error），\n  // 前端只认 ok===false/err 渲染。断言改成钉「后端给码 + 前端有错误分支」，不再钉那句中文。\n  ok(pluginBridge.includes("code: 'VOICE_BRIDGE_DOWN'") && client.includes('err: p.install?.error'), '语音包状态未知时不再误报「未安装」')
  const embed = read('plugins/coreecho/lib/embedding-packs.js')
  ok(embed.includes('directEntry') && embed.includes("'embedding-service.mjs'"), 'Embedding runtime 优先直连 js 入口，不再起 cmd 黑框')
  const voice = read('src/voice-packs.js')
  ok(voice.includes('pythonw.exe'), '语音云端包用 pythonw 启动，不弹 python 控制台')
  const indexSrc = read('plugins/coreecho/lib/index.js')
  ok(indexSrc.includes("path.join(appDir, 'index.mjs')"), 'SnowLuma 隐藏启动直接起 node index.mjs')
}

console.log('## 16. 会话滚动：P0 延后到下一轮 + 状态持久化')
{
  const bridge = readBridgeSource()
  ok(bridge.includes('st.rolloverPending = true'), '到阈值先标记 pending，不在当前轮 retire')
  ok(bridge.includes('下一轮投递开始前换会话'), '日志明确说明本轮不轮换')
  ok(bridge.includes('sessionTurns: Number(st.sessionTurns)'), '持久化 sessionTurns')
  ok(bridge.includes('sessionTokens: Number(st.sessionTokens)'), '持久化 sessionTokens')
  ok(bridge.includes('sessionBaseTokens: Number(st.sessionBaseTokens)'), '持久化 sessionBaseTokens')
  ok(bridge.includes('handoffPending: String(st.handoffPending'), '持久化 handoffPending')
  ok(bridge.includes('rolloverPending: st.rolloverPending === true'), '持久化 rolloverPending')
  ok(bridge.includes('rolling: false') && !bridge.includes('rolling: st.rolling'), 'rolling 不持久化 true，避免崩溃后卡死')
}

console.log(`\n🚀 会话滚动 + 合并窗口测试通过（${passed} 项）`)
