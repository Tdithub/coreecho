# 清掉 8 项死配置（2026-12-07）

> 用户拍板「① 清这 8 项」。全部是仓库根 `config.json` 里**没有任何真实读者**的键。

## 删了什么

| 键 | 原值 | 为什么是死的 |
| --- | --- | --- |
| `socialV2.tokenGuard`（整块，含 `perGroupEnabled`） | `{enabled,maxWakesPerDay,privateMaxWakesPerDay,minWakeGapMs,directBypassGap,directBypassDay,replyCheckFree,maxOutboundPerTurn,maxDailyCostCNY,perGroupEnabled,perGroupDailyCostCNY}` | 唤醒节流早已由 `core/wake-rhythm.js`（`maxPerHour/maxPerDay`）接管；`tokenGuard` 只剩 3 处**过滤名单**引用（`lib/client.js:6041` 的 `REMOVED_SETTING_PREFIXES=["socialV2.tokenGuard."]`、`client-src/panel/NotificationBell.js:17`、`client-src/host-cards.js:114`），不是消费者 |
| `llm.cooldownSoftMs` / `cooldownRateMs` / `cooldownAuthMs` | 30000 / 300000 / 600000 | 全仓扫描 0 处真实读者（`llm.*` 的实际读取只有 `model`/`baseUrl`/`apiKey`/`temperature`/`maxTokens`） |
| `llm.timeouts` | `{dabaifan:90000,hfzlz:60000,local:240000}` | 0 处读者；同名 `timeouts` 命中只在 `scripts/patch-dsh-session-guard.mjs` 里（那是 DSH 补丁脚本自己的 HTTP agent 超时，与 coreecho 配置无关） |
| `updates.enabled` / `autoCheck` / `note` | `false` / `false` / 「本机 fork：更新由 forksurcore 手动做 rebase，见 scripts/coreecho-localpatch/FORK.md」 | 0 处读者（更新链路由 `scripts/release-manifest.mjs` + 发布会话负责） |

删完顺带删掉空壳 `llm` 与空壳 `updates`。

## 怎么验证

```powershell
# 1) 备份在（删之前写的）
ls C:\Users\Muxi\.dsh\_backups\coreecho-repo-config-2026-12-07T07-32-48-681Z.json
# 2) JSON 合法、关键字段还在、没有 BOM
node -e "const c=require('fs').readFileSync('C:/Users/Muxi/coreecho/config.json');console.log(c[0]===0xEF?'BOM':'无BOM')"
node -e "const c=JSON.parse(require('fs').readFileSync('C:/Users/Muxi/coreecho/config.json','utf8'));console.log(Object.keys(c).join(','))"
# 3) 令牌与主人号没被误删
node -e "const c=JSON.parse(require('fs').readFileSync('C:/Users/Muxi/coreecho/config.json','utf8'));console.log(c.consoleToken.length, c.ownerQQ)"
```

实测：`consoleToken` 32 位、`ownerQQ=2021116102`、顶层 26 键、无 BOM；`state/social-v2.json` 等状态文件未动。

## 回滚

`Copy-Item C:\Users\Muxi\.dsh\_backups\coreecho-repo-config-2026-12-07T07-32-48-681Z.json C:\Users\Muxi\coreecho\config.json -Force`。

## 爆炸半径

- 这 8 项既然 0 读者，删掉对运行行为**零影响**；桥接重启与否都不改变行为。
- 唯一间接影响：控制台「已移除设置」列表不再显示 `socialV2.tokenGuard.*`（本来也没有界面在写它）。
- 保留的 `updates.note` 信息（「本机 fork 更新由 forksurcore 手动 rebase」）已在本文件留存。
