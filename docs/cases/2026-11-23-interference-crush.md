# 2026-11-23 倒摄干扰把整张记忆卡压塌（p50 1.137 → 0.009）

## 现象

用户问「终端是不是可以让模型选择能自主醒来，或者联动睡眠来记忆呢」，顺带排查
「线上 2000 条记忆里 1620 条 W<0.1 却都是 `forgetState:'active'`」这个悬案时发现：
**真实记忆卡的权重正在被每分钟一次的倒摄干扰（retroactive interference）指数级压垮。**

| 取样点 | 记录数 | W p10 | W p50 | W<0.1 |
|---|---|---|---|---|
| `snapshots/auto-2026-11-23`（今晨） | 2000 | 1.005 | 1.137 | 0 |
| 22:17 线上实时 | 2000 | 0.003 | 0.009 | 1630 |

1620 条记忆「活着但想不起来」——它们的正文、情绪、重要性全在，只有 W 被压到
0.001～0.01，检索时永远排在最后，等于被静默删掉。

## 环境

- 进程：`node C:\Users\Muxi\coreecho\src\bridge.js`（PID 65852，21:02:48 启动）
- 配置：`~/.dsh/surfcore/config.json` → `memoryCard.consolidation.enabled = true`
  （2026-11-23 白天启用，之前一直是默认关）
- 卡：`~/.dsh/surfcore/characters/char-mw5te5m9/memory/memory-card.json`
- 维护节拍：`plugins/coreecho/lib/memory-card.js` → `TICK_MS = 60 * 1000`（每 60 秒一次）

## 根因

`src/memory-card.js` 的 `maintainMemoryCard` 里挂着一段倒摄干扰（`[localpatch:v19-alignment]`
§6.3），门控是 `cfg.consolidation?.enabled === true`：

```js
// 修复前（每轮维护都跑一遍全卡）
if (cfg.consolidation?.enabled === true) {
  const records = (card.records || []).filter((r) => !r.forgottenAt);
  for (const record of records) {
    // 找比它新的最近 200 条，算 max(sim·e^(−age/30))
    const next = retroInterference(Number(record.weight) || 0, worst, cfg.forgetting ?? {}, worstAgeDays);
    if (next < record.weight) { record.weight = ...; record.interferenceAt = iso(now); }
  }
}
```

两个问题叠在一起：

1. **时机错**：设计稿 §6 与 py 原文 `interfere_on_encode(new, memories)`（`emotion_memory_system(4).py:748`）
   都把干扰定义为「**新记忆入库那一刻**压掉被它盖住的旧记忆」，是一次性事件。
   挂到维护循环上，就变成「每 60 秒给整张卡乘一次 `(1 − δ·sim·e^(−age/30))`」。
2. **没有相似度门槛**：py 是 `if s >= THETA_SIM`（THETA_SIM=0.5）才干扰；
   这里只要 `sim > 0` 就压。中文短消息之间的 bigram Dice 相似度天然在 0.1～0.4，
   于是几乎每条记录每轮都被压。

乘性衰减下，单轮压掉 6%（δ=0.3、sim≈0.2、age 小时指数≈1 → 0.94），
60 次/小时 → 一天 1440 次 → `0.94^1440 ≈ 0`。实测从 1.137 掉到 0.009 用了不到 1 小时
（21:02 重启加载新代码 → 22:16 崩）。

顺带解释了那个悬案：`refreshForgetting` 每天只跑一次（`card.lastForgetDate === today`
就 skip），所以状态机还没轮到给这些记录判 `fading`；W 却已经被干扰压穿了。
**状态机与 W 的更新频率脱钩**，才会出现「W<0.1 但 forgetState=active」的怪相。

第三个小问题：`normalizeRecord` 白名单没有 `interferenceAt`，这个时间戳
（代码在写）每次 load→save 往返都会被抹掉，排查时看不到「什么时候被压的」。

## 完整逻辑（修复后）

```js
// addMemoryRecord 内，紧跟 satiation / buildAssoc / applyFlashbulb 之后
if (cfg.consolidation?.enabled === true) {
  const birth = timeOf(record.createdAt, now);
  const pool = card.records
    .filter((item) => item.id !== record.id
      && item.forgetState !== 'forgotten'
      && timeOf(item.createdAt, now) <= birth)   // 只有「比它旧的」会被它盖住
    .slice(-INTERFERENCE_WINDOW);                 // 只看最近的 200 条
  for (const other of pool) {
    const sim = textSimilarity(String(record.text || ''), String(other.text || ''));
    if (sim < INTERFERENCE_THETA_SIM) continue;   // py THETA_SIM=0.5，不够像就不干扰
    const ageDays = Math.max(0, (now - timeOf(other.createdAt, now)) / DAY_MS);
    const next = retroInterference(other.weight, sim, cfg.forgetting ?? {}, ageDays);
    if (next < other.weight) { other.weight = round3(next); other.interferenceAt = iso(now); hit += 1; }
  }
  if (hit > 0) record.interferedCount = hit;
}
```

- 常量：`INTERFERENCE_THETA_SIM = 0.5`、`INTERFERENCE_WINDOW = 200`（`src/memory-card.js:76-84`）。
- `maintainMemoryCard` 里那一段整个删掉，原地留注释说明为什么不能再放这里。
- `normalizeRecord` 白名单补 `interferenceAt` 与 `interferedCount`。

## 修法（含数据抢救）

1. **代码**：干扰从维护循环搬到 `addMemoryRecord`（编码时刻），加 THETA_SIM 门槛与
   200 条窗口。
2. **止损**：把线上 `memoryCard.consolidation.enabled` 改回 `false`
   （运行中的桥接进程仍是旧代码，开着就还在压）。
3. **数据抢救**：用今晨的干净快照 `snapshots/auto-2026-11-23/memory/memory-card.json`
   按 `id` 回填权重（1887 条命中），快照里没有的 113 条新记录用
   `computeWeight0({I, A, R, L})` 重算。事故现场先存一份
   `~/.dsh/coreecho/backups/memory-card-crushed-<stamp>.json`。
   结果：p10 1.005 / p50 1.135 / max 2.107，W<0.1 归零，2000 条全部回到 `active`。
4. 清掉事故期间盖的 `interferenceAt`（同一瞬间的批量印记，没有信息量）。

## 验证

- **事故前 vs 修复后 repro**：对今晨快照连跑 20 次维护（模拟 20 分钟节拍），
  修复前 p50 1.137 → 0.528、W<0.1 出现 134 条；修复后空转 30 跳零漂移。
- **新回归测试**（`scripts/test-memory-card.mjs`，59 tests / 59 pass）：
  - `§6 倒摄干扰只能发生在编码那一刻：空转维护不能一遍遍压 W`
    （入库 3 条相似记忆 → 空转 30 跳 → 断言 0 条记录 W 变化）
  - 原有「相似的新记忆会压掉老记忆的 W」测试继续通过（编码路径仍然有效）。
- **全量回归**：16 个记忆相关测试文件失败数 0；
  `test-memory-card` 59/59、`test-memory-consolidation` 73 断言。
- **长程模拟**：400 天 `sim-full-subsystems.mjs` issues 0
  （states `{active:168, fading:35, forgotten:397}`）；100 天 `sim-100days.mjs` 无违例
  （W median 1.114、max 3.602）。

## 二期：修复「已落盘、已重启，线上仍在跑旧引擎」

第一次抢救后重启桥接、开回 `consolidation.enabled`，卡仍然每分钟下滑，1586 条记录
的 `interferenceAt` 在同一秒批量刷新——说明新代码根本没进内存。

- **误判**：一直在查「桥接重启没生效」。实际记忆维护 **不在桥接进程**，它在 DSH 宿主
  进程里：`plugins/coreecho/lib/index.js:723` 的 `startMemoryCardTimer()`，每 60 秒一跳。
- **真因**：插件用带缓存破坏后缀的说明符引用核心引擎——
  `from '../../../src/memory-card.js?rev=20261117-inboxids'`（`plugins/coreecho/lib/` 下 6 个文件：
  `coopanion.js`、`core-service-host.js`、`dispatch.js`、`memory-card.js`、`pet-chat.js`、`store.js`）。
  DSH 热重载只重载插件自身文件，`src/*.js` 只要说明符没变就不会重新求值；rev 停在
  11-17，宿主进程自 20:50 起一直执行那份旧引擎。
- **处置**：6 处 `?rev=` 同步改成 `?rev=20261123-interference-encode`，用
  `plugin_manager set_plugin include:coreecho`（关→开）触发插件重载。
- **验证**：重载后开 `consolidation.enabled` 观察 80 秒——`interferenceAt` 恒 0（新代码只在
  编码时盖章）、W 不再下滑（p50 1.036 保持不变）；`node scripts/test-core-rev-sync.mjs` 全绿。
- **数据**：再次用今晨快照回填（1883 条命中 + 117 条 `computeWeight0` 重算），
  p50 1.137、W<0.1 归零、max 2.107。

## 遗留

- 线上 `consolidation.enabled` 当前是 `true`（新引擎已加载，见二期）。
- **改 `src/*.js` 后的正确姿势**（这次踩到）：改完 → 同步 bump 6 处 `?rev=` →
  `node scripts/test-core-rev-sync.mjs` → `plugin_manager set_plugin include:coreecho`
  关再开 → 观察线上行为，而不是「重启桥接」。
- 「状态机与 W 的更新频率脱钩」是这次事故的放大器：W 会被「非遗忘链路」的地方改
  （干扰、回冲、好感重算、情绪淡去），而 `forgetState` 只在 `refreshForgetting` 每天
  推进一步。真要把这条根治，得让状态机在 W 被压破 θ1 时也能被推进（或干脆
  让 `fading` 判定变成「读时计算」而不是「每天盖一次章」）。
- 同样的「挂错节拍」风险值得复查其他乘性衰减：`suppression ×0.7`（每次检索）、
  `emotionWeight.dailyDecay`、RIF（已按天结算）——目前只有 RIF 做了按天去重。
