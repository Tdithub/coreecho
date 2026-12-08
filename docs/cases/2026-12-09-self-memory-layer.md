# 她自己写的记忆层（2026-12-09 并入设计）

> 起因：对照 [dsh-world](https://github.com/chenkezhen480/dsh-world) 的
> `room/note.md` + 日记 + 认识页 + `我.md`，用户指出「这个我们好像有」。
> 核对结论：**确实有，而且不止一层**——只是散在 bridge 的读文件里、没登记成概念，
> 所以注入预算不认识它、检索不认识它、设计稿里查不到。

## 一、现有盘点（代码实证）

| 层 | 位置 | 谁写 | 工具 | 状态 |
| --- | --- | --- | --- | --- |
| 日记 | `resolveDiaryPath()` | **她** | `write_diary` / `read_diary` | ✅ 完备 |
| 自述「我」 | `<char>/self.md` | **她** | 只有通用 `write_file` | ⚠️ 缺专用工具，容易写坏结构 |
| 房间笔记 | `~/.dsh/coreecho/home/<char>/` | **她** | 通用文件工具 | ⚠️ 无条数上限、无时间戳格式 |
| 最近常干的 | `<char>/leaves.json` | **系统算**（使用次数） | — | 不算她的记忆 |
| 日签摘要 | `<char>/memory/digests/*.json` | **生成** | — | 会带重复（见 text-repair） |
| 认知块 | 计算（cognize） | **系统算** | — | 不是她写的 |

所以「自写层」我们其实有三层，缺的是**统一登记**：
注入时它们挤在 `misc` 预算档里互相抢；检索时它们完全不可达（她没法点名去找）。

## 二、core 侧的登记（`core/self-memory.js`）

```text
SELF_MEMORY_LAYERS  每层登记：author(her/system/generated) + inject + budget + findable
                     + maxNotes + maxChars + note
herWrittenLayers()  只返回她自己写的（diary / room / self）
normalizeSelfWrite  写入规整：房间笔记自动带「YYYY-MM-DD HH:mm」前缀；
                    日记/自述不加；超长整条拒绝并报长度（不静默截断）
planSelfNoteRetention  房间笔记 80 条上限：旧的进归档，日记不限
selectSelfMemoryLayers 注入时按作者过滤 + 统计字数（交给 prompt-budget 分额度）
```

关键约定：**`author` 字段决定一个层能不能被「算出来的东西」覆盖**。
系统层（leaves/认知）永远不能冒充她的记忆——这就是 dsh-world「插件从不替她写」那条纪律。

## 三、补上的能力：她自己翻（`core/memory-find.js`）

我们此前的召回**全是系统注入**（算好了端给她）。她能记、能放、能盘点，但**不能自己去找**。
`memory_find` 补这一块：

```text
字面匹配，最多 5 个空白分隔的词
一条文档命中 ≥1 个词就算命中；按「命中词数 → 时间」排序
missing 单独列出没命中的词（帮她换词再试，而不是干瞪眼）
limit 默认 8 / 最多 8；cursor 游标翻页不重不漏
kinds + 时间窗过滤（diary/room/self/digest/conversation…）
```

对比两种手感：

```text
系统注入 = 「我替你想起」 → 召回失败是她没印象
主动查找 = 「我自己去翻」 → 召回失败是她没找到，但过程是她的
```

两者都要有。core 只给判据，文件/DB 读取归宿主。

## 四、还缺的三件（记待办）

```text
① 自述的专用工具（write_self / read_self）——现在她能改 self.md，但只有通用
   write_file，容易把结构写坏；dsh-world 也是用专用工具管「我.md」的
② 认识页（对人和事的理解，一主题一页、[[双链]]、目录）——dsh-world 最独特的一层，
   我们完全没有。我们的「认知」是算出来的，不是她写的；两者不冲突，可并存
③ 房间笔记的归档可查——现在超 80 条就移走且不可检索（dsh-world 同样，
   它的 notes 表也「还不在查找范围里」）——这是两个项目共同欠的账
```

## 五、与 dsh-world 的分工差异（保留判断）

```text
它：记忆 = 她写的文本，召回 = 她自己翻
我们：记忆 = 系统算的量（W/stage/效价），召回 = 系统替她想起
现在：我们补上了「她自己翻」，两条路并存 —— 计算的归计算（谁重要），写的归她（怎么说）
```

## 六、验证

```text
test-self-memory 5/5（登记/时间戳/拒绝原因/80 条上限/注入选择）
test-memory-find  6/6（词解析/排序/missing/游标/kinds 时间窗/脏输入）
边界：core 顶层 31 文件，机制 28（登记 +2）
rev 20261208-v16
```
