# 脑线 + perceive 骨架草案（待评审，未实现）

> 状态：**只定接口与落盘结构，不含实现**。用户 2026-11-21 授权先草骨架过目。
> 上位设计见 [CORE-CENTRIC-ARCHITECTURE.md](CORE-CENTRIC-ARCHITECTURE.md) §3/§4.4/§6 Phase 2。

## 0. 一句话

`perceive` 是**单条事件的入口函数**（纯函数）；`brainline` 是**感时记忆流**（有状态、落盘、~3 天滚动窗口）。
两者分工 = 「打标」与「留账」。

```
原始输入 ──perceive()──▶ 带权事件(Envelope + 情绪 + 显著度)
                              │
                              ▼
                    brainline.ingest()  →  五因子 attention 打分
                              │                    │
                    ┌─────────┴─────────┐          ▼
                    ▼                   ▼      短时记忆(上下文窗口)
             brainline.jsonl        recent()      不新建、只读
             (~3 天滚动)
```

## 1. `src/perceive.js`（纯函数，零 IO）

```js
export const PERCEIVE_VERSION = 1;

/** Python v18 §18 四因子默认权重（显著性内部合成，不含流/情境/好感——那三个要历史，归 brainline）。 */
export const DEFAULT_PERCEIVE_CONFIG = Object.freeze({
  novelty: 0.3, surprise: 0.3, intensity: 0.2, relevance: 0.2,
  salienceTheta: 0.4,   // 低于此值标 low，但不丢——丢不丢由 brainline 决定
});

/**
 * 单条事件打标。纯函数：不读盘、不写盘、不看时钟以外的全局状态。
 *
 * @param {object} raw            原始入站（surface/kind/venue/who/relation/text/context/ts）
 * @param {object} opts
 * @param {object} [opts.emotion]  调用方已算好的情绪（memory-card 的 ruleEmotion 产物）；
 *                                 不传则不做情绪评估——**perceive 不 import memory-card**
 *                                 （否则会踩 test-core-rev-sync 的 ?rev= 双实例坑）
 * @param {object} [opts.history]  { recentTexts: string[], lastRetrieved?: string[] }
 *                                 用于算新异度与意外度；空则两因子记 0.
 * @param {object} [opts.config]
 * @param {number} [opts.now]
 * @returns {Readonly<{envelope, emotion, factors, salience, dropped, reason}>}
 */
export function perceive(raw, opts = {}) {}
```

### 1.1 内部步骤（顺序固定）

| # | 步骤 | 失败/边界行为 |
|---|---|---|
| 1 | `normalizeEnvelope(raw)` | 缺 surface → 抛 `CoreContractError`（沿用契约，不吞） |
| 2 | `sanitizeText(text, {dropUnsafeLines:true, maxChars:400})` | severe 命中 → `dropped:true, reason:'private-topic'\|'secret-or-pii'`，**text 置空仍往下走**（事件本身要留痕，只是无正文） |
| 3 | 四因子 | `novelty = 1 − max_j sim(text, history_j)`（仿真沿用 `associative-network.js` 的 bigram Dice，不引向量）；`surprise` = 与 `lastRetrieved` 的效价跳变；`intensity = emotion.I`；`relevance = emotion.R` |
| 4 | `salience = clamp(Σ w·f, 0, 1)` | 与 Python §18 同式；**只做标量，不做取舍** |

> 取舍放在 brainline：perceive 说「这条有多重要」，brainline 说「要不要留下它」。

## 2. `src/brainline.js`（有状态、落盘）

```js
export const BRAINLINE_VERSION = 1;

export const DEFAULT_BRAINLINE_CONFIG = Object.freeze({
  enabled: false,          // 默认关：先 shadow/离线跑，绿了再开（同 §10 灰度纪律）
  maxAgeMs: 3 * 24 * 3600_000,   // ~3 天滚动窗口（用户 m01633 定）
  maxSentences: 50,              // 单条长内容压缩的目标（用户 m01709 定，见 §2.4）
  maxEvents: 2000,               // 保留原值（用户 m01730 定）：长内容会压成短内容，2000 够
  seedMax: 800,                  // 导入的历史记忆条数上限（见 §2.5）
  attnTheta: 0.4,
  weights: Object.freeze({
    base: 0.5,    // 显著性（perceive.salience）
    stream: 0.3,  // 流新异（与脑线内已有事件比）
    mood: 0.2,    // 情绪共振（与当前心境同向）
    ctx: 0.15,    // 情景（同场地/同会话）
    like: 0.15,   // 好感（说话人档位）
    threat: 0,    // §28 暂缓：预留槽位，权重 0 = 不参与（结构留好，打开只改配置）
    prime: 0,     // §28 暂缓：同上
  }),
});

/**
 * @param {object} opts
 * @param {string} opts.file   落盘路径（由宿主层传入，**本模块不解析路径**）
 */
export function createBrainline({ file, log = () => {}, now = Date.now, config = {} } = {}) {
  return {
    /** 入站：perceive 的产物入流。返回落盘后的记录（含 attn）。 */
    ingest(perceived, ctx = {}) {},          // ctx = {mood, venue, conversationKey, relation}

    /** 出站回流：她的回话/动作也是事件（用户 m01489 定「入站与出站同一道」）。 */
    ingestOutbound({ surface, venue, who, text, decision, ts }, ctx = {}) {},

    /** 读窗口内事件（只读快照，调用方不许改）。 */
    recent({ surface, venue, conversationKey, limit = 20, withinMs } = {}) {},

    /** 统计：条数/时间跨度/丢弃数/场地分布——汇总脚本与门禁用。 */
    stats() {},

    /** 逐出：超 maxAgeMs 或超 maxEvents 的老事件裁掉。ingest 内部自动调，也可手动。 */
    prune(nowMs) {},
  };
}
```

### 2.1 逐出规则（两个维度都限）

```
保留条件：  now − ts <= maxAgeMs          （~3 天，按事件时刻 ts 不按处理时刻 at）
     且     总数 <= maxEvents            （默认 2000，长内容会压成短内容，2000 够；用户 m01730 定）
先按时间裁，再按条数裁；裁完重写文件（不在 append 路径上做，避免每写一条都重写）
```

**为什么按 `ts` 不按 `at`**：补历史消息时 `at`（处理时刻）都挤在同一秒，按 `at` 会把「补进来的三天前消息」当成最新的，窗口就失效了。

### 2.2 落盘结构

- 路径：`~/.dsh/coreecho/characters/<charId>/memory/brainline.jsonl` —— **跟记忆卡同目录、按角色分文件**（用户 m01709 定）。
  理由：记忆卡本来就按角色存（`characters/char-mw5te5m9/memory/memory-card.json`），脑线放旁边口径才一致；
  「换角色换脑子」在这个产品里是对的——每个角色是不同的人，经历不该串。
  路径由宿主层用现成的 `activeMemoryPaths()` 解析（同记忆卡的 `pathsNow()`），**brainline 模块自己不解析路径**。
- 格式：append-only JSONL，一行一条；超过 `maxEvents × 2` 或 8MB 时**整份重写**（保留窗口内的），滚动历史存 `.1` 一份
- 写入前过 `assertSafeOutput`（第二道闸，用户 m01709 定「要」：perceive 已脱敏，这里防「未来有人绕过 perceive 直接写」，代价约 +0.2ms/条）

### 2.3 一行长什么样

```jsonc
{
  "v": 1,
  "id": "ev_9f3c1a",
  "at": "2026-11-21T08:33:00.000Z",   // 处理时刻
  "ts": 1795249980000,                // 事件时刻（窗口按它算）
  "dir": "in",                        // in | out | seed（seed = 从记忆卡导入，见 §2.5）
  "surface": "qq", "kind": "message", "venue": "private",
  "who": "private:2021116102", "relation": 4,
  "text": "晚上吃什么",                // 已脱敏；原文保底（硬截 400 字）
  "gist": "",                         // 异步生成式概括：「她心里那句话」（见 §2.4），可空
  "textDropped": "",
  "e": { "V": 0, "Vpos": 0, "Vneg": 0, "A": 0, "I": 0, "R": 0.55, "C": 1, "label": "中性", "source": "rule" },
  "p": { "novelty": 0.62, "surprise": 0.1, "intensity": 0, "relevance": 0.55, "salience": 0.31 },
  "attn": { "p": 0.47, "verdict": "maybe",
            "factors": { "base": 0.155, "stream": 0.186, "mood": 0.0, "ctx": 0.15, "like": 0.15, "threat": 0, "prime": 0 } },
  "ref": { "conversationKey": "private:2021116102", "cardId": "" }
}
```

字段命名对齐记忆卡（`eValencePos/eValenceNeg/eArousal/eIntensity/eLabel`）——脑线事件与长期记忆用同一套情绪词汇，省一次翻译。

### 2.4 长内容压缩（用户 m01730 修正：不是机械抽句，是「让她几句话概括」）

用户 m01709 先定「长内容压成 ~50 句」；m01730 修正原话：
「b站这种长内容压缩为短内容，比如说让她几句话内概括，可以接入前面的变量，让她心里改变这句话」。

**关键修正**：压缩不是「首 2 + 高光 + 末 2 + 等距补满」的机械截取——那是**截断**不是**概括**。
用户要的是**生成式概括**：把前面的变量（情境 / 情绪 / 好感 / 已有记忆）一起喂进去，让模型用几句话概括，
而且**允许概括带她的主观视角**（「让她心里改变这句话」＝同一件事，经她的情绪滤镜重述后落进脑线）。

```
单条超长事件（B站长评论/长视频文字稿等）
  → 先按原样收进脑线（不丢，ts/at/来源保留）
  → 概括是**异步后台**产物（跟 refineEmotionWeights 同一类“不阻塞入库、异步补”模式，见 src/memory-card.js:4133）：
      输入 = 原文 + 前面的变量（recent() 的近邻事件 + 当时 e 情绪 + 好感档位 + 情境）
      输出 = 2~5 句「她心里那句话」→ 写回事件的 `gist` 字段（不覆盖 text）
  → text 字段保留原文（脱敏 + 硬截 400 字保底），gist 是附加的主观概括层
失败边界：模型不可用/超时 → gist 留空，text 照常在（概括是增强不是依赖，绝不阻塞入站）
```

**为什么异步**：概括要调模型（秒级），入站是热路径；跟 `refineEmotionWeights` 同构——入库先落原文，后台补判。
**为什么保留 text 原文**：概括会「改变这句话」，但原文是溯源依据（她当时到底被说了什么）；两层并存，不互相覆盖。

条数上限 **2000 保留**（用户 m01730 定）：真正的膨胀控制从「条数」挪到「每条内容的概括」——
真人记忆里一条「下午那场长谈」就是一个条目、里面几十句，概括成几句后就是一条短记录。

### 2.5 从记忆卡导入（用户 m01709 定「记忆可以导入到这个系统里面」）

```
brainline.seed({ records })   // records = 记忆卡 records 数组（调用方读好传进来）
  · 每条 → 一条 dir:'seed' 事件，ts 用 record.createdAt，e 用 record.eValence*/eArousal/eIntensity/eLabel
  · text 用 record.title + text（合并后走 §2.4 压缩 + 脱敏闸门）
  · 只导 pin / anchor / importance>=60 的（其余留在记忆卡里，脑线是「近期经历」不是第二份全量库）
  · 上限 seedMax=800 条，超出按 importance 取前 N
  · 幂等：以 cardId 去重，重复 seed 不产生重复条目
```

**为什么导入不破坏「两个上下文」的分工**：
- 记忆卡 = 长期记忆（永不遗忘，全量，按 clarity 衰减）
- 脑线 = 感时记忆（~3 天窗口，带权重）
- 导入 = 把「重要的长期记忆」在脑线里放一份**种子**，让新事件能找到上下文（她昨天说的话能和三个月前那次长谈连上）。窗口到期后 seed 事件也会被逐出——但这不影响记忆卡，长期记忆还在。

**冲突处理原则（用户担心的「记忆卡系统/感时记忆/短期长期记忆冲突」）**：
| 谁写 | 写哪里 | 会不会双写同一字段 |
|---|---|---|
| 记忆卡维护器 | `memory-card.json`（唯一写者） | 不会——脑线只读记忆卡、只写 `brainline.jsonl` |
| 脑线 | `brainline.jsonl` | 不会——记忆卡永远不读脑线 |
| seed 导入 | 只写 `brainline.jsonl` | 不会——`dir:'seed'` 是脑线内部标记，不回写记忆卡 |

一句话：**两条存储单向流动（记忆卡 → 脑线 seed），没有任何字段被两个写者同时持有**。这是「不双头写」约定（`segment-curve.js` 的 clarity 归属之争就是踩过这个坑）。

**语义细节（已随 m01730 定）**：seed 事件如果用 `record.createdAt` 当 `ts`，
那条「最早和土豆说话」（2026-11-07）在 3 天窗口下会被**立刻逐出**，导入等于白导。
解法：`ts = 导入时刻`（=「这句话此刻被她回想起来」），`originalAt = record.createdAt` 留作元数据——
脑线是感时记忆，「想起来的那一刻」才是 weighting 的时刻。
**但「我要一直记得」的那几条不靠 seed 豁免**：它们走 §3 的 `forever` 层（独立、不进窗口、她可主动忘），
不让 seed 背「常驻」语义——否则脑线里混进永不逐出的条目，3 天窗口就漏了。

## 3. 第三层：永久记住（用户 m01730 定）

用户 m01730 原话：「给一个让她可以永远记住一件事的功能吧，不受短、长记忆影响，她也可以选择忘掉」。

这是与脑线（短期）、记忆卡（长期）**并列的第三份存储**——「永远记住」的锚，不受两个窗口的逐出/衰减影响。
不塞进现有 `pinned`（那是「置顶」，仍走记忆卡维护），独立成层，语义才干净。

```
落盘：characters/<charId>/memory/forever.jsonl  （跟脑线/记忆卡同目录、按角色分文件）
一条 = { v, id, ts, text(脱敏), e?, who?, ref?, forgettable:true }

对外接口（createBrainline 之外，宿主层单独暴露，因为它是「写」）：
  remember({ text, e, who, ref })        → 她决定永远记住一件事（写一条）
  forgetForever(id)                      → 她选择忘掉（显式删一条，留审计）
  listForever()                          → 只读列出（注入提示词用）

三条硬约束：
  ① 不受短期影响：不进脑线 3 天窗口，不参与脑线 prune
  ② 不受长期影响：不进记忆卡维护器，不参与 clarity/weight 衰减
  ③ 她可主动忘：forgetForever 是显式操作，记审计（谁/何时/为什么），不自动忘
```

**注入位置**：`forever` 层作为独立块进提示词（类似现在记忆卡的「永远不会忘的」节），
和脑线 recent() 分开渲染——短期是「最近在想什么」，永久是「不管过多久都记得」，两件事不混排。

**与 Q9 取用的关系**：永久记忆是「她心里改变这句话」最极端的落点——
某句话经她的情绪滤镜重述后，她可以决定「这条我要一直记着」，从脑线的 `gist` 晋升到 `forever`。
晋升是显式决策（她/主人发起），不是自动提升；自动提升会让永久层膨胀成第二个全量库。

## 4. 三处刻意的不做 + 四条已拍板（2026-11-21 用户 m01709 / m01730）

### 4.1 刻意不做

| 不做 | 为什么 |
|---|---|
| `perceive` 不 import `memory-card.js` | 会踩 `test-core-rev-sync` 的 `?rev=` 双模块实例坑（该脚本会拦）。情绪由调用方传进来 |
| `brainline` 不解析路径、不读配置 | 纯状态机更好测；路径/配置由宿主层 `plugins/coreecho/lib/` 传（同 `core-service-host.js` 的分工） |
| 威胁/启动两个因子**保留结构但权重 0** | §28 暂缓（prime 缺检索源、threat 缺真实场景）；留槽位让「打开」只是改配置，不改代码 |

### 4.2 已拍板

| # | 决定 | 落地 |
|---|---|---|
| 1 | **条数上限保留 2000**（m01730）；长内容走**生成式概括**（「让她几句话内概括，接入前面的变量，让她心里改变这句话」），不是机械抽句 | §2.4 异步 gist + 原文双层 |
| 2 | **脑线按角色分文件，跟记忆卡同目录**（`characters/<id>/memory/brainline.jsonl`）；并且**记忆卡可以导入脑线**当种子 | §2.2 路径 + §2.5 seed 导入与「无字段双写」原则 |
| 3 | **双闸要**：写盘前再过 `assertSafeOutput` | §2.2 落地，+0.2ms/条 |
| 4 | **永久记住功能**（m01730）：独立的 `forever` 层，不受短/长期影响，她可主动忘掉 | §3 第三层 |

用户对「记忆卡 / 感时记忆 / 短期长期记忆会不会冲突」的关切成正式原则：**单向流动 + 无字段双写**（§2.5 表）——
记忆卡 → 脑线（seed）单向；记忆卡永不读脑线；`dir:'seed'` 只是脑线内部标记，不回写记忆卡。

## 5. 实现顺序（可以开工）

1. `src/perceive.js` + `scripts/test-perceive.mjs`（纯函数，夹具用真实记忆卡里的 5 条原文）
2. `src/brainline.js` + `scripts/test-brainline.mjs`（窗口逐出用假时钟测，不依赖真实时间）
3. `src/forever.js` + `scripts/test-forever.mjs`（永久层：不受两窗影响 + 她可主动忘 + 审计；单独模块不塞进 brainline）
4. 三条测试进 `npm test` 串联，`test:audit` 对照基线
5. **接线已落地（2026-11-21，不碰 `src/bridge.js`）**——改挂记忆卡摄取的 `onIngested` 钩子（`plugins/coreecho/lib/core-brainline-host.js` + `lib/index.js`），事件入库即入脑线；默认 `enabled:false` 整条不收，`GET /api/memory-card` 附 `brainline` 只读状态。
6. **gist 后台接线已落地（2026-11-22）**——`memoryCard.gist.enabled` 与脑线开关同时开启才运行；启动20s后及每2min扫描，原文先入库，主观 gist 后补，失败不阻塞且可重试。默认关、未做真实模型 smoke、未点 Core。详见 `docs/cases/2026-11-22-gist-wiring.md`。
7. **forever 宿主接线已落地（2026-11-22，最小接线）**——`plugins/coreecho/lib/core-forever-host.js` + `memoryCard.forever.enabled`（默认关）；**没有自动触发点**：不挂 `onIngested`、不定时、不自动把 gist 晋升成 forever，写只有显式 `remember()` / `forget()`；`GET /api/memory-card` 附 `forever` 只读诊断（enabled/count/file/lastAt，不含正文）。**未注入提示词**——注入语义等拍板。详见 `docs/cases/2026-11-22-forever-wiring.md`。残余未接：§27 三机制、forever 注入。
