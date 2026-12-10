# 降级可以，静默不行（2026-12-10 立规矩）

规则本体写在 `docs/PITFALLS.md` **#168**，本文只记来由与落地检查。

## 来由链

```text
PC 端加 golden 夹具想覆盖【最近两天的日记】/【我整理过的】，
发现六个场景里这两段计数恒 0。
顺着查：memoryDir 退回 legacy 路径 → 两个文件都找不到 → try/catch 吞成空串。
改完群聊那颗立刻 0 → 1。

而在此之前，这件事一直被解释成「夹具没数据」。
```

## 落地检查（可执行的部分）

```text
① 拼注入的函数：失败分支必须有 log（带 dir / 原因），空串返回但要留痕
② 区分空语义：
   · 本来就没有 → 静默
   · 本该有但取不到 → 留痕（默认值/目录/权限/解析失败都算）
③ golden 数次数不断长度
```

## 顺带一条给 golden 的经验

```text
整理稿那页用 activeMin: -1 锁住档位——否则按真实 now 算分会随时间翻成 archived，
样本天天漂。这是 11 月 digest 那次的老坑（时间依赖让 golden 失去「逐字可比」的意义）。
```

## 已落地（2026-12-10，PC 端补）

```text
plugins/coreecho-plus/host/notes.js
  renderNotes({..., log})                    ← 新增可注入的留痕通道
    · 日记读失败   → log(`[notes] 日记取不到（dir=…）：…`)
    · 整理稿坏/读失败 → log(`[notes] 整理稿取不到（<path>）：…`)
    · 文件不存在   → 一句不说（「本来就没有」不属于故障）
  registerNotes                              ← log 去重后传进去，一条失败只报一次

src/bridge.js
  NOTES_WARNED / notesWarnOnce()              ← 唤醒词每轮都拼，不去重会把日志刷成墙
  renderNotes({..., log: notesWarnOnce})
  拼装整体 try/catch → catch (e) { notesWarnOnce(`[notes] 全局段拼装失败：…`) }

scripts/test-notes-qq.mjs（+2 条，共 6 条）
  · 整理稿文件坏 → 空串 + 恰好一行痕迹（且带目录）
  · 目录里什么都没写 → 空串 + 零条日志（区分两种语义）
```

坑：给 `renderDiaryDigest` 换成「对象参数」的写法会静默退化成空串——
它的签名是 `(entries, opts)`，不是 `({entries, ...})`。这类手误正好被上面那两条新断言抓到了。
