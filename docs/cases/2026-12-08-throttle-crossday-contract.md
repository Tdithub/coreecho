## 3f · 记忆卡节流测试的跨日判据修正（2026-12-08）

## 1. 现象 → 根因

**现象**：`npm run test:audit` 长期有一条红：`test-memory-card-throttle.mjs:126`
`跨日刷新不应伪报记忆内容变更`（`true !== false`）。之前判定「基线上就红 = 既有缺陷」，挂了两天。

**根因**：这条断言把两件事混成一个布尔：

| 它想说的事 | 实际该发生吗 |
|---|---|
| 跨本地日刷新日期相关渲染（markdown） | 应该，每天都该刷 |
| 不许报「内容变更」（`changed`） | **跨日首跳不该禁止** |

`refreshForgetting()`（`core/memory-card.js:4057`）和 `refreshEmotionFade()`（`:3736`）都是
**每天第一次运行**的真结算，节流键是 `card.lastForgetDate / lastFadeDate`。跨日首跳它们必然改
`weight`/`forgetState`/`eIntensity` —— 实测 `W 1.423 → 1.42`、`lastForgetDate` 前进到当天 key。
所以 `changed=true` 是**诚实报告**。

2026-11-25 事故（`docs/cases/2026-11-25-*`）要防的是「每 60 秒重写 6MB 卡 + 追加 2 行注入日志 ≈17GB/天」，
**不是**「每天重写一次」。

## 2. 链路与机制

```
runMemoryCardMaintenance(插件壳, plugins/coreecho/lib/memory-card.js:718)
  └─ runtime.tick() → core/memory-card.js maintainMemoryCard
       ├─ refreshForgetting(card,cfg,now)       ← 每天一次：W 衰减 + forgetState 推进
       ├─ refreshEmotionFade(card,cfg,now)      ← 每天一次：I/V 淡出 + 重算 W
       ├─ refreshMemoryStages / refreshIntrusion / refreshSchemas
       └─ saveMemoryCardOutputs(changed, dailyRefresh: maintenanceDayChanged)
             └─ changed=false && dailyRefresh=false → 直接 return，一个字节都不写
```

节流的分水岭是 `changed || maintenanceDayChanged`（`core/memory-card.js:6009-6018`）：
- 同日第二跳：`changed=false` 且 `maintenanceDayChanged=false` → 完全不写盘（实测 mtime/字节数/updatedAt 全不动）。
- 跨日首跳：`maintenanceDayChanged=true` → 刷 markdown/prompt（日期相关），并带着本轮真结算一起落盘。

## 3. 爆炸半径

- 只改测试文件 `scripts/test-memory-card-throttle.mjs` 的**判据**，`core/` 与 `plugins/` 一行未动。
- 读者：`npm run test:audit`。不碰用户数据、不发消息、不花钱。
- 风险：若哪天有人把「每日结算」也塞进 `changed` 之外的路径，新断言（同日第二跳 mtime/字节数/updatedAt/
  注入日志四项）会先响。

## 4. 取舍

| 路线 | 收益 | 成本/风险 |
|---|---|---|
| A. 改实现：把每日结算的结果不计入 `changed` | 测试不用改 | ❌ 会掩盖真变更 → 落盘被跳过 → 衰减结果丢失（下次 load 读旧卡，白算） |
| **B. 改判据：分段断言「跨日首跳允许、同日第 2/3 跳必须静」**（本轮） | 保住诚实报告，节流仍被钉死 | 测试多 3 条断言 |

## 5. 生效与重启

纯测试改动，`node scripts/test-memory-card-throttle.mjs` 即可；无需重启任何进程。

## 6. 验证

```bash
node scripts/test-memory-card-throttle.mjs   # memory-card throttle: OK
node scripts/test-audit.mjs                  # 303/316，13 跳过，0 失败（exit 0）
```

关键的实测证据（临时脚本，已删）：同一张卡
- 跨日首跳：`changed=true`，注入日志 `2 → 4` 行，markdown mtime 前进；
- 同日第二跳：`changed=false`，日志 `4 → 4`，markdown/json/prompt mtime 与字节数全等，`updatedAt` 不变；
- 同日第三跳：`changed=false`。

## 7. 回滚与残余

- 回滚：`git revert <本提交>`。回滚后 `test-audit` 会重新变红（那条断言回到基线状态）。
- 残余：`test-audit` 的 exit code 在 PowerShell 管道里会被 `Select-Object` 吞掉（`$LASTEXITCODE` 需直接跑
  才准），排查时要 `node scripts/test-audit.mjs > log 2>&1` 再读。
