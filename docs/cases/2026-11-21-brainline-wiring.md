# 2026-11-21 · 脑线（感时记忆）接线：真实事件流 + 默认关

## 现象 / 起点

Phase 2 后半原计划「Phase 5 拆解策略落地后再动 `src/bridge.js`」，但第二波本体经收益评估已决定跳过（见 `2026-11-21-skip-guard-extraction.md`）。于是接线换了一条不动 bridge 主链的路：挂在记忆卡摄取的 `onIngested` 钩子上。

接线前状态：`src/perceive.js` / `src/brainline.js` / `src/forever.js` / `src/gist.js` / `src/memory-consolidation.js` 全部**能力就绪但零接线**，线上行为零变化，也从未跑过真实数据。

## 交付

| 文件 | 内容 |
|---|---|
| `plugins/coreecho/lib/core-brainline-host.js`（新，194 行） | 宿主适配器：解析当前角色记忆目录、读配置、把记忆卡新增记录翻译成脑线事件 → `perceive()` → `brainline.ingest()` |
| `plugins/coreecho/lib/index.js`（+28/-3） | 创建 host、把 `onIngested: brainlineHost.observe` 传给记忆卡计时器、12 秒一次性 seed、`GET /api/memory-card` 附带 `brainline` 只读状态、stop 时清理计时器 |
| `scripts/test-brainline-host.mjs`（新，17 断言） | 接线层测试 |
| `package.json` | `test:brainline-host` |

## 链路

```
QQ 桥接写 memory-inbox.jsonl
   → 宿主 memory-card 每 1 分钟摄取（唯一维护者）
   → onIngested(fresh)                       ← 本次接线点
   → brainlineHost.observe(records)
       · 记忆卡记录 → envelope（surface/venue/who/relation/ts）
       · perceive(raw, {emotion: rec, history})  → 四因子 salience
       · brainline.ingest(perceived)            → attention 五因子打分
   → characters/<charId>/memory/brainline.jsonl
   → GET /dsh-coreecho/api/memory-card 的 brainline 字段可查
```

字段映射：`private:true` / `private:` 前缀 → `venue:'private'`，群 → `'semi-public'`；`platform` 未知的走 `ext:<platform>`（契约允许）；`personTier` → `relation`；`messageTs` 优先于 `createdAt`；情绪直接用记忆卡记录（`eValencePos/eValenceNeg/eArousal/eIntensity/eRelevance/eLabel` 与 `perceive` 的长名一致，不需要转换）。

## 设计决定（含一条对旧拍板的重新解释）

1. **用 `onIngested`，不碰 `src/bridge.js`**。这个钩子曾按用户拍板退役，但退役原因是它被当作 **core shadow 观测点**：「shadow 要的是她真的醒来时的决策，不是每 10 分钟摄取时算一遍」。脑线要的恰恰相反——它要**全部事件的账本**（Python v18 §26 感时记忆流），事件入库正是正确节拍。同一个钩子的两种用途，不冲突。

2. **默认 `enabled:false`，整条不收**。`brainline.ingest()` 在 `cfg.enabled !== true` 时直接返回 `null`；宿主 `observe()` 在关闭时也不落盘。实测确认：关闭时**不会创建 brainline.jsonl**。

3. **seed 延迟 12 秒**。等首轮记忆卡整理（启动 8 秒后）跑完再导，否则读到的是旧卡。seed 只导 `pinned / anchor / importance>=60`，按 `cardId` 幂等——全量导入等于把全量库搬进脑线，违反「单向流动 + 不双写」。

4. **切角色换文件**。`paths()` 每次现调，文件路径变了就换 brainline 实例（不同角色不共用一个账本）。实测确认：切到角色 B 后角色 A 的文件不再被追加。

5. **不注入 prompt**。第一版只让脑线真实跑起来攒数据，注不注入是后面点火时的事（同 §10 灰度纪律）。

## 沙盒验证

- `scripts/test-brainline-host.mjs` **17 断言全绿**：默认关零落盘 / 字段映射（私聊、群、未知平台）/ PII 不落原文 / 切角色换文件 / seed 幂等与筛选 / 落盘不可写降级 / `paths()` 抛错静默只报一次 / 不改入参 / 返回面冻结 / 无角色目录不炸 / 金丝雀（接线层不含 `sendMessage`/`qq_send`/`startActivation`/`callBridge`/`bili.`/`wake`）。
- 全部 14 个 core 测试绿：core-contract / core-service-wiring / core-shadow / core-rev-sync / core-line / golden-wake / golden-guards / perceive / brainline / brainline-bugfix / forever / gist / memory-consolidation / brainline-host。
- **宿主真加载验证**：`plugins/coreecho/scripts/test-host-smoke.mjs` → `SMOKE OK`；`test-character-api`、`test-admin-config-api`、`test-platform-start-host` 均通过（确认改 `index.js` 后插件仍能正常 apply）。
- `npm run test:audit` = **155/180**，25 个失败与基线清单**逐项相同**，零新增回归。
- 两套黄金样本未受影响（`test:golden-wake` 6 场景逐字、`test:golden-guards` 4 场景逐副作用）——因为本次没动 `src/bridge.js` 一行。

## 踩坑（三则，都是「断言/夹具不真实」类）

1. **`textDropped` 是原因字符串不是布尔**。我断言 `=== true`，实际是 `''`（正常）或 `'empty'`/`'redacted'`/`'privacy-blocked:...'`。顺带发现一个**轻微保真度损失**：perceive 已把 PII 文本置空，brainline 二次脱敏时看到空串，`textDropped` 从 `'secret-or-pii'` 退化成 `'empty'`——安全保证（不落原文）成立，但审计时看不到「为什么被丢」。属已知小缺口，未在本轮修（要改 `src/brainline.js` 的 `buildRecord` 让它优先采用 `envelope.dropReason`）。

2. **seed 夹具漏了 `id`**。`brainline.seed()` 用 `r.id` 做幂等去重，`!id` 直接跳过。真记忆卡记录必有 `mem_` 开头 id，夹具不真实导致 seed 返回 0，我一度以为实现坏了。

3. **那两条 EISDIR 日志不是我的**。把 `brainline.jsonl` 建成目录后，日志出现两条，我一开始以为接线层重复报错。实际两条都来自 `src/brainline.js` 自己的防御（`读盘失败（当作空账本）` / `落盘失败（已忽略，内存态继续）`），接线层一条都没报——它的既定降级是对的。断言因此改为「接线层不许出现自己的兜底日志」。

另有两处环境坑：
- **PowerShell here-string 是 LF，文件是 CRLF** → 多行 `Replace` 锚点全部匹配失败。改用 node 脚本按真实 CRLF 拼接。
- **`git show HEAD:package.json` 给 LF，磁盘是 CRLF** → 一致性检查误报「与 HEAD 不一致」。归一化 `\r\n`→`\n` 后再比。这条与上一轮的「禁止 PowerShell 管道改 JSON」一起，构成改 package.json 的正确姿势：node + 归一化比较 + 逐行插入 + `JSON.parse` 自检 + 复核 description 中文未变。

## 爆炸半径

- **默认零影响**：`memoryCard.brainline` 配置缺省 → `enabled:false` → 不落盘、不进任何决策。
- `plugins/coreecho/lib/index.js` 是宿主半边（4429 行），改动集中在三处（import / 计时器块 / GET 处理器）+ 一处 stop 清理，均用精确锚点替换，`node --check` 通过、host smoke 通过。
- `GET /api/memory-card` 响应**多了一个 `brainline` 字段**（前端未消费则无感；字段是附加的，向后兼容）。
- 不碰 `src/bridge.js` → 两套黄金样本不受影响。

## 回滚

删掉三处改动即可：`index.js` 的 `onIngested: brainlineHost.observe` 与 seed 计时器、`GET` 里的 `brainline` 字段、新增的 `core-brainline-host.js` 与测试。无数据迁移、无配置依赖。

## 残余（未做）

1. **gist 异步概括未接（本文记录时点）**。后续已于 2026-11-22 接入默认关闭的宿主后台循环，见 `docs/cases/2026-11-22-gist-wiring.md`。
2. **forever 层未接**。`src/forever.js` 是纯能力，宿主层还没暴露 remember/forget 的工具或 API。
3. **§27 三机制未接**。`src/memory-consolidation.js` 的效价翻转该挂记忆卡 ingest、睡眠巩固该挂宿主维护期。
4. ~~**未实测**~~ → 已实测，见下节。剩余未接：gist / forever / §27 三机制（同上 1–3）。

## 上线实测（2026-11-21 23:35–23:57，真实宿主）

**结论：接线在真实宿主里跑通了。**

- 宿主加载：`plugin.log` 出现 `[core-contract] 只读 Service 已注册（version 1.0.0）`，且随后 `[brainline] seed 导入 80 条重要记忆（共候选 80 条）`。
- 落盘：`characters/char-mw5te5m9/memory/brainline.jsonl` 被创建，**80 行，全部 `dir:'seed'`**。证明路径解析、配置读取（我改的真实 config）、脱敏闸门、落盘、日志整条链在活进程里都成立。
- 配置改动：`~/.dsh/coreecho/config.json` 的 `memoryCard.brainline = { enabled: true, seedOnStart: true }`（备份 `backups/config.json.bak-brainline-20261121-233823`）。`memoryCard.schema` / `memoryCard.core` 未被触碰（已核）。
- 真实分布（80 条 seed）：`venue` private 61 / semi-public 19；`surface` qq 56 / pet 18 / shared 6；`p.salience` p50 **0.75**（p0 0.67 / p90 0.93 / max 1.0）；`attn.p` p50 **0.734**（max 0.925）；`verdict` **act 80 / 80**。时间戳全部挤在导入瞬间（0.1 秒跨度），符合「ts = 导入时刻、原始时间留 `ref.originalAt`」的设计。

**观察一（不是 bug，是分布特征）**：seed 阶段 verdict 全是 `act`。原因是 seed 文本两两不同 → `stream`（1 − 最大相似度）恒高，加上 `base`（importance/100）偏高，两项权重占了 0.8，分数自然越过 `actAt = 0.55`。这符合「全部值得注意」的语义，但说明**五因子门控在冷启动期没有区分度**；要等真实事件流（含重复/熟悉话题）才看得出它是否真的在筛。这条属观测项，不是要修的问题。

**观察二（真 bug，已修）**：seed 行里 `p: { novel:0, surprise:0, intensity:0, relevance:0, salience:1 }` —— 后四个 0 是**伪造的**，这些行从没测过四因子。日志读起来像「这条没有强度」，实际是「没测」。修法：`src/brainline.js` 的 `buildRecord` 只有 `dir === 'in'`（真走 `perceive()`）才写数字，seed/out 写 `null` 并加 `p.source`（`perceive` / `card-importance` / `outbound`）。补 7 条断言；负向验证（把判断改回「全都测过」）→ `AssertionError: seed 行 source=card-importance（实际 perceive）`。**教训：`0` 和 `null` 的语义不能混——0 是「测了，结果为零」，`null` 才是「没测」。**

**观察三（基础设施缺陷，已修，见 `2026-11-21-golden-wake-hermetic.md`）**：黄金样本 `golden-wake` 一直随**线上数据**漂移。`CHARACTER_ROOT_FOR_DIGEST()` 直接读 `process.env.USERPROFILE`，harness 只桩了 `DSH_HOME`，于是「【昨天】/房间/日记」这些段落到真实角色目录去读真数据。真实 daily digest 在 23:50 落盘后，6 个场景全部报「行为漂移」，而代码一行没动。

**观察四（真 bug，已修）**：入站事件的 `p.salience` 恒为 0。`perceive()` 的返回是 `{ factors: {novelty,surprise,intensity,relevance}, salience }`——**salience 在顶层，不在 factors 里**；而 `brainline.ingest()` 只传了 `perceived.factors`，于是 `buildRecord` 里 `factors?.salience ?? 0` 恒取到 0，落到记录里就是 `p.salience: 0`，attention 的 `base` 因子随即恒 0（五因子门控少了最重要的一维）。

这个 bug 沙盒没抓到，因为夹具都直接构造 perceive 产物、没人断言过 `ingest` 后 salience 是否还在。**把 822 条真实记忆卡整份喂进 `observe()` 才现形**：修前 `p.salience` p10/p50/p90 = 0.000/0.000/0.000、`attn.base` 同 0；修后 `p.salience` = 0.357/0.448/0.478（max 0.618），`attn.base` 逐条跟着变，`attn.p` p50 从 0.576 升到 0.778。

修法：`ingest()` 里把顶层 salience 并回 facets —— `const factors = { ...(perceived?.factors ?? {}), salience: perceived?.salience };`。补 5 条断言（含「perceive.factors 里确实没有 salience」这一句反向锁死成因），负向验证（改回只传 factors）→ `AssertionError: ingest 后 p.salience 与 perceive 一致（0 vs 0.7）`。test-brainline 60 → 65 断言。

**尚未验证的一环**：`observe()` 的**真实入站**路径还没被真实数据打中。这一小时里 inbox 有鱼群新消息，但它们都没进记忆卡（自己的 bot 消息/鱼群消息被记忆卡维护器过滤），所以 `onIngested` 没有 fire 过——`dir:'in'` 行数仍为 0。要等一条真正被记忆卡接受的新消息。seed 已证明整条宿主链路成立，差的只是「钩子被回调」这一步；而上一段的「822 条真实记录整份喂 `observe()`」已经覆盖了**字段映射**（真卡全字段 → 真落盘行：`dir:in` 822、`p.source:perceive` 822、19 条脱敏丢弃、0 条明文 PII 泄漏）。

## 发布交接块

> **改了什么**：新增 `plugins/coreecho/lib/core-brainline-host.js`（脑线宿主适配器）+ 在 `plugins/coreecho/lib/index.js` 把记忆卡摄取的 `onIngested` 钩子接到脑线 + `GET /api/memory-card` 附带 `brainline` 只读状态 + 新增 17 断言测试与 `test:brainline-host` 脚本。**没碰 `src/bridge.js`**。
> **为什么**：脑线（感时记忆流）能力早已就绪但零接线，从没跑过真实数据。接在记忆卡摄取钩子上是最短路径——事件入库正是「全部事件账本」的正确节拍，且不需要动 1.8 万行的 bridge 主链。
> **爆炸半径**：默认零影响（`memoryCard.brainline.enabled` 缺省为 false，整条不收、不落盘、不参与任何决策）。响应体多一个附加字段。
> **生效 / 重启**：代码要宿主重启才加载。配置 `memoryCard.brainline.enabled` 每次现读，打开时下一次摄取（≤1 分钟）就生效，不用再重启。
> **验证方法**：① `npm run test:brainline-host`；② `node plugins/coreecho/scripts/test-host-smoke.mjs`；③ 打开配置后看 `characters/<charId>/memory/brainline.jsonl` 是否增长、`GET /dsh-coreecho/api/memory-card` 的 `brainline.stats` 的 `total`/`inWindow`/`byVenue`；④ 确认关闭时不创建该文件。
> **回滚**：删三处改动 + 两个新文件，无数据迁移。