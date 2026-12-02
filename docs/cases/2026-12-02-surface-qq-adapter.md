# 2026-12-02 QQ 表面适配器（Phase 3 第二个真适配器）

## 1 为什么做这一刀

桌宠适配器（`dac3e38`）证明了「core 的决策 → 表面的执行」这条新链路在**一对一私域**里通。
但 Phase 3 的目标是让 QQ / B站 / 桌宠都从 1MB 的 `src/bridge.js` 里薄化成附属表面，而 QQ 才是
那个「要真正被拆」的大头——它是 bridge 里最老、最绕、行为最多的一条。

QQ 与桌宠在**形状上**有两处本质不同，逼出两条新规矩：

1. **多会话**：桌宠 `target` 恒为 `'pet'`；QQ 每条事件都有自己的目标会话，而且目标**只能来自事件
   本身**（`ref.conversationKey`，形如 `group:<群号>` / `private:<QQ号>`）。适配器自己编一个目标 =
   发错群，收不回来。
2. **一条脑线里混着三类事件**：`dir==='in'`（进来的话）、`dir==='out'`（她自己说过的话）、
   `dir==='seed'`（从记忆卡导进来的种子）。后两类都不是「有人在跟她说话」，回了就是回声/自说自话。

这两点桌宠都没有，所以这一刀不是「把 pet.js 复制一份改个 id」，而是要新增校验与早退。

## 2 两条路线

| | A 现在就接真发送 | B 先立适配器、发送门面留缝 |
| --- | --- | --- |
| 前提 | `src/bridge.js` 有可注入的 `sendToQQ` | 只需要一个 `send(key, text)` 注入缝 |
| 现实 | `src/bridge.js` 是**直接运行的脚本**（18835 行、`^export` 命中 0、`sendToQQ` 是闭包） | 注入缝当天就能测 |
| 风险 | 要改 1MB 的 bridge（Phase 5 才拆它），还要活账号/网关才能验 | 纯单测 + dryRun 就能钉住行为 |
| 判据 | 「这一步能不能不碰 bridge 就前进」 | 能。适配器是纯函数层，先钉住它，bridge 的门面是独立的一小刀 |

选 B。适配器今天测全，`send(key, text)` 这条缝留好；真发送门面（把 bridge 的 `sendToQQ` 暴露出来）
是**下一步**的独立工作，且因为适配器已经钉住形状，那一刀不需要再回头改适配器。

## 3 「说什么」依旧不归表面（跟桌宠同一句）

`core-terminal` 的 `decision` 是一个词（趋近/回避），不含话术。QQ 表面要发的是句子，句子不可能由
表面造——造句子就是判断，判断归核心/模型。所以文本来源还是那两条：`decision.say` 或注入的 `compose`。
没有就 `wait`。**今天 `--surface qq` 跑出来是 `wait`，跟桌宠一样**：核心不给话，表面就不动。

## 4 改了哪些文件

| 文件 | 改动 |
| --- | --- |
| `surface/adapters/qq.js`（新） | `createQqAdapter({send, compose, log})`；`QQ_TARGET_RE` + `isValidQqTarget`；`venueFromTarget` |
| `surface/adapters/constants.js` | 新增 `QQ_ACTION_TYPES = ['send_text']`；`SURFACE_ACTION_SUBSETS.qq` 登记；注释说明为什么不登记 `reply`/`send_image` |
| `desktop/main.mjs` | `--surface` 支持 `pet`/`qq`；每表面独立闸（`COREECHO_PET_SEND` / `COREECHO_QQ_SEND`）；`--surface qq --live` 明确拒绝 |
| `scripts/test-surface-qq.mjs`（新） | 17 项守卫（能力子集 / 会话键校验 / envelope 映射与 venue 兜底 / plan 早退 / execute 六种失败 / 端到端 / dryRun / 4 项宿主进程） |
| `scripts/test-surface-contract.mjs` | 静态扫描新增已登记例外 `src/bridge.js`（见 §6 坑②） |
| `scripts/test-surface-pet.mjs` | 原「不认识的表面」用 `qq` 试 → 改 `bili`（qq 现在受支持了）；消息断言同步改 |
| `scripts/test-audit.mjs` | 挂入 `test-surface-qq.mjs` |
| `surface/README.md` / `desktop/README.md` | 文件表、`--surface qq` 用法、拒绝理由、QQ 三条规矩 |

### QQ 适配器的三条早退（`plan()` 一眼能看完）

1. `dir === 'out' || dir === 'seed'` → `wait`（回声 / 自说自话）
2. `!isValidQqTarget(conversationKey)` → `wait`（发不到对的地方就不发）
3. 核心没给 `decision.say`、宿主也没注入 `compose` → `wait`

### execute 的六种失败（全是 `ok:false + code + hint`）

`qq.action-unsupported` / `qq.target-invalid`（键不合法）/ `qq.text-empty` / `qq.send-unwired`
（没注入通道，hint 指名 `sendToQQ`）/ `qq.send-suppressed`（语音问答期间被主动抑制，**不是故障**）/
`qq.send-failed`（含「通道什么都不返回」——bridge 的 `sendToQQ` 就是 resolve undefined，必须当失败）。

## 5 验证

```powershell
node scripts/test-surface-qq.mjs          # 17 项全过
node scripts/test-surface-contract.mjs    # 9 项全过（静态边界 + 契约归一 + 流水线）
node scripts/test-surface-pet.mjs         # 12 项全过（没被这次改动弄坏）
npm run test:audit                        # 234/245（另 11 条跳过），见 §8
```

## 6 三个坑

1. **`src/bridge.js` 没有任何顶层 export**（`^export` 命中 0，尾部是 `process.on(...)` + `main().catch()`）。
   所以「给 QQ 适配器接真发送」不是「改一行 import」，而是要先把 `sendToQQ` 这个闭包**暴露**出来——
   这是一刀独立的工作，别以为适配器写好了就「就差接线」。
2. **静态扫描撞上通道名字**：`qq.js` 的 hint 里指名 `src/bridge.js` 会被 `test-surface-contract.mjs` 的
   禁用字样扫描（`bridge.js`）当成越界。真正的越界 import 有 `ALLOWED` 白名单兜着，禁用字样是第二道网，
   所以把「带路径的全名」`src/bridge.js` 登记成例外是安全的（bare `bridge.js` 仍然被禁）。
3. **`--live` 拒绝而不是注 null**：有人会想「注个 null，让适配器逐条报 `qq.send-unwired`」。
   那会让一个能开起来的 `--live` 看起来像「QQ 真发已启用」，是最坏的一种误导。拒绝（退 2 + 说清缺什么）
   把缺口摆在明面上，接上之后删掉这段拒绝即可。

## 7 边界（没做什么）

- **没碰 `src/bridge.js`**：这一刀零改动到 1MB 的插件壳。真发送门面是下一刀。
- **没接模型**：`compose` 没注，`decision.say` 也没人给，所以 `--surface qq` 今天只会打印 `wait`。
- **没登记 `reply` / `send_image`**：`reply` 要 `message_id`（脑线 `KEEP_KEYS` 里没有），`send_image`
  要素材来源。做不到就不登记——假能力比没能力更坏。
- **没真发一条到 QQ**：`--live` 被拒，一次真实发送都没发生。

## 8 audit 与下一步

`npm run test:audit` → **234/245 scripts passed（另 11 条跳过）**，exit 0。失败名单 0。

**顺带修掉一个假绿（本笔的一部分）**：首次全量跑出来是 `235/245（另 10 条跳过）`，但核对日志时发现
实际有 **12 处**打印了「⏭ 跳过」，审计器只计了 10 条——差的那条是 `scripts/test-release-manifest.mjs`：
它开头打印「跳过（发版专用…）」却 `process.exit(0)`，于是被算进了 **passed**。这正是本仓
[环境闸那份 case](2026-12-02-live-gate-and-reverse-guard.md) 自己立下的规矩「跳过 ≠ 通过」被自己违反的地方：
一份什么都没测的测试占着分子的位置。改用统一的 `skip()`（`scripts/lib/test-gate.mjs` 的 `SKIP_EXIT = 77`）后，
总行变成 `234/245（另 11 条跳过）`——**分母没变，是那条从分子挪到了跳过里**。数字小了一个，
覆盖反而更真。（另一处「跳过」是 `test-forward.mjs` 的活端点段：它离线断言仍真跑并以 0 退出，计绿是对的。）

跳过名单（11 条，都要外部环境）：控制台 ×1、Playwright ×1、DSH 在跑 ×3、SnowLuma 网关 ×1、
真外网 ×1、live 配置 ×1、live B站 ×2、发版清单 ×1。

下一步（按离主线远近）：
1. **把 bridge 的 `sendToQQ` 暴露成薄门面**（`export function sendQq(key, text)`），然后删掉
   `desktop/main.mjs` 里那段 `--live` 拒绝、给 qq 适配器注上 `send`——QQ 表面就真的能跑了。
2. **bili 适配器**（Phase 3 最后一个表面），动作子集是 `like/comment/follow/danmaku`，比 QQ 复杂。
3. **「说什么」接模型**——否则 pet 和 qq 都只会 `wait`，串不起来。

## 9 回滚

`git revert <commit>` 单笔即可。适配器是新增文件，没有侵入既有路径；`desktop/main.mjs` 的改动只影响
`--surface` 分支。若只想关掉 QQ 表面，删掉 `scripts/test-audit.mjs` 里的 `test-surface-qq.mjs` 一行
（但反向守卫会把它当孤儿抓出来，所以要么删文件、要么在 `KNOWN_EXEMPT` 里写理由）。
