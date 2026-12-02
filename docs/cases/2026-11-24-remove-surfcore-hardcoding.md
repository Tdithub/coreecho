# Case：路线 C 去 surfcore 硬编码——obs 收编 + 路径清理

- 日期：2026-11-24
- 版本：待发布

## 现象

用户发起「路线 C：去 surfcore / 开箱独立」立项（前序 Stage C runtime 外壳已 `git revert` 回滚，commit `de4513d`）。目标：让 coreecho 不依赖任何 surfcore 历史路径，全新 clone 不开 junction 也能跑。

勘测发现一个**唯一阻断开箱的硬 bug**：`src/bridge.js:9` 顶层 `import ... from 'file:///C:/Users/Muxi/.dsh/coreecho/scripts/ops/obs.mjs'`——这个 obs.mjs 不在仓库里（git 无 scripts/ops），只活在 `~/.dsh/coreecho/scripts/ops/obs.mjs`（junction → surfcore 实体）。换台机器 / 全新 clone 直接 `ERR_MODULE_NOT_FOUND`，进程起不来。另有 4 处 surfcore 字面（兼容注释 / 脚本默认值）+ 2 处 bridge 本机路径兜底。

## 环境

- 主干 `C:\Users\Muxi\coreecho`，HEAD `de4513d`（Stage C 已回滚），回灌前工作区干净。
- 沙盒 `C:\Users\Muxi\Documents\deepseek-harness\default-workspace\coreecho-sandbox`。
- `~/.dsh/coreecho` = junction → `~/.dsh/surfcore` 实体（历史布局，本立项不动）。
- obs 原实现：`C:\Users\Muxi\.dsh\surfcore\scripts\ops\obs.mjs`，2087B / 50 行，`STATE_DIR` 硬编码 `C:/Users/Muxi/surfcore/state`。线上 `events.jsonl` 正写在那里（1.2MB，当天还在写）。

## 根因

「抽离 core」的 Stage A/B 把 21 模块搬进 `core/`、插件 import 收口门面，都是纯重构、零 surfcore 依赖——但没人查仓库里有没有**指向仓库外的绝对路径**。桥接入口 `bridge.js` 顶部那句 `file:///` import 是历史 localpatch，把进程焊死在本机 junction 目录上。这是「开箱跑」的硬阻断，与 core 抽离没关系，需要单独立项清掉。

surfcore 字面残留里只有 `import-legacy-memory.mjs:42` 的默认值是真依赖（可 argv 覆盖）；`voice-packs.js` 旧路径 push、`paths.js` 旧 env 名是老用户兼容，应保留；`memory-card.js` 两处是注释。junction 本身是磁盘布局，不是代码。

## 完整逻辑（给用户看的那一遍）

1. **先分清三个层次**：代码 surfcore 字面 / 磁盘 junction / 硬编码绝对路径。只有第三层的 `bridge.js:9` 真阻断；junction 是用户态迁移、无代码收益；字面大多是兼容。
2. **obs 收编**：把仓库外那份 50 行被动日志模块复制成 `src/ops-log.js`，`tap/recent/summary` 逐行照搬（含 classify 正则顺序、写失败全吞），只改落点：`OBS_STATE_DIR || 仓库根/state`，与 bridge 自己的 `STATE_DIR` 同源。`bridge.js:9` 改相对 import（带同 rev 保单实例）。
3. **路径兜底**：`bridge.js:244,321` 的 `USERPROFILE || 'C:/Users/Muxi'` → `os.homedir()`（os 已 import）。
4. **脚本默认值**：`import-legacy-memory.mjs` + 4 个 `dryrun-*.mjs` 的本机绝对路径默认值 → `path.join(os.homedir(), '.dsh', 'coreecho', ...)`，argv/flag 覆盖能力不变。
5. **注释清理**：`lib/memory-card.js:40,46` 注释里的 surfcore 措辞改 coreecho；`voice-packs.js` 兼容 push 与 `paths.js` 旧 env 名按方案保留（注释说明为何留）。
6. **不做的**：junction 目录 rename（用户态，单列遗留）；删 core/（Stage A/B 成果保留）。

## 修法

改动 9 文件（沙盒写完 SHA256 校验回灌主干）：

| 文件 | 改动 |
|---|---|
| `src/ops-log.js`（新） | 仓库内 obs 实现，落点 env/仓库根，API 逐行等价 |
| `src/bridge.js` | `:9` import 改 `./ops-log.js?rev=...`；`:244,321` 兜底改 `os.homedir()` |
| `plugins/coreecho/lib/memory-card.js` | `:40,46` 注释 surfcore→coreecho |
| `scripts/import-legacy-memory.mjs` | 默认值改 `os.homedir()` 拼路径 + import os |
| `scripts/dryrun-forgetting.mjs` / `-live.mjs` / `dryrun-core-e2e.mjs` / `dryrun-core-terminal.mjs` | 默认值改 `os.homedir()` 拼路径 + import path/os |
| `scripts/test-ops-log.mjs`（新） | 6 项 obs 行为测试（落点走 env / 分类计数 / recent 语义 / JSONL 落盘 / 写失败全吞 / 无本机硬编码） |

## 验证

**沙盒**：
- `node --check` 7 个改动文件全过；
- `test-ops-log` 6/6 全过；
- `test-core-boundary` 8 节 / `test-core-rev-sync` 5 节 / `test-memory-card` / `test-core-terminal` / `test-core-line` 全绿；
- E1 残留扫描：代码与脚本里真硬编码（import 路径、路径默认值）清零，仅剩注释 / 测试 fixture 的说明性字面。

**实测（主干）**：
- `node --check` 7 文件 + `test-ops-log` 6/6 全过；
- `test-audit` 改后 **155/180 = 25 失败**；stash 往返跑基线 = **155/180 = 25 失败**；集合差 **NEW=0 / FIXED=0**，零回归；
- obs 行为等价：tap 六类分类计数、wake 先于 guard 的既有顺序、recent 上限、JSONL 轮转字段、写失败吞异常，全部实测通过。
- 桥接进程未重启（沿用既定节奏，等用户决定何时重启/关开插件才加载新代码）。

## 遗留 / 后续

- **junction 迁移**（`~/.dsh/coreecho` → 真 coreecho 目录）未纳入，用户 m00950 拍板不做，单列为磁盘层遗留。
- `voice-packs.js:158,159` 旧 surfcore 路径 push、`paths.js:35` 旧 env 名 `QQBILI_QQBOT_ROOT`：老用户兼容，按方案保留。
- `test-audit` 仍有 25 个既有失败（与路线 C 无关，全是读 bridge/plugins 的 HEAD 旧债：admin-gentle-ux / bili-interact / context-snapshot / ... / voice-system）。
- 线上 obs 历史 `events.jsonl` 仍在 `C:/Users/Muxi/surfcore/state`，新代码落点改到仓库 `state/`；旧文件不删（数据无害），两处独立存在。
- 提交前需确认 case 文档登记 + 显式 git add 9 文件（避免误纳入无关改动）。
