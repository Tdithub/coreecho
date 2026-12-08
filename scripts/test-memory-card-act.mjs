// 记忆卡手动操作：toast 文案不能阻断 reload；禁止再引用不存在的 item。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { clientSourceText } from './lib/client-sources.mjs'; // 真源聚合：不读构建产物（拆分后产物会换包/陈旧）
const src = clientSourceText();
const cardSrc = fs.readFileSync(path.resolve('plugins/coreecho/lib/memory-card.js'), 'utf8');
// 2026-12-01：MemoryCardPanel 从 plugins/coreecho/lib/memory-card.js（后端）搬进
   // client-src/cards/memory-cards.js；缩进变了，不能再用固定 6 空格锚定。
   const start = src.indexOf('const act = async (action, extra = {}) => {');
assert.ok(start > 0, '找不到 MemoryCardPanel act');
const block = src.slice(start, start + 2100);
assert.ok(!block.includes('item.staged'), 'act 里不能再引用 item.staged');
assert.ok(block.includes('"✓ 已更新"'), 'fallback 必须是固定文案');
assert.ok(block.includes('reloadFailure'), 'reload 失败必须被记录');
assert.ok(block.includes('界面刷新失败'), 'reload 失败必须给用户提示，不能假装成功');
assert.ok(!block.includes('try { await reload(); } catch {}'), '不能再静默吞掉 reload 错误');
assert.ok(block.indexOf('await reload()') < block.indexOf('toast(action ==='), 'reload 必须先于 toast');
assert.ok(src.includes('function MemoryCardPanel'), 'MemoryCardPanel 必须存在');
assert.ok(!src.includes('disabled: !!busy || record.pinned }, "忘记"'), '初次相遇/置顶记忆不能禁用忘记');
assert.ok(cardSrc.includes('filter((item) => item.id !== id)'), 'forget 必须允许删除 firstMet/pinned');
assert.ok(cardSrc.includes('MEMORY_NOT_FOUND'), 'forget/pin 失败必须有 code');
assert.ok(cardSrc.includes('refreshInitialState(card)'), '删除初次相遇后必须重算接管');
console.log('✅ 记忆卡手动操作通过');

// ── [localpatch:memory-stage-keep] 3b/3c：记忆自主权入口（keep / let-go / 盘点）────────
// 行为级断言在 core 单测（keepMemoryRecord/letGoMemoryRecord/stageInventory），这里只钉接线：
// 少了任一处，面板/HTTP 就会静默退回「未知 action」，她的意志动作发不出去。
assert.ok(cardSrc.includes("action === 'keep'"), 'act 通道必须支持 keep（主动保留）');
assert.ok(cardSrc.includes('keepMemoryRecord(card,'), 'keep 必须走核心 keepMemoryRecord，不许插件自己算 W');
assert.ok(cardSrc.includes("action === 'let-go'"), 'act 通道必须支持 let-go（主动放手）');
assert.ok(cardSrc.includes('letGoMemoryRecord(card,'), 'let-go 必须走核心 letGoMemoryRecord');
assert.ok(cardSrc.includes("action === 'inventory'"), 'act 通道必须支持 inventory（盘点）');
assert.ok(cardSrc.includes('stageInventory(card,'), '盘点必须走核心 stageInventory');
// [localpatch:stage-postpone] 「再看看」：顺延必须走核心 postponeDemotion，上限/拒绝由 core 说了算
assert.ok(cardSrc.includes("action === 'postpone'"), 'act 通道必须支持 postpone（再看看）');
assert.ok(cardSrc.includes('postponeDemotion(card,'), '顺延必须走核心 postponeDemotion');
assert.ok(cardSrc.includes("'POSTPONE_LIMIT'"), '推满两次要带 code，桥接好回「得给个准话」');
assert.ok(cardSrc.includes("code: 'MEMORY_NOT_FOUND'"), 'keep/let-go 找不到记录必须有 code');
// 3b：维护完必须把掉层事件落盘（桥接是另一个进程，只认文件）。2026-12-08 改为 jsonl append：
// 被覆盖的快照只有「现在」，序列（第一波欠账 vs 第二天稳态）就丢了。
assert.ok(cardSrc.includes('result.stage?.notices'), '维护必须优先吃 core 放出的 stage.notices（带 reason）');
assert.ok(cardSrc.includes('diffStageDemotions('), '旧 core 兜底：拿不到 notices 时退回前后卡 diff');
assert.ok(cardSrc.includes("'stage-demotions.jsonl'"), '掉层观测必须落 stage-demotions.jsonl 给桥接读');
assert.ok(cardSrc.includes("reason: String(n?.reason ?? '')"), '每条事件必须带 reason（core 的掉层原因）');
assert.ok(cardSrc.includes('fs.appendFileSync(file'), '必须 append 写入，不能每轮覆盖');
const coreCardSrc = fs.readFileSync(path.resolve('core/memory-card.js'), 'utf8');
assert.ok(coreCardSrc.includes('notices: stageStamp.notices ?? []'), 'core 必须把掉层明细放进维护返回值');
const routerSrc = fs.readFileSync(path.resolve('plugins/coreecho/lib/index.js'), 'utf8');
assert.ok(routerSrc.includes("'keep', 'let-go', 'postpone', 'inventory'"), 'HTTP 路由必须放行 keep/let-go/postpone/inventory');
assert.ok(routerSrc.includes("if (action === 'inventory') { json(res, 200, result); return; }"), '盘点要原样返回清单，不塞整份快照');
const cogSrc = fs.readFileSync(path.resolve('src/bridge/cognition-line.js'), 'utf8');
assert.ok(cogSrc.includes("parts.push(`一直记得："), '认知块必须能注入长期层盘点');
assert.ok(cogSrc.includes("parts.push(`正在变模糊："), '认知块必须能注入掉层提示');
const bridgeSrc = fs.readFileSync(path.resolve('src/bridge.js'), 'utf8');
assert.ok(bridgeSrc.includes('function readStageDemotions()'), '桥接必须读掉层观测文件');
assert.ok(bridgeSrc.includes("'stage-demotions.jsonl'"), '桥接读的必须是 jsonl（append 出来的那份）');
assert.ok(bridgeSrc.includes('stat.size - take'), 'jsonl 必须只读尾部（别把整份历史读进内存）');
assert.ok(bridgeSrc.includes('stageInventory,'), '桥接必须把 stageInventory 注入 cognition-line');
const harnessSrc = fs.readFileSync(path.resolve('scripts/audit-bridge-harness.mjs'), 'utf8');
assert.ok(harnessSrc.includes('...memoryStage,'), 'harness 必须注入 memoryStage（否则 stageInventory ReferenceError）');