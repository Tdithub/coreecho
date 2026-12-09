// [localpatch:rev-merge-driver] 一键给当前 clone 装 rev 冲突自动消解驱动。
// 每个 clone 各跑一次（git 的 merge driver 是本地配置，不随仓库走）。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const driver = path.join(ROOT, 'scripts', 'rev-merge-driver.mjs');
try {
  execFileSync('git', ['config', 'merge.revfix.name', 'rev-only conflict resolver'], { cwd: ROOT });
  execFileSync('git', ['config', 'merge.revfix.driver', `"${process.execPath}" "${driver}" %O %A %B`], { cwd: ROOT });
  console.log('✅ 已装上 revfix 合并驱动（只消解「仅差 rev 号」的冲突，实质冲突仍留给你看）');
  console.log('   验证：git config --get merge.revfix.driver');
  console.log('   生效范围：.gitattributes 里标了 merge=revfix 的文件（目前 *.js / *.mjs / *.json）');
} catch (err) {
  console.error(`❌ 安装失败：${err?.message ?? err}`);
  process.exit(1);
}
