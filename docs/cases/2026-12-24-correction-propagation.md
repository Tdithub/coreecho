# 记忆纠正后不再让旧断言参与当前判断（2026-12-24）

## 现象与根因

`correctMemoryRecord` 保留旧记录并写 `correctedAt`/`corrections`，有正确说法时另存 `source:'correction'`、`corrects:<旧 id>` 的记录。但既有好感、情绪预测、回想、回冲和睡眠重放路径未共享这组状态：旧负面证据仍可能投票、被召回并重新强化。删除旧记录会损失纠错审计，不符合「留住错在哪」的原始要求。

## 语义与修法

用户确认：note-only 也立即让旧记录退出常规判断；纠正旧文保留，仅通过专门审计入口查看。替代说法若未能安全落盘，则整个纠正操作失败并保留原状态、可重试。新增 `core/correction-state.js` 统一判断：带纠正标记的旧记录或被 correction 子记录指向的节点退出当前证据；纠正链中只保留未被指向的末端记录。

过滤接入好感聚合（含按 label、按对象分组）、情绪预测、自由回想/目的重排、卡片注入及复活位、归档关键词召回、对话触碰回冲、段内 clarity 提升、无意识闯入、睡眠重放、知识图学习、schema 重建、关联扩散、整理钩子、memory_find、用户模型维护与 brainline seed。纠正写入先落替代记录、验明入库后才标记旧记录；冲突/拒绝时返回 `replacement-write-failed` 并回滚快照。纠正入口使用稳定子记录 ID，重复成功请求幂等返回。真实 `correctMemoryRecord` 回归确认替代记录 `weight/weight0>0`、`eLabel=中性`、`eSource=correction`，重载后仍保留且不进入情绪补判队列；note-only 重试也不重复衰减；情绪补判收集和执行都排除旧纠正记录，旧队列残留亦不改写审计情绪。旧记录仍保留在存储中；完整卡和 `listMemoryCorrections` 是显式管理/审计视图，普通检索不使用。睡眠处理对旧记录返回原值副本，不再剥离其情绪或更新 `lastSleepAt`。归档过滤依靠记录 ID 和 live-card correction index；更早的无 ID 或已经丢失关联键的归档副本尚无可靠自动映射，不做猜测式迁移；已经落盘的知识图/brainline 历史也不会本次自动迁移清洗。

## 验证

合成回归 `node --test scripts/test-correction-propagation.mjs`：9/9 通过，覆盖真实入库替代记录正权重/中性/重载/补判队列/检索预测睡眠、note-only纠正、重复请求幂等、写入冲突原子回滚、链式纠正、无 id 标记等。定向回归：`test-memory-card.mjs` 84/84，`test-liking.mjs` 36/36，`test-memory-consolidation.mjs` 76 assertions，纠正工具 5/5、memory-find wiring 5/5、notes 16/16、notes-qq 6/6、brainline host 22/22。`test-core-boundary.mjs` 与 `test-core-rev-sync.mjs` 通过，rev 为 `20261224-v49-correction-weight`。2026-12-24 13:11 复跑默认 `node scripts/test-audit.mjs`：**217/218，退出码 0**（1 项环境专属跳过）；`node scripts/cases-index-check.mjs`：392/392。

## 风险、回滚与限制

本次只改核心纯函数与其合成测试，不写真实记忆、不重启桥接、不发布。应由独立 review 再检查是否有遗漏消费路径，之后再在完整依赖环境复跑默认审计。回滚为撤销本分支明确列出的代码/测试/case 文件；不删除记忆数据。该语义只对已标记纠正或有 correction 子记录的原记录生效；没有被纠正的旧记录保持原样。

## PC 集成与部署（2026-12-24）

- **权威提交**：协调确认 canonical 为 `origin/fix/correction-revision-weight@1dc5a5e1`。PC 在 `main@adc8cd2a` 上用干净 worktree 仅 cherry-pick 三笔：`69855ce8`→`be056e96`、`9826e60b`→`e0bd3451`、`1dc5a5e1`→`f32da7c6`；未 merge 含研究提交的整条分支。文档冲突保留当前 main 的 `HANDOFF`/`README`，追加本 case/索引/HANDOFF；未纳入 `node_modules`。
- **集成门禁（PC Windows，Node 24.12.0）**：`test-correction-propagation` 9/9、`test-memory-card` 84/84、`test-liking` 36/36、`test-memory-consolidation` 76 assertions、`test-notes` 16/16、`test-memory-find` 7/7、`test-memory-correction-tool` 5/5、`test-notes-qq` 6/6、`test-brainline` 75 断言、`test-brainline-host` 22、`test-core-boundary` 8 节、`test-core-rev-sync`、`cases-index-check` 均过；`test-audit.mjs` core **218/218** exit0；`test-audit-regressions` 全过；`test-audit.mjs --full` 345/363（15 环境跳过、3 条非 core 环境失败，exit0）。
- **生效与运行时**：普通 fast-forward 推送 `origin/main` 到 `f32da7c6`，生产主仓 `C:\Users\Muxi\coreecho` 同步 fast-forward。13:33 通过 `plugin_manager set_plugin include:coreecho` 关→开，`plugin.log` 出现新激活日志（桥接随后短暂误连旧端口 58646，宿主 autoStart 自愈并检测到 54076）。13:36 用桥接自带 `restart({dshWebUrl:'http://127.0.0.1:54076'})` 重启，现 `state/bridge.lock`=`34488`，`/api/status`：`ok=true`、`dshReady=true`、`mode=reserved2`、SnowLuma connected。无配置/记忆文件改动，无版本 bump/tag/Release。
- **回滚**：回退生产 main 到 `adc8cd2a`，重载插件并重启桥接；不删真实记忆。
