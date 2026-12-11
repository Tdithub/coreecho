# 终端通电检查单（2026-12-11）

> 背景：认知闭环结构已闭合（记忆→认知→注入→说话→记忆，每一半都有测试守着），
> 但**终端有半口气没通**：认知块默认 shadow，她的倾向/结论/矛盾注解不在她眼前——
> 环在转，只是「系统自言自语」，她说的话不知道自己的认知。
> 本单子列出所有「写了但没通电」的开关，PC 照着开，一周后按观测拍板。

## 一、开关总表（按优先级）

| # | 开关 | config.json 路径 | 现状 | 建议动作 |
| --- | --- | --- | --- | --- |
| 1 | **认知块（最优先）** | `memoryCard.cognition: { enabled: true }` | shadow（写了认知但不给她看） | **开**——终端通电的最后一口气 |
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
  "memoryCard": { "cognition": { "enabled": true } }
  （cognition 与 shadow 是两个键：shadow:true 是观察模式；enabled:true 是真注入。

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
[stage] … ready=N              ← 阈值拍板依据（稳定0~2→降门槛/上升→不动/晃→等）
[prompt] total persona recent  ← 预算达标
[rest] verdict                 ← 收尾时长
[anchors] lines content        ← 密度（16 内）
cognition-shadow.jsonl vs 真注入 ← 认知效果对比
stats.skippedLowInfo           ← 低信息闸拦截量
```

## 五、回滚

```text
每个开关独立，改回 false/删掉那段重启即回。
认知块退回 shadow 只改一个键，不动数据。
```
