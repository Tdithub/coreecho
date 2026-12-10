# rebase 取错侧，把坏状态推上了远端（2026-12-10）

规则本体在 `docs/PITFALLS.md` **#169**，本文记经过与恢复步骤。

## 经过

```text
1. 我的提交 rebase 到 PC 的 e825c9c7 之上，bridge.js/memory-card.js 只有 rev 冲突
2. 我用 git checkout --theirs 解 —— 在 rebase 里 theirs = 我的旧版 → PC 改动被退掉
3. 又用 git checkout origin/main -- 恢复 —— 本地 origin/main 停在 24f1b6c3（更旧）
4. 冲突未解完就 push → 776a558f 把坏状态推了上去
5. 13 条 *-wiring 全红：ReferenceError: restLineForV2 is not defined
```

## 恢复

```text
git show 6f592c4a:src/bridge.js > src/bridge.js        # 显式提交号
git show 6f592c4a:docs/PITFALLS.md > docs/PITFALLS.md
git add … && git rebase --continue
node scripts/bump-rev.mjs 20261211-v26
node scripts/test-audit.mjs      # 208/209 绿
git push                          # c7fa480f
```

## 为什么审计没早发现

```text
我当时只跑了 test-core-rev-sync（它只查 rev 一致性，不管 bridge 内容），
13 条 wiring 测试属于「跑得慢的那批」——
这正是把审计分两档的副作用：快档绿了，慢档可能红。
补救：改动 src/bridge.js 或 plugins 之后，必须跑一次 --full，不能只看 core 档。
```

这条值得单独记：**分档是为了省时间，不是为了少看**。
