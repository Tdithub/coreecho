# 2026-12-01 · V_cur 单写者（回想余味落盘）+ 宿主配置迁移

## 1. 现象：两个都「算对了但没生效」

**① 回想闭环第④步的产出没人接**。`aae3739` 把情绪再激活接进重排层与决策终端之后，
`reactivation.after` 已经能算出「这一轮想起这些事，心境从 0.40 降到 0.36」。
但设计稿 `emotion_memory_system.py` 的 `step()` 是**算完立刻 `out["V_cur"] = new_V`，下一轮拿它当输入**：
```python
picked, new_V = recall_with_feedback(...)
out["V_cur"] = new_V          # 回合内唯一写者
```
JS 侧没有这一步 —— `after` 只活在返回值里，进程一换、阻塞一结束就没了。下一轮还是从同一个
先验出发 ⇒ 每一轮都在原地踏步，等于没算。

**② 就算写了也没处读**。`src/bridge.js:238 currentMoodValence()` 原来只读
`state/mood.json`（七档情绪 + 强度），而那份的真实状态是：
`{emotion:'兴奋', intensity:72, since:'2026-11-13T03:30Z'}` —— **18 天没动**。
按 `decayMood()` 的规则（每 6 小时 −15、跨日 ×0.3）折算，强度已经归 0 ⇒ `V ≈ 0` ⇒
情绪滤镜（`MOOD_GAIN`）、attention 的 affect 因子、闯入结算的 `moodStrength`、
再激活的 `before` —— **四条链一起恒为中性**。

**③ 第三个现象（顺带查出来的）**：`~/.dsh/coreecho/config.json` 是几个月前的整份快照，
里面显式写着 `sleepEmoDecay 0.05` / `flashDecayFactor 0.3` / 老的 `labelG` 表 /
`consolidation.lambda0 0.02` / `maxSteps 365`。**显式配置覆盖代码默认值**，
于是 `f3a76d1`（默认值回设计稿）在实际运行的进程里一点效果都没有。

## 2. 口径（这一刀要守的三条）

| 项 | 口径 | 出处 |
|---|---|---|
| V_cur 存在哪 | 记忆卡里的 `card.moodValence = {version,Vcp,Vcn,at}` | py `save_state(memories, path, V_cur)` 把 V_cur 与记忆写进**同一个状态文件** |
| 谁是写者 | `maintainMemoryCard` 一处（维护环） | py `step()` 回合内唯一写者；JS 对应「每 60 秒一轮的维护」 |
| 谁是读者 | 回合侧 `currentValence()` 卡优先，`mood.json` 只当先验 | py 下一轮 `V_cur` 来自上一轮的 new_V |
| 写放大 | 差值 < **1e-4** 且已有戳 → 不写 | 6MB 卡 × 每分钟一轮 = 磁盘杀手，必须挡住 |
| 用户拍板值 | `forgetting.lambda0 0.01` / `forgetting.enabled true` / `consolidation.enabled true` / `maxRecords 2000` | 不参与「回设计稿」迁移 |

## 3. 两条路线（为什么不做「回合里直接写卡」）

| | A. 回合里直接写卡（bridge 收到消息就 `saveMemoryCardOutputs`） | B. 回合算、维护写（本次采用） |
|---|---|---|
| 写者数量 | **两个**（bridge + 维护环）→ 并发写同一份 6MB JSON，谁都可能覆盖谁 | 一个 |
| 写频率 | 每条消息一次（QQ 群一分钟 20 条 = 20 次 6MB 写） | 每 60 秒最多一次，且只有变了才写 |
| 与设计稿对齐 | py 的 `step()` 确实是回合内写 —— 但 py 的状态文件是**小 JSON**，不是 6MB 的卡 | 借用同一条因果，落盘放在能做到单写者的地方 |
| 失败影响 | 写卡失败会连累回话 | 写失败只影响「这一轮的余味」，回话照常 |

选 B。代价是「余味最多晚 60 秒生效」，这个延迟对「心境」这种慢变量完全够。

## 4. 改了哪些文件

**core 侧（纯函数 + 持久化契约）**
- `core/mood-valence.js`：新增一节 `[localpatch:mood-single-writer]`
  - `MOOD_VALENCE_VERSION = 1`
  - `emptyMoodValence()` → `{version:1,Vcp:0,Vcn:0,at:''}`（`at` 空 = 从没写过）
  - `normalizeMoodValence(raw)`：认 `{Vcp,Vcn}` / `{Vp,Vn}` / 裸 `{V}`，夹紧 0..1，坏 `at` 归空
  - `cardMoodValence(card)` → `{Vcp,Vcn,V,at}` 或 `null`（没戳就 null，调用方回落先验）
  - `applyMoodValence(next, now, prev)`：写前比较，差值 < `1e-4` 且 `prev.at` 非空 → `null`
- `core/memory-card.js`
  - `createEmptyCard` / `normalizeCard` 带上 `moodValence`
  - `maintainMemoryCard({..., mood, moodValence})`：`effectiveMood = cardMood ? 卡里的 : 传进来的`，
    用它喂 `ingestInboxLines` 与 `refreshIntrusion`（**卡里有就以卡为准**，宿主传的先验不再抢话语权）
  - 落盘点：`collectEmotionJudgeQueue` 之后、`if (changed) card.updatedAt` 之前，
    `applyMoodValence` 返回非 null 才赋值 + `changed = true`
  - 返回值新增 `valence`（本轮落盘后的 V_cur）
- `core/index.js`：平铺导出 5 个新函数/常量；`createMemoryEngine` 支持 `moodValence` 透传；
  新增 `engine.valence()`（读卡里的 V_cur，不给参数就自己 load）

**回合侧**
- `src/bridge.js`
  - `currentMoodValence()` 改成**卡优先**：`cardMoodValenceFromDisk()`（`mtime+size` 缓存，
    268 万字符的卡绝不能每条消息 parse 一次）→ 没戳才回落 `mood.json` + `decayMood`
  - `recallRerankBlockV2` 里 `noteAffect(resolveMemoryCardPaths(activeMemoryPaths().dir).dir, out.affect)`
- `src/affect-mailbox.js`（新）：进程内心境邮箱。`noteAffect` 只收 `applied === true` 的结果，
  同键留最后一次，容量 64 键，`takeAffect` 取走即清（only-once 交接）。
  放 `src/` 而不是 `runtime/`：两个使用者分别在回合侧与维护侧，而依赖方向是 `runtime → src → core`。

**维护侧**
- `runtime/index.js`
  - `currentValence()`：卡优先 → `readMood()` 先验 → null
  - `decide()`：用 `currentValence()` 注入 `context.mood`，算完 `noteAffect(...)`（**仍不写盘**）
  - `tick()`：`takeAffect(paths.memory.dir)` → `maintainMemoryCard({..., mood: mood ?? currentValence(), moodValence: pendingValence})`，
    返回值加 `valence`（落盘后的值）与 `valenceWritten`（本轮实际写进去的那份）

**迁移工具**
- `scripts/migrate-config.mjs`（新）：拿代码默认值当权威，逐叶子比对宿主配置；
  只清 `SPEC_KEYS`（设计稿常量），`LOCKED` 永不碰，其余「跟默认不同」的分类为**现场调优**只报不改。

## 5. 验证

```bash
node scripts/test-mood-single-writer.mjs      # 8 pass（新增）
node scripts/test-core-runtime.mjs            # core-runtime OK (26 项)
node scripts/test-core-boundary.mjs           # 8 节全过（mood-valence 导出快照 7 → 12）
node scripts/test-core-terminal.mjs           # 22 pass
node scripts/test-emotion-reactivation.mjs    # 17 pass
node scripts/test-spec-defaults.mjs           # 6 pass
node plugins/coreecho/scripts/test-memory-card-api.mjs   # memory-card plugin integration: OK
node scripts/test-memory-card-throttle.mjs    # OK
npm run test:audit                            # 172/192（基线 171/191，+1 = 本测试）
node scripts/migrate-config.mjs               # 漂移 0 个（迁移后复跑）
```

新测试守五件事（`scripts/test-mood-single-writer.mjs`）：
① 归一（三种入参 + 夹紧 + 坏时间戳）；② 只写一次（差值 <1e-4 不写，第一次哪怕全 0 也落）；
③ 读卡优先；④ 邮箱 only-once；⑤ **写者唯一**（静态扫描 `core/` `src/` `runtime/` `desktop/`
`plugins/coreecho/lib/`，断言只有 `core/memory-card.js` 给 `card.moodValence` 赋值）。

端到端那一条真的把闭环跑通了一遍：`decide`（算余味）→ 邮箱 → `tick`（落卡）→
再 `decide` 的 `before` **必须等于卡里那份**（说明真的接上了，而不是每轮从先验重来）。

## 6. 配置迁移实测

```
配置：C:\Users\Muxi\.dsh\coreecho\config.json
设计稿默认值一致的叶子：171 个
用户拍板保留：4 个（lambda0 0.01 / forgetting.enabled true / consolidation.enabled true / maxRecords 2000）
漂移：17 个（labelG ×11、flashDecayFactor ×2、maxSteps、replayBoost、sleepEmoDecay、consolidation.lambda0）
现场调优不动：11 个（warnChars 200000 / injectMaxChars 4200 / capacityMax 2000 / writeClarity /
               quarantine.enabled / memoryRoute.enabled / retrieval.kappa / metacognition.sourceConf ×3 / schema.enabled）
已备份：C:\Users\Muxi\.dsh\coreecho\config.json.bak-2026-12-01T15-30-48
```

**为什么不一键「全部回默认」**：`quarantine.enabled`、`memoryRoute.enabled`、`schema.enabled`
这些跟默认值不同是正常的 —— 那是用户按现场调出来的开关，回默认等于**悄悄关掉隔离区和记忆路由**。
所以脚本只碰 `SPEC_KEYS`（设计稿里写死的常量），其余一律只报不改。

生效条件：**重载插件或重启宿主**。只重启桥接没用 —— 记忆维护跑在 DSH 宿主进程里。

## 7. 边界（这一刀没做什么）

- **不写 `mood.json`**。它仍是「七档拟人情绪 + 强度」的呈现层，`decayMood` 照旧；只是不再当 V_cur 的真相。
  两个文件各管一件事：`mood.json` = 她现在什么脾气（给人看/给提示词用），`card.moodValence` = 情绪滤镜的 V_cur（给算法用）。
- **不改 py 的 `EmotionState.blend`**。那条是**对象情绪**（`object_mood(target)`），不改全局 V_cur，别混。
- **不动 W**。`applyMoodValence` 只写 V_cur，权重仍走遗忘/巩固那条线（不变式②）。
- **不做 `recharge()`**（py 的第二条出池路径：W ≥ θ1 的 unconscious 回 active）。留到 unconscious 那一刀。
- 卡里 `moodValence` 没有历史迁移：老卡第一次 `tick` 不带邮箱 ⇒ 不写戳 ⇒ 继续用先验。第一次 `decide` 之后才有戳。

## 8. 坑

1. **6MB 卡的读放大**。`currentMoodValence()` 每条消息都调；直接 `JSON.parse` 一次 ~40ms，
   QQ 群高峰能把唤醒拖死。用 `mtime+size` 做键缓存（`__cardMoodCache`），文件不变就复用。
2. **`snapshot()` 会返回 null**。空卡时 `rt.snapshot()` 是 null，别在里面取字段（第一版测试就这么挂的）；
   读 V_cur 用 `rt.engine.valence()`。
3. **`decide` 不带 `predict.enabled` 就没有再激活**。`core-terminal` 的再激活挂在 `cfg.predict.enabled`
   里面（`p.count > 0` 才算），测试里配 `core:{enabled:true,predict:{enabled:true}}` 才有数。
4. **`applyMoodValence` 第一次必须落**。如果「差值为 0 就不写」也套到第一次上，戳永远写不出来，
   读端永远回落先验 —— 看起来一切正常，实际闭环根本没闭上。
5. **`runtime/affect.js` 一度和 `src/affect-mailbox.js` 并存**。同名单实例是 ES module 的语义，
   但两个路径 = 两个模块实例 = 两个邮箱，bridge 写的没人取。最后只留 `src/affect-mailbox.js`。

## 9. 回滚

```bash
git revert <本笔提交>                 # 代码
cp ~/.dsh/coreecho/config.json.bak-<时间戳> ~/.dsh/coreecho/config.json   # 配置
```
行为级回滚（不摘代码）：`memoryCard.forgetting.labelG` 等常量在代码里是默认值，宿主配置里显式写回旧值即可；
V_cur 落盘想关掉，删掉卡里的 `moodValence` 字段即可（读端会回落先验，写端下一轮又会长出来 —— 真要长效关，改 `applyMoodValence` 的调用点为开关）。

## 10. 交接 / 下一步

- 上线动作：重载插件（`plugin_manager set_plugin include:coreecho`）或重启宿主 → 观察
  `memory/memory-card.json` 里是否出现 `moodValence.at`，以及有没有按分钟抖动（应该只在变化时才写）。
- 下一刀候选（按优先级）：
  1. **unconscious 的第三条出路**：`recharge()`（W ≥ θ1 回 active）+ 「淘汰 ≠ 死亡」（容量淘汰时优先沉进
     unconscious 而不是直接删）。现状实测：2000 条全 active、fading/forgotten/unconscious 全 0，
     θ1=0.1 而实测 p10 权重 0.80 —— 靠衰减自然落池要等一年。
  2. **`context-continuity` / `persona-review` 接线**（纯函数已就绪，缺 LLM 回调基建）。
  3. **20 条存量红**（断言还指向 `plugins/coreecho/lib/*` 的源码文本，真源已搬 `core/`）。