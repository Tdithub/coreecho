# 当天消息摘要：长句按句末收 + 群名落盘跨重启（2026-12-18）

> 触发：`docs/HANDOFF.md` §2.3 的两个小缺口——① 私聊摘要单条截断太短（她的话 20 字、土豆的话 44 字），
> 12-18 那条「我非把嘴拧…」读起来断在词中间；② 群聊摘要抬头只有群号（`群聊 616202223`），
> 群名只在内存缓存，桥接重启就丢。顺手堵掉 `bump-rev.mjs` 把 `--help` 当 rev 的事故口子。

## 现象

- **私聊摘句**：`core/day-digest.js` 旧版对每条消息死切 `clip(text, 20)`（她的）/ `clip(text, 44)`（他说的），
  且装不下时「只列他说的」再收到 44/36/28/20/14。12-18 实况 18 条私聊里，「我非把嘴拧一块说。」被切成
  「我非把嘴拧…」，整段读着断在词中间。
- **群名只有 id**：群聊摘要是 `· 群聊 616202223（6 条）：`。`groupNameForMemory` / `fishGuardGroupName` /
  摘要读的都是 `groupMetaCache` / `fishGroupNames` 两个进程内 Map，桥接一重启就是空的；
  记忆入库、写日记参照也拿不到群名。12-18 之前的 `bridge.log` 里也没记 616202223 的群名。
- **附带事故口子（已修）**：`scripts/bump-rev.mjs` 的参数校验 `/^[A-Za-z0-9._-]+$/` 放行 `--help`，
  把它当 rev 写进全仓 122 文件 419 处 `?rev=`、`CORE_REV` 和指纹基线（2026-12-18 10:57 实际发生过一次，
  随即用 `node scripts/bump-rev.mjs 20261218-v38` 改回；校验补了 `startsWith('-')` 拒绝）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH NEXT |
| CoreEcho 版本 | 1.3.0（未发布批次） |
| 安装方式 | git（`C:\Users\Muxi\coreecho`，main 直推） |
| rev | `20261218-v38`（上一版 `20261218-v37`） |

## 根因

- **私聊截断**：`core/day-digest.js` 旧 `fitPrivateDay` 用固定 `clip()` 硬切 20/44，没有句读意识；
  和 12-18 上午修日记 `fitDiaryDayText` 是同一类问题——字数上限没错，错在切点不看标点。
  为什么之前没发现：测试只断言长度不超过、不断言切点落在句末；12-18 的长句才把断口显出来。
- **群名**：`groupNameForMemory()` 旧版只查 `fishGroupNames` / `groupMetaCache` 两个内存 Map，
  `socialV2.conversations` 的状态对象里根本没有 `groupName` 字段；`loadSocialV2State` / `saveSocialV2State`
  也不带它。重启后缓存空 → 所有读数都退回只剩群号。为什么之前没发现：会话摘要只在 `renderDayDigest`
  里用，桥接重启后那一段测试（`test-day-digest`）用的是自造 fixture，没走 `bridge.js` 的真实加载路径。
- **bump-rev**：校验只挡了字符集，没挡「以 `-` 开头」；脚本不认 `--help`，把它当位置参数直接写盘。

## 完整逻辑（给用户看的那一遍）

- **链路**：
  - 摘要：`renderDayDigest({social, biliLog, day, now})`（`core/day-digest.js`）
    → `fitPrivateDay`（私聊）/ `fitGroupDay`（群聊）/ `fitBiliDay`（B 站）
    → `plugins/coreecho-plus/host/notes.js` 的 `renderNotes` 在 `rule.dayDigest && 今天日记还没写` 时拼进
    `【今天的消息 · YYYY-MM-DD】`（只给 qq-owner / dsh）。
  - 群名：`ensureFishGroupName` / `ensureGroupMeta` 从网关拿到群名 → `rememberGroupName` 写进
    `state/social-v2.json` 的 `conversations['group:<id>'].groupName`；读取链
    `groupNameForMemory` / `fishGuardGroupName` = 内存缓存 → 会话状态 `groupName` → 空串。
  - 接线：`src/bridge.js` 的 `getSocialV2State` / `loadSocialV2State` / `saveSocialV2State` /
    `appendSocialV2Message` 四处带 `groupName`；`renderDayDigest` 读 `conv.groupName ?? conv.group_name`。
- **机制**：
  - `clipBySentence(text, n)`：头段最多 `n-1` 字；头段里出现句末标点（`。！？!?…；;`）且长度
    ≥ 一半预算 → 收到句末、不补「…」；否则退到逗号/顿号级，去掉末尾逗号补「…」；都够不着才硬切补「…」。
  - 单条放宽：她的话 24 字、他说的 48 字（旧 20/44）；「只列他说的」从 [44,36,28,20,14] 改 [48,40,32,24,16,12]，
    全部改走 `clipBySentence`，所以总预算（私聊 500）不变、只是每条收得更像话。
  - 群名落盘：只在「首次拿到」或「改名」时写一次（`st.groupName === name` 直接返回 false），不跟每条消息刷盘；
    空名 / 网关报错不写，不让空名盖掉旧名；改名时两个内存 Map 一起更新，否则旧缓存会盖住新名。
    加载兼容旧状态（`val.groupName ?? val.group_name`），保存只写 `groupName`。
  - 群聊抬头：有群名写成 `· 群聊 摸鱼群（616202223）（6 条）：`，群号仍留在括号里当定位；
    没群名退回旧格式 `· 群聊 616202223（6 条）：`。
- **爆炸半径**：`memory` 层 + 桥接会话状态 + 摘要文本。只改 `social-v2.json` 里一个新增的 `groupName` 字段；
  不改结构、不删数据、不碰密钥、不花钱；提示词只多几个字（群名），预算不变。
  静默失败面：`saveSocialV2State()` 包了 try/catch（写盘失败不拖垮消息处理），但下一轮会重试补写。
- **取舍**：
  - 句子级收 vs 放宽字数：只放宽字数会在长句上继续切词；只按句收在极长句上可能只剩一半。
    两者都做：放宽 + 句末收 + 逗号兜底 + 实在不行硬切，四级退路由测试逐条钉住。
  - 群名放 `social-v2.json` 的会话对象里 vs 单开一个 `state/groups.json`：会话状态本来就是「这个群聊的
    长期状态」，加一个字段最省；单独文件要多一套加载/保存/损坏回退，收益不够。
  - 群名写盘时机：首次拿到 / 改名才写（不每条消息写），避免每条群消息都多做一次全量 `saveSocialV2State`。
- **生效与重启**：`core/day-digest.js` 和 `src/bridge.js` 都改了 → 桥接已重启（11:15:57 控制台 `/api/restart`；
  宿主 `autoStartBridge` 2 分钟自愈在 11:17:05 拉起新进程 `state/bridge.lock` = `39312`，跑在 rev `20261218-v38` 上）；
  DSH 宿主没重启，但这次改动只在桥接的提示词拼装里读，QQ 侧已生效；DSH 原生会话的当天消息块等下一次 DSH 回合。

## 修法

- `core/day-digest.js`：新增导出 `clipBySentence`；`fitPrivateDay` / `fitGroupDay` / `renderDayDigest` 改用它；
  `fitGroupDay(messages, budget, groupId, groupName = '')` 加群名参数；`renderDayDigest` 群分支带 `name`。
- `src/bridge.js`：新增 `rememberGroupName(groupId, rawName)`；`ensureFishGroupName` / `ensureGroupMeta`
  命中缓存与取到 info 都调它；`groupNameForMemory` / `fishGuardGroupName` 读不到内存就退回落盘群名；
  `getSocialV2State`（新会话从内存缓存补 `groupName`）、`loadSocialV2State`、`saveSocialV2State`、
  `appendSocialV2Message` 四处带 `groupName`；新增 `warmGroupNames()`，在 `bot.on('open')` 里触发——
  对 `socialV2.conversations` 中 `group:*` 且 `groupName` 为空、当前模式允许的会话调 `ensureGroupMeta`
  补查群信息并落盘（自带 10 分钟负缓存，拉不到不重连风暴）。
- `scripts/audit-bridge-harness.mjs`：`FakeBot.getGroupInfo` 可注入（`groupInfo` 参数：名字 / '' / false 抛错），
  导出 `ensureGroupMeta` / `ensureFishGroupName` / `groupNameForMemory` / `rememberGroupName` / `warmGroupNames`。
- `scripts/test-day-digest.mjs`：8 条（+3：句读截短、长句实况保留、群名抬头两种格式）。
- `scripts/test-group-name-persist.mjs`（新，8 条）：落盘 / 重启读回 / 报错与空名不覆盖 / 改名覆盖缓存 / 同名不重复写 /
  `ensureGroupMeta` 落盘带成员数 / `warmGroupNames` 补缺名不查已有名与白名单外群 / 网关报错静默不盖空
  （另加源码级接线断言：`bot.on('open')` 后必须调 `warmGroupNames()`）；已登记进 `scripts/test-audit.mjs`。
- `scripts/bump-rev.mjs`：rev 以 `-` 开头直接拒绝（用法报错 exit 1），防 `--help` 再被当 rev。
- rev：`node scripts/bump-rev.mjs 20261218-v38`（122 文件 419 处 + CORE_REV + 指纹 40 文件）。
- 回滚：`git checkout -- core/day-digest.js src/bridge.js scripts/audit-bridge-harness.mjs scripts/test-day-digest.mjs scripts/test-audit.mjs scripts/test-group-name-persist.mjs scripts/bump-rev.mjs`，
  再 `node scripts/bump-rev.mjs 20261218-v37` 恢复 rev 与指纹（`social-v2.json` 多出来的 `groupName` 字段旧代码不读，不用清）。

## 验证

- 自动化：
  - `node scripts/test-day-digest.mjs` → 8/8 通过（含 `我非把嘴拧一块说` 实况截短仍完整、群名抬头 `· 群聊 摸鱼群（616202223）（2 条）：`）。
  - `node scripts/test-group-name-persist.mjs` → 8/8 PASS。
  - `node scripts/test-audit.mjs` → `Audit suite[core]: 215/215 scripts passed.`（exit 0，上一批 214 + 新增 1）。
  - `node scripts/test-core-rev-sync.mjs` → 通过（rev `20261218-v38`，指纹一致）。
  - 专项：`test-audit-bridge` / `test-blacklist` / `test-memory-voice` / `test-digest-wiring` / `test-fish-guard` /
    `test-notes` / `test-memory-sharing` / `golden-guards` / `test-audit-regressions` 全过。
- 实机（桥接 11:15:57 重启、11:17:05 宿主自愈拉起新 pid 39312 之后）：
  - 启动预热把 `social-v2.json` 里空名的 `group:616202223` 补成 **`GreyZelda`**（`group:643229328` 仍是
    `🎣鱼来🎣鱼来④（SurfCore用户群）`，`group:999999999` 是旧 fixture 仍空）。
  - `GET /api/debug/prompt?key=private:2021116102&full=1` 的【今天的消息】群聊行已是
    `· 群聊 GreyZelda（616202223）（6 条）：…`，私聊长句「…我非把嘴拧一块说。」完整。
- 失败路径：群名网关报错 / 返回空名 → 旧群名保留（测试覆盖）；`saveSocialV2State` 写盘失败被 try/catch 吞掉、
  下一轮重试；旧状态文件没有 `groupName` → 加载为空串、摘要退回旧抬头、不报错。
- 没验证到的部分：
  - DSH 原生会话里的当天消息块（宿主侧同理，等下一次 DSH 回合）。
  - 真群改名场景只在 fixture 里测过。
- 附带发现：`/api/restart` 后会退出进程，但 `autoStartBridge` 轮询间隔 2 分钟，约 1 分钟后才自愈拉起
  （11:15:57 重启 → 11:17:05 拉起，`state/bridge.lock` 从 69436 变 39312）；日志无异常，属预期。

## 遗留 / 后续

- `bridge.log` 轮转丢行导致快照四行复核不了——仍待观察工具侧改（观察问题，不是功能问题）。
- `groupName` 只对已知会话落盘：如果群先被 `ensureGroupMeta` 拿到名、之后才建会话，靠 `getSocialV2State` 的
  `seededName` 补上（已测）；更早的历史会话（旧 `social-v2.json` 无该字段）现由启动预热 `warmGroupNames()`
  补写（11:17 实机已验证 616202223 补成 GreyZelda）。
