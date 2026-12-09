// [localpatch:rev-merge-driver] rev 冲突自动消解（2026-12-09 用户选 A 方案）
//
// 问题：全仓 117 个文件带 `?rev=...`，每次 rebase 到对方分支就全文件冲突。
//   而其中 **绝大多数冲突块只差一个 rev 号**，实质代码相同——纯机械劳动 +
//   手滑风险（我们踩过 checkout --ours 把整份文件的实质改动冲掉）。
//
// 为什么不用 git 的 union 合并：union 会把两边不同的行**都保留**，
//   `import a from './x.js?rev=v8'` 与 `?rev=v9` 并存 → 重复 import → 语法错。
//
// 本驱动只做一件事：**如果冲突块两侧去掉 rev 号后完全相同，就取一侧（默认 ours）**，
//   否则原样保留冲突标记，交给人工判断（实质改动绝不被吞）。
//
// 用法（每个 clone 各配一次）：
//   node scripts/setup-git-merge-driver.mjs
// 之后 .gitattributes 里的 `merge=revfix` 生效；没配的 clone 退回 git 默认合并（安全）。
import fs from 'node:fs';
import path from 'node:path';

const REV_RE = /\?rev=[A-Za-z0-9._-]*/g;
const strip = (s) => String(s ?? '').replace(REV_RE, '?rev=');

/**
 * 消解只差 rev 的冲突块。纯函数，便于测试。
 * @param {string} text 含冲突标记的合并结果
 * @param {'ours'|'theirs'} pick 相同内容时取哪一侧
 * @returns {{ text: string, resolved: number, left: number }}
 */
export function resolveRevConflicts(text, pick = 'ours') {
  const src = String(text ?? '');
  let resolved = 0;
  let left = 0;
  const out = src.replace(
    /<<<<<<< [^\n]*\n([\s\S]*?)=======\n([\s\S]*?)>>>>>>> [^\n]*\n/g,
    (whole, ours, theirs) => {
      // 只差 rev：去掉 rev 号后逐字相同
      if (strip(ours) === strip(theirs)) {
        resolved += 1;
        return pick === 'theirs' ? theirs : ours;
      }
      left += 1;
      return whole; // 实质冲突：保留标记，交给人
    },
  );
  return { text: out, resolved, left };
}

// CLI：git merge driver 调用约定  %O=base %A=ours %B=theirs
// 用 basename 精确比对：测试文件 test-rev-merge-driver.mjs 也以该串结尾，
// 用 endsWith 会在 import 时误跑 CLI 分支（2026-12-09 踩到，一分钟排查）。
if (process.argv[1] && path.basename(process.argv[1]) === 'rev-merge-driver.mjs') {
  const [, , , aPath, bPath] = process.argv; // %O 不用
  try {
    const ours = fs.readFileSync(aPath, 'utf8');
    const theirs = bPath ? fs.readFileSync(bPath, 'utf8') : '';
    // 先让 git 正常合并出冲突标记，再消解 rev
    const { execFileSync } = await import('node:child_process');
    const basePath = process.argv[2];
    let merged;
    try {
      merged = execFileSync('git', ['merge-file', '-p', aPath, basePath, bPath], { encoding: 'utf8' });
    } catch (e) {
      merged = String(e.stdout ?? ''); // merge-file 有冲突时退出码非 0，但 stdout 是合并结果
    }
    const { text, resolved, left } = resolveRevConflicts(merged, 'ours');
    fs.writeFileSync(aPath, text);
    if (resolved) console.error(`[revfix] 自动消解 ${resolved} 个 rev 差异${left ? `，保留 ${left} 个实质冲突` : ''}`);
    process.exit(left ? 1 : 0);
  } catch (err) {
    console.error(`[revfix] 驱动失败，退回默认合并：${err?.message ?? err}`);
    process.exit(1);
  }
}
