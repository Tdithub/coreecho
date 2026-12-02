# 2026-12-02 · 环境红用 exit 77 跳过 + 反向守卫堵住覆盖缺口

## 1. 现象

修完 20 条存量红（`docs/cases/2026-12-02-audit-reds-cleanup.md`，172/192 → 192/192）之后，
把「磁盘上有、名单里没有」的 52 条扫了一遍：**41 绿 / 11 红**。

11 条红里没有一条是产品缺陷，两类：

- **环境不在**：要 DSH 在跑（`test-dsh-auth` / `test-dsh-session-retire` / `test-dsh-v2-wait`）、
  要 SnowLuma 网关（`test-onebot-connection`）、要 Playwright（`test-console-ui`）、
  要 live 配置（`test-vision-media` 断言 `dsh.model` 是多模态）、要 live 数据
  （`test-bili-memory` 的分享池、`test-bili-dynamics` 的 state 基线）、要控制台
  （`test-console`）、要真请求外网（`test-mcp-web-search`）。
- **真陈旧/真 bug**：`test-bili-extension:86` 钉了字面量 `moved: "coreecho-bili"`
  （bundle id 早收进 `CHANNEL_PANEL`）；`test-console` 自己没清场、上一轮崩了会永久红；
  `test-forward` 端点失败打「⚠️ 跳过」把真问题吞了。

更要紧的是第二件事：`test-core-service-wiring` 这条**不在 audit 名单里**的测试，
从 2026-12-01 接「情绪再激活」起就是红的 —— 它写死 `terminalVersion === 4`，
而 `CORE_TERMINAL_VERSION` 已经 4→5。**结果形状变了一整轮，没有一道门发现。**
红得稳定 = 没人看；没进名单 = 不会有任何一行红。

## 2. 两条路线

| 路线 | 做法 | 问题 |
| --- | --- | --- |
| A. 继续不挂 | 环境红的都不进 audit，名单维持 188 | 缺口会继续长；已经长了 52 条，且其中 1 条真红被埋了整轮 |
| **B. 跳过要说话 + 反向守卫** | 环境不满足 → **exit 77**（专用跳过码），审计器单列「跳过」不计 passed；同时**磁盘上有、名单里没有 → 直接红** | 需要每个测试显式声明依赖（一次性成本），换来缺口不会再长 |

选 B。判据：**「跳过」和「通过」必须是两种结果**，且**没进名单本身就是一种失败**。

## 3. 改了什么

新增 `scripts/lib/test-gate.mjs`（`[localpatch:live-gate]`）：

- `SKIP_EXIT = 77`：跳过专用退出码，**绝不用 exit 0 冒充通过**。
- `liveEnabled()`：`process.env.COREECHO_LIVE === '1'`。
- `skip(name, reason, hint)`：打印 `⏭ 跳过 <name>：<reason>` + hint，`process.exit(77)`。
- `requireLive(name, reason, hint)`：没开 live 就 skip（reason 自动追加「（默认不跑：设 COREECHO_LIVE=1 才跑）」）。
- `requireModule(name, spec, hint)`：用 `module.createRequire` 解析，缺依赖就 skip（默认 hint `npm install --no-save <spec>`）。
- `canConnect(port, host, timeoutMs)`：`net.connect` 探端口，给「服务在不在」这类闸用。

`scripts/test-audit.mjs`：

- 循环里把 `result.status === SKIP_EXIT` 单列 `skipped++`，不计 passed。
- 总行变成 `Audit suite: X/Y scripts passed（另 N 条跳过：环境不在，见各自输出里的「⏭ 跳过」）`。
- **反向守卫**：读完名单后 `readdirSync(scripts/)` 取所有 `test-*.mjs`，凡不在名单、又不在
  `KNOWN_EXEMPT`（带理由的显式豁免表）里的 → `failed++` 并点名。
  `KNOWN_EXEMPT` 当前只有 3 条：`test-audit.mjs`（自己调自己=无限递归）、
  `test-bili-extension.mjs` 与 `test-setup-dsh-idempotent.mjs`（真·陈旧断言，待修）。

11 条环境测试接闸（各文件 import 后即调用，头注释写清「过去为什么红」）：
`test-dsh-auth`、`test-dsh-session-retire`、`test-dsh-v2-wait`、`test-onebot-connection`、
`test-mcp-web-search`、`test-vision-media`、`test-bili-memory`（以上 `requireLive`）、
`test-console-ui`（`requireModule('playwright')`）、`test-bili-dynamics`（缺 state 基线就 skip）、
`test-console`（没开 live / 3100 连不上就 skip）、`test-forward`（离线跑本地断言，活端点段单独跳过）。

顺带修掉的三个真问题（不是环境）：

- `test-core-service-wiring.mjs`：`assert.equal(verdict.terminalVersion, 4)` → 改成比对
  `CORE_TERMINAL_VERSION`（import 真源）。**版本号写死就是这种下场**。
- `test-console.mjs`：创建人格前先 `DELETE /api/roles` + 删 `roles/<name>.md`（清场）；
  收尾清理后轮询 10×200ms 等接口不再包含它（接口删完立刻查会读到上一轮缓存）。
- `test-forward.mjs`：端点失败从「⚠️ 跳过」改成 `failed += 1` + 「❌ 环境在但请求失败」。
- `test-bili-extension.mjs:86`：钉 `CHANNEL_PANEL.bili === "coreecho-bili"` + 页签表引用它，
  而不是钉字形（`plugins/coreecho/client-src/panel/panel-nav.js` —— 注意是 `client-src/panel/` 下）。

## 4. 验证

```bash
node --check scripts/lib/test-gate.mjs        # 12 个改过的文件都过了 node --check
node scripts/test-forward.mjs                 # 离线也跑：exit 0
node scripts/test-dsh-auth.mjs                # 未设 COREECHO_LIVE → exit 77
COREECHO_LIVE=1 node scripts/test-dsh-auth.mjs # 设了才真跑（没有 DSH 就会真失败，这是对的）
node scripts/test-bili-extension.mjs          # bili-extension: 9 passed
node scripts/test-core-service-wiring.mjs     # core service wiring tests OK
npm run test:audit                            # 见下
```

audit 实测：`Audit suite: 225/236 scripts passed（另 10 条跳过）` ——
这一次 exit 1 **不是测试红**，而是反向守卫自己抓出了 5 条孤儿
（`test-core-service-wiring` / `test-mcp-exec` / `test-mcp-host` / `test-mcp-safe` /
`test-mcp-servers-stdio`：全绿、全本地，只是从来没人写进数组）。补进名单后
`Audit suite: 230/241 scripts passed（另 11 条跳过）`。

## 5. 边界

- **跳过 ≠ 通过**：exit 77 是独立结果，审计器把它列在「另 N 条跳过」里，不进 passed。
- **反向守卫不是「必须全挂」**：`KNOWN_EXEMPT` 允许显式豁免，但必须写理由和「打算哪天修」；
  它防的是「悄悄漏掉」，不是禁止豁免。
- **本机 live 全跑没验**：`COREECHO_LIVE=1` 那条路需要在 DSH/SnowLuma/Playwright 都就位时人工跑一次，
  本次只验了「离线全部 exit 77」和「test-forward 离线 exit 0」。
- **`test-setup-dsh-idempotent` 没修**：它断言的是 DSH 配置副作用（profile bundles / link 依赖登记），
  要动 DSH 的安装目录，留作独立 case，仍在 `KNOWN_EXEMPT` 里。

## 6. 坑

1. **`@echo` 与 `$LASTEXITCODE` 都会被 PowerShell 吃掉**：批量跑测试时用 `Select-String` 抽行，
   别指望管道里的退出码（本仓所有 gate 脚本都靠 exit code，抽行会丢）。
2. **`client-src/panel/panel-nav.js` 不是 `client-src/panel-nav.js`**：第一次改错路径直接 ENOENT，
   而 `ok()` 会把异常包成「FAIL: <名字>」+ 栈，看起来像断言失败，实为路径错。
3. **跳过文案本身是接口**：`⏭ 跳过 xxx：<原因>` 会被审计器与人工同时读，原因必须说「缺什么」，
   不能写「跳过」了事（否则下次没人知道该装什么）。

## 7. 回滚

单个提交，`git revert <sha>` 即可。若只想临时恢复旧行为：删掉 `scripts/lib/test-gate.mjs` 的调用处
（把 `requireLive(...)` 一行去掉，测试会回到「真跑并真红」），反向守卫则需删 `test-audit.mjs` 里那段
`orphans` 检查。

## 8. 交接 / 下一步

- 反向守卫现在把「磁盘 241 条」全数纳入（11 条跳过 + 230 通过），缺口是 0。
- 剩下 2 条 `KNOWN_EXEMPT` 是真账，各开一个 case：
  - `test-setup-dsh-idempotent`：profile bundles / link 依赖登记的陈旧断言。
  - `test-bili-extension`：已修，可从豁免表移除（本 case 同批做掉）。
- 回到主线：桌面核心改造 Phase 3 表面薄化（`docs/CORE-CENTRIC-ARCHITECTURE.md`）。

> **附记（2026-12-02）**：本 case 立的规矩「跳过 ≠ 通过」在 `test-release-manifest.mjs` 上被自己违反过一次——
> 它打印「跳过」却 `process.exit(0)`，审计器把它算成 passed。已改走 `skip()`（exit 77），见
> [QQ 表面适配器 case](2026-12-02-surface-qq-adapter.md) §8 的「顺带修掉一个假绿」。教训不变：**审计器只看退出码，
> 不看输出里写了什么**——想「先不跑」就必须 exit 77。