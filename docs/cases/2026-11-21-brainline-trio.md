# 脑线三件套落地：perceive / brainline / forever（Phase 2 前半）

- 日期：2026-11-21
- 状态：**沙盒绿，未接线任何表面（默认 enabled:false），未进线上**
- 关联：`docs/BRAINLINE-SKELETON.md`（§1 perceive / §2 brainline / §3 forever）、`docs/CORE-CENTRIC-ARCHITECTURE.md` §3 记忆多层、§6 Phase 2
- 用户拍板链路：m01545（两个上下文）→ m01633（3 天窗口）→ m01649（授权草骨架）→ m01709（按角色存 + seed 导入 + 双闸）→ m01730（2000 条 + 生成式概括 + 永久记住）

## 1. 交付什么

三个纯模块 + 三份测试，把「事件 → 感知 → 感时记忆 → 门控」这条链的前半截从设计稿变成可跑的代码：

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| perceive | `src/perceive.js` | 单条事件打标（纯函数、零 IO）：信封收敛 + 隐私闸门 + 四因子 + salience 标量 |
| brainline | `src/brainline.js` | 感时记忆流（有状态、落盘）：五因子 attention + 3 天窗/2000 条双维逐出 + seed 导入 |
| forever | `src/forever.js` | 永久记住层：不受两窗影响、她可主动忘、留审计 |

测试：`scripts/test-perceive.mjs`（27 断言）、`scripts/test-brainline.mjs`（53 断言）、`scripts/test-forever.mjs`（28 断言）。

## 2. 链路与机制

```
原始事件（QQ/B站/桌宠/ext）
  → perceive(raw, {emotion, history})      纯函数：信封 + 脱敏 + 四因子 → salience
  → brainline.ingest(perceived, ctx)       有状态：五因子 attention → attn.p/verdict → 落 brainline.jsonl
  → （后续）短时记忆 = 上下文本身（不新建）/ 长期记忆卡 / forever
```

**两个上下文**（用户 m01545 定）：
- 感时记忆「脑线」= 大范围、带权重、~3 天滑窗 → `brainline.jsonl`
- 短时记忆「上下文」= 高精度、小容量、**就是 DSH 会话上下文本身，不新建存储**
- consolidate 判定源扫脑线而不是上下文（上下文会被 session 压缩洗掉，脑线是稳账本）

**四因子**（`perceive`，对应 Python v18 §18）：
- `novelty = 1 − max_j sim(text, recentTexts_j)`，sim 用 `associative-network.js` 的字符二字 bigram Dice
- `surprise = max |V_now − V_mem|`，V_mem 取 `m.V` 或 `eValencePos − eValenceNeg`
- `intensity = e.I`、`relevance = e.R`
- `salience = Σ w·f`（默认 0.3/0.3/0.2/0.2）

**五因子 attention**（`brainline`，对应 v18 §26，威胁/启动权重 0 留槽位）：
`base`（perceive.salience，0.5）+ `stream`（流新异，0.3）+ `mood`（情绪共振，0.2）+ `ctx`（同会话/场地，0.15）+ `like`（好感档位 relation/4，0.15）。`verdict` 三档：`p ≥ θ+0.15 → act`、`p < θ−0.15 → quiet`、其余 `maybe`（θ 默认 0.4）。

## 3. 关键设计决定（含为什么）

1. **perceive 不 import `memory-card.js`**：`test-core-rev-sync.mjs` 要求插件侧对 memory-card 挂 `?rev=`，否则热重载产生双份模块状态；`src/` 内部引用虽不在该测试范围，但沿用「情绪由调用方传」的口径能让 perceive 保持纯函数、可离线测。情绪长名（`eValencePos/eArousal/...`）与短名（`Vpos/A/...`）都接受。
2. **`V` 是有符号量，不能 clamp01**：首版把 V 也 clamp01，负效价被抹成 0 → `mood` 共振失真（测试实测 0.3 而非 0.9）。改成 `numSigned ∈ [−1,1]`，`Vpos/Vneg` 各自仍 clamp01。这是真实 bug，被测试抓住。
3. **seed 的 `ts = 导入时刻`，不是 `createdAt`**：用 `createdAt` 会让三个月前的记忆在 3 天窗口下被立刻逐出（导入白导）。`createdAt` 存 `ref.originalAt` 作元数据。语义：脑线是感时记忆，「想起来的那一刻」才是加权时刻。
4. **逐出按 `ts` 不按 `at`**：补历史消息时 `at`（处理时刻）挤在同一秒，按 `at` 会把三天前的消息当成最新的，窗口失效。
5. **两维都限**：`maxAgeMs`（3 天）先裁 → `maxEvents`（2000）再裁；超过 `2×maxEvents` 或 8MB 才整份重写 + `.1` 滚动（不在 append 热路径上重写）。
6. **双闸**：perceive 里 `sanitizeText(dropUnsafeLines:true)` 是闸一；brainline/forever 落盘前 `assertSafeOutput` 是闸二（防未来有人绕过 perceive 直接写）。代价 ~0.2ms/条。
7. **forever 独立成模块而不是塞进 brainline**：三份存储各一个写者、无字段双写（记忆卡永不被脑线写、脑线永不被记忆卡读、seed 只写脑线）。
8. **默认 `enabled:false`**：与 §10 灰度纪律一致，先沙盒/离线，不接线 bridge，不改变线上任何行为。

## 4. 沙盒验证（全绿）

| 测试 | 结果 |
| --- | --- |
| `npm run test:perceive` | `perceive tests OK（27 断言）` |
| `npm run test:brainline` | `brainline tests OK（53 断言）` |
| `npm run test:forever` | `forever tests OK（28 断言）` |
| `npm run test:core-contract` | OK |
| `npm run test:core-service-wiring` | OK |
| `npm run test:core-shadow` | OK |
| `npm run test:core-rev-sync` | ✅ 核心引用一致性通过 |
| `npm run test:audit` | **156/180**，24 个失败全部是基线清单子集（基线 25 个含 flaky 的 `test-cua`，本次它恰好通过）→ **零新增回归** |

覆盖到的不变量：
- 冻结（返回对象与子树）、不动入参、坏行容错、跨实例重载、纯内存模式（不传 file）
- 双维逐出、`ts ≠ at`、条数裁掉最老的、`.1` 滚动
- seed 筛选（pin/anchor/importance≥60）、cardId 幂等、seedMax 截断、不回写记忆卡
- PII/severe 命中：perceive 整条置空 + 原文不残留；forever 拒绝写入 + 盘上无原文
- `relation` 缺 → `like=0` 不猜；`mood` 缺 → 0 不猜；冷启动 `ctx=0.5` 中性
- 权重全 0 兜底回默认（不留 `salience` 恒 0 的静默坑）

## 5. 踩坑记录

| 现象 | 根因 | 修法 |
| --- | --- | --- |
| `label 读 eLabel` 断言挂 | `normalizeEmotion` 只认 `label`，漏记忆卡长名 `eLabel` | 抽 `pickLabel(e)` 双名兼容 |
| `mood=0.3` 而非 0.9 | `V` 被 `clamp01` 钳成非负，负效价失真 | 引入 `numSigned`，V ∈ [−1,1] |
| `Missing } in template expression` | 模板串里 `seq++.toString(36)` 的 `++` 与 `}` 冲突 | 先 `const serial = seq++` 再拼 |
| `seed 事件标记 dir:seed` 断言挂 | seed 用 `createdAt` 当 ts，被 3 天窗立刻逐出 | ts 改导入时刻，createdAt 存 `ref.originalAt` |
| `重载内容正确` 断言挂 | 测试断言写了文本里不存在的「不让步」 | 改用实际子串「让步」（测试笔误，非实现 bug） |
| `edit` 留下重复 `Vneg` 行 | 替换块尾部旧行未删 | 二次 edit 删重复键 |

### 5.1 三个真 bug 的缺陷驱动回归护栏（2026-11-21 补）

上表前三条是「测试抓到的真 bug」。为防未来被改回去，新增独立回归脚本 `scripts/test-brainline-bugfix-regression.mjs`（`npm run test:brainline-bugfix`，21 断言）——每个用例都用**会触发原 bug 的输入**，而非随手构造：

| bug | 触发输入（必须这样才测得出原 bug） | 断言修复后行为 |
| --- | --- | --- |
| V 抹平负效价 | 负 V（−0.9）+ 负心境（V=−0.9）走真实 perceive→ingest 链路 | `e.V === −0.9`、`attn.mood === 1`（原 bug 会掉到 0.1）；反例负记忆+正心境 mood=0；旧字段 `eValenceNeg` 也能推出负 V |
| seed ts 用 createdAt | `createdAt` 是 90 天前的置顶记忆 | `ts === 导入时刻`、`ref.originalAt` 留原值、`prune` 后仍在、跨实例重载仍在（原 bug 会立刻被逐出=白导） |
| 模板串 seq++ | 模块可 import + 连续 3 次 remember | 无 SyntaxError、3 个 id 各不相同、`fv_` 前缀、落盘 3 条、显式忘掉后 2 条 |

全套 9 个 core/brainline 测试（perceive 27 / brainline 53 / bugfix 21 / forever 28 / gist 43 / contract / service-wiring / shadow / rev-sync）全绿。

## 6. 爆炸半径

- 新增 3 个 `src/` 模块 + 3 个 `scripts/test-*.mjs` + `package.json` 3 个 script 条目。
- **零接线**：`src/bridge.js`、`plugins/coreecho/lib/*`、任何表面都没有 import 这三个模块；默认 `enabled:false`。
- 不改任何现有文件的行为（唯一的接触点是 `package.json` 的 scripts 表）。
- 不进 audit 的固定清单（audit 仍 180 个），单独 `npm run test:perceive` 等可跑。

## 7. 回滚

三个模块是纯新增，回滚 = `git revert` 本提交，无迁移、无配置、无数据格式变更。已生成的 `brainline.jsonl` / `forever.jsonl` 无人读（无接线），删掉即可。

## 8. 残余 / 下一步

- **gist 生成式概括未实现**：骨架 §2.4 定的是异步后台生成「她心里那句话」，本提交只留了 `gist` 字段位（当前恒 `''`）。需接模型，与 `refineEmotionWeights`（`src/memory-card.js:4133`）同构。**这是 Phase 2 后半的活。**
- **未接线**：perceive/brainline 还没进 bridge 或宿主；`ingest` 默认 `enabled:false`。
- **§27 三机制**（效价翻转 / 闪光灯 / 睡眠巩固）排在脑线之后，未开工。
- **forever 的注入渲染**未做（`listForever()` 已就绪，提示词块待接）。

## 9. 发布交接块

```
【本次改动】新增脑线三件套（纯新增，零接线，默认关）
- src/perceive.js：事件打标纯函数（信封 + 隐私闸门 + 四因子 + salience）
- src/brainline.js：感时记忆流（五因子 attention + 3天/2000条双维逐出 + seed 导入，落 brainline.jsonl）
- src/forever.js：永久记住层（不受两窗影响 + 她可主动忘 + 审计，落 forever.jsonl）
- scripts/test-{perceive,brainline,forever}.mjs：27/53/28 断言
- package.json：加 test:perceive / test:brainline / test:forever

【行为变化】无。三个模块 enabled:false 且无人 import。

【验证】
- 沙盒：三份新测试 + core 全套（contract/service-wiring/shadow/rev-sync）全绿
- audit：156/180，24 失败全部是基线子集，零新增回归

【需要做的】无（未接线）。下一步若要接线：先补 gist 异步概括，再从宿主层传 file 路径启 enabled。

【回滚】git revert 本提交即可；无迁移、无配置变更。

【已知残余】gist 恒空；未接线任何表面；forever 注入渲染未做。
```
