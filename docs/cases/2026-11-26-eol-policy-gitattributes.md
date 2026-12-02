# 行尾与二进制判定跟着系统配置跑：加 .gitattributes，把 6 个真文本文件从「假二进制」里救回来

> 2026-11-26 · 配套改动：仓库根 `.gitattributes`、`scripts/test-eol-policy.mjs`、
> `scripts/test-audit.mjs`（挂新测试）、`package.json`（加 `test:eol`）、
> 6 个文件去掉孤立 CR。

## 现象

- 用户看到什么（原话尽量保留）：「已重启」——即上一轮 QQ/B站 拆分实装完成后，用户重启 DSH 确认运行态，
  然后指向报告里遗留的 `.gitattributes` 隐患段：「建议清理 / 做」（m01207），
  要求把仓库的行尾/二进制策略从「看机器的 git 配置」改成「仓库自己说了算」。
- 复现步骤：
  1. `git config --local --get core.autocrlf` → 空；`git config --global --get core.autocrlf` → 空；
     但 `C:/Users/Muxi/AppData/Local/Programs/MinGit/etc/gitconfig` 里写着 `core.autocrlf=true`
     ——**系统级**配置，仓库级查不到，所以「仓库里什么都没配」≠「行尾行为确定了」。
  2. 仓库根**没有** `.gitattributes`（`Test-Path` = False；全仓只有 `node_modules/fast-uri/.gitattributes`）。
  3. `git ls-files --eol` 全量（1070 文件）：944 个 `i/lf w/crlf`、61 个 `i/lf w/lf`、
     54 个 `i/-text w/-text`、10 个 `i/lf w/mixed`、1 个 `i/none w/none`。
  4. 那 54 个 `-text` 里有 **6 个是真文本**：`plugins/coreecho/lib/align.js` 与
     `plugins/coreecho/client-src/tabs/{AdvancedTab,AlignTab,CharactersTab,DiagnosticsTab,ExtensionsTab}.js`。
     它们 NUL 字节数为 0，却被 git 判成二进制。
- 影响面：
  - **假 diff**：每次 `git clone` / `git worktree add` 都把文本检出成 CRLF，索引里是 LF。
    2026-11-26 QQ/B站 拆分实装时，跨工作树做字节级同步 → **82 个假 changed + 6 个假 new**，
    只能靠逐文件「去 `\r` 再比 UTF-8 归一化」才排掉真伪。
  - **发布清单失配**：`scripts/release-manifest.mjs` 的 sha256 必须等于 git blob 的字节。
    文件一旦以 CRLF 入库，用户下载到的字节与清单哈希就对不上 → 更新包永远校验失败
    （同 PITFALLS「清单哈希取自工作目录」那条的根因链）。
  - **静默 diff**：被误判二进制的文件，`git diff` 只显示 `Binary files differ`，
    改了什么看不见——正好是这次那 6 个文件（含 `align.js` 里混进注释的 `CRCRLF`）。
  - 数据/密钥/花钱：**不碰**用户数据与密钥，纯仓库治理。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11；DSH Web GUI `http://127.0.0.1:57574`；Git 2.56.0.windows.4（MinGit） |
| CoreEcho 版本 | `main` = `4c4a9f9`（QQ/B站 拆成可开关功能扩展后的合并点）；插件版本 1.0.0 |
| 安装方式 | git + junction：`C:\Users\Muxi\.dsh\plugins\coreecho` → `C:\Users\Muxi\coreecho\plugins\coreecho` |
| 其它相关版本 | 系统级 gitconfig：`C:/Users/Muxi/AppData/Local/Programs/MinGit/etc/gitconfig`（`core.autocrlf=true`） |

## 根因

- 代码位置（文件:行）：
  - 仓库根**缺** `.gitattributes`（唯一根因配置项）。
  - `plugins/coreecho/lib/align.js:390`：`...state.links.filter((l) => l.identities.tieba).length,\r\r\n    },`
    ——**多了一个 CR**（CRCRLF），第 18267 字节处。
  - `plugins/coreecho/client-src/tabs/AdvancedTab.js:48`、`AlignTab.js:139`、
    `CharactersTab.js:129`、`DiagnosticsTab.js:219`、`ExtensionsTab.js:71`：文件结尾各多一个 CR
    （形如 `...)));\r\n}\r`）。
- 问题链条（为什么会导致上面的现象）：
  1. 没有 `.gitattributes` → 行尾转换行为完全由 `core.autocrlf` 决定，而它是**系统级**配置：
     同一个仓库在不同机器/不同 git 安装上检出结果不同。
  2. git 判断「文本 or 二进制」的启发式里，**内容中出现孤立 CR（CR 后面不是 LF）就整文件判二进制**
     （`convert.c` 的 CRLF_AUTO 路径）。这是 git 2.56.0.windows.4 的实测行为。
  3. 一旦判成 `-text`，git **拒绝任何行尾规范化**：不转 LF、不做 CRLF→LF，`git diff` 也只报
     `Binary files differ`。
  4. 于是「一个多余的 CR」把 6 个真文本文件永久钉在「二进制」状态里；而 `text=auto` 的兜底规则
     **救不了它们**——`auto` 走的就是上面那套自动探测（实测：加 `* text=auto eol=lf` 后这 6 个文件
     仍然是 `i/-text`）。
- 为什么之前没发现（测试盲区 / 只在开发机验证过 / 自测绕过了某条路径）：
  - 仓库从来没有 `.gitattributes`，也就没有任何「行尾应该是 LF」的可执行断言；
    所有测试都在**已经检出好的工作区**里跑，只看功能，不看字节形态。
  - 开发机（Windows + MinGit + autocrlf=true）恰好是「一切看起来正常」的那台机器：
    文本自动变 CRLF、二进制自动识别，diff 也没有异常。
  - 真正暴露问题的是**跨工作树字节级比对**（QQ/B站 拆分实装）——这是开发机单工作区永远不会遇到的路径。

## 完整逻辑（给用户看的那一遍）

- **链路**：
  - 写侧：编辑器/脚本写文件 → git `add` 时做 clean 转换（CRLF→LF，或判定二进制后原样入库）→ **索引 blob**。
  - 读侧：`clone` / `worktree add` / `checkout` 时按属性做 checkout 转换 → **工作区文件**。
  - 发布侧：`scripts/release-manifest.mjs` 用 `git ls-tree` + `git cat-file --batch` 读**索引 blob 字节**算 sha256
    → 写 `release/install-manifest.json` → 用户下载更新包时按这份清单校验。
  - 读这三个字节（工作区字节 ≠ 索引字节 ≠ 用户手上的字节）的人：
    ①跨工作树同步/备份；②发布清单校验；③`git diff` 的人工审查。
- **机制**：git 的行尾策略有三个来源，优先级 **`.gitattributes` 属性 > `core.eol`/`core.autocrlf` 配置 > 探测**。
  本仓库原来只有第二层（而且第二层是系统级的），所以「换个机器行为就变」。
  属性一旦写死，转换就不再依赖任何机器配置：文本入库存 LF、检出也用 LF，跨平台跨工作树字节一致。
- **爆炸半径**：进程数 0（纯仓库治理，不改任何运行时代码）× 读者数 3（同步 / 发布校验 / diff 审查）
  × 静默=3 → **9 分**；不碰用户数据、不碰密钥、不花钱。
- **取舍**：
  - 路线 A「只加 `.gitattributes`」——**不够**：实测 `* text=auto eol=lf` 对那 6 个文件依然判二进制，
    必须**显式**写 `text` 属性（`*.<ext> text eol=lf`）才能强制转换；而且显式 `text` 也只是
    「转换 CRLF→LF」，孤立 CR 仍留在 blob 里（实测 blob 内 CRLF=1）→ 文件仍是混合行尾。
  - 路线 B「显式 text 属性 + 修掉孤立 CR」——**选这条**。孤立 CR 本身就是内容 bug
    （`align.js` 的 `CRCRLF`、5 个 tab 文件结尾多出的 CR），修它既是内容修复也是格式修复。
  - 路线 C「改系统 gitconfig 关掉 autocrlf」——**没选**：只影响这台机器，别人克隆还是老样子；
    而且仓库根多一份 `*.bat` 的 CRLF 需求，系统级开关表达不了「批处理要 CRLF、其它要 LF」。
- **生效与重启**：仓库级属性，**不需要重启任何进程**；下一次 checkout / clone 生效。
  已有工作区要重新检出（`git checkout-index -f -a` 或重新 clone）才会拿到 LF 形态。

## 修法

- 改了什么（关键片段）：
  1. **新增仓库根 `.gitattributes`**（80 行，含背景注释）：
     ```gitattributes
     * text=auto eol=lf                 # 兜底：未列出的文件按文本、统一 LF
     *.js    text eol=lf                # 显式 text：防止 lone CR 之类的内容再触发二进制误判
     *.mjs   text eol=lf
     ...（.cjs/.ts/.md/.json/.jsonl/.yml/.yaml/.txt/.html/.css/.svg/.py/.ps1）
     *.bat   text eol=crlf              # Windows 批处理：cmd.exe 不可靠处理 LF-only 的 .bat
     *.cmd   text eol=crlf
     *.png   binary                     # 二进制：显式声明，永不转换
     ...（.jpg/.jpeg/.gif/.webp/.ico/.bmp/.woff/.woff2/.ttf/.otf/.eot/.mp3/.wav/.ogg/.mp4/
         .webm/.mov/.zip/.gz/.7z/.rar/.exe/.dll/.so/.dylib/.pdf/.pptx/.docx/.xlsx/.pyc/.db/
         .sqlite/.sqlite3）
     ```
  2. **修掉 6 个文件的孤立 CR**（`\r(?!\n)` → 删除，随后 `\r\n` → `\n`，全文件统一 LF）：
     `plugins/coreecho/lib/align.js`（1 处，第 390 行 `CRCRLF`）、
     `plugins/coreecho/client-src/tabs/{AdvancedTab,AlignTab,CharactersTab,DiagnosticsTab,ExtensionsTab}.js`
     （各 1 处，文件结尾多出的 CR）。
  3. **`git add --renormalize .`**：把索引里 1070 个文件的行尾统一按新属性重写
     （6 个文件 1296 增 / 1296 删 = 整文件 CRLF→LF 重写）。
  4. **新增 `scripts/test-eol-policy.mjs`**（机械守卫，已挂进 `scripts/test-audit.mjs`，
     `package.json` 加 `test:eol`）：
     - `.gitattributes` 存在且含三件套 + 有 binary 声明；
     - `git ls-files --eol -z`：声明二进制的扩展名必须 `i/-text`，其余必须 `i/lf`
       （空文件 `i/none` 放行）；
     - `git ls-files -s -z` + `git cat-file --batch` 取回所有 blob 字节，
       扫描**文本 blob 里的孤立 CR 必须为 0**；
     - `git check-attr text eol` 抽样：`.js` → text=set/eol=lf、`.bat` → text=set/eol=crlf、
       `.png` → text=unset；
     - 曾被误判二进制的 6 个文件必须已经是 `i/lf`。
- 为什么选这个方案（有没有更简单的？为什么没选）：
  - 只加 `.gitattributes` 不够（路线 A 已实测证伪）；只改系统 gitconfig 不可移植（路线 C）。
  - 属性必须**显式 `text`**：`text=auto` 仍然走自动探测，仍然会被孤立 CR 骗。
  - `*.bat` / `*.cmd` 单独定 CRLF：cmd.exe 对 LF-only 的 .bat 的多行/`label` 处理不可靠，
    这条不能跟其它文本统一。
- 回滚方式：
  - 纯仓库治理，`git revert <commit>` 即可（回滚后行尾行为退回系统配置）。
  - 若只想临时关掉某条规则，改 `.gitattributes` 后 `git add --renormalize .` 重新入库。

## 验证

- 自动化：
  - `node scripts/test-eol-policy.mjs` → **8 passed**（exit 0）。
  - `git ls-files --eol` 全量（1070）：1015 `lf/crlf`（index LF / 工作区 CRLF，工作区还没重新检出）、
    6 `lf/lf`、1 `none/none`（空文件）、**48 `-text/-text`**（= 29 png + 15 pptx + 4 pyc，全是真二进制）。
    原本 6 个「假二进制」文本文件已全部变 `i/lf w/lf attr/text eol=lf`。
  - `git check-attr text eol diff --`：`lib/align.js` → text: set / eol: lf；
    `docs/ui-qq.png` → text: unset / diff: unset；`restart.bat` → text: set / eol: crlf。
  - `npm run test:audit` → 与基线 **161/185** 逐项一致（新增失败 0；详见「没验证到的部分」）。
- 失败路径（用户看到什么 / 下一步 / 失败分支断言）：
  - 负向实测：往索引塞一个含孤立 CR 的 `scratch-eol-probe.js`，测试立刻红并同时指出
    **两条**证据——
    `scratch-eol-probe.js：索引 EOL 是 i/-text（必须是 i/lf）` 与
    `scratch-eol-probe.js（第 25 字节处有孤立 CR）`——exit 1。清理后即恢复绿。
    这就是「失败可见且可行动」的证明：报错直接给出文件名、字节位置与后果。
- 手工/集成验证（贴关键输出）：
  - `git checkout -- plugins/coreecho/docs/ui-qq.png` 后与 HEAD blob **逐字节相同**（285438B）
    → 确认**二进制不会被转换**（早前「autocrlf 压坏 PNG」的说法已被证伪；那次 PNG 变 105533B 的真因是
    `plugins/coreecho/scripts/ui-tabs.mjs`（`:14` `OUT_DIR = path.join(import.meta.dirname,'..','docs')`、`:90`
    写 `ui-${id}.png`）跑测试时重新截图覆盖）。
  - 跨工作树假 diff 源头被掐断：新 worktree 检出后文本文件统一 LF，字节级比对不再需要「去 `\r` 归一化」。
- 没验证到的部分（老实写）：
  - **main 工作区当前仍是 CRLF 形态**（1015 个 `w/crlf`）：`.gitattributes` 提交后需要重新检出
    （`git checkout-index -f -a`）或重新 clone，工作区字节才会变成 LF。本轮已在合并步骤处理，
    但**在合并前**本仓库的 main 工作区仍是旧形态。
  - 没有在**另一台机器/另一个 git 版本**上验证 `.gitattributes` 的解析差异
    （git 2.56.0.windows.4 是唯一实测版本；老版本 git 的属性解析行为未测）。
  - `*.bat` 的 CRLF 只做了属性层断言（`git check-attr` = crlf），**没有实机双击运行**验证 cmd.exe 行为。
  - `npm run test:audit` 的 24 个失败是**改动前就存在的基线失败**（与本次改动逐项比对相同），
    不是「全部通过」。

## 遗留 / 后续

- 需要补的测试：
  - 若以后新增二进制文件类型（例如 `.mp4` 之外的新容器格式），必须同步在 `.gitattributes` 补
    `binary` 声明——`test-eol-policy.mjs` 会把它顶红（未声明二进制 → 索引不是 `i/lf`）。
  - `scripts/test-eol-policy.mjs` 目前只校验**索引**；若要连「工作区字节形态」也钉住，
    可再加一条「工作区文本文件不含孤立 CR」的断言（本轮未加，因为工作区 CRLF 是正常检出形态）。
- 需要改的文档：
  - `docs/RELEASE-QUEUE.md` 已追加本批次交接块。
  - `docs/PITFALLS.md` 已追加「孤立 CR → git 判二进制」条目，与「清单哈希取自工作目录」那条串成同一条根因链。
