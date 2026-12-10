# rev 指纹在 Windows clone 上恒红：CRLF（2026-12-10）

> PC 端报告 `test-core-rev-sync.mjs` 在 origin/main 上也是红的。
> 我先用 worktree 复现判定「不成立」，**结论错了**——他们的诊断才是对的。

## 真因

```text
指纹按**工作区字节**算，而 Windows clone 的 worktree 是 CRLF、git 里存的是 LF：

core/index.js
  recorded = ed53775817f9b6cc   ← 基线（LF 机器录的）
  blob     = ed53775817f9b6cc   ← git 里的字节，一致 ✅
  worktree = 9d0f7fa0d1014699 (18765B, CRLF)  ← 硬盘多 305 个 \r ❌

§1~§4b（引用一致性）全绿，只有 §6（内容指纹）红。
```

指纹要表达的是「core 内容改没改」，不是「换行符是什么」——

```text
修法：归一化换行（CRLF→LF）后再哈希。两边共用同一份实现。
```

## 为什么差点搞出事故

第一版我把 `fileHash` 写进 `bump-rev.mjs` 并让 rev-sync 去 import 它。
结果：`bump-rev.mjs` 是 **CLI 脚本**，import 时会跑主逻辑——`node -e` 里没有 argv[1]，
守卫失效，直接把全仓 `?rev=` 刷成空值（121 个文件、413 处），
`core/index.js` 的 `CORE_REV` 也被清空。

```text
救法：git checkout -- . 全部还原（rev 一致性与指纹都恢复了）
教训：CLI 脚本不能被 import 复用逻辑；共享逻辑必须放 lib/。
      这跟 rev-merge-driver 那次「endsWith 守卫误命中测试文件」是同一类坑：
      **脚本的入口判定与可复用性必须分开设计。**
```

## 最终形态

```text
scripts/lib/rev-hash.mjs   fileHash(file)：CRLF→LF 归一化后 sha1 前 16 位
scripts/bump-rev.mjs       记录指纹时用它
scripts/test-core-rev-sync 校验指纹时用它
→ 两边同口径，Windows / Linux clone 都能绿
```

验证：

```text
node --input-type=module -e "…同一文件 LF 版与 CRLF 版哈希"
→ ✅ 一致
node scripts/test-core-rev-sync.mjs → ✅ 通过（rev 20261211-v14，40 个文件基线）
审计 core 204/205（+1 跳过 = 全绿）
```

## 我在这次误判里学到的一条

```text
「用干净 worktree 复现」适合判断**与 node_modules 无关**的守卫（rev-sync / boundary），
但它**无法复现平台差异**——worktree 仍跑在同一台机器上，换行符跟着本机。
所以平台相关的问题必须在**另一平台**复现，或者直接读代码看它依赖什么字节。
```

## 补充：PC 端同时独立修了同一处，最后合并成一份

```text
他们 f82da820 用自己的实现修了（两处各写一遍 hash + 行尾归一，注释详实）。
我这边先起了个 lib 模块，rebase 时冲突 → 取他们的实现，再把两份内联收进
scripts/lib/rev-hash.mjs，两边都只剩一行调用：

  scripts/bump-rev.mjs:34        const hash = fileHash(full);
  scripts/test-core-rev-sync:182 const sha1 = (f) => fileHash(f);

理由：同一份哈希逻辑写两遍，正是我们这两天一直在防的「双份口径漂移」
（关系档位、身份宣言、认知卡都是这么重复出来的）。
```

这次也说明分工有效：**同一问题两边各自发现、各自修，最后回落到一份实现**——
比任何一边独自闷头改要好。
