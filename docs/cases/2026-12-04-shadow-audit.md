# 影子模式体检：三套影子都在跑，抓出两处观测缺陷 + 两处脱敏漏洞（2026-12-04）

## 现象 / 问题

要求「影子模式换了新的吧？测试一下」。仓库里其实有**三套**影子同时在写盘，都没有单测兜着：

| 影子 | 代码 | 数据文件 | 记录什么 |
| --- | --- | --- | --- |
| core-shadow **v2** | `core/core-terminal.js:288` `CORE_SHADOW_VERSION = 2` | `<coreecho>/core-shadow.jsonl` | 决策脑的 tone / decision / Vp·Vn·I / approach / 召回条数 |
| cognition-shadow **v1** | `src/bridge/cognition-line.js:78` `appendCognitionShadow` | 同目录 `cognition-shadow.jsonl` | 目的推断 purpose / reason / target / 立场来源 / 召回 / 知识图快照 |
| attend-shadow | `src/attend-gate.js` + `src/bridge.js:13284-13321` | `state/attend-shadow.jsonl` | 「值不值得醒」7 因子的概率与裁决 |

体检结论：三套都在正常写入（core-shadow 726 行、cognition 122 行、attend 1306 行 / 18 天），
但 **attend-shadow 的两项输入是假的**，**脱敏闸门有两处漏**。下面按「查到的事实 → 修了什么 → 没修什么」记。

## 实测数据（2026-12-04 04:26–04:36 本地）

- core-shadow.jsonl：726 行全 `v=2`，2026-11-21T04:11Z → 2026-12-03T20:36Z；decision 趋近 475 / 观望 236 / 回避 15；
  `textDropped` 45 条（`secret-or-pii` 25 / `private-topic` 20，6.2%）；text 最长 200（符合 `maxChars`）；
  memories 条数双峰（0 条 332 / 3 条 342）；`liking.target` 只做过「纯数字→[编号]」，所以 `qq:2021116102` 这类键仍带号。
- cognition-shadow.jsonl：122 行全 `v=1`；purpose answer / regulate / plan 三类；`lean` 全空（样本里没有 decide 类）；
  `stanceSource` 100% `explicit-override`；`knowledge` 多为 null（知识图刚接上，还没积累）。
- attend-shadow.jsonl：verdict act 768 / quiet 367 / maybe 171（act 58.8%）；p p10 .144 / p50 .592 / p90 .75 / max .95。

## 缺陷一：额度因子从 11-27 起就恒等于 1（已修）

`src/bridge.js:13288-13289` 原文把 `dayCount` 和 `maxDay` **写死成 0**：

```js
const dayCount = 0;
const maxDay = 0;
```

`attend-gate.js:90` 的 quota 是 `maxDay > 0 ? ... : 1`，于是 0.15 权重的额度项变成**常数抬升**。
数据证据：`inputs.quota != 1` 的最后一条是 **2026-11-27T15:31:38.112Z**（0.667），此后 401 行全是 1——
正好是「Token 防爆破移除」那次（`src/bridge.js:8939` 注释：`wakeBudgetTimes` 不再被任何闸门读取）。

量化偏差：把 0.15 扣回去，12-01 之后 208/209 条里 **83 条（39.7%）** 会从 act 掉到 maybe。
也就是说这 18 天的 act 占比（58.8%，且近期 74.5%）偏高约一成到两成，**阈值校准不能拿这段时间的数直接定**。

修法（只让输入变真，不改判据）：
- `dayCount` 取本会话近 24 小时的真实唤醒次数（`st.wakeTimes` 是活的，`src/bridge.js:10414`/`:13383` 在 push）；
- `maxDay` 从 `cfg.socialV2.attendGate.maxWakesPerDay` 读，缺省 0 → quota 仍是中性 1（额度策略本身已经不存在，不硬编一个假上限）。

## 缺陷二：没有反事实样本（未动，需拍板）

影子记录点在**所有真实拦截点之后**——`src/bridge.js:13247` channel-gate、`:13255` wakeSuspended、
`:13263` 模式范围、`:13276` 鱼群保护，全部 `return` 在前；而且 `:13316` 把 `actual` 写死：

```js
actual: { blocked: false, blockReason: '' }
```

后果：永远看不到「建议醒、实际被拦」的样本（11-18 至 11-27 曾有 180 条 `blocked:true`，之后归零）。
要补就得在每个闸门前各记一条（或把记录点上提、让闸门只改 `actual`），会改接线顺序，留待拍板。

## 缺陷三：脱敏闸门漏「分组念」的卡号（已修）

`core/support/privacy.js` 的银行卡规则是 `\b(?:62|4|5)[0-9]{15,18}\b`：
- 「6222 0000 1111 2222」带空格 → 不命中；
- 「6222020011112222」是 **16 位**，而规则要求 17–20 位 → 也不命中；
两条路都不命中，于是 v2 影子会把它**原样写进 core-shadow.jsonl**（实测确认）。

修法：`PRIVACY_POLICY_VERSION` 3 → 4，PII 表补三条分组写法（卡号 `(?:\d{4}[ -]){3}\d{4,7}`、身份证 `110101 19900101 1234`、手机号 `138 1234 5678`），
并把连续卡号放宽成 `(?:62|4|5)\d{14,18}`（16 位是最常见的长度）。

## 缺陷四：规则表里漏写 `g` 的正则会把进程吃死（已修，实际是死循环）

`SEVERE_SECRET` 的 `private-key` 那条**没有 `g` 标志**，而 `collect()` 用 `while ((match = pattern.re.exec(text)) !== null)` 遍历：
非全局正则的 `lastIndex` 永远不前进 → 同一处无限命中 → 实测 **JavaScript heap out of memory**（进程 60 秒内涨到 4GB 后崩溃）。
只要文本里出现 `-----BEGIN … PRIVATE KEY-----`（真粘一把私钥）就会触发。

修法：`collect()` 统一兜底——非全局正则克隆成带 `g` 的副本再用；同时保留「同一条命中只记一次」的语义。

## 验证

- 新增 `scripts/test-attend-gate.mjs`（15 条）：`src/attend-gate.js` 此前全仓零覆盖。纯函数钉子（不许引 fs/child_process/net/http）、
  默认配置、三类夹取（actAt/dropBelow 0..1、gapRefMinutes 1..240、只收显式 false）、七个单因子数值、
  额度夹取（dayCount 5/10 → quota .5）、p 上限 .95、三位小数稳定性、`reason` 不参与计算、`attendShadowRecord` 字段固定。
- 新增 `scripts/test-privacy-gate.mjs`（16 条）：分组卡号/身份证/手机号、连续 16 位卡号、日期不误伤、密码/私钥/群号整条丢、
  裸数字打码、链接白名单、`assertSafeOutput` 抛 `PRIVACY_BLOCKED`、`isPublicGroupMessage` 准入。
- 两个坑：疲劳为 0 时算法给的是 `-0`（`0 * -0.2`），`deepEqual` 判 `-0 !== 0`（JSON 落盘却是 0）→ 断言用 `Math.abs`；
  verdict 先判 `actAt` 再判 `dropBelow`，所以只调 `dropBelow` 改不动 p=.55 的裁决。
- 两个测试都已登记 `scripts/test-audit.mjs`（`:192` 的 `test-attention-gate` 旁、`:200` 的 `test-security-gate` 旁）。

## 影响面与回滚

- 改到的生产代码只有两处：`core/support/privacy.js`（规则更严，只会让更多内容被丢/打码，不会放行）与
  `src/bridge.js` 的 attend-gate 影子段（只影响写盘数值，影子不参与拦截）。
- 回滚：`privacy.js` 把版本退回 3 并删掉三条规则；`bridge.js` 把两行还原成 `const dayCount = 0; const maxDay = 0;`。
- 未动：cognition-shadow 的字段口径、orchestration 开关（`memoryCard.orchestration.enabled` 默认 undefined = 关，
  但一开就是**真过滤**而非影子：群场景可见条数从 2000 掉到 21，私密/桌宠记录不进公开场景，语义正确但不能当影子试）。
