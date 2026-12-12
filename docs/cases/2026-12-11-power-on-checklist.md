# 终端通电检查单（2026-12-11）

> **2026-12-12 更正（已通电，勿重复点火）**：本单「已通电／待开」两栏已部分过期——
> `memoryCard.cognition` 现为 `{"enabled":true,"shadow":false}`，`bridge.log` 已出 14 条
> `[cognition] 认知块 chars=…`（116→186 在变长），`cognition-shadow.jsonl` 停写（12-07 起），
> `minInfoChars=5`。现状与证据见 [`2026-12-12-acceptance-board.md`](2026-12-12-acceptance-board.md)。
> 另：本单里的「total ≤12000 / persona ≤3000」是 core 默认口径，本机 `promptBudget` 是 20000/6000。

> 背景：认知闭环结构已闭合（记忆→认知→注入→说话→记忆，每一半都有测试守着），
> 但**终端有半口气没通**：认知块默认 shadow，她的倾向/结论/矛盾注解不在她眼前——
> 环在转，只是「系统自言自语」，她说的话不知道自己的认知。
> 本单子列出所有「写了但没通电」的开关，PC 照着开，一周后按观测拍板。

## 一、开关总表（按优先级）

| # | 开关 | config.json 路径 | 现状 | 建议动作 |
| --- | --- | --- | --- | --- |
| 1 | **认知块（最优先）** | `memoryCard.cognition: { enabled: true, shadow: false }` | shadow（写了认知但不给她看） | **开**——终端通电的最后一口气（只写 enabled 不够，见 §4a） |
| 2 | 低信息闸 | `memoryCard: { minInfoChars: 8 }` | 默认 0（关） | **开**——已验证，拦「好/晚安」类 |
| 3 | 预算 | `promptBudget: { enabled: true, totalChars: 14000 }` | 真机已开 | ✅ 已通电（PC 17:45 确认） |
| 4 | 分层 | `memoryCard: { stage: { enabled: true } }` | 真机已开 | ✅ 已通电（ready 指标已在跑） |
| 5 | 整理/锚点 | `review: { enabled: true }` | 真机已开 | ✅ 已通电 |
| 6 | 记忆自主权 | `memoryCard.agency.enabled: true` | 真机已开 | ✅ 三支笔 + correct 都可用 |
| 7 | 钩子行 | `review.hooks`（≠false 即开） | 已开 | ✅ 密度 16 上限已生效 |
| 8 | 工作台 | `working: { enabled: ... }` | 桥接已接（PC 判默认开） | 🔶 观察即可 |

## 二、每项开了之后看什么

### 1 认知块（这是本单的核心）

```text
config.json 加：
  "memoryCard": { "cognition": { "enabled": true, "shadow": false } }
  （cognition 与 shadow 是两个键：shadow 默认 true 是观察模式；**必须显式写 shadow:false**，
   只写 enabled 不会真注入——normalizeCognitionConfig 里 shadow = (raw.shadow !== false)，
   详见 §4a 的验收，别让开关停在观察模式。）

重启后她的提示词里应出现【认知】/【心里的倾向】块，形如：
  【心里的倾向】这回没浮上来旧事，你对眼前这个人还谈不上偏向……
  【认知】这次想起是为了 answer。想起：你的新头像。对这个人主要是正面。倾向：趋近。

一周后对比（shadow 期间 cognition-shadow.jsonl 已存观测，正好当基线）：
  · 认知说「趋近」时她的语气是否确实热一点
  · 矛盾注解（想接近但心里别扭）出现时，话里有没有那个别扭
  · 出现「像是被指挥」的迹象（每句都往认知上靠）→ 退回 shadow，报回来
```

### 2 低信息闸

```text
"memoryCard": { "minInfoChars": 8 }
重启后 plugin.log 不用找——看 stats：
  被拦的计数在 memory-card.json 的 stats.skippedLowInfo
  几天后该数与 staging 628 条存量对照（拦新增、存量靠衰减）
```

## 三、认知闭环的环（通电检查用）

```text
记忆 → 认知    ✓ cognize 吃 schemas+检索+liking（已接）
认知 → 注入    ✗→①开 cognition.enabled 后 ✓
注入 → 说话    ✓（her-voice 标准守着：第一人称、无数字、倾向不是命令）
说话 → 记忆    ✓（低信息闸 2、会话整理→图式、四支笔）

另：agent-loop（DSH 原生会话）侧的 cognize 只做检索、不出认知注入块
——QQ 侧通电后如果效果好，那边是下一个接线点。
```

## 四、一周后要回的数字

```text
[stage]   plugin.log——整行**原样贴回**（真行比本单旧样例多 6 个字段：
          staging/long/quantum/archive/head/headAge，可能带 ⚠ 和中文注解）。
          ready=N 是阈值拍板依据：稳定0~2→降门槛 / 上升→不动 / 晃→等。
[prompt]  bridge.log——**采样行，不是每轮行**：只在 超阈值/有变化/首轮/跨天首轮/每20轮 打；
          全天少条属正常，不代表没在跑。2026-12-12 起 core 加了**日界基线**：
          跨天后第一轮必打一条（reason=day-baseline），验收栏每天至少一个点。
          出现时盯**余量**（如 total=15483/20000 → 离上限只剩 4.5k），比「超没超」更值得看。
[rest]    bridge.log——verdict ← 收尾时长
[anchors] **plugin.log**，形如 `[notes] [anchors] lines=… content=… …`（同样采样）。
          ⚠ 别去 bridge.log 找：`6850ca3c`（12-11 收编）起锚点只有 notes 一个出生地，
          桥接不再拼也不再打——bridge.log 里若还有 `[anchors]`，那是收编**之前**的旧行，
          抓它就把旧数字贴回来了（PC 12-12 的核对点正是这里）。
          content= 才是密度行数（pages+records，16 内）；chars 只管体积，
          判「一墙标题」看条数不看字数。
cognition-shadow.jsonl vs 真注入 ← 认知效果对比
stats.skippedLowInfo           ← 低信息闸拦截量
            （另有留样 low-info-skipped.jsonl + plugin.log「跳过无信息短句：N 条」）
```

### 4c 首日基线（2026-12-12 PC 回传，一周后对着这组看变化）

```text
· 闸已计数：stats.skippedLowInfo=3 → 12-12 12:01 到 5；plugin.log 10:13:56「跳过无信息短句：1 条」、
  12:01:56「…2 条」；被拦原话可回看 low-info-skipped.jsonl。
  （真机闸值按当日样本校准定为 5，不是本单写的 8——见 4b 的读法照旧。）
· ready 走势（更新到 12-12 12:30）：3（10:30~10:52 恒定）→ **11:01:45 promoted=1 首次真提升**
  （head 2.61→1.69）→ **11:32 起 ready=0 稳定**，head 1.64/1.6 headAge 0.2d。
  判断线「稳定 0~2→降门槛」**已进线内**，不再只是「门外一点点」；票 #3 可以拍。
· [prompt] 12:52 之前全天 0 条（12-11 的 bridge.log.1 也只 16 条）——采样行为，不是故障。
  **日界基线已接并已见效**（PC 侧 2026-12-12：bridge.js 传 {dayKey,lastDayKey}，每天首轮必打一行）：
  12:52:11 首条落地 `total=15790/20000 persona=29.7% live=211 review=0 memory=4238`（余 4210）。
  **注意这行的 digest 里没有 reason 字段**，判据是「今天出现一条 [prompt]」，不是找 day-baseline 字样。
· [anchors] chars 832→1035→1111→1077（5ade3ab9 之后体积随原话涨落），
  content 从 09:02 起一直是 16、omitted=826~827——体积变了、条数形状没变：
  票 #4「一墙标题」按条数看仍开着。
· [rest] rejected 开始非零：12:01:22 / 12:02:23 各 rejected=1，verdict 仍 immediate
  （收尾没被拖住，但这个字段此前全是 0，现在会动）。
  **更正（12-12 13:20 追到源码）**：`rejected=` 读的是 `rejectedStreak`（`core/wake-rhythm.js:371` 的拼法），
  是「连续被拦计数」——被 `PRE_SLEEP_WAIT_REQUIRED` 拦一次 +1，**成功开口才清零**（`src/bridge.js:16838`）。
  所以稳定 `rejected=1` 的真实含义是「自 12:01 起没有成功开口」，**不是这次收尾被拒**；
  判据别写「零→非零」，要写「有开口就该归零、没开口就停在 N」。详见看板 §三-5。
· 日志分工（12-12 逐文件核对，前一条写反了，以此为准）：
  `[core]/[cognition]/[rest]/[prompt]/[notes][anchors]` 在 `state/bridge.log`（无 ISO 前缀）；
  **`[stage]` 只在 plugin.log**（$DSH_HOME/coreecho/ 下，带 ISO）；
  `[notes][anchors]` **两边都打**——plugin.log 那份常更旧，两处都读、按时间戳取新。
```

### 4a 钥匙①（认知块）的验收

```text
配置写哪份：统一配置（桥接 readUnifiedMemorySettings 与插件宿主读的是同一份
  $DSH_HOME/coreecho/config.json；真机就是 handoff ③ 那份，**不是仓库根的 config.json**——
  promptBudget 踩过的同一坑）。
开法：见 §二 更正——enabled:true 之外必须显式 shadow:false。

开闸当天看三处：
  ① 仓库 state/bridge.log（不是 plugin.log）出现
     [cognition] 认知块 chars=N key=…
     ——这行 10 分钟节流一条，空块也记「（本轮未出块）」；**chars>0 才算通电**。
  ② cognition-shadow.jsonl（桥接 COREECHO_DIR = $DSH_HOME/coreecho/ 下）不再增长：
     fire 模式只注入、不写影子，mtime 停在切换那天 = 开关真生效的反证。
  ③ 她的唤醒提示词里出现【认知】/【心里的倾向】块（§二 的样例）。
切换前先把 cognition-shadow.jsonl 备份一份：真注入后影子停写，
  它就是「认知效果对比」唯一的基线（8MB 自动轮转成 .1，别等轮转后才想起抄）。

一周后的对比就按 §二 的三条：趋近时语气、矛盾注解时的别扭、「像被指挥」。
「像被指挥」→ 只改 "shadow": true 一键退回观察（§五），数据不动。
```

### 4b 钥匙②（低信息闸）的验收

```text
开关同样写统一配置那份："memoryCard": { "minInfoChars": 8 }。
数字在**当前角色** memory/memory-card.json → stats.skippedLowInfo
  （只记数、不存正文，与 skippedLowSalience 同口径）。

拦的是「< 8 字 且 情绪弱」（正/负 < 0.3 且强度 < 0.6）：
  情绪强的短句（「想你」两个字）照常入卡——验收时别把这条当漏拦。

开闸当天：数字应从 0 开始涨。恒 0 且当天有日常聊天 → 闸没通，
  先确认写的是统一配置那份文件（写错文件 = 安静地无效，无报错）。

一周后读法（与 T9 行的 records/新增对照，同一份卡）：
  · 恒 0            → 一直没通，回上面查配置
  · 拦的比进的还多一倍以上 → 阈值过狠（群聊短句为主），试 6
  · 拦截日增 ≪ 新增日增   → 正常，不动
存量不指望闸——拦新增、存量靠衰减（§二 原口径）。
```

## 五、回滚

```text
每个开关独立，改回 false/删掉那段重启即回。
认知块退回 shadow 只改一个键，不动数据。
```
