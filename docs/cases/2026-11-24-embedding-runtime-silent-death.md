# Embedding runtime 静默死亡三天：向量记忆与 CORE 语义召回同时瘸腿

- 日期：2026-11-24
- 影响面：向量记忆整理（每 10 分钟一次全失败）、CORE 决策脑终端的语义召回（每轮退回字面匹配）
- 结论：不是配置问题、不是模型缺失，是 **runtime 进程静默退出后无人负责拉起**

## 1. 现象

`~/.dsh/coreecho/plugin.log` 里每 10 分钟一条：

```
向量记忆整理失败：vector.service-down Embedding 服务不可达：fetch failed
```

`state/bridge.log` 里对应的是：

```
[CORE 语义召回] 取相关度失败（本轮退回字面匹配）：vector.service-down Embedding 服务不可达：fetch failed
```

当天统计：向量记忆失败 34 次、语义召回失败 8 次。两条链路都是**软失败**——记一条日志然后退回字面匹配，不报错、不中断对话，所以表面上「一切正常」，只有翻日志才能看见。

## 2. 环境

| 项 | 值 |
|---|---|
| runtime 包 | `D:\软件\数据文件\surfcore-embedding-packs\runtime`（`ollama.exe` 40MB + `service.mjs` + `ollama-models/`） |
| 服务端口 | 18765（Node service）→ 内部 11435（bundled Ollama） |
| discovery | `~/.dsh/coreecho/embedding-service.json`（junction → `~/.dsh/surfcore`） |
| 线上配置 | `vectorMemory = {enabled: true, provider: 'local', model: 'bge-m3', modelSpace: 'bge-m3@1024-f16-v1', topK: 4, minScore: 0.4}` |

## 3. 根因（两层）

**进程层**：`service.mjs`（PID 38432）与它 spawn 的 ollama 子进程（PID 24148）在 **2026-11-21 07:09** 之后就不在了：

- `service.out.log` 最后一行停在 `[embedding-runtime] listening http://127.0.0.1:18765 (ollama)`
- `service.err.log` 是 **0 字节**（不是崩溃栈，是硬杀或断电这类没有错误输出的死法）
- 目录里留下两个僵尸 pid 文件：`service.pid = 38432`、`.runtime-pid = 24148`（都指向不存在的进程）
- discovery 文件还写着 11-20 那次启动的 token（**stale 但不为空**，于是所有调用方都以为自己连得上）

另外系统里还活着一只更早的孤儿 ollama（PID 4660，启动于 11-18 13:14，父进程 28548 早已不存在），它继续占着 11435 端口——这正是「后续即使重拉 service，也会和它抢端口」的隐患。

**框架层（真正该修的那一半）**：插件对**桥接**有两道自愈——启动时 `void maybeAutoStartBridge()`，以及每 2 分钟一次的 `bridgeRepairTimer`（`plugins/coreecho/lib/index.js`）。但 **embedding runtime 一道都没有**：只有用户手动点「启动」或某条重建索引的路由被调用时才会 `startEmbeddingRuntime()`。所以它死了之后，唯一的症状就是上面那两条失败日志，没人负责拉起来，一躺就是三天。

## 4. 完整逻辑（为什么失败不报错、为什么死因无声）

调用链（`core/vector-memory.js`）：

```
embedTexts()
  → resolveEmbeddingService(cfg, {discoveryFile})
      读 discovery JSON（每次读盘，无缓存）→ 拿 port + token
      文件不存在 → throw vector.service-missing
      文件在但进程没了 → 这里看不出，仍然返回一个正常的 url
  → fetch http://127.0.0.1:18765/v1/embeddings
      连接被拒 → throw vector.service-down（就是日志里那句）
  → 上层 catch → 记日志 → 本轮退回字面匹配
```

`service.mjs` 侧的自我管理：

- `ensureOllama()`：有 `SURFCORE_EMBED_OLLAMA_URL` 就用外部 ollama；否则 spawn 自带 `ollama.exe serve`，`OLLAMA_HOST=127.0.0.1:11435`、`OLLAMA_MODELS=runtime/ollama-models`
- `cleanup()`（SIGINT / SIGTERM 触发）：删 discovery、删 pid、kill ollama 子进程
- **硬杀（taskkill /F、断电、宿主被强退）不走 cleanup** → discovery 留着旧 token、pid 文件留着旧号、ollama 子进程变孤儿。这三件事全是我这次现场看到的。

`runtimePidAlive()`（`plugins/coreecho/lib/embedding-packs.js:348`）读 `runtime/service.pid` 判活；文件不存在时返回 `true`（「外部服务不能据此判死」）。所以僵尸 pid **反而救了它一命**：状态显示「不 ok」是因为 `process.kill(pid,0)` 抛错，而不是文件缺失。

## 5. 修法

**运维一侧（本次现场）**

1. 删掉两个僵尸 pid 文件与 stale discovery
2. 停掉占据 11435 的孤儿 ollama（PID 4660，父进程已死，确认是历史 service 的遗留子进程）
3. 走**插件生产路径** `startEmbeddingRuntime()` 重拉，而不是手工跑 `node service.mjs` ——这样 pid 记账（`.runtime-pid`）、discovery、模型自检全部由现有代码负责，和用户在设置页点「启动」完全同一条路

**代码一侧（`plugins/coreecho/lib/index.js`，标 `[localpatch:embed-selfheal]`）**

参照桥接自愈的形状补一个 embedding 自愈：

```
每 5 分钟：maybeRepairEmbeddingRuntime()
  ├ vectorMemory.enabled === false → 跳过（用户没开就别拉）
  ├ embeddingPacksStatus().service?.ok → 跳过（活着）
  ├ discovery 文件不存在 → 跳过  ← 关键：用户主动「停止」会删 discovery，不该被自动唤醒
  ├ 距上次尝试 < 10 分钟 → 跳过（防反复拉进程）
  └ startEmbeddingRuntime() → 记「已拉起 / 已在运行 / 失败原因」
```

另外启动时补查一次（`void maybeRepairEmbeddingRuntime()`），并在 dispose 里 `clearInterval`。

## 6. 验证

| 项 | 沙盒 | 实测 |
|---|---|---|
| 语法 | `node --check plugins/coreecho/lib/index.js` 通过 | 同 |
| 服务起得来 | 未做（本轮直接在生产仓库改，属运维 + 插件层小改动，无沙盒副本） | `startEmbeddingRuntime()` → `{ok: true, pid: 74304, verified: true}`，自检 `{model: bge-m3, dimension: 1024, norm: 0.9999999999999999, latencyMs: 2179}` |
| 端点健康 | 未做 | `/health` → `{"ok":true,"backends":{"local":"bundled"}}`（`bundled` = 走自带 ollama，不是外部抢占） |
| 向量真实可用 | 未做 | `/v1/embeddings` 实测 bge-m3 返回 1024 维；两条文本各 1024 维 |
| 语义召回整链 | 未做 | 用线上同一份 `core/vector-memory.js` 跑 `embedTexts → scoreVectorHits → finalizeVectorHits`：索引 1536 条、命中 211 条、topK 4 出结果，embedding 135ms |
| 失败是否停 | 未做 | 14:30:57 重启之后 `plugin.log` 里 `Embedding 服务不可达` **0 条** |
| 回归 | 未做 | `test-audit` **154/180（26 失败）**＝ 25 个 HEAD 既有 + `test-cua` 环境 flaky；`test-embedding-packs-plugin` / `test-vector-memory-plugin` exit 0；`test-embedding-packs-wiring` 与 `test-launch-components` 的失败在既有 25 项清单内 |

## 7. 遗留

1. **自愈 timer 要插件重载才生效**（改的是 `plugins/coreecho/lib/index.js`，DSH 插件关开才会重新求值）
2. **`test-cua` 仍 flaky**：`captureRegion 截图 16×16 成功: PNG 非空`，依赖桌面截图服务，与本改动无关
3. ~~**`service.err.log` 是 0 字节**：说明当初不是崩溃退出，但没有留下任何死因。~~ **已补**：`service.mjs` 现在写结构化 `service-events.jsonl`（启动/退出/失败/心跳 + `prev-unclean-exit`），插件侧 spawn 也不再丢 stdio —— 见 [`2026-11-24-embedding-events-and-dodo-vision.md`](2026-11-24-embedding-events-and-dodo-vision.md)。注意 `service.err.log` 仍会是 0 字节（那是另一个文件），死因看 events。
4. ~~**apapi / apaisub 两个视觉账号余额为 0**：已用 30 分钟冷却止血（见 `2026-11-24-vision-guard-and-slang-workspace.md`），账号本身仍未处理~~ **已摘除**：两家 2026-11-24 从 `DESCRIBE_CANDIDATES` 里换掉，改走桥接自己在用的 dodo（见同一份新 case）。两把死 key 仍留在 `~/.dsh/.credentials.yaml`（代码已不读）。
5. **「记忆卡 268.5%（161099/0 字）」的显示口径**：`maxChars=0`（不限字数）+ `warnChars=60000`，`percent` 是 `chars/warnChars`，但日志打印的 `/0 字` 容易被读成「超了无穷倍」。属显示文案问题，未改
