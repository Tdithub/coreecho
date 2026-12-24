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
