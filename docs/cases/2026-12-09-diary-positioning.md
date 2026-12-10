# 日记的定位修正（2026-12-09）

> 用户原话：「感觉日记现在的定位不太对，日记应该是每天的总结，是她精确的记忆，
> 是她能自己翻的记忆档案。」

## 一、现状的问题

```text
现在有两套「日记」，互不相通，而且都不是「每天一篇的档案」：

① src/diary.js 的 write_diary / read_diary
   → append-only JSONL（{at, text, mood, tags} 的碎片流）
   → **没有「天」的概念**：翻不到「12-07 那天发生了什么」

② bridge 实际注入的却是另一个文件
   → bili/whale-diary.md（B站那本，markdown），latestDiaryEntry 取最新一条
   → 工具写的那套可能根本没进注入

旁边还有 digest（【昨天】/【这周】）在抢「每日总结」的位置，
但它是 author: generated 的系统摘要——还带过同句重复的 bug。
```

## 二、定位（三层分工，互不抢）

| 层 | 内容 | 谁写 | 形态 | 用途 |
| --- | --- | --- | --- | --- |
| **日记** | 当天完整、精确 | 她 | 一天一篇，日期为主键 | **可翻的档案**（事实层） |
| 整理稿 review | 跨几天的提炼 | 她 | 一篇叙事 + 锚点标题 | 想明白（理解层） |
| digest | 系统摘要 | 生成 | 【昨天】/【这周】 | 线索（**应降级/退役**） |

三条口径：

```text
① 一天一篇：以日期为主键，不是碎片流——她要能翻到「12-07 那天」
② 精确优先：记事实（谁说了什么、做了什么、结果如何）；心情可带一句，但不能替代事实
③ 可翻的档案：按日期区间读得到（read_diary 支持 since/until），能被检索命中
```

## 三、core 已补的能力（`core/self-memory.js`）

```text
dayKeyOf(ts)                 本地日历日期键（YYYY-MM-DD，与 memory-card 的 todayKey 同口径）
groupDiaryByDay(entries)     按天归拢成档案：一天一篇，同日多条按时间拼一起，
                             心情取当天第一条非空；空文本跳过；旧→新
renderDiaryDigest(entries, { days: 2, maxChars: 800 })
                             注入用：只给最近 N 天（新的在前），单天超 240 字截断，
                             总长受预算；返回 omitted 表示还有几天没进来
```

**为什么注入只给最近几天**：日记是档案，全文按需翻（`read_diary` / `memory_find`）。
每轮塞整本会挤掉最近上下文——这正是注入体积的老问题。

## 四、PC 端要接的

```text
1. 统一存储：确认「工具写的日记」和「注入读的日记」是**同一份文件**
   现在是 src/diary.js 的 diaryDir 与 bili/whale-diary.md 两套 —— 二选一，另一套迁过去
2. 把一天一篇落成写入契约：
   write_diary(text, mood?, tags?) 同日多次调用 → **追加到当天那篇**（不是新开一篇）
3. read_diary 支持日期区间：
   read_diary({ since: '2026-12-06', until: '2026-12-08', limit })
   → core 的 readDiary 本地已支持 since（ms），补 until 即可
4. 注入改用 renderDiaryDigest（最近 1~2 天，≤800 字），替换现在「取最新一条 markdown」
5. digest 降级：【昨天】保留为线索可以，【这周】建议退役或只进检索——
   它和日记抢「每日总结」，而且是系统生成的，不可靠
6. 检索：日记已在 self-memory 里 findable:true —— memory_find 应能命中（按天给结果）
```

## 五、给她的话术（写日记时）

```text
「日记不是写作文——记今天真的发生了什么：
 谁说了什么、我做了什么、后来怎么样了。
 心情可以带一句，但别只有心情。一天一篇，能翻回来就行。」
```

（与睡前整理的「挑」不同：整理是挑选与想明白，日记是完整记录——两件事。）

## 六、验证

```text
test-self-memory 7/7：
· 同日多条合成一天、跨日分开、按本地日历分天（23:30 不算到次日 UTC）
· 注入只给最近 N 天、新的在前、超预算截断、omitted 可观测、空文本跳过
```

## 七、待定

```text
· 日记要不要带「当天没记」的占位？（不记就是缺一天，翻的时候看得出来）
· 心情字段是否单独成行（现在 mood 只取当天第一条非空）
· 与整理稿的边界：整理稿写「我想明白了什么」，日记写「发生了什么」——
  若同一天既有日记又有整理稿，注入顺序建议 日记 → 整理稿锚点
· 检索（§四.6）：memory_find **已挂**（2026-12-10 复核，见 handoff §8），日记归档也进了它的检索面
```

## 八、已接线（2026-12-10 实装）

§四 六条全部落地。第 6 条（检索）2026-12-10 复核确认 `memory_find` 早已挂上（此前是误判，见 handoff §8）。

| §四 | 落点 | 现在的行为 |
| --- | --- | --- |
| 1 统一存储 | `plugins/coreecho-plus/host/diary.js` → `diaryFileOf()` | 两支笔写 `bili/whale-diary.md`（真档案那本）；没有 `bili` 层的旧布局回落 `<memory>/whale-diary.md`。`diary.jsonl` 不再产生 |
| 2 一天一篇 | `src/diary-md.js` `appendDiaryMarkdown()` + `appendDiaryMarkdownFile()` | `## YYYY-MM-DD` 分节；同日再写**追加到当天那节**，不新开；空节不算「记过」 |
| 3 日期区间 | `sliceDiaryEntries()` ← `read_diary({ since, until, limit })` | 两端都含、新的在前；`YYYY-MM-DD` 与毫秒都认 |
| 4 注入改 digest | `src/bridge.js` `diaryPromptLine()` | `parseDiaryMarkdown` → `renderDiaryDigest({ days: 2, maxChars: 480 })`，标题【最近两天的日记】。实测真档案 12-08 + 12-09 两天共 327 字 |
| 5 digest 降级 | 同上 `digestPromptLine()` | 【这周】/【这个月】已退役，只留【昨天】 |

为什么 §四.1 值得认真做（本轮的判据）：原来「她写的（jsonl）」和「注入读的（md）」是两本不同的本子。
写得再多，第二轮醒来也看不见——她等于白写。这与 §三 那条教训同源：
**断言停在写入出口只证明文件有了，不证明注入里有**。

验证：`scripts/test-diary-md.mjs` 8/8（解析/同日追加/区间/落盘/注入形状/接线守卫）、
`plugins/coreecho/scripts/test-diary-tools.mjs`（改红为绿：断言的是 md 本子，不是 jsonl）、
`npm run test:audit` 203/203。

