# A 阶段操作单：点火与观测（2026-12-10）

> 目标：让已完成的东西在真机上真的跑起来，并产出 T1 / T7 / T9 三条可对照的数据。
> 性质：**只改配置 + 看日志，不改代码**。判据与出口都在 core，缺的只是开关和数据。

## 一、当前真机状态（PC 端 17:45 核对）

```text
config.json 没有 memoryCard.stage 段     → 分层（四层状态机）没在跑
config.json 没有 promptBudget 段         → 注入预算没在跑
memoryCard.agency.enabled = true          → keep/letgo/correct 三支笔可用
review / skillPanel / notes 全局段        → 已开或已接
```

**关键认知**：此前看到的 `promoted=0 demoted=0` 不是「分层很稳」，是**分层没跑**；
`persona 3860>3000` 不是回归，是**这条判据现在不执行**。

## 二、要加的两段配置

`config.json` 顶层加（与现有 `memoryCard` 段合并，不要覆盖已有键）：

```json
{
  "memoryCard": {
    "stage": { "enabled": true }
  },
  "promptBudget": {
    "enabled": true,
    "totalChars": 14000
  }
}
```

说明：

```text
· 键路径：桥接读 unified.memoryCard → normalizeMemoryCardConfig(raw) → raw.stage
  所以是 memoryCard.stage.enabled，不是顶层 memory.stage
· promptBudget 是桥接自己的段（src/bridge.js 读 cfg.promptBudget）
· totalChars 14000 与现状一致；先别调小，等基线出来再谈压缩
```

## 三、开启分层会发生什么（先知道，别慌）

```text
降档是「先挂起提议」，不是立即掉层：
  core 只写 record.pendingDemotion，等她自己表态（keep / letGo / postpone）
  超时才落档（long→ 默认 pendingTimeoutLongDays，其他层 pendingTimeoutDays）

所以第一次跑预计看到的是 proposed 有数字、demoted 接近 0。
这是设计如此，不是没生效。

真正要盯的是「proposed 一天冒出几十条」——那说明阈值偏松。
```

## 四、重启与验证

```text
1 改完 config.json → 重启 DSH 宿主 + 桥接（rev 变了必须重启，PITFALLS #161）
2 看两个日志文件（别只盯一个，三行分在两处）：
    ~/.dsh/surfcore/plugin.log（插件宿主）
      [memory-correction] 已注册 correct_memory / recall_correction（第四支笔）
      [stage] …               ← 分层第一行（启动首轮基线）
    state/bridge.log（桥接进程）
      [prompt] …              ← 注入体积第一行（启动首轮基线）
      [rest] …                ← 收尾→安静那一行（要先真收一次尾才会出）
3 若 [stage] 仍打 disabled → 先查插件壳有没有把 stage 传出来（PITFALLS #178），
  再查配置键路径/进程是不是旧的；别直接改阈值
```

## 五、跑一天，收这三行

```text
T1  [prompt] total=… persona=…% recent=… review=… memory=… skills=…
    判据：total ≤ 12000 · persona ≤ 3000 字（比例仅观测）
    违规会自动追加 ⚠ 段

T9  [stage] promoted=… demoted=… proposed=… records=… staging=… long=… quantum=… archive=…
    判据：promoted/records ≤ 10% · demoted/records ≤ 20%
    异常：proposed 一天几十条 = 阈值偏松

T7  [rest] closed→rest=…ms observeMs=… rejected=… verdict=immediate|waited
    判据：observeMs=0 时 waited ≤ 60s
```

三段都是「超阈值立刻打 + 每 20 轮采样 + 有变化立刻打 + 启动首轮基线」，
所以**不用等满一天也能先看到基线行**。

## 六、回滚（不需要改代码）

```text
任一项不符合预期，把对应 enabled 改成 false 再重启即可：
  memoryCard.stage.enabled = false   → 分层停（记录保留 stage 字段，不会丢数据）
  promptBudget.enabled = false       → 预算停（回到原样拼装）
回滚是配置级，不动代码、不动数据。
```

## 七、这一阶段结束的判据

```text
□ plugin.log 出现 [stage] 且不是 disabled
□ bridge.log 出现 [prompt] 且 total、persona 两个数有值
□ bridge.log 出现 [rest] 至少一条，verdict=immediate
□ 三行贴回群里，和判据对照一次
```

达标后进 B 阶段（她四条诉求的收尾）。
若 [stage] 的 proposed 异常偏高，先调阈值再进 B——不要带着抖动往下做。

## 八、预期风险（诚实版）

```text
· 分层第一次真跑，79 条存量记录会按 W 重新判层，
  可能有一批「感时→长期」的晋升（阈值 longMinW 1.6），
  也可能有一部分掉回感时 —— 都是设计内，但要确认不是抖动（看 promoted 比例）
· 预算开启后，若人格卡仍是旧的长版本，persona 会被硬切到 3000 字：
  开启前确认人格卡是 2055 字那版（persona-lite）
```

## 八、实测记录（2026-12-11 点火）

点火当天抓到两个「代码里写对了、真机上是空的」缺陷，都在插件侧，与 core 无关：

`	ext
① [memory-correction] 注册失败： cannot get property "registerTool" without inject
   → 第四支笔从没注册上（ctx.registerTool 摸容器代理必抛），改 ctx.get('tools').register()
② 换契约后又撞第二道门： tool "correct_memory" must declare output { schema, render, … }
   → tools.register 强制要渲染器，补 output:{schema:{},render}
③ [stage] disabled（stage.enabled 不是 true）连打三天
   → 配置一直是对的；插件壳 runMemoryCardMaintenance 手写 return 漏了 stage，
     计时器拿到 undefined，stageDigest 把「字段没传出来」渲染成「开关没开」
`

重启后的真机首轮（`~/.dsh/surfcore/plugin.log`）：

`	ext
[18:41:21.302Z] [memory-correction] 已注册 correct_memory / recall_correction（第四支笔）
[18:41:33.754Z] [stage] promoted=0 demoted=0 proposed=0 records=1331 staging=1252 long=79 quantum=0 archive=0
`

冒烟：`correct_memory` 拿一个不存在的 id 调用，返回
`{ok:false, code:"MEMORY_NOT_FOUND", error:"记忆不存在"}` —— 注册、参数、错误路径全通（不是静默成功）。

尚未出线的两条（都是「要发生一件事才会写」）：

`	ext
T1 [prompt]  state/bridge.log —— 重启后她还没构建过一次 prompt（安静时段，08:30 后才有）
T7 [rest]    state/bridge.log —— 要她真收一次尾（说过「回头见」）才会写，逻辑已接
`

**教训**：A 阶段操作单原来写「若 [stage] 打 disabled → 配置没被读到」，
错在把观测层的 bug 当配置问题排查；已改成先查插件壳有没有传字段（PITFALLS #178）。