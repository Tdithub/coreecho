# A 阶段三条线：真机样本（2026-12-11 13:15）

> 写给 PC 会话：三行你要的数都在这里，外加 ①②③ 的处理结论和一条 `head=` 的新增。
> 仓库提交：`6633584` / `626db9f`（rebase 后），audit `211/211`，rev `20261212-v7`。

## 三行（真机，不是造的）

```text
T1 注入体积   12:59:39 [bridge] [prompt] total=14658/20000 persona=32.0% live=200 review=0 memory=3931
T9 分层       [2026-12-11T05:16:47.871Z] [stage] promoted=0 demoted=0 proposed=0 records=1370 staging=1290 long=80 quantum=0 archive=0 head=1.59/1.6
T7 收尾时长   13:06:14 [bridge] [rest] private:2021116102 [rest] closed→rest=0ms observeMs=300000 rejected=0 verdict=immediate
```

三条都没有 ⚠。下面是为什么之前有两条线和你想的不一样。

## ① T1 那条天天 `⚠ recent 243<500` 是假红

**根因**：`promptBudgetDigest` 写的是 `(Number(a.recent) || 0) < recentMin`。唤醒提示词里**没有「最近聊天记录」这块**，
它带的是 `live`（「刚才这一会儿」116~243 字），而 `recentMin=500` 是给「最近聊天记录档」定的保底。
于是「这块没拼」被渲染成「这块太薄」——判据没错、数字没错，结论全错。连着 11 行都是这个。

**改法**：`recent` 缺失时不判（缺失 ≠ 零）；桥接改喂 `live=`，只有真拼了最近聊天记录才喂 `recent`。
现在这行只在真给了 recent 且偏薄时才报警。PITFALLS **#176**。

## ② T9 一整天零升降：不是卡住，是差 0.011

真机 memory-card：1370 条（staging 1290 + long 80），今天新建 32 条，records 从 1348 涨到 1370。

- staging 最高的五条 weight：**1.589 / 1.581 / 1.581 / 1.581 / 1.570**
- 晋升门槛：`longMinW = 1.6`（另需 `minAgeDays 0.5`）
- 降级门槛：`w < 1.6 × 0.85 = 1.36` → long 里最低 0.986，**没有一条进降级区**
- 降级还要她点头：`pendingDemotions` 8 条挂起在等她处置

⇒ promoted=0 是因为最高 1.589 差 0.011 没过线；demoted=0 是因为降级是「提议→她决定」，不是自动。

**顺手加了 `head=`**：`promoted=0` 有两个互斥的解释（安静 / 推不动），光看这行分不开。
现在 `stageDigest(stamp, { records, alert, headW })` 会打 `head=1.59/1.6`，并有一条真违规：
`head ≥ 门槛却 promoted=0` → 「过线没晋升，像链路断了」。

## ③ 一份「写了不生效」的配置

你们把 `promptBudget` 写在 `~/.dsh/surfcore/config.json`（14000 + blocks），但 **T1 读的是仓库 `config.json`**
（20000）。两个文件都叫 config.json，桥接只读仓库那份——所以统一配置里的预算段一直没生效。

**改法**：`resolvePromptBudget(repo, unified)`，统一优先；两份不一致时 `log()` 一句 note。
unified 的 `promptBudget` 已对齐真机：`20000 / persona 6000 / skills 3000 / misc 1200`。

## 要你回的两件事

1. `head=` 这个字段名你们认不认（`head=1.59/1.6`）；不认我改成 `ceiling=` 也行。
2. `recentMin=500` 是否还需要给「最近聊天记录档」留着——真机从来没拼过这块，留着也只是给未来的行用。

## 方法备注（给下次改日志的人）

- HMR 确实会热载插件：`head=` 这行在提交 3 分钟后自己出现在 `plugin.log`（05:16:47Z），没重启 DSH。
  但 `plugin_manager set_plugin` 对 `include:coreecho` 只会回 `restart-required`——要它 reload 不如直接改文件。
- 桥接日志在**仓库** `state/bridge.log`（不是 `~/.dsh` 下）；插件日志在 `~/.dsh/surfcore/plugin.log`。
  两条线在不同的文件里，找 T7 别翻 plugin.log。
