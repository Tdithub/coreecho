// [localpatch:cases-index] docs/cases 索引守卫（2026-12-09）
// 规矩（docs/cases/README.md 明写）：「修完一个 bug，必须写一份 case 记录并在此登记」。
// 实际：2026-12-09 审计发现 12 月的 99 份文档里有 23 份没登记 —— 下次遇到相似现象搜不到。
// 用法：
//   node scripts/cases-index-check.mjs         只检查（退出码 1 = 有未登记）
//   node scripts/cases-index-check.mjs --fix   把未登记的自动补进表格（标题取自文件首个标题）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CASES = path.join(ROOT, 'docs', 'cases');
const README = path.join(CASES, 'README.md');

const files = fs.readdirSync(CASES).filter((f) => f.endsWith('.md') && f !== 'README.md' && !f.startsWith('_'));
const readme = fs.readFileSync(README, 'utf8');

/** 只认表格里的 markdown 链接（README 里正文提到文件名不算登记）。 */
const registered = new Set();
for (const m of readme.matchAll(/\]\(([^)]+\.md)\)/g)) registered.add(path.basename(m[1]));

const missing = files.filter((f) => !registered.has(f)).sort();

function metaOf(file) {
  const s = fs.readFileSync(path.join(CASES, file), 'utf8');
  const title = (s.match(/^#\s+(.+)$/m)?.[1] ?? file.replace(/\.md$/, '')).trim();
  const dateM = file.match(/^(\d{4}-\d{2}-\d{2})/);
  // 一句话：摘要块里第一段非标题文字，截 70 字
  const body = s.split('\n').map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('>') && !l.startsWith('|') && !l.startsWith('```'));
  const one = (body[0] ?? '').replace(/[|\n]/g, ' ').slice(0, 70);
  return { title, date: dateM ? dateM[1] : '', one };
}

if (!missing.length) {
  console.log(`✅ docs/cases 索引完整：${files.length} 份全部已登记`);
  process.exit(0);
}

if (!process.argv.includes('--fix')) {
  console.log(`❌ ${missing.length}/${files.length} 份 case 没在 README 索引里登记：`);
  for (const f of missing.slice(0, 12)) console.log(`  · ${f}`);
  if (missing.length > 12) console.log(`  … 另 ${missing.length - 12} 份`);
  console.log('修法：node scripts/cases-index-check.mjs --fix（自动补行；补完请人工改「一句话」）');
  process.exit(1);
}

// --fix：插在表格分隔行之后（新条目在上）
const rows = missing
  .map((f) => ({ f, ...metaOf(f) }))
  .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  .map(({ f, title, date, one }) => `| ${date || '—'} | [${title}](${f}) | ${one} | 未发布 |`)
  .join('\n');

const lines = readme.split('\n');
const sepIdx = lines.findIndex((l) => /^\|\s*---/.test(l));
if (sepIdx < 0) {
  console.error('README 里找不到表格分隔行，手工补吧');
  process.exit(2);
}
lines.splice(sepIdx + 1, 0, rows);
fs.writeFileSync(README, lines.join('\n'));
console.log(`✅ 已补 ${missing.length} 行到 docs/cases/README.md（建议人工核对「一句话」是否准确）`);
