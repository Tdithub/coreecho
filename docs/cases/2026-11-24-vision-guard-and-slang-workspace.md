# 2026-11-24 看图三连失败 + 黑话学习永久失败

## 现象

两件长期悬挂的老问题，都是「日志每天都报，但没人知道为什么」那一类：

1. `[media] 看图失败(dashscope) HTTP 400` + `[media] 看图失败(apapi) HTTP 403` + `[media] 看图失败(apaisub) HTTP 403`，紧跟一条 `[media] 入站图片转文字为空（视觉接口都没返回内容）`。同一时刻三家一起挂，下一张图又恢复正常。当天 bridge.log 里这种「三连失败」共 6 组（17:11、17:12、17:59、18:01、18:15、18:40），而成功 92 次，全部来自 dashscope。
2. `黑话提取失败 (group:643229328): 学习会话 turn 未正常完成：error`，从 14:58 起每约 5 分钟一次，当天 29 次，黑话库自 2026-11-20 起再没更新过。

## 环境

- 主干工作区 `C:\Users\Muxi\coreecho`，分支 main，HEAD `a46e7c9`。
- 桥接 PID 74744（DSH 插件 supervisor 托管），`/api/diag` 正常。
- 视觉候选顺序：dashscope(qwen3-vl-plus) → apapi(deepseek-v4.1-flash) → apaisub(gpt-6.1-sol)，都在 `src/bridge.js` 的 `DESCRIBE_CANDIDATES`。
- 黑话学习会话 id 存在 `state/slang-session.json`，会话 body 在 `~/.dsh/sessions/--C-Users-Muxi-surfcore-state-slang-agent--/<id>/session.v4.jsonl.zstd`。

## 根因

### 一、看图：错误分类做错了，把「图不行」当「服务不行」

直接用三家真实凭证各打一次（文字 ping + 1×1 PNG）：

| 供应商 | 文字请求 | 图片请求 |
|---|---|---|
| dashscope | 200（key 有效） | **400** `<400> InternalError.Algo.InvalidParameter: The image length and width do not meet the model restrictions. [height:1 or width:1 must be larger than 10]` |
| apapi | **403** `INSUFFICIENT_BALANCE` | 403 同上 |
| apaisub | **403** `INSUFFICIENT_BALANCE` | 403 同上 |

所以那 6 组「三连失败」的真正结构是：

- dashscope 的 400 **不是服务故障，是这张图本身被上游拒收**（尺寸不合规，典型就是 1×1 占位图 / 极端缩略图）；
- 另外两家根本是**账号余额为 0**，属于「死了」而不是「这次失败」，却每张图都被再叫一遍；
- 代码两处失明：`if (!res.ok) { log('[media] 看图失败(' + cand.name + ') HTTP ' + res.status); continue; }` —— **只记状态码，不记上游原话**，所以 400/403 的区别永远看不出来；也没有任何「这家刚拒过我就别再叫」的记忆。

### 二、黑话：会话的工作目录在改名后失效了，而复用检查没查这一项

流式解压会话事件日志（zstd 多帧，必须按帧魔数 `28 B5 2F FD` 切帧逐帧解，`zstdDecompressSync` 一次只解第一帧），拿到 `turn/end` 的真实 reason：

```
{"kind":"error","error":{"message":"working-directory: directory does not exist:
 \"C:\\\\Users\\\\Muxi\\\\surfcore\\\\state\\\\slang-agent\"; the current working directory
 \"C:\\\\Users\\\\Muxi\\\\surfcore\\\\state\\\\slang-agent\" is also unavailable","code":"UNKNOWN"}}
```

会话的工作目录是**创建时固定**的。这条学习会话建于 2026-11-19，那时仓库还叫 surfcore，`STATE_DIR` 指 `C:\Users\Muxi\surfcore\state`；仓库改名成 coreecho 后 `STATE_DIR` 变成 `C:\Users\Muxi\coreecho\state`，老目录不复存在 → 这个会话每一次 turn 都在开工前就被 DSH 拒掉。

而 `ensureSlangLearnerSession()` 的复用检查只做了两件事：`saved.preset !== preset` 和 `ensureChatModel(candidate) === 'not-found'`。会话本身在 DSH 里「存在」，两个检查都过，于是永远复用这条死会话，每次都在 `turn/end` 拿到 `kind='error'`，日志只剩 `学习会话 turn 未正常完成：error`（bridge 只记了 kind，没记 reason 的正文，这也是它长期无法定因的原因）。

## 完整逻辑（修法）

### 1. 新增 `src/vision-guard.js`（纯函数，不碰网络/配置）

- `parseImageDimensions(buffer)`：读 PNG(IHDR) / JPEG(逐段找 SOFn) / GIF(小端) / WebP(VP8、VP8L、VP8X 三种码流) 的宽高；读不出返回 `null`。
- `checkImageSendable(dims, {minSide=10, maxSide=8000, maxPixels=4e7})`：任一边 ≤10 → `too-small`；超长边 → `too-large`；超像素 → `too-many-pixels`。**读不出尺寸时不拦**（宁可让上游自己拒，别把能用的图拦掉）。
- `createProviderCooldown({defaultMs=30min, now})`：`mark(name)` / `isCooling(name)` / `remainingMs(name)` / `clear(name)`，纯内存纯时间函数，`now` 可注入。

### 2. `src/bridge.js` 接上两道闸

- 顶层 `import { parseImageDimensions, checkImageSendable, createProviderCooldown } from './vision-guard.js?rev=…'`；`DESCRIBE_CANDIDATES` 后建 `const describeProviderCooldown = createProviderCooldown();`。
- `describeImageForModel()` 里，在拼 base64 之前先过尺寸闸，不合格直接
  `log("[media] 看图跳过：图片尺寸不合格(too-small 1x1（1 <= 10）)")` 并返回空——不再往三家服务各打一轮。
- 候选循环里进服务前先看冷却：`if (describeProviderCooldown.isCooling(cand.name)) { log('…供应商冷却中（剩余 N 分钟）'); continue; }`。
- `!res.ok` 时把上游原话带回来：`detail = (await res.text()).replace(/\s+/g,' ').slice(0,200)`，日志变成
  `[media] 看图失败(apapi) HTTP 403：{"code":"INSUFFICIENT_BALANCE",…}`；
  并且 **401/402/403 进冷却**（重试没用的那类），5xx/429 不冷却（留着重试）。

### 3. `ensureSlangLearnerSession()` 复用前核对工作目录

- 函数开头就算出 `const dir = path.join(STATE_DIR, 'slang-agent')`。
- `saved.preset !== preset` 之外新增 `else if (saved?.sessionId && saved?.dir !== dir)` → 打印「工作目录(旧)与当前(新)不一致，重建」并 `invalidateSlangLearnerSession()`。
- 新建会话时把 `dir` 一起写进 `state/slang-session.json`（`{sessionId, preset, dir}`），下一轮就靠它判断。

### 4. 测试夹具同步（这是本轮最容易被漏掉的一处）

`scripts/audit-bridge-harness.mjs` 是把 `src/bridge.js` **源码文本**塞进 `vm` 跑的：它按行删掉所有顶层 `import`，靠 `createContext({...})` 注入绑定。所以 bridge.js 每新增一个顶层 import，harness 就必须注入同一批导出，否则 `ReferenceError` 会把一堆无关用例带挂——本轮首跑 audit 就从 25 失败涨到 43 失败，报错全是 `ReferenceError: createProviderCooldown is not defined`。
修法：harness 里 `import * as opsLog`、`import * as visionGuard`，并在 context 里 `...opsLog, ...visionGuard`（`ops-log` 是上一轮 `a46e7c9` 引入 bridge 顶层 import 时漏注入的，同一个坑第二次踩，一并补上）。

## 验证

**沙盒**（`coreecho-sandbox`）：本轮改动直接落在主干（纯新增模块 + 局部接线，`git status` 可逐文件回退），沙盒未同步，故本栏记「未做」。

**实测**（主干）：

- `node --check src/bridge.js` / `src/vision-guard.js` / `scripts/audit-bridge-harness.mjs` 全过。
- 新增 `scripts/test-vision-guard.mjs`：**21 项全过**，覆盖 §1 四种格式尺寸解析、§2 送不送（1×1 / 10×10 拦，11×11 放行，超大拦，读不出不拦）、§3 冷却（mark/到期/隔离/clear）、§4 bridge.js 接线源码断言（含「dir 只声明一次」防重复 const）。
- 真实凭证探针（临时脚本，已删）：dashscope 文字 200、1×1 图 400 且**原话就是尺寸限制**；apapi/apaisub 均为 403 `INSUFFICIENT_BALANCE`。
- 会话事件定因：按帧解压 433 帧 / 1,581 行 / 746 条 turn 事件，最后 3 个 turn 的 reason 全是同一条 `working-directory … does not exist`。
- `node scripts/test-audit.mjs`：**154/180，26 失败**。失败集合 = 既有 25 项（token-guard / admin-gentle-ux / notify-channels / bili-interact / memory-card-wiring / vector-memory-wiring / embedding-packs-wiring / media-search / voice-gui / voice-system / dev-publish / voice-diagnostics / release-manifest / voice-gates / update-apply-result / plugin-compat / snowluma-channel-gate / launch-components / persona-layers / group-policy / context-snapshot / session-rollover / memory-card-act / limit-report / persona-classify）+ 环境 flaky 的 `test-cua`（桌面截图服务不可用）。**新增失败 0**。
- `test-core-rev-sync` / `test-core-boundary` / `test-ops-log` / `test-memory-card` 全绿。

## 遗留

1. **apapi / apaisub 两个账号余额为 0**（上游 403 `INSUFFICIENT_BALANCE`）——代码层已用冷却止血，但这两家要真能用得充值；否则它们只是「兜底名单里的两个死人」，建议后续要么充值，要么从 `DESCRIBE_CANDIDATES` 摘掉。
2. **dashscope 的尺寸限制目前按 md 文档写死的 10px 下限 + 8000px/4000 万像素上限**，各上游实际上限不同；如果以后同一张图被 400 拒绝但尺寸检查放行，日志现在会带上游原话，可直接按原话调阈值。
3. 黑话学习的新会话是在 `C:\Users\Muxi\coreecho\state\slang-agent` 下重开的；旧会话（`session-7096c309…`，工作目录指向已不存在的 surfcore 路径）留在 DSH 里不会再被用到，可在 DSH 侧手动归档。
4. 本轮改动未 bump `?rev=`：`vision-guard.js` 是新文件（不存在旧的缓存说明符），`bridge.js` 由独立进程重启加载，不依赖 DSH 插件热重载。