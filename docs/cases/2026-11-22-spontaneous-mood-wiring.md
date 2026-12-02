# 2026-11-22 · 自发回想接线 + 旧记忆合并上线（mood 贯通 / maxRecords 2000 / spontaneity.enabled）

## 现象

1. §32 自发回想（v22 已合并）在线上**从未真正工作**：injection-log 里 `spontaneous.reason:"disabled", moodStrength:0`。
2. 旧记忆合并：向量库 6285 条（群聊 2260）与记忆卡 827 条是两套系统，群聊记忆"向量库有、卡没有、注入也没有"。

## 环境

- 主仓 C:\Users\Muxi\coreecho（local=d2d8cb6），运行时 C:\Users\Muxi\.dsh\surfcore\（junction ~/.dsh/coreecho）。
- mood 数据在 `<DSH_HOME>/surfcore/state/mood.json`（bridge.js STATE_DIR 同源）。

## 根因（两个）

1. **mood 断路**：`saveMemoryCardOutputs`（src/memory-card.js:4484）调 `renderMemoryCard` 时从不传 mood → prompt 预渲染永远无 V_cur → 情绪滤镜与自发回想全部退化（moodStrength 恒 0）。插件侧也没有任何读 mood 的入口。
2. **容量挤压**：merged3 灌入 1831 条（群聊 984）后，插件 tick 摄取 inbox 积压的 owner 新事件（importance 65-100）按容量淘汰把 40-64 档群聊导入条目挤出（进月分档档案，未丢）。用户拍板：**不加大容量/不提权，开自发回想让被挤出的记忆自然浮现**。

## 完整逻辑

- §32 链路：`renderMemoryCard(options.mood)` → `spontaneousRecall(candidates, {mood})` → moodStrength=Vcp+Vcn → prob=SPONT_PROB·(1+moodStrength) → 轮盘赌 → `## 忽然想起` 小节。mood 是唯一活输入，断掉就全灭。
- mood 投影：`src/mood-valence.js`（v21 建）已提供 `readMoodValence(dir)`，候选 `<dir>/state/mood.json`→`<dir>/mood.json`——传 COREECHO_DIR（junction）两种布局都命中，桥接（bridge.js currentMoodValence）与插件宿主同一投影函数，不漂移。

## 修法

1. `src/memory-card.js`：`saveMemoryCardOutputs` 签名加第 7 参 `mood=null`，qq/bili 两个 renderMemoryCard 调用传入（默认 null = 行为不变）。
2. `plugins/coreecho/lib/memory-card.js`：新增 `currentMoodValence(now)`（readMoodValence(DSH_HOME+'/coreecho')，try/catch 失败返 null），6 个 saveMemoryCardOutputs 调用点全部补实参。
3. 运行时 config（备份 pre-spontaneous-20261122 / pre-maxrecords-20261122）：`memoryCard.maxRecords` 800→2000；`memoryCard.spontaneity={enabled:true}`。
4. 旧记忆合并（scripts/import-legacy-memory.mjs 补 `--list`/`--max-records` 参数）：filtered 清单 2096 条（卡基线 + 群聊 984 + bili 282，丢 vector:qq-owner/pet-owner 避免与卡重复）→ apply 1831 条全进零挤出 → 部署线上 6 件。

## 爆炸半径

- saveMemoryCardOutputs：进程 1（插件宿主）× 读者 2（qq/bili prompt）× 静默=3 = **6 分**；不碰用户数据/密钥/花钱。默认 mood=null 时与旧行为完全一致。
- config：运行时开关，重启生效；备份齐全。

## 取舍

- A（选）：插件侧读 mood 传进预渲染。桥接只读文件，mood 必须由写文件的一方提供；复用 mood-valence.js 投影，一处逻辑。
- B（否）：桥接渲染时再算 mood——桥接不渲染，改架构成本大。
- C（否）：给挤出条目提 importance/pinned 硬保——用户明确否决（"让她自己去查了，需要自然回回想"）。

## 生效与重启

- 插件宿主进程需重启（tick 每 60s 跑旧代码）；桥接侧 navigateRecall 的 mood 接线 v21 已上线。

## 验证

- `npm run test:v19-engine` exit=0（15 套件全绿，memory-card 52、spontaneity 32）；`npm run sim:30d` PASS（自发回想 30 机会 4 触发）；`npm run stress:v19` 6/6 PASS；`npm run test:audit` FAILED=25 与基线逐项一致（NEW=0）。
- 端到端（live 卡 2000 条 + mood{V:0.504}）：report.spontaneous={fired:true, prob:0.301, reason:'recalled', moodStrength:0.504}，输出含「## 忽然想起」。

## 回滚

- `git revert <merge>`；config 备份在 surfcore\backups\（config.json.pre-spontaneous-20261122 / pre-maxrecords-20261122）；记忆备份 pre-legacy-merge-20261122-185651（105 文件/107MB）。

## 残余（没验证到的）

1. 插件宿主未重启，线上 tick 仍跑旧代码（本次改动待重启生效）。
2. saveMemoryCardOutputs 只影响 qq/bili 预渲染；qq-groups JSON 分会话件未走 mood（后续可补）。
3. live∩merged3 仅 446 id：inbox 摄取+容量淘汰是设计行为，被挤出条目在月分档档案里，靠自发回想+档案召回兜底。
