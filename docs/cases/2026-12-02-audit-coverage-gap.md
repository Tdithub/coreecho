# 审计覆盖缺口：240 条测试只有 188 条在跑（192 → 225）

- 日期：2026-12-02
- 触发：用户（m01915）「按你的意思」→ 清红过程末尾发现「红得稳定」之外还有个更安静的问题
- 影响面：只动 `scripts/test-audit.mjs` 的名单，零产品代码、零测试逻辑改动

## 1. 现象

`npm run test:audit` 修到 **192/192 全绿**之后，数字本身开始可疑：分母 192 是怎么来的？

- `scripts/test-audit.mjs` 的名单是**硬编码字符串数组**（`const tests = [...]`），新写的脚本不会自动入列。
- 磁盘上 `scripts/test-*.mjs` **240 条**，名单里（去重后）**188 条**，加上 4 条跨包路径 → 192。
- 也就是说 **52 条测试从来没被任何人跑过**，其中恰好是全项目最底层的那批：
  `test-core-boundary`、`test-core-contract`、`test-core-line`、`test-recall-rerank`、`test-affect`、
  `test-perceive`、`test-brainline*`、`test-gist`、`test-forever*`、`test-memory-consolidation`、
  `test-spontaneity`、`test-inbox-lock` …

**这才是真问题**：内核的守卫全部不在门禁里。它们绿着，但没人知道；哪天核心公式被改坏了，
`npm run test:audit` 依然「192/192 passed」，然后一路打进插件。

## 2. 先把 52 条全跑一遍（不猜）

临时脚本（不入库）：解析名单得已列入 → 扫磁盘得全集 → 差集逐条 `spawnSync(process.execPath, …)`，
记 GREEN/RED/TIMEOUT + 首个失败行 + 耗时。

结果：**41 绿 / 11 红**。红的 11 条全部是**环境依赖**，不是产品缺陷：

| 脚本 | 为什么红 |
| --- | --- |
| `test-dsh-auth`、`test-dsh-session-retire`、`test-dsh-v2-wait` | 要 DSH 在跑（`fetch failed` / control socket） |
| `test-console`、`test-console-ui` | 要 DSH 会话；UI 那条还要 Playwright |
| `test-setup-dsh-idempotent` | 要 DSH 配置目录 |
| `test-vision-media` | 要 `config.dsh.model` 是多模态（当前 `deepseek-v4.1-flash-1017`） |
| `test-onebot-connection` | 要 SnowLuma 网关在线 |
| `test-mcp-web-search` | 真请求 `mobile.moegirl.org.cn`（外网） |
| `test-bili-dynamics`、`test-bili-extension`、`test-bili-memory` | 要 live B站 数据/状态基线 |
| `test-forward` | 端点检查失败会打印「⚠️ 跳过」= **假绿**，不配当门禁 |

## 3. 只挂「不依赖外部服务」的 33 条

挂进 `scripts/test-audit.mjs` 末段的，都满足两条：**不起外部服务**（有本地假服务器的算合格，
`test-embedding-*` 就是 `createServer` + `127.0.0.1`）、**跑完不留状态**（不需要 `~/.dsh` 里的真数据）。

分五组，每组都写清楚为什么它在守卫什么：

1. 内核三层：`test-core-boundary`（目录三分类 + 门面快照）、`test-core-contract`、
   `test-core-line`、`test-core-shadow`、`test-core-shadow-report`。
2. 记忆数学：`test-affect`、`test-perceive`、`test-recall-rerank`、`test-recall-sampling`、
   `test-memory-consolidation`、`test-forgetting-shadow`、`test-forget-v2-wiring`
   —— 设计稿公式（W0/λ/重排 logit/睡眠重放）的唯一机械守卫。
3. 脑线三层：`test-brainline`、`test-brainline-host`、`test-brainline-bugfix-regression`、
   `test-gist`、`test-forever`、`test-forever-host`、`test-spontaneity`。
4. 契约与运维面：`test-inbox-lock`（两进程同写 inbox 丢事件）、`test-plugin-contract`、
   `test-model-options`、`test-ops-log`、`test-full-monthly`、`test-v2-wait`。
5. 纯格式化与本地服务：`test-voice-preview`、`test-vision-guard`、`test-memory-voice`、
   `test-bili-card`、`test-repeat-guard`、`test-reply-ledger`、`test-embedding-runtime-log`、
   `test-embedding-cloud-dimension`。

**没挂的 11 条在名单末尾留了注释说明**（含 `test-audit` 自己——调自己 = 无限递归）。
留注释的理由：下一个人看到「240 条只跑 225」，应该能立刻知道少的那 15 条是谁、为什么，而不是重新猜。

## 4. 验证

```powershell
cd C:\Users\Muxi\coreecho-emotion-v50
npm run test:audit
# Audit suite: 225/225 scripts passed.
```

分母从 **192 → 225**（+33），分子同步，**全绿**。跑完耗时约 100 秒（新增 33 条里最慢的是
`test-embedding-runtime-log` 1.4s，其余多在 100ms 级）。

## 5. 边界（这次不做的）

- **没把 11 条环境红改造成「能跑」**：`test-dsh-*` / `test-console*` 的正确做法是「DSH 在跑时跑、
  不在跑时明确跳过并说明」，那是另一笔（要统一一个 `requireLive('dsh')` 之类的闸）。
  现在把它们留在名单外，比挂进去变成随机红更好。
- **没设「新脚本自动入列」的守卫**：可以让 `test-audit` 反过来检查「磁盘上有、名单里没有」并报错。
  这次没做，是因为 41 条里还有 8 条没挂（环境依赖），自动守卫会立刻红；
  等那些环境闸做好之后再上这条守卫更合适。
- 没动任何产品代码，没改任何被挂测试的逻辑。

## 6. 坑

1. **分母漂亮 ≠ 覆盖到位**。192/192 全绿是个假的安全感；分母本身是手写的，手写的分母会漏。
2. **别用「跳过」来实现「通过」**（`test-forward` 那条就是）：环境不在时要么红、要么显式说明跳过
   且不计入 passed，不能算绿。
3. 数名单时别逐行正则：`test-audit.mjs` 里一个条目一行是常态，但多条目同行也存在，
   必须 `[regex]::Matches($text, "'(test-[a-z0-9-]+\.mjs)'")` 全量抓，否则会少数（我第一次数成 158）。

## 7. 下一步

- 给 11 条环境红做统一的「live 闸」（`SKIP_LIVE=1` 之类，跳过要打印原因且不计入 passed）。
- 之后给 `test-audit` 加反向守卫：磁盘上有、名单里没有 → 红（并排除 `test-audit` 自身）。