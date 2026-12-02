# 2026-11-22 · 把 6 行 legacy 明文从 shadow 活动日志里摘出来

## 起点 / 问题

`core-shadow.jsonl` 里混着三种历史行格式：`bridge-legacy`（统一前 bridge 直写，**无 `v` 字段、字段名是 `message`、原话未脱敏**、`memories[]` 还带原文）、`observer-v1`（已退役）、`v2`（现行，`src/core-terminal.js` 的 `coreShadowRecord` 会脱敏）。

现行代码早就修好了，但那 6 行明文一直躺在活动日志里：`npm run core:shadow:report` 每次都要打一条「⚠ 旧格式明文：6/68 行」的警告，而且这些行不该进 C4 人工抽样。归档整个文件最干净，但会把 C1 的样本时钟一起归零（当时 68 条 / 0.69 天，离 500 条 / 7 天本就很远，归零等于白等）。用户拍板：**摘出这 6 行，保留 v2 的 62 条继续累计**。

## 交付

这是一次线上数据整理，不改代码、不改配置、不 bump 版本。

| 产物 | 说明 |
|---|---|
| `C:\Users\Muxi\.dsh\coreecho\core-shadow.jsonl.bak-before-demix-20261121171034` | 动手前的整份原始备份（31885 字节，68 行，原样字节） |
| `C:\Users\Muxi\.dsh\coreecho\core-shadow.legacy-plaintext-6.jsonl.bak` | 被摘出的 6 行 legacy 明文，单独离线留存作为证据 |
| `C:\Users\Muxi\.dsh\coreecho\core-shadow.jsonl` | 活动文件，现在只有 62 行 v2（28427 字节） |

## 完整逻辑（脚本按什么顺序做）

脚本 `shadow-demix.mjs`（一次性，放临时目录，不进仓库）：

1. **按字节分行**（只认 `0x0a`），每行保留原始 buffer，不做 utf8 往返，避免「解析再序列化」改动内容或字段顺序。
2. 逐行 `JSON.parse`；判据是 legacy 的**字段特征**而不是行号：`!('v' in row) && typeof row.message === 'string'`。
3. **硬断言**：legacy 必须正好 6 行、v2 必须正好 62 行，否则直接 `exit 1` 什么都不写——防止将来文件变了还照着旧假设动刀。
4. 写盘前**复核 `size` 和 `mtimeMs` 未变**（桥接可能正在追加），变了就 `exit 2` 中止。
5. 先写整份备份 → 再写 legacy 单独留存 → 最后 `tmp + rename` 原子替换活动文件。
6. 自检：重新读回活动文件，确认 62 行、全 `v2`、0 解析错误。

## 验证

- 动手前：68 行 = `{"bridge-legacy":6,"v2":62}`，无 CRLF（68 bare LF），末尾有换行，3 秒采样内文件没增长（未在写入）。
- 动手后自检：活动文件 62 行、`{"v2":62}`、`parseErrors: 0`、28427 字节；备份 31885 字节 = 原文件字节数。
- 20 秒后复查活动文件仍是 28427 字节、未增长；三个文件并存（活动 + 整份备份 + legacy 单独留存）。
- `node scripts/summarize-core-shadow.mjs`：记录数 **62**、格式 **只有 `{"v2":62}`**、旧格式明文警告**已消失**；时间跨度从 0.69 天变为 **0.53 天**（6 行 legacy 里有更早的时间戳，摘掉后起点从 `2026-11-21T00:21:42Z` 移到 `2026-11-21T04:11:31Z`）；venue `{private:46, semi-public:16}`；记忆可见 30/62（48.4%）；脱敏丢弃 7/62（**11.3%**，比之前 10.3% 略升是因为分母变小、丢的 7 条全是 v2 行）；门禁仍 1/4（C4 ✅，C1/C2/C3 ❌）。

## 踩坑 / 注意

- **不要用 edit 类工具改线上 jsonl**：这些是 git 之外的活数据，且我们用「按字节保留原行」来保证只做删行、不改内容。任何「读 JSON → 改 → 写回」都会重排字段、可能改数字格式。
- **摘行会缩小 C1 的分母**：这是预期内的代价，不是数据丢失——6 行都完整存在 `core-shadow.legacy-plaintext-6.jsonl.bak` 里，随时可回填。摘完后 C1 的跨度反而更小（0.53 天），因为最早那几行正是 legacy。
- 报告里的「丢弃率」在分母变化后会跳动（10.3% → 11.3%）。判断闸门松紧要看**绝对条数和原因分布**（3 条 `secret-or-pii` + 4 条 `private-topic`，全是正常拦截），不要只盯百分比。
- `C3` 判据本身是另一件事：设计稿 `docs/CORE-CENTRIC-ARCHITECTURE.md:448` 写的是「解析失败率 < 1%」，实现 `scripts/summarize-core-shadow.mjs:20,179` 用的是「`textDropped` 占比 ≤ 1%」，两者不是一个指标。**待用户拍板，本轮不动**。

## 爆炸半径 / 回滚

- 只动了一份观测日志（不参与任何决策：shadow 只记录、不注入、不改变她说什么）。代码、配置、记忆卡、脑线、向量记忆一律未动。
- 回滚：把 `core-shadow.jsonl.bak-before-demix-20261121171034` 复制回 `core-shadow.jsonl` 即可完整还原 68 行（含明文）。
- 若只想丢弃明文而不回填：保持现状，删掉两个备份文件即可（不建议——备份是唯一证据）。

## 后续

- 报告已无 legacy 警告；等 C1（500 条 / 7 天）、C2（非 neutral 语气 ≥10%）积累上来再看门禁。
- C3 判据与 forever 层的最小接线仍待用户拍板，见 `docs/cases/2026-11-22-gist-wiring.md` 的后续节。
