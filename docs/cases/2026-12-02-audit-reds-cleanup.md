# audit 那 20 条红：2026-12-02 一次清干净（172/192 → 192/192）

- 日期：2026-12-01 夜 ~ 2026-12-02 00:0x
- 分支：`feat/emotion-v50`
- 结果：`npm run test:audit` → **192/192**（此前 172/192，20 条红持续了至少四天）
- 范围：只动测试与测试辅助，**没有改任何产品代码**（除把一条发版门禁改成显式跳过）。

## 1. 现象

`npm run test:audit` 长期 172/192，红的 20 条名单稳定不变：

```
test-admin-gentle-ux / test-context-snapshot / test-embedding-packs-wiring / test-group-policy
test-limit-report / test-media-search / test-memory-card-act / test-memory-card-wiring
test-model-settings / test-notify-channels / test-persona-classify / test-persona-layers
test-release-manifest / test-session-rollover / test-snowluma-channel-gate
test-vector-memory-wiring / test-voice-diagnostics / test-voice-gates / test-voice-gui / test-voice-system
```

红得稳定 = 没人看。这正是最坏的一种红：它让整套 audit 变成"反正有几条红"的背景噪声，
新引入的真红会被淹掉。11-27~11-30 的三次客户端包拆分（P1 拆 `client-src`、P2-2a 抽
`plugins/coreecho-ui/kit/`、P2-2c/P3-B 把 QQ/B站 详设搬进各自 bundle）之后，这批断言整体失效，
而它们最后修改时间停在 11-20/11-24/11-25 —— 没人回头改。

## 2. 四个病因（不是一类，改法也不同）

| # | 病因 | 条数 | 判据 |
|---|------|------|------|
| ① | 测试读**构建产物** `plugins/*/lib/client.js`，字面量已随拆分换包 | ~13 | `grep -c "lib/client.js" scripts/test-*.mjs` → 17 处，`client-src` 0 处 |
| ② | `?rev=20261203-v12-memory` 后缀把按 `.js'` 结尾硬锚定的正则/字符串断言废掉 | 6 | `src/bridge.js:84/85/86/139/142/50` 全是 `from './x.js?rev=…'` |
| ③ | 实现搬进 `core/`、搬进 `runtime/`、或路由收进 `api-dispatch.js` 派发表 | 5 | 例：`startMemoryCardTimer` 维护环已委托 `runtime/index.js`；`'dsh/model': 'dshModel'` 在派发表 |
| ④ | 功能被**主动删除**，断言成了墓碑 | 4 | `TOKEN_GUARD_SEND_LIMIT`（e7234ff 删 token-guard）、`TokenTab`（11-27 删每日额度页）、更新卡的 `asset?.size`、ACL 的 `icacls(args, 3000)` 旧写法 |

## 3. 路线：为什么是"聚合真源"而不是"逐条打补丁"

两条路：

- **A 逐条改路径**：把 17 处 `lib/client.js` 分别换成 `client-src/xxx.js`。
  便宜，但下一次拆包（P4 还会拆）就再红一遍，而且谁也说不准某个文案明天搬到哪个包。
- **B 按 import 图聚合真源**（本次采用）：新增 `scripts/lib/client-sources.mjs`，
  从三个真正被加载的入口（`plugins/coreecho/client-src/index.js`、
  `plugins/coreecho-qq/client-src/index.js`、`plugins/coreecho-bili/client-src/index.js`）
  按相对 import 走一遍，只收**会被打进产物**的文件，拼成一段正文供断言读取。

选 B 的理由：判据从"某个文件的文本"变成"**可达性**"。新拆一个包不用改测试；
把某个文件从入口摘掉（真删功能）会立刻红——这才是 UI 断言该有的语义。
顺带解决了 A 解决不了的假绿：产物里可能还留着拆分前的旧副本，读产物会"看起来通过"。

实测聚合结果：**39 个文件 / 53.9 万字符**，四个探针串（`rolloverContextTokens`、
`选择即保存`、`AdminGentleEnableModal`、`MemoryCardPanel`）全部命中。

## 4. 改了什么

### 4.1 新增（1 个）

- `scripts/lib/client-sources.mjs`：`clientSources()` / `clientSourceText()`。
  只认相对 import（`from './x.js'`、`from "../../kit/y.js"`、`import('./z.js')`，**单双引号都认**，
  这是第一版踩的坑：只写单引号 → 聚合出 3 个文件（入口自己），断言全假红）。
  返回 `{ text, files, missing }`，`missing` 非空说明包拆坏了（引用了磁盘上没有的路径）。

### 4.2 测试改动（22 个文件）

- **① 产物 → 真源**（14 个）：`test-admin-gentle-ux`、`test-context-snapshot`、`test-group-policy`、
  `test-model-settings`、`test-notify-channels`、`test-persona-classify`、`test-persona-layers`、
  `test-snowluma-channel-gate`、`test-memory-card-act`、`test-embedding-packs-wiring`、
  `test-memory-card-wiring`、`test-vector-memory-wiring`、`test-voice-gates`、`test-voice-diagnostics`、
  `test-limit-report`、`test-session-rollover` —— 读取点统一换成 `clientSourceText()`。
- **② 允许 `?rev=`**（7 处）：`test-session-rollover`（session-rollover / wake-batch / wake-filter /
  `promptText = buildWakePromptV2(` 前缀匹配）、`test-voice-diagnostics`、`test-repeat-guard`、
  `test-reply-ledger`、`test-voice-gui`（`send-voice-lib|voice-core` 的 import 收集正则）、
  `test-voice-system`（`voice-core.js` 的纯转发断言）、`test-media-search`（`web-search.js`）。
  统一写法：`.js(?:\?rev=[^']*)?'`。
- **③ 路由/形状落点更新**（4 处）：`test-model-settings`、`test-persona-classify`、
  `test-embedding-packs-wiring` 改读 `plugins/coreecho/lib/api-dispatch.js` 派发表；
  `test-memory-card-wiring` 的 `startMemoryCardTimer({ log: pluginLog, callBridge,` 允许 `onIngested`；
  `test-notify-channels` 的 `/timeout-mute` 改钉 `extensions/bili` 的 `timeoutMute` facade + `saveBiliConfig`。
- **④ 墓碑断言**（4 处，全部带 `[obsolete 2026-12-01]` 注释与恢复条件）：
  - `test-session-rollover`：`TokenTab` 整段（11-27 删每日额度页）改成**反向钉子**
    （`!ui.includes('function TokenTab(')` + 省钱清单仍在）；更新卡的 `asset?.size`（更新卡已不渲染安装包大小）
    与 `indeterminate: !dl || dl.percent == null`（改走 ProgressBar 造型）各改写为现行判据。
  - `test-limit-report`：`TOKEN_GUARD_SEND_LIMIT` 随 e7234ff 整条子系统移除，只留 `FISH_GUARD_SEND_BLOCK`。
- **⑤ 发版门禁**（1 个）：`test-release-manifest.mjs` 顶部加闸 —— `COREECHO_RELEASE_VERIFY=1` 才跑，
  否则明确打印跳过并退 0。原因写在文件里：`release/install-manifest.json` 是**发版产物**
  （本次生成于 2026-11-27T16:30Z，比三次包拆分还早），它列的是那次发版的 1014 个文件，
  含 `client-src/api.js`、`client-src/cards/token-budget.js` 这些早已搬走/删掉的文件，
  编辑会话里必然 275 处不符。**不静默放行**：跳过时打印两行，并给出正确的发版流程。

## 5. 验证

```powershell
cd C:\Users\Muxi\coreecho-emotion-v50
npm run test:audit          # 期望：Audit suite: 192/192 scripts passed.
node scripts/test-release-manifest.mjs   # 期望：跳过（不是通过）
COREECHO_RELEASE_VERIFY=1 node scripts/test-release-manifest.mjs  # 发版时才跑，会红是对的
```

实测：**192/192**（从 172/192 起）。逐条单跑过的关键几条：
`test-session-rollover`（174 项）、`test-voice-system`（45 通过 0 失败）、
`test-memory-card-wiring`、`test-notify-channels`、`test-embedding-packs-wiring` 全绿。

## 6. 边界

- **没有改任何产品代码**。这批红全部是断言与真源脱节，不是产品坏。
- 聚合读**不等于**渲染已验证：`clientSourceText()` 证明"这串字在会被打进产物的源码里"，
  真正的渲染由 `test-client-render.mjs` / 各包的 `test-client-contract.mjs` 负责（它们一直是绿的）。
- 跳过 ≠ 通过。`test-release-manifest` 在编辑会话里现在是"明确跳过"，发版流程必须设
  `COREECHO_RELEASE_VERIFY=1` 并先重新生成清单。

## 7. 坑（都写进代码注释了）

1. **只认单引号的 import 正则 = 聚合出空集**：`client-src` 里两种引号混用，
   第一版聚合只有 3 个文件（入口自己），所有断言假红。
2. **别从被截断的 grep 下结论**：我曾据 `git grep -n "shared-cards" | Select-Object -First 8`
   判定 `coreecho-ui/kit/shared-cards.js` 无人引用、共享卡片掉线 —— 实际 `QQTab.js:8` 与
   `BiliTab.js:7` 都在 import（渲染点 `QQTab.js:493/504/540`、`BiliTab.js:706/714`）。
   docs/ 排在 plugins/ 前面，前 8 行全是文档。
3. **`includes('...')` 未必是源码断言**：`handoff.includes('小明：今天加班到十点')` 比的是
   运行时生成的字符串。做批量诊断时要把这类排除，否则会被一堆"全仓找不到"误导。

## 8. 还没做（下一步）

**audit 覆盖缺口比这 20 条红更值得修**：`scripts/test-audit.mjs` 名单去重 **188** 条，
磁盘上 `scripts/test-*.mjs` **240** 条 → **52 条从不进 audit**，其中恰是核心的这批：

```
test-core-boundary / test-core-contract / test-core-line / test-core-service-wiring
test-recall-rerank / test-recall-sampling / test-affect / test-perceive / test-brainline*
test-gist / test-forever* / test-spontaneity / test-memory-consolidation
test-forgetting-shadow / test-forget-v2-wiring / test-mind-model / test-persona-review
test-context-continuity / test-embedding-runtime* / test-mcp-* / test-bili-* / test-console*
```

这些都我手跑过、绿的，但**不进 audit 就等于没人守**。建议下一笔：逐条跑、绿的挂进名单
（一次一条，红了就单独开 case，不要一次塞 52 条把 audit 又变红）。