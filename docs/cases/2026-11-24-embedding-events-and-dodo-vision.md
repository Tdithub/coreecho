# embedding runtime 事件日志 + 视觉候选换 dodo（2026-11-24）

## 现象

- 用户原话（三条指令）：①「记录事件的，出错能看到」②「已重启 dsh」③「apapi/apaisub」→「换当前用的」。
- 前情：11-21 07:09 那次 embedding 服务死掉，`service.err.log` 是 **0 字节**、`service.log` 停在三天前，于是「几点死的、怎么死的」全丢了，向量记忆与 CORE 语义召回软失败三天没人发现（见 [Embedding runtime 静默死亡三天](2026-11-24-embedding-runtime-silent-death.md)）。
- 另一条线：`bridge.log` 里 `[media] 看图失败` 每天都有几组「三连失败」（dashscope 400 + apapi 403 + apaisub 403），每组之后下一张图立即恢复。用真凭证实测后确认：**apapi / apaisub 两家账号余额为 0（403 `INSUFFICIENT_BALANCE`），早就死了**，还挂在候选里让每张失败的图白打两轮。
- 影响面：不丢用户数据、不花钱（失败请求不计费）；但**可观测性为零**——服务死、视觉全挂，日志里都只有一句软失败。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 桌面版（Web GUI 端口会随重启变） |
| CoreEcho 版本 | v1.0.0，HEAD `8902c1f` 起 |
| 安装方式 | junction：`~/.dsh/coreecho` → `C:\Users\Muxi\.dsh\surfcore`；runtime 包实际跑 `~/.dsh/coreecho/embedding-packs/runtime/service.mjs`，该路径经 junction 落到 `D:\软件\数据文件\surfcore-embedding-packs\runtime\service.mjs`（`fsutil hardlink list` 两边都只报这一个名字 = 同一个文件）。仓库里另有一份 `plugins/coreecho/runtime/embedding-service.mjs`（CoreEcho 变体），是**另一个文件**，重装 pack 时会覆盖安装目录那份 |
| 进程 | embedding service（node 跑 `service.mjs`，自带 ollama 子进程占 11435，自己听 18765）、桥接 `src/bridge.js`（3100）、DSH 宿主（跑插件与记忆卡维护） |
| 其它 | 服务日志在 `runtime/service.log`；discovery 在 `~/.dsh/coreecho/embedding-service.json`；凭证 `~/.dsh/.credentials.yaml` |

## 根因

- **代码位置**
  - `plugins/coreecho/lib/embedding-packs.js:602-616`：spawn runtime 时 `stdio: 'ignore'`，子进程 stdout/stderr 全丢 → 这就是 `service.err.log` 恒 0 字节的真因；而同文件 `:624` 的 `service.log` tail 逻辑本来就在读一个没人写的文件。
  - `plugins/coreecho/runtime/embedding-service.mjs`（= 安装目录的 `service.mjs`）：只有 `console.log`，**没有任何带时间戳的启动/退出/失败落盘**；`cleanup()` 只在 SIGINT/SIGTERM 走，硬杀（`taskkill /F`、断电、宿主强杀）什么都不留。
  - `src/bridge.js:10972` 段：`DESCRIBE_CANDIDATES` 里 `apapi` / `apaisub` 两家余额为 0 仍在候选；`DESCRIBE_ENDPOINT` / `DESCRIBE_MODEL` 两个常量已无使用点（死代码）。
- **问题链条**
  1. 服务被硬杀 → 没写任何日志、pid 文件残留、discovery 还指向旧 token。
  2. 下一次启动时**没人去比对「上次是怎么退出的」**，于是「三天前死的」这件事永远不可知。
  3. 视觉候选里两家死账号排在后面：每张被 dashscope 拒收的图，都要再打两轮 403 才放弃（`describeProviderCooldown` 只在 401/402/403 后冷却 30 分钟，第一次仍然白打）。
- **为什么之前没发现**：日志全被 `stdio:'ignore'` 吞掉；`service.err.log` 0 字节被当成「没崩」；视觉失败只记状态码不记上游原话，`403` 与「图不合格」混为一谈。

## 完整逻辑（给用户看的那一遍）

- **链路**
  - 起服务：DSH 宿主 → `plugins/coreecho/lib/index.js` 自愈/路由 → `embedding-packs.js startEmbeddingRuntime()` → spawn `service.mjs`（继承 fd）→ 服务写 discovery JSON（含 port/token）→ 插件 `resolveEmbeddingService()` 读 discovery → `core/vector-memory.js embedTexts()` POST `/v1/embeddings`。
  - 看图：入站消息带图 → `resolveMediaList` → `describeMediaToText` → `describeImageForModel(buffer, mimeType)`：先过尺寸闸（`src/vision-guard.js`）→ 按 `DESCRIBE_CANDIDATES` 顺序 POST → 成功返回 `text.slice(0,600)` 塞进上下文。
- **机制**：这是**可观测性**问题，不是功能 bug。功能上服务死会表现为「软失败」（`vector.service-down`），上层照常跑；所以「死因」只能靠进程自己写。而进程写不出去的原因是父进程把它的 stdio 扔了 —— 两层都得改，只改一层还是看不见。
- **爆炸半径**：embedding 服务 1 个进程 × 读者 2 类（向量记忆 tick 每 10 分钟、CORE 语义召回每轮唤醒）× 静默 3 = **6 分**；视觉候选 1 处 × 读者 1（入站图片）× 报错 1 = 1 分。不碰用户数据、不碰密钥，但视觉会花钱（换 dodo 后走的是同一把已付费 key）。
- **取舍**
  - A：只在 `service.mjs` 里加日志 —— 不够，stdio 还是被丢，日志根本落不了盘。
  - B：只在插件侧改 `stdio` 捕获 —— 不够，硬杀时进程没有机会写任何东西，「上次怎么死的」仍然不可知。
  - **选 A+B**：插件侧把 stdio 接到 `runtime/service.log`（继承 fd，父进程立刻关自己的句柄），服务侧再写结构化 `service-events.jsonl`（启动/退出/失败/心跳 + **prev-unclean-exit**）。成本约 50 行，无新依赖。
  - 视觉：不新造供应商抽象，直接换成桥接自己在用的 dodo（`config.dsh.provider='dodo'`，同一个 key、同一个上游），避免引入第三个供应商。
- **生效与重启**：`embedding-service.mjs` 要**重启服务**才生效（插件自愈或设置页启动）；`embedding-packs.js` 要**插件关开重载**；`bridge.js` 要**重启桥接**。三者互不替代。

## 修法

- `plugins/coreecho/runtime/embedding-service.mjs`（+ 安装目录同 inode 的 `service.mjs`，两份都写）：
  - 新增 `EVENTS_FILE`（`COREECHO_EMBED_EVENTS_FILE || SURFCORE_EMBED_EVENTS_FILE || HERE/service-events.jsonl`）、`EVENTS_MAX_BYTES=2MB`（超限轮转 `.1`）、`HEARTBEAT_MS=10min`、`counters{startedAt,requests,failures,embeddings,texts}`。
  - `recordEvent(event, detail)` 逐行 appendFileSync JSONL，**异常全吞**（日志绝不能把服务搞挂）。
  - 事件名：`start` / `ollama-backend` / `ollama-spawn` / `ollama-ready` / `listening` / `heartbeat` / `request-fail` / `server-error` / `signal` / `stop` / `exit` / `uncaught-exception` / `unhandled-rejection` / **`prev-unclean-exit`**。
  - `previousRunInfo()`：读 pid 文件 + `process.kill(pid,0)` 探活 → 若 pid 文件还在但进程没了，先记 `prev-unclean-exit{prevPid, alive:false, hint}`，再在 `start` 里带上 `prevUnclean:true` 与 `lastEvent`。**这就是「死亡窗口一眼可算」的实现。**
  - `ollamaChild.on('exit'|'error')` 也记 —— 自带 ollama 挂掉同样要留痕。
- `plugins/coreecho/lib/embedding-packs.js`：新增 `openRuntimeLog(runtimePath)`（2MB 轮转、失败回退 `stdio:'ignore'`），两处 spawn 都改用 `capture.stdio`，spawn 后 `capture.close()` 再 `child.unref()`。
- `src/bridge.js`：
  - 删死代码 `DESCRIBE_ENDPOINT` / `DESCRIBE_MODEL`。
  - `DESCRIBE_CANDIDATES` → `dashscope(qwen3-vl-plus)` / `dodo-sol(gpt-6.1-sol)` / `dodo-terra(gpt-6.1-terra, timeoutMs:60000)`；超时改 `AbortSignal.timeout(cand.timeoutMs || 30000)`。
  - 空 content 日志带上 `finish` 与 `reasoning_content` 长度，能区分「模型只会思考」和「被截断」。
- 回滚：`git revert <commit>`；服务侧与插件侧改动互相独立，可单独回滚。

## 验证

| 项 | 沙盒 | 实测 |
| --- | --- | --- |
| 语法 | 未做（本轮直接在生产仓库改，属运维 + 插件层小改动，无沙盒副本） | `node --check` 全过：`src/bridge.js`、`plugins/coreecho/lib/embedding-packs.js`、两份 `embedding-service.mjs` |
| `openRuntimeLog` 行为 | 未做 | 临时脚本：追加写 → `"hello-line\n"`；第二次追加 → 两行；打不开的路径 → 回退 `ignore`；Windows detached spawn 子进程继承 fd 有效（`child-stdout-ok` / `child-stderr-ok` 都落到 `service.log`） |
| 事件日志自动化 | 未做 | 新建 `scripts/test-embedding-runtime-log.mjs`：**9 passed, 0 failed** —— 真起服务（临时目录 + 空闲端口 + 必然失败的 ollama URL + `HEARTBEAT_MS=300`），验证 discovery、`start/ollama-ready/listening`、心跳、`request-fail`（带 code）、硬杀后 pid 残留、**再次启动记 `prev-unclean-exit` 且 `start.prevUnclean=true`** |
| 视觉候选自动化 | 未做 | `scripts/test-vision-guard.mjs`：**23 passed, 0 failed**（新增「候选里不再有 apiapiapi / 无死常量」「空 content 日志带 finish/reasoning 线索」两条） |
| 三家候选真打 | 未做 | 解析 `bridge.js` 源码里的候选逐个真打（真 key + `plugins/coreecho/docs/ui-advanced.png`）：`dashscope` OK 4742ms / 249 字 / finish=stop；`dodo-sol` OK 5764ms / 116 字 / finish=stop；`dodo-terra` 30s 超时 → 放宽 60s 后 **41369ms / 94 字 / finish=stop**（所以 terra 单独 60s）。另测 `deepseek-v4.1-flash-1017` 在此场景 content 为空（733 字全在 `reasoning_content`、finish=length），故不用它做视觉 |
| 硬杀 → 死亡窗口（线上） | 未做 | `taskkill /PID 58576 /T /F` → pid 残留 58576、discovery 仍在 → 插件关开重载 → 15:47:13 自愈拉起 PID 78568，`service-events.jsonl` 立刻出现 `prev-unclean-exit{prevPid:58576,alive:false}` → `start{prevUnclean:true,lastEvent}` → `ollama-spawn` → `ollama-ready` → `listening` |
| 服务健康 | 未做 | `/health` → `{"ok":true,"status":"ok","service":"surfcore-embedding","apiVersion":"v1","backends":{"local":"bundled","cloud":false}}`；18765 归属新 PID；`service.log` 重新有内容（spawn 捕获生效） |
| 桥接加载新视觉代码 | 未做 | `stop-qq-bot.ps1` 停 74968 → supervisor 45 秒后拉起 PID 20984（23:49:29）；`/api/diag` 正常、`eventsFile=C:\Users\Muxi\coreecho\state\events.jsonl`；`bridge.log` 显示会话模型设为 `dodo/deepseek-v4.1-flash-1017` |
| 回归 | 未做 | 见 commit 前的 `npm run test:audit` 结果（基线 154/180 = 既有 25 + `test-cua` 环境 flaky，新增 0） |

**没验证到的部分（老实写）**：真实 QQ 图片走完整链路（`入站图 → describeImageForModel → dodo-sol`）还没等到一张图；上面「三家候选真打」是直接按源码里的候选常量打的，等价于候选循环本身，但绕过了函数边界。尺寸闸的 `看图跳过：图片尺寸不合格` 日志也还没在真实流量里出现过。

## 遗留 / 后续

- `service.err.log` **仍然是 0 字节**：服务的 `console.error` 现在会进 `service.log`（spawn 捕获生效），但那个文件本来就没内容。真正的死因看 `service-events.jsonl`，别再看 err.log。
- **安装副本的 `pack.json` 里 `service.mjs` 的 sha256 已经对不上了**（manifest 记 `7246ba63…`/13461B，实际 `8415a872…`/19196B）。这**不影响运行**：`verifyPackFiles()` 只在**导入/安装**时校验（`src/embedding-packs.js:205,224`），装好之后不再复核。但下次重装/更新这个 pack 包时，安装目录的改动会被覆盖 —— 真正的耐久源是仓库里的 `plugins/coreecho/runtime/embedding-service.mjs`，重装后要把事件日志那一段重新同步过去（或先更新 pack 包）。
- 仓库里的 `plugins/coreecho/runtime/embedding-service.mjs`（CoreEcho 版，`COREECHO_EMBED_*` 前缀 + 多一个 `reportCloudUsage`）与安装目录实际跑的 `service.mjs`（SurfCore 版，`SURFCORE_EMBED_*`）**本来就是两个变体**，不是同一份文件；本次两边都加了事件日志，但只有安装那份在线上跑。
- `~/.dsh/.credentials.yaml` 里 `APIAPI_API_KEY` / `APIAPI_SUB_API_KEY` 两把死 key 还在（代码已不读），要不要删由用户决定。
- `service-events.jsonl` 只保留一份 `.1` 轮转（2MB×2），足够；若要长期归档再考虑按天切。
- `HEARTBEAT_MS` 目前只能用环境变量覆盖，插件侧没暴露配置项。
- `dodo-terra` 41 秒才回，排在最后一道；如果它经常被用到，说明 dashscope 与 dodo-sol 同时不可用，那时更该先查前两家。

## 实装检测（2026-11-25 00:19–00:24，线上）

**先备份再动**：`C:\Users\Muxi\.dsh\_quarantine\prod-backup-20261125-001904\`

- `embedding-packs-runtime\`：线上真跑的那份 `service.mjs`（19196B）+ `pack.json` + `run/stop.bat` + `service-events.jsonl` + `service.log` + 两个 pid 文件
- `config.json`、`embedding-service.json`
- `_MANIFEST.txt`：git HEAD `ca6505d`、运行中 pid（服务 78568 / 桥接 71428）、备份与线上文件的 sha256 前 16 位、回滚四步（代码 `git reset --hard` / 运行时副本覆盖 / 配置覆盖 / 进程重启）

| 检测项 | 手法 | 线上结果 |
| --- | --- | --- |
| 看图整链（真图） | `POST /api/socialV2/forward-media`（该端点内部就是 `fetchMediaData` → `describeImageForModel`，与入站图片同一条函数）传百度 logo PNG 6KB | `[media] 取图 #1 image 6KB` → `[media] 已转成文字(dashscope，49 字)`，返回「图中可见红色的“Bai”和“百度”字样…」 |
| 尺寸闸（线上真拦） | 同一端点传 `placehold.co/5x5.png`（上游实际给 10×10） | `[media] 看图跳过：图片尺寸不合格(too-small 10x10（10 <= 10）)`，**没有向任何供应商发请求**，返回空描述 |
| WebP 格式 | 传 `gstatic.com/webp/gallery/1.webp` 30KB | `已转成文字(dashscope，57 字)` —— dashscope 也吃 WebP，不是必须落到 dodo |
| 事件日志：失败路径 | 用错 token 打 `POST 127.0.0.1:18765/v1/embeddings` | 401 落盘 `{"event":"request-fail","status":401,"code":"auth.invalid","error":"缺少或错误的 Bearer token","path":"/v1/embeddings"}` |
| 事件日志：心跳 | 观察 30 分钟 | 23:57 / 00:07 / 00:17 各一条 `heartbeat`，`requests` 5→7→8、`failures` 0、`uptimeMs` 递增 |
| spawn 捕获 | 看 `service.log` | 23:47:14 有 `[embedding-runtime] listening …`；备份时对该文件 `Get-FileHash` 报共享冲突 = 服务进程持有 fd，继承生效 |
| 语义召回 / 向量记忆 | `plugin.log` + 向量索引 | `向量记忆已整理：新增 14 条，编码 2 条，索引 5052 条`；`bridge.log` 无 `[CORE 语义召回] 取相关度失败` |
| 黑话（上一 commit） | `bridge.log` | 23:57:47 `+7 条`、00:13:57 `+6 条`，换会话后持续成功 |
| CORE 终端图式（更早 commit） | `core-shadow.jsonl` | 私聊 `schemaCount=31`、`memories=3`（此前恒 0） |

**仍未触发**：`dodo-sol` / `dodo-terra` 的兜底没在线上跑到 —— 这三次 dashscope 全成功，候选循环轮不到第二家。这不是问题（稳态就该如此），但「线上真的会落 dodo」目前只有单测断言 + 同机按同形请求真打过的证据，没有线上流量证据。

**副产物**：故意打的 401 让服务的 `counters.failures` 从 0 变 1（之后每条 `heartbeat` 都会带着这个 1）。要还原就正常重启服务（SIGTERM → `cleanup()` → `stop`，pid 文件被清掉，下次 `start` 不会误报 `prev-unclean-exit`，counters 归零）。
