// [localpatch:pitfalls-index] PITFALLS 模式索引生成器（2026-12-10）
//
// 问题：PITFALLS 长到 5200+ 行 / 166 条，按日期翻已经不可用。
//   新人（和三个月后的我们）真正需要的是「**这一类**坑以前怎么踩的」，
//   不是「10 月 22 日那天写了什么」。
//
// 做法：按关键词把条目归到 7 个故障模式，生成一节「模式索引」插在正文前。
//   · 幂等：重复运行只替换那一节，不重复追加
//   · 单标签：一条只归一个模式（优先级从高到低），避免索引本身变噪音
//
// 用法：node scripts/pitfalls-index.mjs         生成/更新索引
//      node scripts/pitfalls-index.mjs --check 只检查索引是否最新（退出码 1 = 过期）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILE = path.join(ROOT, 'docs', 'PITFALLS.md');
const MARK_START = '<!-- patterns:start -->';
const MARK_END = '<!-- patterns:end -->';

// 模式定义：顺序即优先级（先匹配到的算这个模式）
const PATTERNS = [
  {
    id: 'silent',
    name: '静默降级 / 失败被吞',
    hint: '提示词少一段、日志没一行；或默认值悄悄顶替了真配置',
    re: /静默|吞|空串|悄悄|白占|看不见|没反应|不生效|无日志|默认值|被剥|丢掉|丢失/,
  },
  {
    id: 'dup',
    name: '双份口径 / 单一来源',
    hint: '同一个事实被两处各算一遍，改一处另一处不动',
    re: /两份|双份|两处|三处|各算|重复|漂移|不一致|同源|别名|单一来源|口径/,
  },
  {
    id: 'env',
    name: '环境差异（换行 / 编码 / 平台 / 路径）',
    hint: '本机能跑、Windows 或另一端不能跑',
    re: /CRLF|BOM|换行|编码|Windows|平台|时区|UTC|路径|EBUSY|ACL|代理|镜像/,
  },
  {
    id: 'cache',
    name: '模块实例 / 缓存 / 热重载',
    hint: '代码改了但进程里跑的还是旧实例',
    re: /缓存|rev|热重载|ESM|实例|端口|重启|进程/,
  },
  {
    id: 'test',
    name: '测试自身不可靠（时间依赖 / 断言过时 / 夹具缺数据）',
    hint: '红的不一定是坏的，绿的不一定是好的',
    re: /golden|黄金|断言|夹具|跨日|时间依赖|样本|逐字|快照|审计/,
  },
  {
    id: 'contract',
    name: '契约漂移（名字 / 文档 / 登记与事实不符）',
    hint: '名字说的一回事，代码做的是另一回事',
    re: /命名|名字|文档|登记|台账|清单|口径|说法|注释|声称/,
  },
  {
    id: 'wiring',
    name: '能力未接 / UI 未接',
    hint: '功能写好了，但没人调、或界面里根本进不去',
    re: /没接|未接|从来没|UI|设置页|入口|白名单|注册|调用/,
  },
];

const OTHER = { id: 'other', name: '其它（未归类）', hint: '关键词没命中，人工看一眼再归类', re: null };

function parseEntries(text) {
  const lines = text.split('\n');
  const entries = [];
  let cur = null;
  for (const line of lines) {
    const m = line.match(/^## #(\d+)[^\n]*$/);
    if (m) {
      if (cur) entries.push(cur);
      cur = { num: Number(m[1]), title: line.replace(/^## /, ''), body: '' };
      continue;
    }
    if (/^## /.test(line) && cur) { entries.push(cur); cur = null; continue; }
    if (cur) cur.body += `${line}\n`;
  }
  if (cur) entries.push(cur);
  return entries;
}

// 打分而不是「先匹配」：首版用先匹配，静默类一次吃掉 54 条（太多），
// 因为「不生效 / 看不见 / 没反应」这类词到处都有。
// 改成按命中次数打分，同分才用顺序（静默 > 双份 > …）兜底。
function countMatches(re, hay) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  return (hay.match(g) ?? []).length;
}
function classify(entry) {
  const hay = `${entry.title}\n${entry.body}`;
  let best = null;
  let bestScore = 0;
  for (const p of PATTERNS) {
    const score = countMatches(p.re, hay);
    if (score > bestScore) { best = p; bestScore = score; }
  }
  // 标题命中权重更高（标题就是这条坑的名字）
  const titleHits = PATTERNS.filter((p) => countMatches(p.re, entry.title) > 0);
  if (titleHits.length) {
    const top = titleHits.reduce((a, b) => (countMatches(a.re, entry.title) >= countMatches(b.re, entry.title) ? a : b));
    if (countMatches(top.re, entry.title) >= 2) return top;
  }
  return best ?? OTHER;
}

function buildSection(entries) {
  const groups = new Map();
  for (const p of [...PATTERNS, OTHER]) groups.set(p.id, { p, items: [] });
  for (const e of entries) {
    const p = classify(e);
    groups.get(p.id).items.push(e);
  }
  const out = [MARK_START, '## 模式索引（自动生成，勿手改）', '',
    '> 按「故障模式」而不是「日期」找坑。生成器：`node scripts/pitfalls-index.mjs`。',
    '> 一条只归一个模式（按命中次数打分，同分按 静默 > 双份 > 环境 > 实例 > 测试 > 契约 > 未接 兜底）。',
    '> **自动归类会有误差**，把它当入口而不是结论；不确定时直接搜条号（`grep "## #87"`）。', ''];
  for (const [id, { p, items }] of groups) {
    if (!items.length) continue;
    out.push(`### ${p.name}（${items.length} 条）`, '', `_${p.hint}_`, '');
    for (const e of items) out.push(`- ${e.title}`);
    out.push('');
  }
  out.push(MARK_END);
  return { text: out.join('\n'), groups: [...groups.values()].map((g) => ({ id: g.p.id, name: g.p.name, n: g.items.length })) };
}

const raw = fs.readFileSync(FILE, 'utf8');
const entries = parseEntries(raw);
const { text: section, groups } = buildSection(entries);

const hasSection = raw.includes(MARK_START) && raw.includes(MARK_END);
let next;
if (hasSection) {
  next = raw.replace(new RegExp(`${MARK_START}[\\s\\S]*?${MARK_END}`), section);
} else {
  // 插在第一个 "## #N" 之前（正文最前）
  const idx = raw.search(/^## #\d+/m);
  next = idx < 0 ? `${section}\n\n${raw}` : `${raw.slice(0, idx)}${section}\n\n${raw.slice(idx)}`;
}

const changed = next !== raw;
if (process.argv.includes('--check')) {
  console.log(changed ? '❌ PITFALLS 模式索引过期：跑 node scripts/pitfalls-index.mjs' : '✅ 模式索引是最新的');
  process.exitCode = changed ? 1 : 0;
} else {
  if (changed) fs.writeFileSync(FILE, next);
  console.log(`${changed ? '✅ 已更新' : 'ℹ 无变化'} PITFALLS 模式索引：${entries.length} 条 → ${groups.map((g) => `${g.name} ${g.n}`).join(' · ')}`);
}
