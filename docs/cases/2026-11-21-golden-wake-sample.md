# 案例：§7.1 行为对照黄金样本（bridge 拆解守门网）

- 日期：2026-11-21
- 关联：设计稿 `docs/CORE-CENTRIC-ARCHITECTURE.md` §7.1（Q7 bridge 三波拆解）、§11 Q7
- 状态：待发布（测试工具 + 录制夹具，不改运行时行为）

## 1. 需求 / 为什么做

§7.1 定的是 `bridge.js`（约 1.9 万行）三波拆解策略，三层验证里前两层（VM harness、shadow 金丝雀）已有，第三层「行为对照黄金样本」一直标着**待新建、Phase 5 开工前必须补**。没有它，拆 bridge 时只能靠前两层守——但 harness 只验接线通不通、金丝雀只验纯函数没混入行为代码，**都不验「提示词逐字有没有变」**。而唤醒提示词正是 bridge 最容易被拆坏的产出（几万字符、几十个段落拼接顺序）。这份黄金样本就是补这个缺口。

## 2. 做了什么

`scripts/golden-wake.mjs` + 夹具 `scripts/golden/wake-prompt.json`：固定输入 → `buildWakePromptV2` 固定输出，逐字比对。

**6 个场景**（覆盖不同 key / reason / core 配置 / 记忆内容）：

| 场景 | 覆盖点 |
|---|---|
| group-question | 群聊 question 默认态（core 关），绝大多数段的基线形态 |
| private-owner | 主人私聊，owner 专属段（管理员温柔、私密日记） |
| bootstrap | 首次唤醒，初始提示词 + 引导分支 |
| core-shadow | CORE 影子模式（决策脑全开但只记不注入） |
| core-off | CORE 全关，与 shadow 对照——两者逐字相同是**要守的行为** |
| with-memory | 注入固定会话记忆块，覆盖记忆/affect/路由/情绪段「有内容」形态 |

**规范化只抹一处**：`agentToken`（`crypto.randomBytes` 每次启动随机，实测是唯一浮动量）→ `<TOKEN>`。其余逐字比对，宁可让真实回归报出来，也不过度规范化把它盖住。

**双模式**：
- 默认 check：比对当前输出与夹具，任一场景 sha 不符就打印逐行 diff + exit 1；
- `--record`：重录（先连跑两次自检稳定性，确认无未抹掉的浮动量才写盘）。

`package.json` 加 `test:golden-wake`。

## 3. 沙盒验证

- 正常态：`npm run test:golden-wake` → 6 场景逐字一致，exit 0；
- **负向验证**：临时把 `src/bridge.js` 的 `【反AI味】` 改成 `【反AI味TEST】`，check 立刻报 6 场景全部漂移 + exit 1；恢复后重新通过。→ 证明这份样本真能拦住提示词变更，不是摆设；
- with-memory 场景确认注入的记忆文本真的出现在提示词里（len 3928 vs 默认 3886）；
- 全套 10 个 core 测试全绿；`test:audit` 156/180（24 项基线子集）零新增回归。

## 4. 踩坑（都是“以为覆盖了其实没有”的坑）

1. **只改 text 不改 sha256 的假负向验证**：check 比的是 sha256，我第一版篡改夹具的 `text` 字段却没动 sha，check 照常通过，差点误判工具失效。正确做法是改**源码**让 capture 产出真变（见负向验证）。
2. **记忆卡注入路径找了三轮**：先试原始 `memory-card.json`（reserved2 下不读它）、再试全局 `memory-card-prompt-qq.md`（reserved2 + 有 key 时被跳过防串群）、最后才找对 `memory-card-prompt-qq-groups.json` 的 `blocks[key]`。`with-memory` 一开始名不副实（长度和默认一样），逐层读 `memoryCardPromptBlock` 才定位。
3. agentToken 注入 `social-v2.json` 不生效：内部路径/初始化时机不对，放弃注入、改用规范化（更稳、不受内部路径变动影响）。

## 5. 爆炸半径 / 残余

- 爆炸半径：**零**。纯新增脚本 + 夹具 + 一条 npm script；不 import 进任何运行时代码，不改 bridge.js。
- 残余：
  - 场景覆盖的是「固定夹具下的提示词」，抓不到「真实 qq 连接 + 真实消息流」的集成差异——那是 harness 本身的能力边界，不是本工具的缺口。
  - 拆 bridge 时若**有意**改了提示词，需逐字确认 diff 后 `--record` 重录；重录会刷新 `recordedAt`，这是刻意的“承认行为变更”动作。

## 6. 回滚

删 `scripts/golden-wake.mjs`、`scripts/golden/wake-prompt.json`，撤 package.json 一条 script。无数据、无状态、无行为影响。

## 7. 发布交接块（可直接转发）

> **改动**：新增 §7.1 行为对照黄金样本（scripts/golden-wake.mjs + 6 场景夹具 + test:golden-wake）。固定输入→buildWakePromptV2 固定输出，逐字 diff；规范化仅抹随机的 agentToken。
> **为什么**：拆 bridge.js 的前两层守门（VM harness / 金丝雀）都不验提示词逐字有没有变，这份是第三层，Phase 5 开工前必须补。
> **爆炸半径**：零 —— 纯测试工具 + 夹具，不进运行时。
> **生效与重启**：无需重启；拆 bridge 每个波次后跑 `npm run test:golden-wake`，漂移即回归信号。
> **验证**：6 场景自检一致；负向验证（改源码一行）能抓到全部漂移 + exit 1；全套 core 测试绿，audit 156/180 零新增回归。
> **回滚**：删两个新文件 + 撤一条 script。
