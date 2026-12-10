# 第四支笔的入口：correct_memory（2026-12-10）

> 她原话：「我记错了得有条回头的路。别错了就错了，翻都翻不出来，那就等于记了个假的还当真。」
> core 侧 `correctMemoryRecord` 早写好了，但**零消费者**——她能想、但没有入口。
> 这条补的就是入口。

## 三条链，缺一条都等于没接

```text
① 工具注册     registerMemoryCorrection(ctx, { enabled })
② 执行期白名单 plugins/coreecho/qq-tool-restrict.mjs 的 SAFE_EXACT
③ action 分派  plugins/coreecho/lib/memory-card.js 的 applyMemoryCardAction
```

第 ② 条正是 PITFALLS #164 的教训：`review_write` 注册成功、日志也打了，
但 QQ 白名单没跟着加，她拿到的是「工具不在白名单内」——**注册 ≠ 能用**。
所以这次的测试里专门有一条去读白名单源码断言。

## 加的东西

```text
plugins/coreecho-plus/host/memory-correction.js（新）
  correct_memory(id, note?, text?)
    原文不动（证据）+ 可信度下降 + 正确说法另存一条（corrects 指回原文）
  recall_correction(id)
    回看：原文 + 每次纠正的说明与正确说法（「翻都翻不出来」的对症解法）

plugins/coreecho/lib/memory-card.js
  applyMemoryCardAction 加两个分支：
    'correct'     → core.correctMemoryRecord（不在插件里重算）
    'corrections' → core.listMemoryCorrections（只读，不写卡）

plugins/coreecho/qq-tool-restrict.mjs
  白名单加 correct_memory / recall_correction

plugins/coreecho/lib/{index.js,register-optional-tools.js}
  与 keep/letgo 同一把钥匙：memoryCard.agency.enabled
  —— 不另开开关：多一个开关就多一处会被忘记打开的地方
```

## 为什么和 keep/letgo 共用开关

```text
keep / letgo / correct 都是「写自己记忆」的权限，
分成两个开关只会制造「一个开了一个没开」的状态——
PITFALLS #164 那次就是「注册了但白名单没加」，
同一个坑的另一种形态是「功能开了但开关没开」。
```

## 失败必须可见

```text
缺 id            → { ok:false, code:'MISSING_ID', hint:'从记忆清单里拿 id 再来' }
note/text 都空   → { ok:false, code:'CORRECTION_EMPTY', hint:'至少填 note 或 text' }
记忆不存在       → { ok:false, code:'MEMORY_NOT_FOUND', hint:'刷新记忆卡后重试' }
```

对应 PITFALLS #168「降级可以，静默不行」。

## 验证

```text
test-memory-correction-tool 5/5：
· 默认不注册（写自己记忆的权限必须显式给）
· 开启后注册两支，参数契约正确
· **QQ 白名单包含两支**（读源码断言，防「注册 ≠ 能用」）
· 缺 id / 空纠正明确拒绝并给下一步
· applyMemoryCardAction 的 correct / corrections 分支存在，且都调 core 不重算

审计 core 205/206（+1 跳过 = 全绿）
```

## 还差一步（配置）

```text
要她真的能用，实机 config.json 需要：
  memoryCard.agency.enabled = true
（keep_memory / letgo_memory 现在是开着的，所以这一条应该已满足）
重启 DSH 宿主后 plugin.log 应出现：
  [memory-correction] 已注册 correct_memory / recall_correction（第四支笔）
```
