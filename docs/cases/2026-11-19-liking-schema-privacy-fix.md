# 三处修复：中性归零 / 好感分母防御 / 图式注入按场地过滤

> 来源：`docs/cases/2026-11-19-core-e2e-test.md` 的两个发现（真数据 803 条端到端测试炸出来的）。
> 用户拍板：「(a) 中性归零、(b) 分母防御、schema 过滤」，顺序＝先修图式隐私缺口再议遗忘曲线与部署。

## 现象

- **发现一**：真数据上好感（liking）算出 `owner net = −0.6775`——对主人 761 条记忆的聚合结论是「强负好感」。
  一旦 `liking.enabled=true`，主人的记忆会被 `e^{0.3×(−0.68)} ≈ 0.81×` 压制、决策偏「回避」、
  光环让主人的好事被记轻，方向完全反了。
- **发现二**：图式层注入链路漏场地。`refreshSchemas` 拿**全量记录**聚类，`memory-card.js` 直接渲染
  `card.schemas`，没有场地过滤——schema 一开，群聊/B站/桌宠里反复出现的事会以「稳定认知」形式
  进 QQ / B站 注入块。当前真数据在 `schemaSim=0.8 + schemaNMin=3` 下聚出 0 簇所以没漏，阈值一调松就漏。
- 影响面：都不丢数据、都能回退（两处都在默认关的开关后面）；但开着就是错的读数 + 隐私串场。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.1-rc.2 |
| CoreEcho 版本 | 0.8.9（沙盒 `C:\Users\Muxi\coreecho-emotion-memory`，分支 `feat/emotion-memory`） |
| 安装方式 | 沙盒工作树（线上仍是 junction → 主工作树 `C:\Users\Muxi\coreecho`，未部署） |
| 其它相关版本 | 真数据 `characters/char-mw5te5m9/memory/memory-card.json` 803 条；本地情绪模型 qwen2.5-1.5b @ 127.0.0.1:18901 |

## 根因

### 发现一：弱信号 ÷ 小分母 = 极端 net（两层链式）

1. **来源**：本地 1.5b 对中性日常话系统性地给 ~−0.06 的微负效价，`label` 仍判「中性」
   （759/761 条 `eSource=blend`）。规则路径本身干净（无命中 → `posScore=negScore=0` → 中性必然
   `Vpos=Vneg=0`），所以这 0.06 是模型带进来的。
2. **放大**：`net = (L⁺−negBias·L⁻)/(L⁺+L⁻+1e−6)`，真数据分母 `L⁺+L⁻` 只有 **0.0728**，
   于是 0.05 量级的弱信号被读成 −0.68 的「强负好感」。

- 代码位置：`src/liking.js:aggregateValence()`（分母）；`src/memory-card.js:makeRecord()`（写入侧
  落 `eValencePos/Neg`）、`refineEmotionWeights()`（blend 覆写）。
- 为什么之前没发现：单测里构造的都是「效价 1.0 / 0」的强信号，分母从来不小；
  只有真数据「大量中性日常话」才会把分母压到 0.07。

### 发现二：图式聚类口径与注入口径不一致

- `src/schema.js:refreshSchemas()` 吃 `card.records`（全量），产物写卡级 `card.schemas`；
- `src/memory-card.js:renderMemoryCard()` 直接 `renderSchemaBlock(card.schemas, schemaOut)`，
  **没有** `visibleFor` 过滤（检索层那条链路是过的，schema 这条漏了）。
- 为什么之前没发现：图式层是派生聚合、真数据 0 簇，看不出问题；只有调松阈值或数据变多才显形。

## 完整逻辑（给用户看的那一遍）

- **链路**：`memory-inbox.jsonl` → `memory-card.js` 维护器 → `memory-card.json`（记录 + `schemas`）
  → `renderMemoryCard()` → `memory-card-prompt-{qq,bili}.md` → 桥接/B站调度器读走。另一条读取链路是
  `core-terminal.js:queryCore()`（只读、给别的插件用）。
- **机制**：
  - 好感的归一化是「相对份额」不是「绝对强度」——分母小的时候，一条 0.06 的记录和一条 1.0 的记录
    对 `net` 的贡献量级相同。中性记录本来就该是「没有方向」，投票权交给它就是错的。
  - 图式是**跨场地**聚出来的稳定认知（这点本身合理：图式就该跨场地），但**注入**必须按场地：
    两者口径必须显式对齐，不能靠「反正现在没簇」蒙混。
- **爆炸半径**：1 个插件 × 3 个读者（QQ 提示词 / B站提示词 / 桌面宠物读 QQ 块）× 静默（=3）＝ 9 分；
  碰用户情绪数据（不删数据，改的是读数与注入内容）。
- **取舍**：
  - **A｜中性归零放写入侧**（改了 `makeRecord` + `refineEmotionWeights`）：好处是新数据不再脏；
    代价是动了现有情绪写入链路，且**存量 803 条不会被重判**（refine 只碰 `rule/legacy`）。
  - **B｜中性归零放读取侧**（`aggregateValence` 里跳过 `eLabel==='中性'`）：好处是不用改写她
    已经存下来的情绪（守住「亲历情绪是核心」），存量也立刻见效。
  - **结论：A + B 都做**。写入侧防未来，读取侧治存量；两边都不改写存量记录的情绪值。
  - 分母防御同理：`minStrength`（默认 0.15）只让「有方向」的记忆进分母，弱信号不投票。
- **生效与重启**：两处都在 `src/*.js` 纯引擎里，插件侧改动需重启 DSH（插件加载时 `import` 一次）；
  本沙盒尚未部署，线上不受影响。

## 修法

1. `src/memory-card.js`
   - 新增并导出 `zeroNeutralValence(emo)`：`label==='中性'` 时把 `V/Vpos/Vneg` 归零（`I/A/R` 不动，
     `W0` 只吃强度量），已全零的中性原样返回（不产生多余副本）。
   - `makeRecord()`：`emo = zeroNeutralValence(emo)` 放在算 `weight` 之前。
   - `refineEmotionWeights()`：blend 后先定 `label`，`label==='中性'` 时 `Vpos=Vneg=0`、`V=0`，
     `emotionHistory` 里记的也是归零后的值。
   - `renderMemoryCard()` 图式一节：先取 `visibleFor(...)` 的 id 集合，再
     `renderSchemaBlock(filterSchemasByVisible(card.schemas, schemaVisible), schemaOut)`。
2. `src/liking.js`（`LIKING_VERSION` 1→2）
   - `DEFAULT_LIKING_CONFIG` 加 `minStrength: 0.15`，`normalizeLikingConfig` 同步（0..1 钳制）。
   - `aggregateValence()`：`max(vp,vn) < minStrength` 跳过；`eLabel==='中性'` 跳过（治存量）；
     返回多一个 `skipped` 计数（可审计：多少条因为没方向被排除）。
3. `src/schema.js`（`SCHEMA_VERSION` 1→2）
   - 新增 `filterSchemasByVisible(schemas, visibleIds)`：**要求簇内全部成员可见**才保留，否则整簇丢弃。
     口径从严（不做部分成员重算质心——那等于在图式层再写一遍可见性逻辑，迟早跟 `visibleFor` 漂移）。
4. `src/core-terminal.js`（`CORE_TERMINAL_VERSION` 3→4）：跟着 liking 版本走，聚合结果多 `skipped`。

- **为什么选这个方案**：三处都是「口径对齐」而非新功能，改动面小、可回退、守住默认关。
  更简单的做法（只做写入侧、或只调大 `minStrength`）都治不了存量/极端值，见上文取舍。
- **回滚方式**：`git revert` 本次提交即可；三处都在默认关的开关后面，关掉开关行为回到改动前。

## 验证

- 自动化：
  - `node scripts/test-liking.mjs` → **29/29**（新增 3 个分母防御用例：全弱信号→`net=0`/`skipped=20`、
    强信号+弱信号混合、`minStrength` 默认值与钳制与边界 0.14/0.15）
  - `node scripts/test-schema.mjs` → **18/18**（新增 2 个 `filterSchemasByVisible` 用例）
  - `node scripts/test-memory-card.mjs` → **32 tests / 30 pass / 2 fail**（新增「中性归零（纯函数）」
    「中性归零（入库）」「图式注入按场地过滤：群聊↔私聊互不串场」；2 个失败＝基线既有）
  - `node scripts/test-predict-affect.mjs` **18/18**、`test-core-terminal.mjs` **14/14**、
    `test-venue-gate.mjs` **18/18**、`test-metacognition.mjs` **20/20**、
    `test-associative-network.mjs` **13/13**、`test-weight-effects.mjs` **16/16**、
    `test-emotion-fade.mjs` **8/8**、`test-memory-card-wiring.mjs` OK
  - `npm run test:audit` → **164/172**（8 个失败全是改动前的既有失败，**零新增**）
- 失败路径：`aggregateValence` 全弱信号 → `count=0, net=0`（不会再报假的好感）；
  图式簇里有成员不可见 → 整簇不出现在注入文本里（单测用 `renderMemoryCard` 真实渲染断言字符串缺席）。
- 手工/集成验证（真数据 803 条，只读 dry-run `node scripts/dryrun-core-e2e.mjs`，10/10 通过）：

  | 指标 | 修之前 | 修之后 |
  | --- | --- | --- |
  | owner `net` | **−0.6775**（761 条） | **+0.5888**（25 条） |
  | 参与投票的条数 | 761 | 25（skipped 736 条中性/弱信号） |
  | `L⁺ / L⁻` | 0.0117 / 0.0611（分母 0.0728） | 0.3193 / 0.0827（分母 0.4020） |
  | 好感反哺对预测的影响 | 0.1885 → 0.1694（压低） | 0.1885 → 0.2051（合理抬高） |

  图式：全量聚类 0 簇、公开场地下过滤后仍 0 簇（当前数据量下不变，但链路已对齐）。

- **没验证到的部分（老实写）**：
  1. 存量 803 条记录里的脏 `eValencePos/Neg` **没有**被回写修正（有意为之：不改写她已存的情绪）。
     读取侧跳过之后不会再影响好感，但记录里的字段值仍是旧的 −0.06。
  2. 修完之后的 `net=+0.59` 仍然偏极端（25 条投票里有 22 正 3 负），说明「模型对中性话给微负效价」
     这个源头仍在，只是不再被放大。要根治得让模型只对真有情绪的话给效价（另一件事）。
  3. 三处都还没在线上端到端验证（沙盒改动，未部署到主工作树）。

## 遗留 / 后续

- 需要补的测试：模型判中性的真实文本（从 `memory-card.json` 抽样本做回归 fixtures）。
- 需要改的文档：本条 + `docs/PITFALLS.md` 两条（弱信号小分母 / 图式注入漏场地）的「已修」标注。
- 关联：`docs/cases/2026-11-19-core-e2e-test.md`（发现来源）、`2026-11-19-liking.md`、
  `2026-11-19-schema.md`。
