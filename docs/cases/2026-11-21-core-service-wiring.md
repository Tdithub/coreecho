# 案例：Phase 1 只读契约接线 —— ctx.provide('coreecho') 与 ExtensionHost 收窄

- 日期：2026-11-21
- 分支：`feat/core-contract`（Phase 0 契约 `123e709` 之上的第二步）
- 标签：[localpatch:core-contract]
- 关联：docs/cases/2026-11-20-core-contract.md（Phase 0 契约本体）、docs/CORE-CENTRIC-ARCHITECTURE.md §5/§9/§10

## 现象

Phase 0 把契约做成了纯函数库（`src/core-contract.js`），但没有任何调用方：
`ctx.get('coreecho')` 拿不到东西（coreecho 从未 `ctx.provide` 过），扩展拿到的
memory/align/bridge 仍是裸句柄（带 `syncQqToBili`、`addLink`、`bridge.call` 等
写通道）。契约只存在于文件里，不生效。

## 环境

- 工作树 `C:\Users\Muxi\coreecho-core-contract`（branch feat/core-contract，base local@865f772）
- 新 worktree 复现清单（照 Phase 0 案例 §验证）：junction `node_modules` → 主检出；拷 `config.json`（gitignored）
- 守则（用户拍板 §10.1）：**沙盒先验证测，绿了再实测**；case 必须分沙盒/实测两栏

## 根因

1. 宿主从未把 core 暴露成 Cordis Service：`plugins/coreecho/lib/index.js` 只有
   `ctx.get(...)` 没有 `ctx.provide(...)`（设计稿 §9.1 记录的关键事实）。
2. `ExtensionHost.createApi()` 直接下发 `this.memory / this.align / this.bridge`
   裸对象，写函数（syncQqToBili/addLink/updateLink/removeLink/approveCandidate/
   rejectCandidate/start/stop/restart/call）对任何扩展可达——违反 P3「只读不改」。

## 完整逻辑

三层各管一段，最终只读是**机制**不是约定：

```
src/core-contract.js            契约本体（Phase 0，已测）
        ↑ import
plugins/coreecho/lib/core-service-host.js   宿主适配层（读盘：真实记忆卡/配置/对齐）
        ↑ createHostCoreService() 只构造一次
plugins/coreecho/lib/index.js apply()  ─┬─ ctx.provide('coreecho', coreService)   ← 外部插件入口
                                        └─ new ExtensionHost({ core: coreService }) ← 扩展入口
```

- `core-service-host.js`（新，~100 行）：`readCardSnapshot()`（activeMemoryPaths →
  loadMemoryCard||createEmptyCard → normalizeCard → {records, schemas}）、
  `readTerminalConfig()`（readUnified().config['core']，终端要真值判断 enabled，
  但只读自己那块）、`readSafeConfig()`/`readAlignLinks()` 供后续 describe 扩展。
- 接线（index.js）：`typeof ctx.provide === 'function'` 判存在 + try/catch +
  老宿主降级日志（dsh-meme 同款写法）；两个入口**共用同一 Service 实例**——
  构造两回就有两份读快照，等于把单一决策中枢拆成两半。
- 收窄（extensions.js）：createApi() 的 memory/align/bridge 换成只读门面
  `memoryRead/alignRead/bridgeSafe`（Object.freeze；方法名与宿主原句柄一致，
  扩展不改调用名），新增 `core: coreService(manifest)`。写函数**不出现在门面上**
  ——不存在比抛错更硬。未注册 core 时 `api.core === null`，调用方兜底不抛。

## 修法

| 文件 | 改动 |
| --- | --- |
| `plugins/coreecho/lib/core-service-host.js` | 新增：宿主读盘适配层（唯一 `createHostCoreService`） |
| `plugins/coreecho/lib/index.js` | +23 行：import、apply() 开头构造一次 + provide 块、ExtensionHost 传 `core: coreService` |
| `plugins/coreecho/lib/extensions.js` | +63/-4：构造器 `core=null`、createApi() 四门面、写通道下架 |
| `scripts/test-core-service-wiring.mjs` | 新增：接线断言测试（四段，见下） |
| `package.json` | +1：`test:core-service-wiring` |
| `plugins/coreecho/lib/core-service-host.js`（补丁） | memory-card import 挂 `?rev=20261117-inboxids`（rev-sync 测试抓的，见踩坑 ④） |

## 验证

守则 §10.1：分两栏。**实测栏未跑，见「遗留」。**

### 沙盒（已全绿）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 契约本体 | `npm run test:core-contract` | core contract tests OK |
| 接线断言（新） | `npm run test:core-service-wiring` | core service wiring tests OK |
| rev 一致性（新踩雷点） | `node scripts/test-core-rev-sync.mjs` | ✅ 通过（挂 rev 后） |
| 全量审计 | `npm run test:audit` | **154/179，失败集合与主检出基线逐项相同**（26 项全部为基线既有），零回归 |
| 语法 | `node --check` 三个改动文件 | 通过 |

新测试四段守什么：① Service 形状/冻结/13 写通道不存在/真实卡 816 条可读、
终端关着时 affect=null decision=null 是契约行为；② 扩展 api.core 非空+冻结+
LEAK_PROBES 四组写通道名逐一不存在；③ 老宿主降级 api.core===null 不抛；
④ 接线金丝雀（index.js 必须含 `ctx.provide('coreecho'`、`core: coreService`，
`createHostCoreService({` 只许出现 1 次）。

### 实测（待做）

1. 重启 DSH（桥接只在启动时读配置，插件加载同理由宿主控制）。
2. 日志应出现：`[core-contract] 只读 Service 已注册（version 1.0.0）`；
   老宿主则出现「宿主没有 ctx.provide」降级行。
3. 回归确认：QQ 唤醒、B站 生物钟、桌宠对话、设置页各 Tab 读写（尤其记忆卡
   维护、对齐审批、桥接启停——这些走宿主自身路由，不受扩展门面影响）。
4. 现有已安装扩展（extensions/ 目前无启用项，`lib/extensions/` 为空目录）：
   启用一个样例扩展，确认 `api.memory.memoryStatus()` 可调、写函数确实不存在。

## 踩坑

1. **终端关着 ≠ 结构缺失**：默认 config `enabled:false`，`queryCore` 短路返回
   `affect:null, decision:null`（src/core-terminal.js 76-79 行）。第一版测试断言
   `affect.tone` 存在而失败——改断言短路行为，enabled 路径归 test-core-contract.mjs。
2. **金丝雀计数**：`createHostCoreService\(` 数出 1 不是 2——import 行没有括号。
   改数调用形态 `createHostCoreService\(\{`，期望恰 1 次。
3. **pwsh 5 不支持 `&&`**，串联命令用分号或分行。
4. **rev-sync 抓到真问题**：`test-core-rev-sync.mjs` 要求插件文件引用
   `src/memory-card.js` 必须挂 `?rev=20261117-inboxids`（热重载不产生多模块实例）。
   audit 里它失败但单独跑被 cua-service 的失败输出干扰排错了两遍——先单独复跑
   定位到 `core-service-host.js:20`，补 rev 后通过。教训：audit 失败先**单独复跑**
   失败项再下结论（铁律「不盲目跑探针」的反面：该跑的一个不能省）。

## 回滚与残余

- 回滚：`git revert` 本次提交即可。收窄只影响 `createApi()` 下发面，宿主自身
  路由（设置页 API、桥接控制）不经过门面，回滚无数据迁移。
- 残余（记 §10 清单，不阻塞）：
  - Q1：`queryCore` 何时默认开（点火的钥匙，Phase 2 前必须拍板）。
  - Q3：写通道下架对既有扩展的破坏性（当前无启用扩展，风险为零窗口期）。
  - `describe()` 目前不含 memory/align/config 的只读视图（readSafeConfig/
    readAlignLinks 已备好，等有调用方再进契约，避免提前固化）。

## 发布交接块（可直接转发）

> **改动**：coreecho 插件注册只读 Cordis Service `ctx.get('coreecho')`
> （terminal.decide/status + describe，无任何写通道），并把扩展拿到的
> memory/align/bridge 收窄成只读门面（写函数不再出现在扩展 API 上）。
> **是什么**：Phase 0 只读契约（src/core-contract.js）的接线步；「万物连于 core」
> 的第一根真实管道。
> **怎么生效**：随插件加载自动注册，无需配置；重启 DSH 后日志出现
> `[core-contract] 只读 Service 已注册（version 1.0.0）`。
> **怎么验证**：`npm run test:core-contract && npm run test:core-service-wiring`；
> 全量 `npm run test:audit` 与基线 154/179 一致。
> **怎么回滚**：revert 本次提交，无数据迁移。
> **风险**：低——终端默认关（Q1 未拍板），注册的 Service 行为是「如实报告
> disabled」；扩展门面收窄当前无启用扩展受影响。
