# 日记注入：按段落截、两天都装得下、写之前能看到当天消息（2026-12-18）

> 触发：用户 2026-12-18 看完连续两天的日记后问「以前看着挺正常，后面两天为什么出现这种问题」，
> 又追问「现在日记的参照是什么，不是当天的所有消息吗」。
> 拍板原话（用户）：「截断别按 240 字硬切（按段落收，或者长文至少保住它写的是哪件事）；
> 公共额度 420 放不下两天（要 505）也一起调；按天的消息汇总（私聊 + 群聊摘要 + B站 流水）」→「按这个」。

## 现象

- 12-17 的日记几乎把 12-16 的句子又抄了一遍（「今天晚饭是他煲的…」「白天他问我无聊不…」「句号那事还挂着…」），
  只有第一段是新写的；读起来像在写，其实在抄旧账。
- 12-16、12-17 两天在提示词里只剩 `【2026-12-16】…` 的残段：旧版对整天做 240 字硬切，从段落中间切开，
  结尾没有省略号；12-15 那种 851 字的长文更只剩开头一截，看不出它写的是哪件事。
- 公共场景（群聊 / 普通私聊）额度 420，12-16（270 字）+ 12-17（209 字）实际需要 ~500 字，
  放不下两天；而且旧版预算「先到先得」，长的一天会把短的一天挤掉。
- 写日记时她手里没有「当天所有消息」这一层参照：DSH 会话里只有当天 QQ 私聊，QQ 侧唤醒提示词里连当天私聊都没有；
  群聊、B 站流水更不在。能看到的只有「最近两天的日记 + 最多 3 条 B 站标题」。

## 根因

- 代码位置：
  - `core/self-memory.js` `renderDiaryDigest()`（旧版）：`const body = d.text.length > 240 ? `${d.text.slice(0, 239)}…` : d.text;` —— 按整天硬切 240，不认段落。
  - `plugins/coreecho-plus/host/notes.js` `NOTES_DIARY_CHARS_PUBLIC = 420`（旧值）—— 两天装不下。
  - `scripts/diary/nudge.mjs` 的日记提示（22:40）只带「最近几天的 B 站标题」当线索；
    `core/self-memory.js` `dayRolloverDiaryCue()` 只带最多 3 条她自己写的整理稿小标题；
    `write_diary` 工具描述（`plugins/coreecho-plus/host/diary.js`）只说「写下今天的事」，没有当天消息可看。
- 为什么之前没发现：240 字硬切在短日记上看着没问题（12-12~12-14 都是 170~370 字）；
  12-15 写到 851 字后问题才显形，而 12-16/12-17 她又把旧句子抄了一遍，刚好没暴露「只剩一截」。
  另外测试里没有「520 预算下 270+209 两天都整篇」这种按真实长度的用例。

## 完整逻辑（给用户看的那一遍）

- **链路**：
  - 注入：`src/bridge.js` 每次唤醒拼提示词时调 `plugins/coreecho-plus/host/notes.js` 的 `renderNotes({...})`，
    它读 `<char>/bili/whale-diary.md` → `parseDiaryMarkdown` → `renderDiaryDigest(entries, {days:2, maxChars: rule.diaryChars})`，
    拼进 `【最近两天的日记】`。
  - 预算：`NOTES_SCENE_RULES` 按场景给：`qq-group`/`qq-private` 用 `NOTES_DIARY_CHARS_PUBLIC = 520`；
    `qq-owner`（土豆私聊）/`dsh` 用 `NOTES_DIARY_CHARS = 600`。即「公共场景」指群聊和普通私聊，「自己人」指主人私聊和 DSH 原生会话。
  - 当天消息：`renderNotes` 在 `rule.dayDigest && 今天日记还没写` 时，读 `state/social-v2.json`（QQ 私聊 + 群聊的
    `recentMessages`）和 `<char>/bili/whale-log.jsonl`（B 站流水），交给新模块 `core/day-digest.js` 的 `renderDayDigest()`，
    在日记块后面追加 `【今天的消息 · YYYY-MM-DD】`。只给 `qq-owner` / `dsh`，因为这是给写日记用的参照，群聊里不需要。
  - 写入：`write_diary` → `plugins/coreecho-plus/host/diary.js` → `src/diary.js` → `<char>/bili/whale-diary.md`。
- **机制**：
  - `fitDiaryDayText(text, budget)`：先按空行分段，整段整段收；放不下的那一段整段丢掉并补 `…`；
    只有第一段本身就超预算时才按句末（。！？!?…；;）切，切不到一半就硬切。装得下就原样返回。
  - `renderDiaryDigest()`：先扣掉 `【日期】` 抬头和换行，再看两天总需求——装得下就一天都不截；
    装不下才「水满」：从短的那天起，每次按「剩余预算 ÷ 剩余天数」封顶，短的先拿满，余下给长的；
    每天下限 20 字，连下限都凑不齐就丢最旧的一天（保新的）。
  - `day-digest.js` 是纯函数（不碰文件）：私聊按时间正序、全量能放下就两句都列（她回的也列），放不下退回「只列他说的 + 我回了 N 句」；
    群聊从最新往前挑最多 3 条有内容、尽量不同发言人的，单条截短；B 站按**本地日**筛 `whale-log` 的 note。
    当天既没私聊也没群聊时整段不出（不拿「B 站今天没有流水」占位）。
- **爆炸半径**：只读 `social-v2.json` / `whale-log.jsonl` / 日记本；写只写日记本（原路径不变）。
  提示词变长：QQ 主人私聊 / DSH 会话约 +375 字（当天 18 条私聊时）；群聊不注入。不花钱、不碰密钥。
- **取舍**：
  - 为什么不做成「当天所有原始消息全塞进去」：18 条私聊原文就 1.6KB+，会把提示词撑爆，也重复了当天上下文；
    摘要保留「谁说了什么」的主干，够她写日记时想起当天。
  - 为什么群聊只给 3 条摘要：群聊是背景，不是她写日记的主体；她主要在私聊里和人说话。
  - 为什么不用 `bridge.log` / `qq-activity.log`：桥接的日志里 12-16 之前没落私聊记录，口径也不统一；`social-v2.json` 是桥接自己维护的会话存储，字段全。
- **生效与重启**：`core/` 和 `plugins/` 都改了，**桥接和 DSH 宿主都要重启**才吃到新代码。
  2026-12-18 10:18:38 已重启 DSH 宿主（`DSH NEXT.exe`），10:19:01 桥接随宿主自动拉起（pid 70780）；
  两边现在跑的都是 rev `20261218-v37`。DSH 原生会话里的【今天的消息】要等宿主重启后**第一个 DSH 回合**才能实机看到（见「验证 · 没验证到的部分」）。

## 修法

- `core/self-memory.js`：新增 `fitDiaryDayText`（按段落收）；重写 `renderDiaryDigest` 的预算分配为「先看总需求，装不下再水满」；
  导出 `fitDiaryDayText`。
- `core/day-digest.js`（新）：`renderDayDigest` + `fitPrivateDay` / `fitGroupDay` / `fitBiliDay` / `cleanMsgText`，
  上限 `DAY_DIGEST_LIMITS = { total: 820, private: 500, group: 200, bili: 90 }`。
- `plugins/coreecho-plus/host/notes.js`：`NOTES_DIARY_CHARS_PUBLIC` 420 → 520；`NOTES_SCENE_RULES` 的 `qq-owner`/`dsh` 加 `dayDigest: true`；
  `renderNotes` 新参数 `stateDir`，今天日记没写时追加当天消息块（缺 `stateDir` / JSON 坏 → 打日志跳过，不影响日记和锚点）。
- `plugins/coreecho/lib/register-optional-tools.js`：给 `registerNotes` 传 `stateDir: qqbotRoot/state`。
- `src/bridge.js`：`renderNotes` 调用传 `stateDir: STATE_DIR`。
- rev：`node scripts/bump-rev.mjs 20261218-v37`（121 文件 418 处引用；`core/day-digest.js` 的新引用也一起换），
  `scripts/rev-fingerprint.json` 40 个文件重记。
- 测试：新增 `scripts/test-day-digest.mjs`（5 条）；`test-self-memory.mjs` +2 条（520 下 270+209 两天整篇；水满短的先拿满）；
  `test-notes.mjs` 预算断言 420→520 + 新增加 `【今天的消息】` 用例 + 接线守卫；`test-notes-qq.mjs` 两条用例传 `stateDir`；
  `test-diary-md.mjs` 顺手修了一条过期正则（`selectReviewAnchors(` → `composeAnchorLines(`，本来就在红）；`test-audit.mjs` 列表登记。
- 回滚：`git checkout -- core/self-memory.js core/day-digest.js plugins/coreecho-plus/host/notes.js plugins/coreecho/lib/register-optional-tools.js src/bridge.js scripts/test-*.mjs` 并恢复 rev；
  只回滚当天消息可把 `NOTES_SCENE_RULES` 里的 `dayDigest: true` 去掉。

## 验证

- 自动化：`node scripts/test-audit.mjs` → `Audit suite[core]: 214/214 scripts passed.`（exit 0）。
  `test-self-memory` 13/13、`test-day-digest` 5/5、`test-notes` 15/15、`test-notes-qq` 6/6、`test-diary-md` 10/10、`test-core-rev-sync` 通过。
- 实机（桥接重启后，`/api/debug/prompt?key=…&full=1`）：
  - `private:2021116102`：len=16860，有【今天的消息 · 2026-12-18】（私聊 18 条、群聊 616202223 6 条、B站：今天没有流水），日记两天完整。
  - `group:616202223`：len=13126，无【今天的消息】（符合场景规则）；日记块 514 字，两天都整篇、无省略号。
  - 12-17 实机提示词：私聊 digest 375 字；12-16 531 字；12-18 375 字（写日记前能看到当天）。
- 失败路径：`stateDir` 没传或 `social-v2.json` 坏 → `renderNotes` 打一行日志、只少当天消息块，日记/锚点照旧；
  `whale-log` 缺失 → 只少 B 站那行。已由 `test-notes` 的「坏 JSON 不拖垮日记」用例覆盖。
- 没验证到的部分：
  - 12-15 那种 851 字长文在水满下的实际显示（真实提示词里目前只有 12-16+12-17 两天，均为整篇），只有单测覆盖。
  - DSH 原生会话里的当天消息块：宿主 10:18:38 已重启，但重启后还没有 DSH 回合跑过提示词（下一次 DSH 会话/21:30 叫醒可确认）。
  - B 站流水实机是「今天没有流水」（`whale-log.jsonl` 最后一条是 11-18，那之后没有新流水），有数据时的显示只测了单测。

## 交接块（给发布会话，2026-12-18 10:20 补）

- **改了哪些文件**：`core/self-memory.js`（`fitDiaryDayText` 新增、`renderDiaryDigest` 水满预算）、`core/day-digest.js`（新，当天消息汇总）、`plugins/coreecho-plus/host/notes.js`（公共额度 420→520、`dayDigest` 场景位、`stateDir`）、`plugins/coreecho/lib/register-optional-tools.js`（传 `stateDir`）、`src/bridge.js`（传 `stateDir`）；测试 `scripts/test-day-digest.mjs`（新）+ `test-self-memory` / `test-notes` / `test-notes-qq` / `test-diary-md` / `test-audit` 更新；rev → `20261218-v37`。
- **测过什么、结果如何**：`node scripts/test-audit.mjs` → `214/214 scripts passed`（exit 0）；专项：`test-self-memory` 13/13、`test-day-digest` 5/5、`test-notes` 15/15、`test-notes-qq` 6/6、`test-diary-md` 10/10、`test-core-rev-sync` 通过。实机 `/api/debug/prompt`：私聊（qq-owner）len=16860、含【今天的消息 · 2026-12-18】与两天整篇日记；群聊 len=13126、无当天消息、日记 514 字两天整篇。
- **建议 patch 还是 minor**：**minor**（提示词内容与注入行为变化：公共场景日记额度 420→520、加当天消息块；纯提示词、无接口/配置变更）。
- **case 文档路径**：`docs/cases/2026-12-18-diary-digest-fit.md`（本文件）。
- **改动层级**：实现层（core 函数 + 插件提示词拼装 + 接线）；接口只增不改：`renderDiaryDigest` 签名不变、`renderNotes` 新增可选 `stateDir`（缺省时跳过当天消息块）、`fitDiaryDayText` 新导出。配置键无新增，向后兼容。
- **完整逻辑与爆炸半径**：见本文件「完整逻辑」段——只读 `social-v2.json` / `whale-log.jsonl` / 日记本，只写日记本；提示词在 qq-owner / dsh 场景约 +375 字，群聊不变；不花钱、不碰密钥。回滚见「修法 · 回滚」。
- **失败路径**：`stateDir` 缺省或 `social-v2.json` 坏 → `renderNotes` 打一行日志、只少当天消息块，日记与锚点照旧；`whale-log` 缺失 → 只少 B 站那行。测试 `test-notes` 有「坏 JSON 不拖垮日记」用例；「当天没有任何消息」时不输出该块（`test-day-digest` 覆盖）。
- **还有什么没验证**：① DSH 原生会话重启后的实际提示词（下一次 DSH 回合确认）；② 851 字长文在水满下的真实显示（只有单测）；③ B 站有流水时实机显示（`whale-log.jsonl` 最后一条 11-18，目前实机是「今天没有流水」）；④ 群名只有 id、私聊单条 20 字截断两个小缺口见「遗留」。

## 遗留 / 后续

- 群聊摘要里的群名目前只有 id（`群聊 616202223`）：`bridge.log` 没记 616202223 的群名，`groupNameForMemory` 只在内存缓存里，
  桥接重启后拿不到；要补得在 `social-v2.json` 或状态里落群名。属于下一小步，不影响写日记。
- 私聊摘要单条截断：她自己的话截 20 字、土豆的话截 44 字，今天那条「我非把嘴拧…」读起来有点断；
  可以再放宽或按句末收（和日记的 `fitDiaryDayText` 同一个思路）。
- DSH 原生会话里的【今天的消息】：宿主已于 10:18:38 重启，等下一次 DSH 回合（或今晚 21:30 叫醒）确认（`NOTES_SCENE_RULES.DSH` 已开 `dayDigest`）。
