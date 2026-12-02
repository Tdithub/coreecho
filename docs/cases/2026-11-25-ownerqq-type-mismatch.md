# ownerQQ 读侧不收敛：同一个人被 `/config` 报成数字和字符串两个值

## 现象

- 用户看到什么：设置页本身不报错，但**装配级冒烟 `plugins/coreecho/scripts/test-host-smoke.mjs` 一直红**，唯一失败断言是 `管理员 QQ 与 config.json ownerQQ 没对齐`（`:118`）。它是「两套插件加载器收成一套」之后唯一挡着装配回归的东西，每次都要靠 `git stash` 往返证明「基线也红」。
- 复现步骤：
  1. `config.json` 里 `ownerQQ` 写成**数字**（线上就是 `"ownerQQ": 2021116102`）；
  2. mock ctx 装配 `plugins/coreecho/lib/index.js`，`GET /dsh-coreecho/api/config`；
  3. 回包里 `qq.ownerQQ = 2021116102`（number），`unified.admin.qq = "2021116102"`（string）；
  4. 断言 `admin.qq !== qq.ownerQQ` 用严格比较 → `"2021116102" !== 2021116102` → 抛错。
- 影响面：不丢数据、不影响线上收发。影响的是**判定可信度**——「管理员身份两处不一致」这类告警会误报，真出问题时反而被当成噪音忽略。凡是拿 `/config` 回包做严格比较的地方（冒烟测试、设置页的「管理员没对齐」提示）都会中招。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面版（GUI 端口 64257） |
| CoreEcho 版本 | main @ `d8fc478` |
| 安装方式 | git（`~/.dsh/coreecho` 是指向 `.dsh/surfcore` 的 junction） |
| 其它相关版本 | Node v24.12.0 |

## 根因

- 代码位置：
  - 读侧：`plugins/coreecho/lib/store.js` 的 `readQqConfig()`（原实现只做 `deepMerge(defaults, user)`，`ownerQQ` 原样透出 → 文件里是数字就还是数字）。
  - 写侧：同一个文件的 `normalizeQqConfig()` 里 `cfg.ownerQQ = ... normalizeIdList([cfg.ownerQQ])[0]` → **落盘是字符串**。
  - 另一路：`src/bridge.js:1119 normalizeOwnerQQ(value)` 返回 **Number**（`const n = Number(s); ... return n;`），`readAll()` 又把 bridge 侧规范化后的值透给 UI。
- 问题链条：同一个人有三条来源、两套类型——① 配置文件原值（可能是数字）② 写侧 `normalizeQqConfig`（字符串）③ bridge 侧 `normalizeOwnerQQ`（数字）。`readAll()` 只是把 `readQqConfig().config` 原样交给 UI，而 `unified.admin` 走的是 `src/admin-identity.js normalizeAdmin`（`String(...)` 强制字符串）。于是**同一个身份在同一个回包里出现两次、类型不同**。测试用严格比较，自然失败。
- 为什么之前没发现：断言只在 `test-host-smoke.mjs` 里，而它不在 `npm run test:audit` 的 180 个脚本内（在 `plugins/coreecho/scripts/`），长期没人跑；`/config` 的其他消费者大多自己写了 `String(ownerQQ)` 兜底（`client-src/components.js` 多处、`lib/memory.js:109`、`lib/memory-card.js:88`），把类型问题吃掉了。

## 完整逻辑（给用户看的那一遍）

- **链路**：`config.json`（用户手写/桥接保存）→ `readQqConfig()`（模板默认值 + 用户文件 deepMerge）→ `readAll()`（再叠 `adminFromSources` + `normalizeAdmin` 推出 `unified.admin`）→ `GET /dsh-coreecho/api/config` → 设置页各卡片 / 冒烟测试。
- **机制**：`ownerQQ` 是**标识符**不是数量，正确类型是数字串；但三条来源各自归一，只有「写」和「bridge」两条做了归一，「读给 UI」这条没做。契约上 `unified.admin.qq` 已经统一是字符串（`normalizeAdmin` 里 `String(...)`），`qq.ownerQQ` 却保持原样 —— 一个回包里两套口径。
- **爆炸半径**：1 个进程（插件宿主）× 读者 = 设置页若干卡片 + 冒烟测试 + 若干工具脚本；静默（3 分）——不报错、不丢数据，但会让「一致性告警」失真。不碰用户数据、不碰密钥、不花钱。
- **取舍**：
  - A（选）：**在读边界收敛**——`readQqConfig()` 里把 `ownerQQ` 归一成数字串（与 `normalizeQqConfig` 用同一个 helper）。收益：一处改完，`/config`、`/overview`、所有读配置的插件侧代码同时拿到字符串；不碰 bridge 内部（`normalizeOwnerQQ` 仍返回 Number，桥接里 `String(cfg.ownerQQ)` 的比较逻辑一个字不用改）。
  - B：改测试用 `String()` 比较。成本最低，但把不一致留在契约里，下一个人写严格比较还会踩。
  - C：改 `normalizeOwnerQQ` 返回字符串。动的是桥接核心身份比较（`key === \`private:${cfg.ownerQQ}\``、`deny.users.map(String).includes(...)`、控制台白名单回写），收益不比 A 高，风险大一截。
- **生效与重启**：`store.js` 在插件宿主进程里被 `lib/index.js` 等直接 import，改完要**插件关开重载**（`plugin_manager set_plugin include:coreecho`）；桥接子进程也读同一份配置但走自己的 `normalizeOwnerQQ`，不受影响、不必重启。

## 修法

- 改了什么：
  ```js
  // plugins/coreecho/lib/store.js
  // ownerQQ 是 QQ 号（标识符），统一收敛成数字串；空值保持 null。
  // 读（readQqConfig）与写（normalizeQqConfig）必须用同一条规则：文件里手写成数字
  // 2021116102 时，/config 会同时返回 qq.ownerQQ（数字）和 unified.admin.qq（字符串），
  // 同一个人变成两个值，设置页的「管理员没对齐」判定与装配级冒烟都会误报。
  function normalizeOwnerQQValue(value) {
    return value == null || value === '' ? null : normalizeIdList([value])[0] ?? null;
  }

  export function readQqConfig() {
    const defaults = exampleDefaults();
    const user = readJson(QQ_CONFIG, {}) ?? {};
    const config = deepMerge(defaults, user);
    // 只收敛类型，不改值：让「读给 UI」的口径与 normalizeQqConfig 的落盘口径一致。
    if ('ownerQQ' in config) config.ownerQQ = normalizeOwnerQQValue(config.ownerQQ);
    return { config, hasUserFile: Object.keys(user).length > 0 };
  }
  ```
  并把 `normalizeQqConfig` 里原来那行三元表达式换成同一个 helper（读写同一条规则，避免以后只改一边）。
- 为什么选这个方案：见上面「取舍 A」。`normalizeIdList` 已经会做「转字符串 + 只留纯数字」，复用它不引入新的归一规则；`'ownerQQ' in config` 保证「配置里根本没有这个键」时不会被塞进一个 `null`（避免改变 `readQqConfig` 对缺省键的语义）。
- 回滚方式：`git revert <commit>` 即可；改动是纯读侧归一，回滚后行为与 `d8fc478` 完全一致。

## 验证

- 自动化：
  - `node plugins/coreecho/scripts/test-host-smoke.mjs` → **SMOKE OK**（修前：`管理员 QQ 与 config.json ownerQQ 没对齐`）。
  - `node plugins/coreecho/scripts/test-admin-config-api.mjs` → **admin config API tests OK**；新增两条断言（`typeof before.data.qq.ownerQQ === 'string'`、`qq.ownerQQ === unified.admin.qq`）。
  - `npm run test:audit` → **155/180**，与 `d8fc478` 基线一致（25 个既有失败，新增 0）。
  - `node plugins/coreecho/scripts/test-memory-card-api.mjs` 仍红（`缺少全量卡 JSONL`），已用 `git stash` 往返确认**基线同样红**，与本轮无关。
- 失败路径：如果哪天又有人在 `readQqConfig` 之后把 `ownerQQ` 改回数字，`test-admin-config-api.mjs` 的 `typeof ... === 'string'` 会立刻报「qq.ownerQQ 必须收敛成数字串」，不用再靠冒烟脚本才发现。
- 手工/集成验证：真实配置（`config.json` 里 `"ownerQQ": 2021116102` 数字）+ mock ctx 装配宿主后 `GET /config`，回包 `qq.ownerQQ === '2021116102'`、`unified.admin.qq === '2021116102'`，两者严格相等。
- 没验证到的部分：设置页 UI 未在浏览器里点开确认（`/config` 的消费者已按字符串处理，风险低）；线上插件宿主未重载（本轮只跑离线测试）。

## 遗留 / 后续

- 已补（本轮一起做）：`plugins/coreecho/scripts/` 下的测试**原本不在 `npm run test:audit` 的清单里**，`test-host-smoke.mjs` 这类装配级冒烟长期无人跑——这正是本条能潜伏这么久的原因。已把 `test-host-smoke.mjs` 与 `test-admin-config-api.mjs` 挂进 `scripts/test-audit.mjs`（清单支持 `../plugins/...` 相对路径），audit 从 180 → **182 个脚本**，仍是 25 个既有失败（新增 0）。
- 仍未修：`plugins/coreecho/scripts/test-memory-card-api.mjs` 红在 `缺少全量卡 JSONL`（`:56`），`git stash` 往返确认基线同样红——插件侧 `lib/memory-card.js` 已不自己写全量 JSONL（改由核心 `saveMemoryCardOutputs` 写），测试断言过期。修好后再挂进 audit。
- 需要改的文档：`docs/PITFALLS.md` 可以补一条「标识符读侧也要归一：一个回包里同一个身份不能出现两种类型」。
