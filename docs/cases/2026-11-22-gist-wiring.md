# 2026-11-22 · gist 后台接线：给脑线补「她心里那句话」

## 起点 / 问题

`src/gist.js` 已有队列、提示词、生成失败降级和 `brainline.setGists()` 原地回写，但没有宿主调用它。脑线里长事件的 `text` 能先入库，`gist` 却永远为空；缺少后台循环、配置入口和并发控制。

本轮只接后台概括，不点 Core，不让 gist 进入回复热路径。

## 交付

| 文件 | 内容 |
|---|---|
| `plugins/coreecho/lib/core-brainline-host.js` | 独立 `memoryCard.gist` 配置、`runGists()`、模型 caller、重入锁和只读诊断 |
| `plugins/coreecho/lib/index.js` | 启动 20 秒后首次补判，之后每 2 分钟一次；停止时清理 timer |
| `scripts/test-brainline-host.mjs` | 接线测试支持 async；新增默认关、原文保留/近邻情境、重入、失败重试 4 组测试 |

版本保持 `0.1.0`；没有改 `src/bridge.js`，没有改生产配置或记忆文件。

## 完整链路

```
记忆卡 onIngested → perceive → brainline.ingest（原文先落盘）
                                      ↓
宿主 timer（启动 20s 后；每 2min）
  → runGists()（brainline.enabled 与 gist.enabled 必须同时为 true）
  → recent(limit:1000)
  → collectGistQueue（默认正文 ≥120 字、最多 4000 字、每批 8 条）
  → refineGists（原文 + 最多 3 条近邻 + e/relation/情境）
  → 本地 OpenAI 兼容接口（默认 127.0.0.1:18901，qwen2.5-1.5b，20s 超时）
  → 输出隐私闸门
  → setGists({id: gist})（只补 gist；text/ts/e/p/attn 不变）
```

`GET /dsh-coreecho/api/memory-card` 的 `brainline.gist` 附带开关、运行状态、最近一次扫描/入队/成功/失败/回写计数和错误，不附模型正文。

## 设计决定

1. **默认关，且双开关**：缺省 `memoryCard.gist` 不存在，零模型调用、零新增文件；已有脑线开关也仍生效。
2. **原文是事实层，gist 是主观附加层**：生成内容永不覆盖 `text`；失败只留空 gist，不影响入库和下一轮重试。
3. **不阻塞入站**：沿用后台补判模式。并发 tick 共享同一个 Promise，慢模型不会叠加请求。
4. **配置按 caller 关键参数现读**：endpoint/model/timeout 变化会重建 caller；角色路径变化后，旧实例的迟到结果不会写进新角色账本。
5. **失败可见但不吵闹**：单次 run 内部捕获，统计 `failed/lastError`；不因本地模型未启动而拖垮宿主。

## 验证

- `scripts/test-brainline-host.mjs`：**22 passed**。新增断言覆盖默认关零调用、真实 observe→gist 链、原文与变量不变、近邻进入提示词、已有 gist 不重复、重入只调一次、失败可重试。
- 14 组 Core 专项全绿：host 22、gist 43、brainline 65、brainline bugfix 21、perceive 27、forever 28、memory-consolidation 63，以及 core contract/service/shadow/rev-sync/line、golden-wake 6 场景逐字、golden-guards 4 场景。
- 宿主集成：`test-host-smoke.mjs` → `SMOKE OK`；`test-character-api.mjs`、`test-admin-config-api.mjs` 均通过。停止钩子同时清理 gist 首次 timeout 和周期 interval。
- 全量 `npm run test:audit`：**156/180**，24 个失败均为既有基线项（本轮 flaky 的 test-cua 通过），无新增回归。
- 生产只读核验：`memoryCard.core={shadow:true}`、`memoryCard.brainline={enabled:true,seedOnStart:true}`、`memoryCard.gist=null`。默认关闭得到实读确认。
- **未做**：没有开启 gist、没有调用线上本地模型、没有验证真实生成质量、没有重启宿主。因此目前交付的是“接线代码与沙盒行为通过”，不是“线上 gist 已产生”。
- 线上只读核验（2026-11-22 00:54）：`C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\brainline.jsonl` 共 80 行，全部 `dir=seed`（qq 56 / pet 18 / shared 6），`gist` 全空，`textDropped` 5 行，id 与 `(dir,surface,ref)` 组合均无重复（重启没有重复播种）。**但**这些行的 `p` 仍是四因子 `0` 且没有 `p.source` 字段——`src/brainline.js:198-204` 早已改成「非 `dir:'in'` 写 `null` + `p.source`」。这说明**运行中的宿主仍执行修复前的代码**，`brainline.jsonl` 的行格式要等宿主重启才会变成 null 语义。本轮新增的 gist 定时器同理需要重启才加载。
- 端点可达性：`http://127.0.0.1:18901/v1/models` 返回 200（`qwen2.5-1.5b-instruct-q4_k_m.gguf`），即默认 gist endpoint 在本机可用；本轮仍未对它发起任何概括请求。

## 踩坑

测试长文最初写了「后台慢慢概括」，被 `PRIVATE_TOPIC` 中的「后台」规则在 perceive 阶段整段丢正文，队列为 0。换成「闲时慢慢概括」后通过。这里不放宽隐私规则，也不把失败吞成假阳性；测试夹具必须避开真实隐私词。

## 爆炸半径 / 生效 / 回滚

- 默认配置下，新增 timer 每次只读开关并立即返回； gist 不进提示词、不进 Core shadow 决策、不写记忆卡。
- 开启后会向配置中的 HTTP 端点发送**已经脱敏的原文和近邻**。默认是本机地址；改成远程端点前必须另行评估隐私，不能当作纯本地功能。
- 修改 `src/gist.js`/`src/brainline.js`/`src/perceive.js` 后，普通插件热重载不会刷新 ESM 缓存；本轮涉及这些导入链，需重启宿主才加载。配置本身由 timer 现读。
- 回滚：设 `memoryCard.gist.enabled=false` 即停止新请求；代码回滚只需撤 host/index 接线和测试，无数据迁移，既有 gist 字段保留为普通只读历史。

## 后续

- **必须先重启宿主**才能让线上拿到本轮代码（gist 定时器 + `brainline.js` 的 null 语义）；重启后确认既有 56KB 旧格式 seed 行不会被误判、新 seed 行写 `null` + `p.source`。
- 在独立测试配置中做一次真实模型 smoke，观察 2~5 句质量、隐私输出和耗时；通过后才考虑由用户决定是否开启生产 gist。
- forever 层、§27 三机制仍未接；Core `enabled` 仍关闭，shadow 门禁和旧明文遗留不由本轮处理。
- 待用户拍板（沿用交接 §5）：C3 隐私门禁判据改成「异常率 ≤1%」还是保留「丢弃率」；legacy 6 行 shadow 明文归档还是保留。
