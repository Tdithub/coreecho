# 2026-11-21 · 黄金样本会随线上数据漂移：harness 没桩 USERPROFILE

## 现象

`npm run test:golden-wake` 报 **6 个场景全部行为漂移**，但 `src/bridge.js` 一行没改。漂移只有一行：

```
L47:
  - "【昨天】我昨天跟他说，以后在QQ也可以直接聊。心情有点累但在硬撑。。"
  + "【昨天】昨天跟他说通勤 41 公里，第一天 8:06 出发 10:08 才到，新领导不行；…"
```

`-` 是 2026-11-21 20:xx 录制时的内容，`+` 是当晚 23:50 之后的内容。

## 根因

`src/bridge.js:229` 的 `CHARACTER_ROOT_FOR_DIGEST()`：

```js
function CHARACTER_ROOT_FOR_DIGEST() {
  try { return path.join(process.env.USERPROFILE || 'C:/Users/Muxi', '.dsh', 'coreecho', 'characters', 'char-mw5te5m9'); } catch { return 'C:/Users/Muxi/.dsh/coreecho/characters/char-mw5te5m9'; }
}
```

而 `scripts/audit-bridge-harness.mjs:261` 的 process 桩只给了：

```js
env: { DSH_HOME: path.join(temp, 'dsh') }
```

VM 里 `process.env.USERPROFILE` 是 `undefined` → 兜底 `'C:/Users/Muxi'` → **真实角色目录**。于是 `DIGEST_DIR`（:227）、`LEAF_FILE`（:262）、`SELF_FILE`（:282）、`ROOM_DIR`（:307）、`DIARY_PUBLIC/PRIVATE`（:341-342）全部指向线上真实文件。

后果两层：
1. **黄金门变噪音**：真实 daily digest / 日记 / 房间内容一变，check 就报「行为漂移」，而代码其实没动。门禁一旦靠不住，人就会开始 `--record` 或者忽略它——那这层网就废了。
2. **反向风险**：如果它只在录制那一刻碰巧一致，那它守的其实是「线上数据没变」，不是「代码行为没被改坏」。

附带问题：golden 文件里存进了真实家庭目录路径与真实日记内容（虽然只是本地文件，但「测试夹具里夹带线上数据」本身就是错的味道）。

## 修法

**两处，一起做才成立。**

1. `scripts/audit-bridge-harness.mjs`：process 桩补 `USERPROFILE: path.join(temp, 'home')`。角色根随之落到 `temp/home/.dsh/coreecho/characters/char-mw5te5m9`，出一层 temp 就自然与线上隔离。

2. `scripts/golden-wake.mjs`：桩完之后那几段会**整段落空**（覆盖率归零），所以必须用夹具补回来：
   - `DIGEST_FIXTURE`：两份摘要夹具 `2026-11-20-daily.json` 与 `2026-W46.json`（字典序 `W` > `1`，「这周」取周文件、「昨天」取 daily，与真实命名一致），内容不同以便分辨两段走对了源；
   - `DIARY_PUBLIC_FIXTURE` / `DIARY_PRIVATE_FIXTURE`：公开日记进所有场景，私密日记只进 `private-owner`；
   - 房间（`ROOM_DIR`）**故意不喂**：它的提示词行会打印绝对路径，temp 目录每次随机 → 必然不稳定。留空是对的。

然后 `--record` 重录一次（工具自带「连跑两次自检一致才写盘」）。

## 验证

- **隔离**：临时脚本两次 capture 比对 → `两次捕获不一致数 0`；探针扫全部 6 个场景输出，`C:/Users/Muxi`、真实 daily 文本、`.dsh/coreecho/home`、`char-mw5te5m9` **四条全部未出现**。
- **覆盖没丢**：6 个场景都能看到 `【昨天】`（daily 夹具）与 `【这周】`（周夹具）两条，且内容不同 → 两段各自走对源；`private-owner` 场景另有私密日记段。
- **灵敏度仍在（负向验证）**：把 `src/bridge.js` 里的 `【反AI味】` 临时改成 `【反AI味X】` → check 立刻报漂移 + exit 1；还原后 6 场景逐字一致。
- 全套 14 个 core 测试绿（含 `golden-guards` 4 场景、`core-line`、`core-shadow`，它们也用同一个 harness，桩完 USERPROFILE 后行为未变）；`npm run test:audit` = **155/180**，25 个失败与基线逐项相同，零新增回归。

## 踩坑

1. **`node -e` 里带引号的中文/锚点在 PowerShell 下必崩**（两次都是 `Expected ',', got 'string literal`）。改 harness 那行是用 `edit` 工具做的，不是 shell。教训：复杂锚点一律走编辑工具或临时 `.mjs` 文件。
2. **自己的探针也会误报**：第一次跑隔离检查时，「真实 daily 文本」探针命中了——因为我把 `通勤 41 公里` 写进了**夹具**里。探针词必须选只在线上出现、不会出现在夹具里的。
3. **`Select-Object -First N` 会让上游 node 收到 broken pipe**，退出码变 1，看起来像测试失败。看退出码前先确认没有被截断管道。

## 爆炸半径

纯测试基础设施：`scripts/audit-bridge-harness.mjs`（1 行 + 注释）、`scripts/golden-wake.mjs`（夹具）、`scripts/golden/wake-prompt.json`（重录基线）。**生产代码零改动**，线上行为零变化。

## 回滚

`git revert` 这一个提交即可。回滚后 golden-wake 会重新随线上数据漂移（即回到不可用的状态），所以不建议回滚——如果要，至少同时把 `golden-wake` 从 `npm test` 链路里摘掉。

## 残余

1. `ROOM_DIR` 段依旧没有覆盖（绝对路径带随机 temp，无法稳定）。要覆盖得先让 `roomPromptLine()` 只输出**文件清单**、不输出绝对路径——那是提示词格式变更，需要单独拍板。
2. `golden-wake` 覆盖的是 `buildWakePromptV2` 的**文本**；门控/鱼群/token 的**副作用**仍归 `golden-guards` 守（两者不重叠，见 `2026-11-21-golden-guards.md`）。
3. `test-core-wiring.mjs` / `golden-guards` 也用同一 harness，桩 USERPROFILE 后未出现变化，但它们的场景里没有依赖角色目录的段——将来加夹具时记得同样遵守「活数据一律夹具化」。

## 发布交接块

> **改了什么**：`scripts/audit-bridge-harness.mjs` 的 process 桩补 `USERPROFILE`（指向 temp）；`scripts/golden-wake.mjs` 用夹具补回 digest / 日记两段；重录基线。**生产代码零改动**。
> **为什么**：黄金门的本意是「代码行为变了才报」，实际它一直在读线上真实记忆目录——真实 daily digest 一落盘就 6 场景齐报漂移（代码没动）。这种门要么被 `--record` 惯坏、要么被忽略，等于没有。
> **爆炸半径**：纯测试。线上行为零变化；`golden-wake` 的基线文件内容变了（现在只含夹具数据，不再夹带真实路径/日记）。
> **生效 / 重启**：不需要重启（测试脚本，随跑随用）。
> **验证方法**：`npm run test:golden-wake`（应通过）；负向验证——随便改一句 `src/bridge.js` 里的提示词，check 必须报漂移并 exit 1。
> **回滚**：`git revert` 该提交；但回滚等于恢复「随线上数据漂移」的坏状态，不建议。