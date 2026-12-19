// 记忆卡「接线」静态回归：核心模块单测通过，不代表桥接/调度器/控制台真的用上了它。
// 这里只读源码断言关键接线，不启动服务、不写真实数据。
import assert from 'node:assert/strict';
import { readBridgeSource } from './lib/bridge-source.mjs'; // [core-extraction:P7b-2] 桥接 + 搬出的路由模块
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientSourceText } from './lib/client-sources.mjs'; // 真源聚合：不读构建产物（拆分后产物会换包/陈旧）

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const bridge = readBridgeSource();
const scheduler = read('plugins/coreecho-plus/host/scheduler.js');
const index = read('plugins/coreecho/lib/index.js');
const client = clientSourceText();
const paths = read('plugins/coreecho/lib/paths.js');
const store = read('plugins/coreecho/lib/store.js');
const memoryCore = read('core/memory-card.js');
const memoryPlugin = read('plugins/coreecho/lib/memory-card.js');

// 1) 桥接：消息进来写 inbox；QQ 提示词两条路径都注入记忆卡；有容量告警私聊端点。
assert.match(bridge, /appendMemoryInboxEvent\(MEMORY_CARD_PATHS/, '桥接没有把消息写入记忆卡 inbox');
assert.match(bridge, /recordMemoryInboxEvent\(\{ key, kind, event, plainContent, textContent, isOwner, quoteTargetIsSelf \}\)/, '桥接没有在 handleIncoming 里记录记忆');
assert.match(bridge, /recordSelfMemoryEvent\(key, sent\.join\('\\n'\)\)/, 'v2 发送没有记录她自己的发言');
assert.match(bridge, /recordSelfMemoryEvent\(key, text\)/, 'v1 发送没有记录她自己的发言');
assert.match(bridge, /isSelf: true/, '桥接 inbox 自发言没有 isSelf 标记');
// 2026-12-09 [localpatch:prompt-budget-wire]：v1 角色提示改成「先收集四块 → 再统一分配」，
// 记忆卡不再单独拼成 memoryBlock，而是和人物卡并进同一个 memory 块（人物卡在前，
// 被预算截时先截久远记忆）。判据跟着搬到新写法，但「记忆卡确实进了提示」这条不变。
assert.match(bridge, /const memoryText = personCardBlockV2\(key\) \+ memoryCardPromptBlock\(key\);/, 'v1/chat 角色提示没有注入记忆卡');
assert.match(bridge, /const memoryCardText = memoryCardPromptBlock\(/, 'v2 唤醒提示没有注入记忆卡');
assert.match(bridge, /\/api\/memory-card\/notify/, '桥接缺少记忆卡容量告警端点');
assert.match(bridge, /memoryCard: memoryMode\(\) === 'vector' \? '' : memoryCardPromptBlock\(key\)/, 'qq_get_prompt 没有按模式返回记忆卡');

// 1b) 安全总闸的自动熔断必须读真实事件（[localpatch:degradation-log]）。
// 修之前 emergencyState 的 events 被写死成 []，autoTrip 永远数出 0 —— 熔断器是摆设。
assert.match(memoryPlugin, /readRecentDegradations\(\)/, '总闸没有读降级事件账本（events 仍是空数组）');
assert.match(memoryPlugin, /recentDegradations\(STATE_DIR, fs, \{ limit: 200 \}\)/, '降级事件没有从 STATE_DIR 读（bridge 写的是 COREECHO_DIR）');
assert.match(memoryPlugin, /events: emergencyEvents/, '紧急状态没有用真实事件计算');
// 总闸关闭时必须同时清群块：reserved2 下桥接只要 map 存在就直接用，不回退全局块，
// 漏清 = 「总闸关了但群里还在注入旧记忆」。
assert.match(memoryPlugin, /emergency\.off[\s\S]{0,700}memory-card-prompt-qq-groups\.json/, '总闸分支没有清空按会话群块');
// 1c) 档位分布快照必须有写入者（T9 的一致性那一半）。
// 修之前 stage-demotions.json 停在 12-07：清单比它和 memory-card 的真实分布，永远对不上。
assert.match(memoryPlugin, /function writeStageCountsSnapshot\(counts, pending, now\)/, '档位快照没有写入函数');
assert.match(memoryPlugin, /result\.stageCountsSnapshot = writeStageCountsSnapshot\(/, '维护流程没有真的写档位快照（函数白写）');

// 2) B站 调度器：每次醒来的统一上下文里有记忆卡（仅 B站 公开 scope）。
assert.match(scheduler, /memoryCardPromptBlock\('bili'\)/, 'B站调度器没有注入记忆卡');
assert.match(scheduler, /memoryCardBlockForBili\(\)/, 'B站记忆卡块没有接进 identityContextLines');

// 3) 插件：定时维护 + 控制台 API + 生命周期清理。
assert.match(index, /startMemoryCardTimer\(\{ log: pluginLog, callBridge,/, '插件没有启动记忆卡定时维护');
assert.match(index, /\/memory-card/, '插件缺少记忆卡 API 路由');
assert.match(index, /handleMemoryCard/, '插件缺少记忆卡处理器');
assert.match(index, /memoryCard: memoryCardStatusNow\(\)/, '概览没有记忆卡状态');
assert.match(index, /memoryCardTimer\?\.stop/, '插件销毁时没有停记忆卡定时器');

// 3b) 日志可观测性（2026-12-04）：
// - changed=false 时以前完全静默，整天没有「记忆卡已整理」，看着像定时器死了 → 加 30 分钟心跳；
// - 低显著性被挡要单独记一行；
// - tier 必须进 normalize 白名单，否则设置页写完一次就被吞。
assert.match(memoryPlugin, /QUIET_HEARTBEAT_MS/, '记忆卡无变化时没有心跳日志（看着像定时器死了）');
assert.match(memoryPlugin, /记忆卡维护：无变化/, '心跳日志文案缺失');
assert.match(memoryPlugin, /记忆卡跳过低显著性/, '低显著性丢弃没有日志出口');
assert.match(memoryCore, /normalizeTierConfig/, 'memoryCard.tier 没有归一化函数（保存即丢）');
assert.match(memoryCore, /skippedLowSalience/, '低显著性丢弃没有计数');

// 4) 控制台：容量条 / 弹窗 / 规则面板。
assert.match(client, /function MemoryCardPanel/, '控制台缺少记忆卡面板');
assert.match(client, /qbw-modal-backdrop/, '控制台缺少容量弹窗');
assert.match(client, /记忆卡快满了/, '弹窗文案缺失');
assert.match(client, /压缩到 80%/, '控制台缺少压缩按钮');

// 4b) 主人私聊读白名单群：核心过滤、运行时白名单、设置页开关必须同源。
assert.match(memoryCore, /privateReadsGroups/, '核心模块缺少主人私聊读群记忆开关');
assert.match(memoryCore, /群里的近况/, '核心模块缺少群近况小节');
assert.match(memoryCore, /ownerPrivateKey/, '核心模块缺少主人私聊身份边界');
assert.match(memoryCore, /privateDeniedGroups/, '核心模块缺少黑名单群排除');
assert.match(memoryPlugin, /memoryCardRuntimeSharing/, '插件缺少 QQ 白名单运行时注入');
assert.match(memoryPlugin, /ownerPrivateKey/, '插件缺少主人私聊 key');
assert.match(memoryPlugin, /privateAllowedGroups/, '插件缺少白名单群注入');
assert.match(client, /主人私聊可读群记忆/, '设置页缺少主人私聊读群记忆开关');
assert.match(client, /privateGroupLimit/, '设置页缺少群记忆条数上限');
assert.match(client, /privateGroupChars/, '设置页缺少群记忆字数上限');
assert.match(client, /privateGroupIds/, '设置页缺少可读群号过滤');

// 5) 路径与默认配置：QQ/B站 注入块是文件契约，默认值与核心模块同源。
assert.match(paths, /MEMORY_CARD_PROMPT_QQ/, 'paths.js 缺少 QQ 注入块路径');
assert.match(paths, /MEMORY_CARD_PROMPT_BILI/, 'paths.js 缺少 B站 注入块路径');
assert.match(paths, /MEMORY_CARD_FULL_JSONL/, 'paths.js 缺少全量卡 JSONL 路径');
assert.match(paths, /MEMORY_CARD_FULL_STATS/, 'paths.js 缺少全量卡 stats 路径');
assert.match(store, /DEFAULT_MEMORY_CARD_CONFIG/, '合体层默认配置没有引用记忆卡默认值');

// 5b) 全量卡只存档：桥接/调度器**不能**读它，否则「平时只加载衰减卡」就失效了。
assert.equal(bridge.includes('MEMORY_CARD_FULL'), false, '桥接不应读取全量卡');
assert.equal(scheduler.includes('MEMORY_CARD_FULL'), false, 'B站调度器不应读取全量卡');
// 2026-12-01：路由搬进 api-dispatch.js 派发表。
assert.match(fs.readFileSync('plugins/coreecho/lib/api-dispatch.js', 'utf8'), /'memory-card\/full': 'memoryCardFull'/, '插件缺少全量卡只读路由');
assert.match(index, /fullMemoryCardSnapshot/, '插件缺少全量卡快照');
assert.match(client, /function FullMemoryCardPanel/, '控制台缺少全量记忆卡面板');
assert.match(client, /当前提示词加载：/, '控制台没有明确标出当前加载的是哪张卡');
assert.match(client, /全量记忆卡（只存档）/, '控制台没有全量卡标识');
assert.match(client, /衰减卡字数上限/, '控制台没有衰减卡字数上限输入（用户可改）');
assert.match(client, /全量卡上限（GB）/, '控制台没有全量卡 GB 上限输入');
assert.match(client, /设为初次相遇/, '控制台没有“设为初次相遇”入口');
assert.match(client, /合并为一个事件/, '控制台没有“合并为一个事件”入口');
assert.match(client, /合并后置顶/, '控制台没有合并后置顶选项');
assert.match(index, /merge-memories/, '插件动作白名单没有 merge-memories');
assert.match(client, /初次相遇：/, '控制台没有显示当前初次相遇');
assert.match(index, /set-first-meet/, '插件动作白名单没有 set-first-meet');
assert.match(client, /最初/, '控制台没有「最初」说明/标记');

// 6) 真实 bridge.js（VM fixture）：注入块能读、主人消息能进 inbox、不会写真实 ~/.dsh。
const { bridgeHarness } = await import('./audit-bridge-harness.mjs');
const harness = await bridgeHarness({ config: { ownerQQ: 123, allow: { private: ['123'], groups: ['456'] } } });
try {
  const memoryDir = path.join(harness.temp, 'dsh', 'coreecho', 'memory');
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.writeFileSync(path.join(memoryDir, 'memory-card-prompt-qq.md'), '【测试记忆卡】主人第一次对角色说话，要永远记得。');
  assert.match(harness.memoryCardPromptBlock(), /测试记忆卡/, '桥接没有读到记忆卡注入块');
  assert.match(harness.currentRoleHint(), /测试记忆卡/, 'v1/chat 角色提示没有拼上记忆卡');
  // [localpatch:memory-hold] 2026-12-19：消息先静默缓冲 10 分钟，没人再说话才写 inbox（进入感时记忆）。
  harness.recordMemoryInboxEvent({
    key: 'private:123',
    kind: 'private',
    event: { user_id: '123', sender: { nickname: '主人' }, self_id: '999' },
    plainContent: '今天想你了',
    textContent: '今天想你了',
    isOwner: true,
    quoteTargetIsSelf: false,
  });
  harness.recordSelfMemoryEvent('private:123', '测试她的回复');
  const inboxFile = path.join(memoryDir, 'memory-inbox.jsonl');
  assert.ok(!fs.existsSync(inboxFile) || fs.readFileSync(inboxFile, 'utf8').trim() === '', '静默没满 10 分钟前不能写进 memory-inbox');
  const held = harness.getSocialV2State('private:123');
  assert.equal(held.pendingMemory?.length, 2, '主人消息 + 她自己的话都先放静默缓冲');
  assert.match(held.pendingMemory[0]?.text ?? '', /今天想你了/);
  assert.match(held.pendingMemory[1]?.text ?? '', /测试她的回复/);
  // 把静默起点拨回 10 分钟前：flush 才写 inbox。
  held.memoryLastActivityAt = Date.now() - harness.memoryHoldMsV2() - 1;
  harness.flushMemoryHoldV2('private:123');
  const inboxLines = fs.readFileSync(inboxFile, 'utf8').trim().split('\n');
  assert.equal(inboxLines.length, 2, '静默满 10 分钟后主人消息 + 她自己的发言应一起写进 fixture inbox');
  assert.match(inboxLines[0], /今天想你了/);
  assert.match(inboxLines[1], /测试她的回复/);
  assert.match(inboxLines[1], /"isSelf":true/);
  assert.equal(inboxLines[0].includes('sk-'), false);
  assert.equal(held.pendingMemory.length, 0, '写进 inbox 后清空静默缓冲');
} finally {
  await harness.close();
}

// [localpatch:diary-hint] 全局提示块要把 diary-hint.md 拼进去：提示由维护任务单独落盘，
// 不进 prompt-qq.md（那会撞「空转不许重写」的节流契约），所以桥接侧必须真的读它。
{
  const bridgeSrc = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  assert.ok(bridgeSrc.includes('function withDiaryHint('), '桥接应有 withDiaryHint 拼装函数');
  assert.ok(bridgeSrc.includes("'diary-hint.md'"), '全局记忆块要读 diary-hint.md');
  assert.ok(/memoryCardPromptCache\.key === sig\) return withDiaryHint\(/.test(bridgeSrc), '记忆卡缓存命中后也要带上日记提示');
}

console.log('memory-card wiring: OK');
