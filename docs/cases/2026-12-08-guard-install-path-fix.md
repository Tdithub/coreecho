# 护栏补丁安装器：EXE 路径写死旧目录，冒烟必失败

- 时间：2026-12-08 16:04
- 分支：`main`
- 涉及文件：`scripts/install-session-guard.mjs`

## 一、现象

DSH 0.2.2-rc.5 的 app.asar 处于 `unpatched`。准备重打补丁时发现：安装器的冒烟测试
`spawnSync(EXE, …)` 里 `EXE = 'D:\\deepseek\\DeepSeek Harness.exe'` 已不存在
（官方包 2026-12-05 搬到 `D:\\软件\\deepseek`），换入后冒烟必然失败 → 自动回滚，
看起来像「补丁装了但没生效」。

## 二、根因

`patch-dsh-session-guard.mjs` 在 2026-12-05 已改成「候选路径取第一个存在的 asar」，
但 `install-session-guard.mjs` 的 EXE 常量和冒烟读取路径没跟着改；
两者共用 asar 路径、不共用 exe 路径，属于单点遗漏。

## 三、修法

1. `EXE` 改为候选列表取第一个存在的（新目录优先，旧目录兼容）。
2. 冒烟读取路径由写死的 `D:/deepseek/...` 改为 `ASAR_DEFAULT` 转 POSIX 分隔符，
   以后装到哪都不会错。

## 四、验证

```text
node scripts/install-session-guard.mjs --prepare
  → 已预生成补丁副本 D:\软件\deepseek\resources\app.asar.guarded
node scripts/install-session-guard.mjs --status
  → { "asar": "unpatched", "guarded": true, "running": true, meta.sourceSize: 209083008 }
```

真换入由计划任务 `DshSessionGuard`（16:05 起守候）在 DSH 退出后执行；冒烟成功才保留，
失败自动换回原 asar。

## 四之一、第二次踩坑：守候把常驻 embedding 服务当成 DSH 本体（2026-12-08 16:25）

第一轮守候跑了 18 分钟、用户重启 DSH 后 asar 仍是 `unpatched`。原因不是换入失败，是
**守候根本没触发**：`dshRunning()` 用 `tasklist /FI "IMAGENAME eq DeepSeek Harness.exe"`，
而本机常驻一个用 DSH exe 跑 embedding 服务的进程
（`"D:\软件\deepseek\DeepSeek Harness.exe" C:\Users\Muxi\.dsh\coreecho\embedding-packs\runtime\service.mjs`，
PID 55284，2026-12-08 03:58 起一直活着），映像名相同 → 判定「DSH 永远在运行」，
`quietTicks` 永远清零，既不换入也不报错。

修法：主进程判据改成「有不带 `--type=`、且不是 `embedding-packs` 的 DeepSeek Harness.exe 进程」。
查询失败时保守返回「在运行」，宁可晚打也不在 App 运行时换 asar。

## 四之二、第三次踩坑：冒烟判据写死旧 package.json 前缀（2026-12-08 16:29）

第二轮守候真的换入了（日志 4 次「冒烟失败 → 回滚」，说明改名/换入链路本身没问题），
但冒烟检查的是 `package.json` 前 12 个字节等于 `@deepseek-ai`。0.2.2 的 package.json 是
格式化 JSON，前 12 字节是 `{\n  "name": `，于是**合法的补丁被连续回滚 4 次**。

修法：冒烟改为 JSON.parse 后看 `name`，并读取补丁目标文件确认 `cwd mismatch` 已落地；
失败日志补上 stdout（旧日志只有 exit/stderr，exit=0、stdout 为空时看不出原因）。

## 五、实装结果（2026-12-08 16:33，用户第三次重启）

守候 16:32 起岗，16:33:46 换入成功、冒烟通过并自清计划任务：

```text
[08:33:46.009Z] 补丁已换入（原文件：D:\软件\deepseek\resources\app.asar.old-2026-12-08T08-33-45-920Z），冒烟通过。下次启动 DSH 生效。
[08:33:46.027Z] 清理计划任务 DshSessionGuard：exit=0
```

`node scripts/patch-dsh-session-guard.mjs --check` → `patched`。用户 16:50 重启后，
运行中的 DSH 加载的就是补丁后的 asar（`cwd mismatch` 分支已生效：cwd 与日志
header 不一致的坏文件会被跳过并隔离，不再让整个 workspace 服务起不来）。

注意：`.guarded` 副本已被换入消耗（不存在了）；下次升级覆盖后要重新 `--prepare`。

## 五、回滚

只改了脚本常量，revert 即可；不涉及 app.asar 本身（换入由 --watch 独立执行，
备份为 `app.asar.old-<ts>`）。
