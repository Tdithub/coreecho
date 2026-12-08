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

## 五、回滚

只改了脚本常量，revert 即可；不涉及 app.asar 本身（换入由 --watch 独立执行，
备份为 `app.asar.old-<ts>`）。
