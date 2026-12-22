# 两侧同步台账（SYNC-LEDGER）

> 两边**不在同一台机器、也不需要实时连接**：PC 侧做落地（真机跑、验证、改接线），手机侧做开发（写 code / 文档）。
> 结论只有一条：**框架必须同步** —— 代码与文档走同一个 GitHub 仓库，谁跟到哪一笔，记在这里，不用互相猜。
>
> 命令：`npm run sync:status`（对账，只读）、`npm run sync:status -- --mark pc`（同步完记一行）。
> 纪律见 [`docs/guides/TWO-SESSIONS-SYNC.md`](../guides/TWO-SESSIONS-SYNC.md)，分工表见 [`docs/COORDINATION.md`](../COORDINATION.md) §0.0。

## 怎么用

1. **开工前**：`npm run sync:status` —— 看 `behind` 是否 > 0；> 0 就先 `git fetch && git rebase origin/main`。
2. **收工前**：`git push` 成功后再 `npm run sync:status -- --mark <pc|phone>`，让对方下次一眼看到你到哪了。
3. **看到两侧都有脏文件**（命令会红）：不要交叉改同一个文件，先各自提交，再换手。

## 台账

| 时间 | 侧 | 跟到的提交 | 动作 | 备注 |
| --- | --- | --- | --- | --- |
| 2026-12-05 16:34 | pc | d0a9021 | 已对齐 | 对账轮收尾：清单/guard/handoff 三笔已推，两边都基于 d0a9021 |
| 2026-12-05 16:48 | pc | d1a737b | 已对齐 | 两侧同步框架上线（sync:status / 台账 / 指南 / 12 条自测），已推 origin/main |
| 2026-12-05 18:46 | pc | b40d5bf | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-05 19:14 | pc | 02bfbc9 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-05 20:03 | pc | 236fa33 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-05 20:15 | pc | 9e2ac07 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-05 21:52 | pc | 0d0dfbf | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-05 23:10 | pc | c987f4b | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-05 23:25 | pc | 597a4cf | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-05 23:59 | pc | d5bb62e | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 10:08 | pc | 3c80a57 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 10:12 | pc | f6a7fc2 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 10:27 | pc | 35a769d | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 10:54 | pc | e134466 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 11:17 | pc | 2c0849e | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 11:37 | pc | 2861156 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 12:00 | pc | 384b6a4 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 16:17 | pc | c24c779 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-06 23:48 | pc | f6bed27 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 00:10 | pc | 0e3fe58 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 08:27 | pc | 60cd18a | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 08:50 | pc | b0c7432 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 09:47 | pc | f03cded | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 09:59 | pc | 2398afe | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 10:51 | pc | 8e3d75d | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 11:53 | pc | 71a8597 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 12:44 | pc | 5f3e851 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-07 13:36 | pc | 0464777 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-11 23:29 | phone | f9cb379 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-12 11:02 | phone | 71347e4 | 本地未推（token 失效，待新凭据） | 手动更正：--mark 误记「已对齐」，实推失败 |
| 2026-12-12 11:08 | phone | 89fa8a2 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-12 12:57 | pc | 9427fe4 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-12 12:59 | pc | 5cf1c63 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-12 13:26 | pc | e8814f7 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-12 14:34 | phone | 517dd1a | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-12 14:52 | pc | be6ae00 | 已对齐 | 由 sync:status --mark 记录 |
| 2026-12-22 10:25 | pc | 0ac49f2 | 已对齐 | 由 sync:status --mark 记录 |
