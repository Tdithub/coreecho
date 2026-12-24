# 协作登记表（COORDINATION）

> 12-24 08:20–08:31 雀舌：基于 `0c27d4db` 完成[同调用回执恢复](cases/2026-12-24-review-history.md#同一次写页调用的回执恢复)。专项 87/87、桥接 19/19，默认审计零失败、Windows 专项跳过，回归通过。仅合成数据；未动主线和运行态。

> 12-24 03:02–03:11 雀舌：基于 `14b64b0b` 完成本机同版写入端的[异常退出恢复](cases/2026-12-24-review-history.md#进程退出后恢复写入)离线验证。仅改存储、并发测试和交接说明；首轮 R11 超时，基线与候选复跑通过。未部署、未推送。

> 12-24 02:42–02:49 雀舌：基于 `c9194171` 完成同册双进程保护、桥接补存和离线验证，详见[并发案例](cases/2026-12-24-review-history.md#同册并发写入)。未触碰主线或实际记忆。

> 12-24 01:35–01:59 雀舌：续修 `0a345c32` 整理页误覆盖与原文回执。存储、宿主、桥接分文件核验，离线回归通过；未部署、未推送，详见[案例](cases/2026-12-24-review-history.md)。

> 2026-12-24 · 雀舌：从远端 `adc8cd2a` 隔离验证整理页历史保护。只交候选补丁；不改主线及人物认知研究树，不启用、不推送。

> **本表由“协调/发布会话”维护。任何会话开工、收工、换分支、准备合并，都必须更新自己那一行。**
> 规则见 [`docs/guides/MULTI-SESSION-WORKFLOW.md`](guides/MULTI-SESSION-WORKFLOW.md) 与 `AGENTS.md §1.9`。
> 更新时间：2026-12-01（Asia/Shanghai）—— 本轮只做**如实校准**：§1 表格是 2026-11-02 的历史快照，
> 里面 `D:\deepseekwork\*` 等工作树**已全部不存在**，别照抄路径。**工作树的唯一真源是 `git worktree list`**；
> 历史行保留不动（它们记录的是当时的会话，不是现在的状态）。

## 0.0 当前同步纪律（2026-12-05 起 · main 直推模式，取代旧多工作树流程）

> 现状：两边都在 `main` 上直接提交，推同一个 GitHub 仓库——一边是 **PC 会话（落地）**，一边是 **手机 会话（开发）**
> （用户 2026-12-05 定名：「这边进行落地，另一边进行开发」「框架要同步」）。
> 旧的多工作树 + `dev` 分支流程（下面 §0~§4）已停用，仅留作历史参考。

12-22 PC 10:16–10:25：main，日报显示修复与第 14 张复核；两名协作者只读，未动运行态。

### 三条纪律

1. **小步快推**：做完一个小功能就 commit + push，别攒 20+ 笔（分歧越小越容易 rebase）。
2. **先 fetch 再 rebase 再 push**：
   ```bash
   git fetch && git rebase origin/main      # 开始干活前
   # … 干活 …
   git fetch && git rebase origin/main      # 推之前再同步一次，确认没新提交
   git push
   ```
3. **main 是唯一真相**：谁先推谁为准，后推的 rebase，不 `merge` 制造分叉提交。
4. **每轮先对账**：`npm run sync:status`（做法见 [`guides/TWO-SESSIONS-SYNC.md`](guides/TWO-SESSIONS-SYNC.md)）。
   落后 > 0 或两侧同时有脏文件 → 退出码 1，先沟通再动手；推成功后 `npm run sync:status -- --mark pc`（或 `--mark phone`）记台账。

### 文件分工（避免同文件冲突，最重要）

| 侧 | 负责范围 |
| --- | --- |
| 手机 会话（开发） | `core/`、`src/`（纯机制 + 工程层）、`docs/guides/`、`docs/handoffs/`、`docs/cases/`、`scripts/test-*.mjs` |
| PC 会话（落地） | `src/bridge.js`、`plugins/` 接线、`runtime/`、`dsh/`（preset）、真机 `config.json`、`~/.dsh` 运行时 |
| 两侧都可改（撞车时先推为准） | `package.json`、`docs/README.md`、`docs/SYNC-LEDGER.md`、根级脚本 |

> 这张表是 `scripts/sync-status.mjs` 里 `OWNERS` 的唯一人读版；改这里要同步改那里，反之亦然。

### 禁止项

- 禁止 `--theirs` / `--ours` 盲合（冲突必须人工看 diff 决定；上次丢工作就是它）。
- 网络不通时别用 REST 重放（压平历史、制造分叉）；先修网络/VPN，或用 `git bundle` 打包。

---

## 0. 当前协调人

**本对话（协调/发布会话）**：负责
- 审阅各会话的提交范围（`git diff --cached --stat` / `git show --stat`）；
- 把功能分支合并进 `dev`（`--no-ff`），合并后重生成清单；
- 发 dev 构建 / 稳定版（**必须用户明确说“发”**）；
- 维护本表与多会话规则。

工作区：`D:\deepseekwork\coreecho`（主工作区，**只用于协调、文档、发布；不接功能开发**）。

## 1. 活跃会话

> ⬇ 下表是 **2026-11-02 的历史快照**，保留不动（它记录当时的会话，不是现在的状态）。
> `D:\deepseekwork\*`、`D:\dshwork\*` 等工作树**现在一个都不存在**。当前真实状态见 §1.1。

| 会话 | 工作目录 | 分支 | 负责范围 | 状态 |
| --- | --- | --- | --- | --- |
| **协调/发布**（本对话） | `D:\deepseekwork\coreecho` | `dev` | 规则、登记表、合并、发版 | 进行中 |
| **bug 修复** | `D:\deepseekwork\coreecho-bugfix` | `fix/persona-tone-dedup` @ `672fef0` | 0.8.7 前的 5 个批次 | ✅ 已随 0.8.7/0.8.8 发布 |
| **优化 · 唯一会话** | `D:\deepseekwork\coreecho-optimize` | `feat/optimize` @ `cbaa613` | OPT-001 已合并并随 `0.8.8-dev.1` 发布；继续下一批 | 🕒 进行中 |
| **测试机 DSH（优化/受限 dev 发布）** | 待建 `D:\dshwork\coreecho-dev` | `feat/opt-*` | 功能优化；满足条件后可发 `0.8.8-dev.N`，稳定版永不给 | 🟡 交接已写，待环境审计 |
| **Minecraft 拓展** | `D:\deepseekwork\coreecho-mc` | `feat/minecraft` @ `f3bd46f` | MC 平台适配器/工具集/卡片/记忆 scope | ⏸ 已从 dev 撤回，分支保留；等完成 |
| **向量记忆** | `D:\deepseekwork\coreecho-vector-library` | `feat/vector-cloud-key-notice` @ `ae1fa88` | 云端 Key 只显示一次提醒 + 多模型索引重建（本地/云端多选） | ✅ 已合并（`3e5f9b1`）；待多模型弹窗/云端 Tab 人工验收；4 个外部 zip 未入包 |
| **更新本地改动修复**（协调代做） | `D:\deepseekwork\coreecho-updatefix` | `fix/update-local-modifications` @ `3a7aaa9` | 本地改动「备份并覆盖」出口 + deterministic + 诊断 | ✅ 已合并 `d75dea8`；**未发布**，等 bug 修复交接 |
| **小红书平台**（待启动） | 计划 `D:\deepseekwork\coreecho-xhs` | 计划 `feat/platform-xiaohongshu` | 只读 adapter/身份/记忆/prompt/卡片 | 🕒 交接已写，待启动 |
| **贴吧平台**（待启动） | 计划 `D:\deepseekwork\coreecho-tieba` | 计划 `feat/platform-tieba` | 先解决内置 `tieba` 占位；只读 adapter | 🕒 交接已写，待启动 |
| **抖音平台**（待启动） | 计划 `D:\deepseekwork\coreecho-douyin` | 计划 `feat/platform-douyin` | 只读 adapter/短链解析/记忆/prompt | 🕒 交接已写，待启动 |
| **微信平台**（待启动） | 计划 `D:\deepseekwork\coreecho-wechat` | 计划 `feat/platform-wechat` | 先确认公众号/个人微信；个人微信不做自动化 | 🕒 交接已写，待启动 |
| **人物卡 / 记忆按人组织（P0）** | `C:\Users\Muxi\coreecho-person-card` | `feat/person-card` | P0-a 人物卡注入块 + `senderId` 落库（`a1d98ae`）；P0-a.2 写者搬进 `src/relations.js`（`553b512`）；P1 召回评测集 `src/recall-eval.js` + 13 条 fixture + CLI（`eval:recall`/`test:recall`，`7a55e2a`）；P0-b 曲线搬进 `src/segment-curve.js` + 按人分档（`personDecay`/`personTier` 戳，`c985f87`）+ `curve.peelFloor` 软化剥边与打开写回（`272b9cc`）+ 容量淘汰顺序 fix（`516da91`）；P2 注入可观测 `memory-injection-log.jsonl` + 待审隔离区（`57d65ce`）；P3 检索短 TTL 缓存（`vectorRecallCache`，`005a7ee`）；P0-d 检索路由分流 `src/memory-route.js` + 桥接 5 处接线 + `memoryRoute` 配置白名单 + 只读工具 `scripts/memory-route-dryrun.mjs`（默认关；真数据 1645 行 dry-run 三轮收紧，抑制 13.5%）；P0-e 二次重排 + 多步导航 `src/recall-rerank.js`（`memoryCard.rerank` 默认开，真数据 803 条 68% 命中、平均 2.71 条）；P0-f 拟人化表达层 `memoryCard.voice`（按 clarity+年龄降档、粗时间、抹日期不抹数字，`recordLine` 单点改造）；P0-g 每轮情绪判定 `src/affect.js`（六张词表零模型，`memoryCard.affect` 默认开）；均已并入 `C:\Users\Muxi\coreecho` 的 `local`（`f403c0e` / `085ece5` / `e7f07b0` / `4f5ef9c` / `7870700` / `cc0095f` / `cbe7d49` / `4715f72` / `73d091e`，P0-e/f/g 待合） | ✅ 四阶段完成上线；quarantine 已打开（`~/.dsh/coreecho/config.json`，60 秒 tick 生效）；仓库外两处薄壳（MCP `qq-image-mcp/server.mjs`、`scripts/memory/segment-curve.mjs`）已改写并随 DSH 重启加载，`writeFileSyncHard` 回归已修；P0-d 检索路由**已打开并上线**（`memoryRoute.enabled=true`，桥接重启 PID 15872）；P0-e/f/g 已实现 + 单测全绿 + 全量 audit 回 155/163，待提交合并 |

### 1.1 当前真实状态（2026-12-01 实测，以 `git worktree list` 为准）

| 会话 | 工作目录 | 分支 | 负责范围 | 状态 |
| --- | --- | --- | --- | --- |
| 主检出（协调/发布） | `C:\Users\Muxi\coreecho` | `dev` @ `88c3070` | 规则、登记表、合并、发版 | 进行中 |
| **设计稿 v49/v50 落地** | `C:\Users\Muxi\coreecho-emotion-v50` | `feat/emotion-v50`（基点 `dev@3177638`） | 无意识层 / 消退重巩固 / 睡眠 W0 上限 / 三支柱 + 四项接线（闯入结算 / 检索排除 / 消退闭环 / 目的偏置 / 认知 shadow） | ✅ 已 `--no-ff` 并入 `dev` @ `88c3070`（工作树保留，分支未删） |

- 上面 2026-11-02 快照里的工作树**全部已不在**；那两个「待启动」平台和 MC 分支的历史记录只作参考。
- `docs\COORDINATION.md` 在 `dev` 的最后一次提交是 `b4620e0`（2026-11-20 改名批次），此后没有会话更新过本表。

### 1.2 本轮：核心点火验证 · 无证据不表态（2026-12-06）

| 会话 | 工作目录 | 分支 | 负责范围 | 状态 |
| --- | --- | --- | --- | --- |
| **核心点火验证** | `C:\Users\Muxi\coreecho-evidence-gate` | `feat/core-evidence-gate` → 已 `--no-ff` 并入 `dev`（`bb72e7e`） | `core/predict-affect.js`（`affectMass` 契约 + `decide()` 无证据短路）、`core/core-terminal.js`（证据量落到 `out` + 两态诚实渲染 + 影子 v3）、`scripts/summarize-core-shadow.mjs`（零证据判趋近计数）、`docs/cases/`、`docs/PITFALLS.md` | ✅ 代码 + 测试 + case 完成；`dev` 已跟上 `origin/main`（`9a1d5f5`）；**未推送、未发布** |

- 说明：本次按 `AGENTS.md §1.5` 走 `dev` 集货区，与 §0.0「main 直推模式」冲突；`dev` 现领先 `origin/main`，等用户决定是「PC 侧把 `dev` 合进 `main`」还是「切回直推、把这几笔 rebase 上 `main`」。


### 本轮“合并后又撤回”记录（用户要求：未完成，不进下一版）

| 分支 | 原合并 | 撤回提交 | 现状 |
| --- | --- | --- | --- |
| `feat/minecraft` | `961c21a` | `9c31d7b` | 分支 `f3bd46f` 保留；dev 已移除 MC 代码 |
| `feat/vector-memory` | `a52c03a` | `02ca250` | 分支 `9e7e737` 保留；dev 已移除交接书 |
| `fix/release-0.8.7` | 无需合并（`e20a464` 已是 dev 祖先） | — | 保留在 dev |

另：MC 的 UI 原本混在 `4d2d7c3`，本轮用一个单独提交从 `dev` 移除（不 rewrite 历史）。
**MC 完成后再合并时，需要把 UI 作为新提交重新加回**（因为 dev 已删除，分支本身没有新增这段）。

### 本轮已合并、未发布

| 内容 | 合并提交 | 状态 |
| --- | --- | --- |
| 本地改动「备份并覆盖」修复 | `d75dea8` | 已进 dev；`b1e8e7d` 清单/验证；**未发 dev.11**，等 bug 修复会话下次交接 |

当前 `dev`：`b1e8e7d`（干净，126/126，625 files）；最新已发布仍是 **dev.10**；稳定版 `0.8.6`。

## 2. 当前遗留

1. MC 的 handoff `2026-11-02-mc-agent-integration-batch1.md` 已从主工作区移到
   `_backups/2026-11-02-mc-agent-integration-batch1.md`；MC 会话需要的话从那里取，或重新提交。
2. MC 分支 `feat/minecraft` 里仍有 UI 的历史内容，但 dev 已删；合并前要确认 UI 重新加回。
3. 向量记忆只有交接书，等实现时另开 `feat/vector-memory-impl`。
4. bug 修复的新交接还没到；到之前不构建、不发版。

## 3. 各会话接下来要做的

### 3.1 bug 修复会话

- `e20a464` 已在 dev；当前 dev 已回到“只有 bug 修复 + 协调文档”的干净状态；
- 继续修 bug 请从最新 `dev` 切 `fix/<topic>`，在 `coreecho-bugfix` 工作树里跑测试；
- 完成一个可合并单元后，按 §4 发合并请求。

### 3.2 Minecraft 会话

- 你的 `f3bd46f` 还在 `feat/minecraft`，没有丢；但**已从 dev 撤回**；
- 继续在 `coreecho-mc` 工作树完成 preset / 事件泵 / 进程托管；
- 完成并自测后，**把 UI 作为新提交加回**（dev 已移除 `McTab`），再发合并请求；
- 合并前先 `git merge dev` 跟上最新，解决可能冲突。

### 3.3 向量记忆会话

- `9e7e737` 还在 `feat/vector-memory`，没有丢；但**已从 dev 撤回**；
- 等实现阶段另开 `feat/vector-memory-impl`；交接书本身可等实现完成后再一起合。

## 4. 合并请求格式（各会话发给协调会话）

```text
【合并请求】
分支：feat/<topic>
commit：<hash>
范围：<一句话>
改到的文件：<列表>
测试：test:audit <N/N>；插件测试 <0 失败 / 具体>
风险/未验证：<...>
是否已 rebase/merge 最新 dev：<是/否>
```

协调会话收到后：

1. `git show --stat <hash>` 核对范围；
2. 在独立工作树/临时目录跑测试（不污染主工作区）；
3. `git merge --no-ff` 到 `dev`；
4. 从合并后的 HEAD 重生成 `release/install-manifest.json`（单独提交）；
5. 更新本表状态。

### 4.1 已并入：设计稿 v49/v50 落地（`feat/emotion-v50`）→ `dev` @ `88c3070`

```text
【合并请求】
分支：feat/emotion-v50（基点 dev@3177638）
commit：f8d4121（记忆机制）/ b499935（三支柱+立场）/ c826510（文档）/ e4b0ab6（接线方案 handoff）
        / 41824a1（闯入结算抽到维护）/ 38f9951（无意识层不参与检索 + 消退重巩固接闭环）
        / 946d787（回想目的性接唤醒检索）/ 41ff30e（三支柱接唤醒链路）
范围：外部设计稿包（情绪加权记忆与遗忘系统 v50 + 现成 CoreEcho 改动）与 dev 三方合并，
      只叠新特性、拒绝其中对已发布拍板的回退；落地无意识层 / 消退重巩固 / 睡眠 W0 上限 / 三支柱，
      再把其中四项接进真实链路（全部默认关或默认 shadow）
改到的文件：16 改 / +约 2200 / −67 + 15 新文件
  core/forgetting-curve.js  core/memory-card.js  core/memory-consolidation.js  core/liking.js
  core/recall-purpose.js  core/index.js  core/stance.js(新)  core/mind-model.js(新)
  src/stance.js(新 shim)  src/recall-purpose.js(新 shim)  src/mind-model.js(新 shim)
  src/context-continuity.js(新)  src/persona-review.js(新)  src/character-persona.js
  src/bridge.js  src/bridge/cognition-line.js(新)
  plugins/coreecho/lib/memory-card.js
  scripts/test-forgetting-curve.mjs  scripts/test-memory-consolidation.mjs
  scripts/test-memory-card.mjs  scripts/test-character-store.mjs  scripts/test-audit.mjs
  scripts/test-core-boundary.mjs  scripts/audit-bridge-harness.mjs
  scripts/test-recall-purpose.mjs(新)  scripts/test-mind-model.mjs(新)
  scripts/test-context-continuity.mjs(新)  scripts/test-persona-review.mjs(新)
  scripts/test-cognition-line.mjs(新)  scripts/simulate-persona-stance-year.mjs(新)
  docs/cases/2026-12-01-emotion-v50-three-pillars.md(新)  docs/cases/README.md
  docs/handoffs/2026-12-01-emotion-v50-wiring-plan.md(新)
  docs/RELEASE-QUEUE.md  docs/ROADMAP.md  docs/COORDINATION.md  docs/README.md
测试：audit 166/186（基线 161/181，20 个失败逐名一致 → 新增回归 0）；
      core-boundary 8 节全过 / rev-sync / core-line 14/14 / core-wiring OK；
      curve 31/31、consolidation 75 assertions、card 62/62、rerank 10/10、character-store OK、
      新测试 12/12 + 20/20 + 4/4 + 4/4 + 6/6
风险/未验证：`context-continuity`/`persona-review` 未接（缺 LLM 回调注入点）、情绪再激活未接
      （会跟 affect 链路打架）；`forgetState` 多一个落盘枚举值；睡眠回血公式改变
      （线上 W 停止向上漂）属行为变化；`rerank.purpose` 与 `cognition` 默认关/shadow，
      不配置就与改动前逐字相同；零 UI 改动故未跑真机八份
是否已 rebase/merge 最新 dev：无需（基点即当前 dev HEAD 3177638，期间 dev 未动）
```

**未采纳（重要，别在合并时「补回来」）**：交付包基于更老的 `05ccea6`，其 diff 里含
`enabled:false` / `lambda0:0.02` / `fullMarkdownMaxBytes` 32MB→5MB / 删 `[localpatch:tick-throttle]` 全套 /
删 `[localpatch:fullcard-paths]` 三键 / 旧 `?rev=20261124-rename-branding` 与 `./safe-text.js` 老路径 —— 这些**已发布拍板**一律以 dev 现值为准。


## 5. 决策记录

| 时间 | 决策 |
| --- | --- |
| 2026-11-02 14:40 | 确立“一会话一工作树”；主工作区只做协调/发布；禁止 `git add -A`；合并/重启/发版串行 |
| 2026-11-02 14:40 | 已污染的 `4d2d7c3` 不 rewrite 历史，记录在案，后续 MC 补干净提交 |
| 2026-11-02 14:40 | 本对话成为唯一协调/发布会话；各会话通过本表 + 合并请求交接 |
| 2026-11-02 15:05 | 曾合并 vector（a52c03a）与 MC（961c21a）；后按用户“未完成，先不发”撤回 |
| 2026-11-02 15:10 | 撤回两个合并（9c31d7b / 02ca250），并从 dev 移除 4d2d7c3 带来的 MC UI；分支保留，等完成再合 |
| 2026-11-02 15:55 | 修复 dev.10 本地改动卡更新：加「备份并覆盖」出口 + deterministic + 诊断，合并 d75dea8 |
| 2026-11-02 16:08 | 用户要求“先不发”，等 bug 修复会话下次交接再决定 dev.11 |
| 2026-11-03 04:05 | 发布 v0.8.7（0.8.6 以来全部 dev，74 commits / 105 files）；远端 main 90872a7，镜像 f849cc4；归档 678/0；main 已合回 dev |
| 2026-11-18 | 采纳 AstrBot 记忆插件对比结论，按 P0-a → P1 → P0-b → P2 → P3 推进；写者「搬进来：CoreEcho 成为唯一写者」。开 `feat/person-card` 工作树，P0-a 只读复用 relations.json + 补 senderId，不新建第二份真源 |
| 2026-11-18 | P0-a 上线：人物卡注入段（私聊/群聊按当前发言人成卡）+ 记录补 `senderId`。提交 `a1d98ae`，并入 `local` `f403c0e`，桥接重启后生效（PID 27012） |
| 2026-11-18 | P0-a.2：relations 的规则与读写搬进 `src/relations.js`（唯一写者：写锁 + tmp/rename 原子写；坏文件只报不改），仓库外 `qq-image-mcp/server.mjs` 退成薄壳并 `import` 它；模块加载失败**不静默回退**，`relation_*` 明确报「去哪儿修」 |
| 2026-11-18 | P1：召回评测集 `src/recall-eval.js`（三道路：向量召回 / 全量档案关键词 / 记忆卡取舍）+ `scripts/fixtures/recall-cases.jsonl` 13 条 + `eval-recall.mjs` CLI + `test-recall-eval.mjs`；指标 hit@1/hit@3/hit@k/MRR，护栏 case 单列。**桩向量量排序口径、不量模型质量**；case 自带 now，离线确定性，跑完不留临时目录。提交 `7a55e2a`，并入 `local` `e7f07b0` |
| 2026-11-18 | P1 基线如实记录：`card` 的 hit@1 = 75%，差的 0.25 是「## 群里的近况（仅主人私聊可见）」按设计追加在正文之后（期望记录落成第 2 条记忆行），**不为指标好看而删 case**；要改这条得先改分节顺序并同步指标快照 |
| 2026-11-18 | P0-b 侦察结论：线上清晰度由**仓库外** `scripts/memory/segment-curve.mjs` 决定，仓库里的 `applyDailyDecay`/`targetClarity` 因 `legacyDecay` 从未配置而是死代码；且那份脚本自 2026-11-15 起「只算不写」（写回那行在某次改动里丢了），线上 802 条里 782 条 vivid 即证据。**决定：算法搬进 `src/segment-curve.js`，仓库外退成薄壳**（照 P0-a.2 模式） |
| 2026-11-18 | P0-b 按人分档：加 `memoryCard.personDecay`（陌生 0.7/眼熟 0.85/熟人 1.0/亲近 1.2/自己人 1.5，查不到=1.0，`null` 不等于 0 档）与记录上的 `personTier` 戳（维护器每轮写，`enabled:false` 时一个字段都不碰）。系数乘在 `rate = min(1, base × peel × coef)`，immutable（pinned / ≥85）不吃系数 |
| 2026-11-18 | P0-b 写回**默认关**：搬进仓库时恢复了「写回清晰度」的能力，但 `curve.writeClarity` 默认 `false` = 与线上现状逐字一致（只做容量淘汰）。打开后真卡副本 dry-run 预估：330 条降档、0 条归档、1 条容量淘汰。**要不要打开留给用户决定**，不擅自改变可见行为 |
| 2026-11-18 | P0-b 坏时间戳防线：`tsOf()` 对缺失/非法 `createdAt` 返回 0，`expired` 额外要求 `bornAt > 0`——否则 `Date.parse('0')` 会把「不知道什么时候记的」算成 2000 年、当 26 年前的记忆直接清掉（单测里专门守这条） |
| 2026-11-18 | P0-b 软化剥边（主人拍板 `peelFloor = 0.5` + 打开 `writeClarity`）：样例显示降档主因是段内剥边而非按人系数（降档 316 条里 314 条有剥边参与、tier<2 的 0 条）。三档实测 0.28 降 314（219 条跌到 fuzzy）/ 0.5 降 305（只有 2 条跌到 fuzzy）/ 0.7 只降 5 但升 20（几乎冻结）。**取 0.5：深层记录只掉一档到 clear，不再一刀切 fuzzy**；写回在运行时 `~/.dsh/coreecho/config.json` 显式打开（`writeClarity` 的归一化是 strict true，改代码默认值无效） |
| 2026-11-18 | P0-b 真卡实跑 + 容量淘汰顺序 bug（`516da91`）：手工 `--apply` 三次（21:23/21:49/22:0x），真卡 803→801 条、全量卡 3445→3447 行，已收敛不抖动。实跑抓到一个 bug：报告「容量淘汰 1 条 · 归档 0 条」而条数没少——根因是历史顺序「先淘汰、后写回」，写回把刚标 forgotten 的那条刷回计划档位。修法：写回移到淘汰之前。**遗留待主人拍板**：容量淘汰只按「trace/fuzzy + importance 升序」挑，`minOwnerImportance:65` 的主人保护没生效，一条 `importance 78` 的 pet 主人记忆被淘汰进了全量卡（可恢复）；`personTier` 戳在真卡上仍是 null（写戳的 `maintainMemoryCard` 跑在常驻进程里，要等桥接/DSH 重启才换新代码；系数本身不依赖这个戳，曲线现场读 relations.json） |
| 2026-11-18 | P2 注入可观测 + 待审隔离区：`renderMemoryCard` 加可选 `options.report` 回传 surfacedIds/layeredIds/privateGroupIds/chars/held；`saveMemoryCardOutputs` 每个块渲染后 `appendInjectionLog` 写进 `memory-injection-log.jsonl`（append-only + 超 8MB 裁尾留一半、至少 100 行）；隔离区 `quarantine{enabled:false,minImportance:20,conflictReviewStage:2}`——矛盾（`kind==='conflict'` 且 `reviewStage<2`）与低置信（非主人 + 重要度<20 + 无召回 + 无巩固）默认不进注入、完整卡保留、巩固后自动放回；`quarantine.enabled` **默认关**（与 `curve.writeClarity` 同款默认策略，可见行为变化交给配置开关） |
| 2026-11-18 | P3 检索短 TTL 缓存：把 `rankVectorMemories` 拆成 `scoreVectorHits`（sensitive+平台+打分+排序，与身份无关，可缓存）+ `finalizeVectorHits`（entryFilter 可见性 → 去重 → topK，命中缓存后仍重跑）。**去重必须留在可见性之后**，否则同文本两条记录里「高分但不可见」那条会把可见那条顶掉。缓存 key=`<modelSpace>\u0000<query>`，revision=`vectorIndexRevision`（modelSpace:dimension:count:updatedAt），索引一变自动作废；`recallCache{enabled:true,ttlMs:60000,maxEntries:8}` 默认开（纯增量、不改变注入内容）。`vectorRecallBlockForWake` 命中缓存时跳过 `embedTexts`（唯一昂贵的 Embedding 网络调用） |
| 2026-11-18 | 四阶段收口：P0-a/P1/P0-b/P2/P3 全部完成并合并 `local`。`writeFileSyncHard` 回归（P0-a.2 误删共享原子写 helper，`knowledge_note` 等 4 处报 `is not defined`）已修，重启后 MCP 薄壳加载 `src/relations.js` 成功。**quarantine 开关打开**（主人拍板「加入」）：运行时 `~/.dsh/coreecho/config.json` 的 `memoryCard.quarantine.enabled=true`，维护 tick 60 秒内生效，无需重启进程 |
| 2026-11-19 | 检索路由分流（P0 记忆系统第四维度）落地：新增 `src/memory-route.js`（六层纯规则：强纠错/时间窗口/最近上下文/弱纠错/当前状态/低信息 + 各层 guard；只影响「读」不影响「写」），桥接 `buildWakePromptV2` 接线 5 处（import `:101`、`routeDecision` `:15921`、`routeGuardLine` `:15922`、`suppressMemory` 时 `memoryCardText` 置空 `:15927`、base 次序插入 `:15940`、meta `route/routeSuppress/routeGuard` `:15953-15955`） |
| 2026-11-19 | 路由配置的真实缺口：桥接一开始读 `cfg.memoryCard?.memoryRoute?.enabled`，而 `cfg.memoryCard` **恒为 undefined**（桥接自己那份 `C:\Users\Muxi\coreecho\config.json` 只有 `{"hitCooldownHours":6}`，完整 `memoryCard` 在合体层 `~/.dsh/coreecho/config.json`）→ 功能永远开不了。修法：`readUnifiedMemorySettings()`（`src/bridge.js:14430`）返回值补 `memoryCard: normalizeMemoryCardConfig(raw?.memoryCard ?? {})`，路由从它读；同时把 `memoryRoute` 补进 `src/memory-card.js` 的 `DEFAULT_MEMORY_CARD_CONFIG`（`:340`）与 `normalizeMemoryCardConfig` 白名单（`:474`），否则配置会被白名单剥掉 |
| 2026-11-19 | 路由精度靠真数据 dry-run 迭代（新增只读工具 `scripts/memory-route-dryrun.mjs`）：1645 行真 inbox / 统计 1130 条，跑三轮修正误判——①「那/这 + 口语应答」当指代、「是/原来/才是」当纠错、「再来一碗」当承接；②「是不是…」疑问当「不是」（34 条纠错里大半），弱纠错收成「句首 4 字内否定/改口 + 明确改口来源」；③「这/那 + 名词」陈述当承接（46 条里大半），单字指代要求带量词单位，「不对劲」「还有」移出词表、「换个」收窄。抑制合计 204/1130（18.1%）→ **152/1130（13.5%）**，`current_correction` 34→12、`recent_context` 73→43 |
| 2026-11-19 | 路由**默认关**（`memoryRoute.enabled=false`，`normalizeMemoryRouteConfig` 是 strict true），与 `curve.writeClarity` / `quarantine.enabled` 同款策略：可见行为变化交给配置开关，**要不要打开留给主人拍板**。测试：`test-memory-route.mjs` 10/10、`test-memory-route-wiring.mjs` 5/5、`test-audit.mjs` 155/163（与基线逐项一致，8 个失败均为 pre-existing + 工作树缺 config.json） |
| 2026-11-19 | **主人拍板打开路由**：运行时 `~/.dsh/coreecho/config.json` 的 `memoryCard.memoryRoute.enabled = true`（改动前备份 `config.json.bak-20261119-memoryroute`）。桥接已通过控制台 `POST /api/restart` 重启（旧 pid → 新 pid 15872，启动于 02:38:25，日志无异常，`/api/status` 200 + `dshReady:true` + 模式 reserved2）。生效链已验：真实 config.json → `normalizeMemoryCardConfig` → `memoryRoute.enabled === true`；`/api/debug/prompt` 走真实 `buildWakePromptV2`（三个活跃会话的最后一条消息当前都判 `memory_retrieval`，所以 prompt 里暂时看不到 `【记忆路由】`，属正常）。下一次真实唤醒会在 `state/context-telemetry-bridge.jsonl` 的 `layers.route/routeSuppress/routeGuard` 留下记录，届时可复核 |
| 2026-11-19 | **P0-e 二次重排 + 多步导航**：记忆卡「现在浮上来的（重要 + 情绪强）」原本**纯 query 无关**（`src/memory-card.js:3104` 只按 `weight×(1−mu·suppression)×(1+kappa·valence)` 排序取 topK），所以永远同一批人霸榜、跟眼前这句话没关系。新增 `src/recall-rerank.js`：候选池（`topN×multiplier` 夹 32）→ 双通道 min-max **等权 0.5/0.5**（local 分 + 词面 bigram 相关度）→ 门槛 0.15 → topN；不够强时再走第二层（标签票数 + 同一说话人，**bonus≥2** 才收）。**不换 RRF**（用户明确要求保留带 recency 的加权线性，且现有 `weight` 已揉进 recency/情绪/抑制）；**不用模型 rerank**（本地 llama.cpp 单条 ~5s 会拖垮唤醒）。只改顺序不减少候选：截断发生在重排之后 |
| 2026-11-19 | **P0-f 拟人化表达层**：注入块每条都是「日期 + `[清楚]` + `【QQ私聊】` + 名字（私聊）+ 她回」，播报感重、远近一个口气。改 `recordLine`（`src/memory-card.js:2905`，唯一落点）：`clarity`（fuzzy→1、trace/forgotten→2）与年龄（≥180/≥540 天）**取更模糊一档**决定措辞档位，`pinned`/`anchor`/`importance≥85` 豁免；档位改时间粒度（具体日期→半年前后→很久以前）、改句式（说/说过/隐约记得…提过）、加句尾标注。**只抹日期时间不抹数字**（早期版本连「50 公里」一起抹会得到「那次公里」的破句）；私聊不写地点标签。只改措辞不改存储，`voice.enabled=false` 逐字节回退，`full` 模式永远走旧格式 |
| 2026-11-19 | **P0-g 每轮情绪判定**：唤醒里只有她自己的持久「心气」（`moodPromptLine`），**从没判过对方这一句的情绪**。新增 `src/affect.js`（纯规则零模型）：六张关键词表（vulnerable/distressed/serious/warm/nostalgic/playful）逐条计分（词长 ≥3 记 3、2 字记 2、1 字记 1），**最高分 <2 判 neutral**；每类配一句接法，拼 ≤180 字提示；她自己 mood 强度 ≥40 且烦躁/疲惫而对方脆弱/亲近时加一句「先压一压」。**不用 llama.cpp 每轮判**（单条 ~5s），本地模型只留给记忆写入时的离线打标 |
| 2026-11-19 | **新增模块必须过 harness 白名单**：`scripts/audit-bridge-harness.mjs` 把 `bridge.js` 源码放进 `vm` 执行、所有 import 的模块都要手工 spread，漏了就是 `ReferenceError: judgeTurnTone is not defined`——一次让 8 个测试从 155/163 掉到 146/163。修法：harness 加 `import * as affect` / `import * as recallRerank` 并 `...affect, ...recallRerank`。另 `test-callname.mjs` 断言的旧格式（`琳琳（私聊）：`）随拟人化默认开而失效，已改成新句式 + 「关掉拟人化回到旧格式」双保险（注意 `renderMemoryCard` 的 cfg 来自 `options.config`，不是 options 顶层） |
| 2026-11-19 | P0-e/f/g 验证：`test-recall-rerank.mjs` 10/10、`test-memory-voice.mjs` 9/9、`test-affect.mjs` 8/8、`test-callname.mjs` 通过、`test-memory-card.mjs` 25 pass 2 fail（pre-existing）、全量 `test-audit.mjs` **155/163**（8 个失败与基线逐项一致）。真数据 dry-run：`recall-rerank-dryrun.mjs --samples=60` → 803 条记录、命中 41/60（68%）、走第二层 21 次、平均注入 2.71 条 |
| 2026-12-01 | **设计稿 v49/v50 落地按「三方合并」处理，不照抄交付包**：外部包基于更老的 `05ccea6`，其 `forgetting-curve.js` 仍是 `enabled:false` + `lambda0:0.02`，且删了 `[localpatch:tick-throttle]` 全套 / `[localpatch:fullcard-paths]` 三处键 / 把 `fullMarkdownMaxBytes` 退回 5MB / 用旧 `?rev=20261124-rename-branding`。这些均与已发布拍板（m07496 W 接管翻 true、m07818 λ₀=0.01）冲突，**一律以 dev 现值为底**，只叠加新特性（无意识层/消退重巩固/weight0 睡眠上限/likingByLabel/三支柱）。判据：`base-hunt.mjs` 逐提交算 diff 距离定位真实底，避免「新特性回归一起吞」 |
| 2026-12-01 | 三支柱（`stance`/`recall-purpose`/`mind-model`）进 `core/`（设计稿里它们是记忆系统的读取侧机制，属 MECHANISM）；`context-continuity`/`persona-review` 只进 `src/`（对话工程，不是记忆机制）。`CORE_MODULES` 16→19 机制 / 22→25 模块，`test-core-boundary.mjs` 文件数上限 20→25 并注明该上限本意是「防止 core 无序膨胀」而非固定值 |
| 2026-12-01 | 三支柱/立场/上下文/人格审查**本轮只落纯函数层 + 测试，不接流水线**：先保证机制正确、可测、可回滚，接线留给下一批次（要动 `bridge.js` 唤醒链路，风险面大得多） |
| 2026-12-07 15:36 | 长期记忆也衰减（`permanentFloor 0.12` + 慢衰 0.35）+ 入库即算新颖值（`ensureNovelty` 分批回填）+ `refreshForgetting` 不再整条跳过 pinned/marked；同批清掉 8 项 0 读者死配置。提交 `61e2b99`（rev 20261207-v16）与 `b545b73` |
| 2026-12-07 16:20 | **记忆分层以手机侧 `memory-stage` 为准**（用户拍板「按照手机端的新框架吧」）：`stage` 三态（staging/long/archive）是唯一分层语义，归档落地由手机侧推进；PC 侧 `e2eaf38`（permanent 衰减到 `permanentFloor` 0.12 + 入库即算 `novelty`）降级为「给 stage 提供 W 输入」，不另建归档实现。两者已验证可共存（`test-memory-card` 75/75、`test-memory-stage` 10/10） |
