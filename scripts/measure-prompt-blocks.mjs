// 量一次「四个块真实多大」，再算默认预算会怎么切。
// 目的：让「开不开 promptBudget」这个决定有数字可依，而不是凭感觉。
// 用法：node scripts/measure-prompt-blocks.mjs [角色目录]
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { composePersonaLayers } from '../src/persona-layers.js?rev=20261210-v1';
import { allocatePromptBudget, DEFAULT_PROMPT_BLOCKS } from '../core/prompt-budget.js?rev=20261210-v1';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const charDir = process.argv[2] || (existsSync(join(process.env.USERPROFILE || '', '.dsh', 'surfcore', 'characters', 'char-mw5te5m9'))
  ? join(process.env.USERPROFILE, '.dsh', 'surfcore', 'characters', 'char-mw5te5m9') : '');

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

function latestMemoryChars() {
  const p = join(charDir, 'memory', 'memory-injection-log.jsonl');
  const lines = read(p).trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const o = JSON.parse(lines[i]); if (Number.isFinite(o.chars)) return { chars: o.chars, at: o.at }; } catch {}
  }
  return { chars: 0, at: '' };
}

// 1) 人格卡：走真实装配（角色只有 persona.md 一层）
const personaRaw = read(join(charDir, 'persona.md'));
const composed = composePersonaLayers({ core: personaRaw, personaMode: 'full', mode: 'v2', maxChars: 20000 });

// 2) 记忆卡：注入日志里记的就是这一块的真实字符数，人物卡另计
const mem = latestMemoryChars();
const personCardChars = 300; // 人物卡典型 200~400 字，取中间值

// 3) 别的块：走真实文件量，拿不到的标估算
const selfChars = (() => {
  const t = read(join(charDir, 'self.md')) || read(join(charDir, 'self-identity.md'));
  return t.trim().length;
})();
const digestLines = (() => {
  const dir = join(charDir, 'daily');
  if (!existsSync(dir)) return 0;
  try { return read(join(dir, '2026-12-05-daily.json')).length; } catch { return 0; }
})();

const blocks = [
  { id: 'persona', label: '人格卡', chars: composed.chars, measured: true },
  { id: 'misc', label: '情绪/摘录/世界/自述', chars: Math.min(1200, selfChars + 400), measured: selfChars > 0 },
  { id: 'tools', label: '管理员规则/音量', chars: 400, measured: false },
  { id: 'memory', label: '人物卡+记忆卡', chars: mem.chars + personCardChars, measured: mem.chars > 0 },
];

const total = blocks.reduce((s, b) => s + b.chars, 0);
console.log(`角色目录：${charDir || '(未找到)'}`);
console.log(`记忆注入日志最近一条：${mem.chars} 字（${mem.at || '—'}）`);
console.log(`self.md：${selfChars} 字　daily 样本：${digestLines} 字节\n`);

console.log('块                字符    来源');
console.log('------------------ ------  ----------');
for (const b of blocks) {
  console.log(`${b.label.padEnd(16)} ${String(b.chars).padStart(6)}  ${b.measured ? '实测' : '估算'}`);
}
console.log(`${'合计'.padEnd(16)} ${String(total).padStart(6)}\n`);

const wants = Object.fromEntries(blocks.map((b) => [b.id, b.chars]));

function show(title, budgetCfg) {
  const alloc = allocatePromptBudget({ requests: blocks.map((b) => ({ id: b.id, chars: b.chars })), config: budgetCfg });
  console.log(`【${title}】totalChars=${alloc.totalChars}`);
  for (const b of blocks) {
    const cap = alloc.allocations[b.id] ?? 0;
    const got = Math.min(b.chars, cap);
    const cut = b.chars > 0 ? Math.round(((b.chars - got) / b.chars) * 100) : 0;
    const mark = cut > 0 ? `→ ${got}（砍 ${cut}%）` : '不动';
    console.log(`  ${b.label.padEnd(16)} ${String(b.chars).padStart(6)} ${mark}`);
  }
  console.log('');
}

show('默认配置（totalChars 12000、persona.max 3000）', {});
show('只放宽总量到 20000（不改 persona.max）', { totalChars: 20000 });
show('推荐：放宽总量 + persona.max 16000 + misc.max 1200', { totalChars: 24000, blocks: { persona: { max: 16000 }, misc: { max: 1200 } } });
