# Stage A 核心抽离：21 模块迁 `core/` + 旧路径留 shim

## 现象

- 用户原话（m03932）：「我们只要我们设计文稿的核心，其余做成第三方插件」；（m00209）「设计稿方向有些错误，surfcore 才是我们要摆脱的，我们的 coreecho 是 surfcore 的改版」。
- 本 case = 方案 v2 的 **Stage A**：把「设计文稿明文写的机制」从 `src/` 抽进独立 `core/` 目录，`src/` 旧路径留 re-export shim，让仓库其余部分零改动继续工作。
- 影响面：纯重构，**行为零变化**；不碰任何运行数据 / 密钥 / 花钱逻辑。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows，DSH 桌面版 |
| CoreEcho 版本 | v1.0.0（HEAD 9405063） |
| 安装方式 | git 主干 `C:\Users\Muxi\coreecho`；沙盒 `coreecho-sandbox`（robocopy 复制，禁 git clone） |
| 其它相关版本 | Node v24.12.0 |

## 根因（为什么做这个迁移）

- 前两份架构文档（`docs/CORE-CENTRIC-ARCHITECTURE.md` §6、`docs/CORE-HUB-REFACTOR.md`）只说「core 有 7 个文件」，实测相对 import 闭包是 **22 个**，且边界含跨层反向依赖（`plugins/coreecho/lib/privacy.js` 被 core 5 个模块 import，框架级倒挂）。
- v1 用「相对 import 闭包」定边界 → 测的是 surfcore 引擎边界，不是 CoreEcho 核心。v2 判据两条：① 设计文稿明文写了（能对到章节）；② 打开文件看不到 qq/bili/voice/群/宿主。文稿全文检索 `场地`/`venue`/`脱敏`/`隐私`/`锁` 全 0 命中。
- 三层划分：**机制 16**（顶层）+ **待定 2**（memory-route、recall-eval，`[core-pending]`，用户 m00373「这两个可以先留着」）+ **支撑 4**（`core/support/`：safe-text / venue-gate / inbox-lock / privacy，`[core-support]`）。
- 决策：core 从 surfcore 的三层形态（host/shell、host/services、extensions/api、subplugins/cordis.patch.yml、ctx.get('coreecho')）**不继承**——DSH 已是宿主、两套加载器=两套契约、ctx.get 焊死 cordis、extensions/api 给裸句柄无边界。替代 = 自长最小外壳 runtime/（后续 Stage）。

## 完整逻辑

- **链路**：`src/*.js`（21 个）过去是 21 个核心模块的实现；现在实现搬进 `core/*.js`，`src/*.js` 只剩 `export * from '../core/<m>.js?rev=20261125-fullcard-paths'`。`plugins/coreecho/lib/` 68 处 `?rev=` import 与 src 内部 134 处相对 import **零改动**（shim 保住原 specifier）。
- **机制**：把「移动文件」与「重构」解耦——旧路径 shim 是 re-export，导入方（QQ 桥、插件 lib）看到一个与原来完全相同的导出面，TypeError/行为全部不变。`test-core-rev-sync.mjs` 强制「src shim 与 core 内相对 import 用同一 rev」，与 `aa99767 rev 全局化` 的产物一致，避免父模块重载、子模块被 Node 缓存复用导致的模块级状态分裂（`memory-card.js:58 hitCooldownCache` 等表层 Module 状态）。
- **单实例纪律**：`export *` **不转发 default**，`mood-valence.js` 末尾 `export default valenceFromMood` 是唯一 default（全仓无 import 点），shim 显式补 `export { default }`。`core/index.js` 门面 22 个命名空间全部带 `?rev=20261125-fullcard-paths`（privacy 不带，与 core-terminal 同实例）。
- **爆炸半径**：25 个 import 面（插件 lib 34 个模块里只有 5 个属核心；隐私 5 处 src + 6 处插件 lib 共 11 个真引用点）。纯代码重构 0 数据暴露。
- **取舍**：A「直接删旧路径 + 改全部 import」→ 改 68+134 处 import，大爆炸、难回滚；B「旧路径留 shim」→ 零 import 改动，git 天然可回退，选 B。
- **生效与重启**：行为零变化，**不为行为变更而重启**；代码布局要让运行中生效，需下次插件关开重载（`plugin_manager set_plugin include:coreecho` 关→开）或 DSH/桥接重启。线上进程当前跑旧实体实现，与 core 实体逻辑一致，无回归。

## 修法

- 落盘（回灌到主干）：
  1. `core/` 23 文件：16 机制 + memory-route + recall-eval + `core/index.js` 门面，`core/support/` 4 文件。
  2. 21 个 `src/<m>.js` → shim（2 行注释 + `export * from '../core/<m>.js?rev=20261125-fullcard-paths'`）；`src/mood-valence.js` 多一行 `export { default }`。
  3. `plugins/coreecho/lib/privacy.js` → shim（`export * from '../../../core/privacy.js'`，不带 rev）。
  4. `core/index.js`：`CORE_API_VERSION='1.0.0'`、`CORE_REV`、`CORE_MODULES`、`CORE_PENDING`、`CORE_SUPPORT`、22 命名空间转发 + 2 工厂（`createMemoryEngine({paths,config,now,log})`、`createDecisionBrain({card,config})`，均 Object.freeze）。
  5. `scripts/test-core-boundary.mjs` 8 节边界测试。
- 回灌方式：`_tmp-backfill.mjs`（精确清单：备份 → 复制 core/ → 覆盖 21 shim + privacy shim + 边界测试 → 逐文件 SHA256 校验），回滚口令 `git checkout -- src plugins/coreecho/lib/privacy.js scripts/test-core-boundary.mjs && rm -rf core/`。临时脚本已删。
- 回滚方式：`git revert <commit>` 或上一条口令 + `_backups/stageA-backfill-20261124-43zh`。

## 验证

### 沙盒（robocopy 副本，禁管道 stdio / 禁 git clone）

- `node scripts/test-core-boundary.mjs` → 8 节全过（core 顶层 19 / 机制 16 + 待定 2 + 支撑 4 = 22 模块 / rev 20261125-fullcard-paths）。
- 29 个离线测试全绿；`test-core-shadow-report` 沙盒假失败（`spawnSync` 拿子进程输出，沙盒 EPERM，7 条假失败），`test-schema-volatile` 须 `workdir=仓库根`（读 `src/bridge.js` 按 `process.cwd()` 解析）。

### 实测（主干，回灌后）

- `node scripts/test-core-boundary.mjs` → 8 节全过（同上）。
- 42 个核心 / core 集成 / 依赖模块测试全绿。
- **test-audit 基线对比（stash 往返实测，非印象）**：
  - 基线（`git stash push -- src plugins/coreecho/lib/privacy.js scripts` 后）= **153/180 = 27 失败**。
  - 回灌后 = **155/180 = 25 失败**。
  - 集合对比：25 ⊆ 27，**NEW=0**；FIXED=2 = `test-memory-route-wiring` + `test-person-card-wiring`（正是修 rev 正则的两处）。
- 8 处测试适配（shim 化暴露 + rev 债务顺手修）：
  - shim 路径 6 处：`test-callname.mjs:64`、`test-memory-sharing.mjs:132`、`test-memory-card-wiring.mjs:17`、`test-person-card-wiring.mjs:12`、`test-memory-route-wiring.mjs:10`、`test-vector-memory-wiring.mjs:84`（`src/` → `core/`）。
  - rev 正则 2 处：`test-memory-route-wiring.mjs:13`、`test-person-card-wiring.mjs:17`（`/…from '\.\/x\.js'/` → 加 `(\?rev=[^']*)?`，先例 `test-dsh-model-follow.mjs:81`）。
  - `test-vector-memory-wiring.mjs:13` 同类 rev 正则**不修**（该文件有 3 个独立既有失败，修了仍红）。
- 没验证到的：`test-core-shadow-report`（沙盒假失败，主干可跑但未单独复跑）；线上进程重载后的行为（未重载，见「生效与重启」）。

## 遗留 / 后续

- Stage B–G 未做（宿主收口 34 处 import / 外围三块 / 内容平台 / QQ 域 / 平台渲染剥离 / surfcore 名字清尾 4 处）。
- test-audit 25 个既有失败未动（与 Stage A 无关，失败点读 bridge.js / plugins 等回灌未碰文件）。
- 沙盒的 8 处测试适配尚未同步回沙盒（可选，保持沙盒与主干一致）。
- `core/` 的 `[core-pending]`（memory-route、recall-eval）Stage G 前必清；recall-eval 零 src 运行时引用、memory-route 真消费方是 QQ 桥。