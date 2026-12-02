# 云端 bge-m3 装上了却没用上：环境变量前缀两代不一致（2026-12-03）

## 链路和问题
现象：置面板里云端 provider（SiliconFlow / BAAI/bge-m3）填好、runtime 也起来了，但 **每一次**向量记忆整理都失败，从 18:47Z 起每约 10 分钟一条：

```
向量记忆整理失败：vector.model-space-mismatch 模型空间不匹配：服务为 bge-m3@1024-f16-v1，配置为 bge-m3@1024-cloud-v1
```

后果比报错本身严重：向量那条路径实际等于没生效，召回只剩关键词/情绪那一路。33,211 条记忆的 jsonl 里 `text` 最长 501 字符（p50 71 / p99 218），**不是**长度或坏数据的问题。

链路（三段，任何一段断都长这样）：

1. 插件侧 `plugins/coreecho/lib/embedding-packs.js` 的 `runtimeEnv()` 把云端 profile 翻成子进程环境变量，spawn 出 runtime 服务；
2. runtime 服务（`embedding-packs/runtime/service.mjs`）按环境变量决定 `backend` 是 `ollama` 还是 `hybrid`，并写 discovery 文件；
3. 触发侧 `core/vector-memory.js:720-725` 校验「服务报的 modelSpace」与「配置期望的 cloudModelSpace」一致，不一致直接抛。

## 根因
两代 runtime 包的**环境变量前缀不同**，而插件只发一套：

- 机器上装的包：`C:\Users\Muxi\.dsh\coreecho\embedding-packs\runtime\service.mjs`（2026-11-24，identity 还是 `surfcore-embedding`，19,196 B），只读 **`SURFCORE_EMBED_*`**——`SURFCORE_EMBED_CLOUD_ENDPOINT / _MODEL / _SPACE / _DIMENSION / SURFCORE_EMBED_API_KEY / SURFCORE_EMBED_ALLOW_REMOTE`（:70-77），连 pack 里的 `run.bat` 也是 `SURFCORE_EMBED_DISCOVERY=%DSH_HOME%\surfcore\...`；
- 仓库里的新包：`plugins/coreecho/runtime/embedding-service.mjs`（20,691 B）读的是 **`COREECHO_EMBED_*`**（:70-77），`run.bat` 也是新前缀；
- 插件侧 `runtimeEnv()` 只发 `COREECHO_EMBED_*`。

⇒ 老包读不到 endpoint/model/space/key：`service.mjs:276` 的 `const useCloud = CLOUD.endpoint && CLOUD.model && model === CLOUD.model;` 恒为 false，:301/:333 的 discovery 里 `backend: CLOUD.endpoint ? 'hybrid' : 'ollama'` 落成 `ollama`，于是**云端配置齐全却跑本地 bge-m3**，模型空间是 `bge-m3@1024-f16-v1`，与 config 的 `bge-m3@1024-cloud-v1` 撞名不撞值 → 上面那条报错。

注意这不是「云端不通」：同一把新 key 直连 `POST https://api.siliconflow.cn/v1/embeddings` `{model:'BAAI/bge-m3'}` 返回 **200 / dim=1024 / model=BAAI/bge-m3**；旧 key（存在 `embedding-packs/cloud/config.json` 里，尾部 `nilt`）与这份新 key 不同，但本次问题与 key 无关。

## 机制及取舍
**修在插件侧，不发前缀单边**——因为机器上可能装任一代包，插件不知道对面是哪代：

- `plugins/coreecho/lib/embedding-packs.js:541` `setEmbedEnv(env, suffix, value)`：同一个值同时写 `COREECHO_EMBED_${suffix}` 与 `SURFCORE_EMBED_${suffix}`；
- `:547` `embedEnvOr(env, suffix, fallback)`：两套前缀互为回退，容器里只预置一套也能同步；
- `:555` 新增并导出纯函数 `cloudRuntimeEnv(config, base)`（CLOUD_ENDPOINT / CLOUD_MODEL / CLOUD_SPACE / CLOUD_DIMENSION / API_KEY / ALLOW_REMOTE / DISCOVERY / PORT / DEFAULT_MODEL），`runtimeEnv()` 变成「调它 + 补 ledger token + 补 node PATH」。抽成纯函数是为了能不碰真机 state 地测。
  契约细节：`CLOUD_DIMENSION` 从 `modelSpace` 的 `@(\d+)-` 解析（缺省 `1024`）；`ALLOW_REMOTE` 只有显式 `true` 才发（避免误开远程）；空值不发（不把 `undefined` 写成字符串喂子进程）；`config` 传 `null`/非对象不抛。

为什么不去改新包 runtime 让它也读老前缀：仓库里那份是随版本发布的，改动等于让新代码背上历史命名；老包是用户机器上的既成事实，只能兼容。两套前缀各写一份，代价是两份环境变量（几 KB）和一处注释解释来由，换来「装哪代包都能跑」。

## 影响、验证与回滚
真机切换（`saveCloudPackConfig` + 停/启 runtime）：

- `verified=true`：`{model:'BAAI/bge-m3', modelSpace:'bge-m3@1024-cloud-v1', dimension:1024, norm≈1.0, latencyMs:390}`；
- discovery 从 `ollama` 变 `backend:"hybrid"`；`GET http://127.0.0.1:18765/health` → `{"ok":true,"backends":{"local":"bundled","cloud":true}}`。

索引回填（旧索引只有本地空间的 `bge-m3_1024-f16-v1-32e8a6c6f7.{bin,json}`，不同空间的文件名不同，等于从零）：

- 第一次 `rebuildVectorMemory({maxEmbedPerTick:512})` 跑到 embedded=3328 时挂了一次 `cloud.unavailable`（服务 502，`{"event":"request-fail","status":502,"error":"云端返回 400"}`）；对最新 5000 条逐批直连复测 **4994 条全 200、零失败** ⇒ 是瞬时错误，不是坏记录；
- 分轮回填（`maxEmbedPerTick:128` / `batchSize:16` / 每轮 sleep 1.2s）8 轮 925 条 → `{ok:true, records:5000, indexed:5021, pending:0, modelSpace:'bge-m3@1024-cloud-v1', lastError:null}`；
- 召回实测：`searchVectorMemoryRecords({query:'量子位 模型', limit:3})` 返回 model `BAAI/bge-m3`、space cloud、total 4864、score 0.532 / cosine 0.560。

回归测试：`scripts/test-embedding-cloud-env.mjs`（已登记进 `scripts/test-audit.mjs`）钉住 12 条契约——两套前缀逐项同值、两代 runtime 的读法等价、base 环境不被替换、discovery/端口/默认模型兜底、维度从 modelSpace 解析、`allowRemote` 只有 true 才发、空值不发、`null` 不抛、源码里两套前缀是真的发出去而不只是注释。`scripts/test-embedding-packs-wiring.mjs` 里原本断言源码含 `COREECHO_EMBED_API_KEY` 字面量的那条，改成断言双前缀开关 + `cloudRuntimeEnv` 存在（字面量已经被 `${suffix}` 拼装取代）。

回滚：把 `cloudRuntimeEnv` 里的 `SURFCORE_` 那一行去掉，再在面板里点「停止 runtime → 选本地模型 → 启动」，索引会回到本地空间（已回填的云端索引文件保留但不会被读）。只回滚代码不回滚配置，服务仍会按 cloud 跑。

注意一条：**已装的老代 runtime 包本身没有改动**，修的是「谁给它发环境变量」。如果将来用户重装/换包，只要新包读 `COREECHO_EMBED_*`，这份修法依然成立。
