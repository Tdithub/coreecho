// [localpatch:her-voice] 给她看的文本标准守卫（2026-12-10）
//
// 她本人原话：「最烦被压缩，一堆事攒着最后就剩个『认识 40 份』，细节全没了」
//            「记成人话啊，别写成需求文档，回头我自己都看不懂」
//
// 所以：**注入里的每一句话都必须是「她能读懂的话」**，不是系统统计。
// 本守卫扫「渲染成提示词的代码行」，禁止内部量化词漏进她的视野。
//
// 判据（宁可漏判，不误伤）：
//   · 只看「看起来在产出文本」的行：parts.push(...) / text += / lines.push(...) / 反引号模板
//   · 跳过注释行（//  *  /*）与纯代码逻辑行
//   · 禁止词：数字+份（关系 40 份）、score、weight=、条数、centroid、阈值、clustering
//   · 已知存量记在 scripts/her-voice-baseline.json，新增即红（存量逐条说明谁负责修）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = path.join(ROOT, 'scripts', 'her-voice-baseline.json');

// 扫这些「产出注入文本」的文件（core 判据 + bridge 渲染）
const TARGETS = [
  'core/core-terminal.js',
  'core/memory-card.js',
  'core/mind-model.js',
  'src/person-card.js',
  'src/bridge.js',
  'src/bridge/cognition-line.js',
  'src/bridge/review-store.js',
];

// 判据分两类：
//   A 类看**原始行**（模板变量后面的量词也算，如「关系 ${points} 份」）
//   B 类看**去掉 ${...} 后**的字面文本（避免把 s.centroid 这种属性名当成措辞）
const BANNED_RAW = [
  { re: /\d+\s*份/, why: '份数是内部记账，她看不懂也不该看' },
  { re: /\$\{[^}]*\}\s*份/, why: '把份数拼进句子——她要的是「他帮过我什么」，不是「几份」' },
];
const BANNED = [
  { re: /\bscore\b/i, why: 'score 是机器量' },
  { re: /\bscore\b/i, why: 'score 是机器量' },
  { re: /\bweight\s*[=:]/i, why: '权重是机器量' },
  { re: /\bcentroid\b/i, why: 'centroid 是聚类内部概念' },
  { re: /条数/, why: '条数是统计口径' },
  { re: /阈值/, why: '阈值是配置术语' },
  { re: /\bclustering\b/i, why: '聚类是机器过程' },
];

/** 这一行看起来在产出「给她看的文本」吗？ */
function looksLikeRender(line) {
  const t = line.trim();
  if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return false;
  if (/^(const|let|var|function|if|for|while|return\s+[a-zA-Z_$]+;)\b/.test(t) && !t.includes('`')) {
    // 纯逻辑行；但含反引号模板的赋值仍要看
    if (!/parts\.push|text\s*\+=|lines?\.push|segs\.push/.test(t)) return false;
  }
  return /parts\.push|text\s*\+=|lines?\.push|segs\.push|bits\.push|`[^`]*[\u4e00-\u9fa5][^`]*`/.test(t);
}

// 给「人看的归档文件」不是注入给她读的（示例：全量存档 md 的占位头部写「超过 md 导出阈值」）
const HUMAN_FACING_HINTS = /fullMarkdown|# 记忆卡（全量存档）|^'>/;

/** 去掉模板里的 ${...}，只留字面文本（简单迭代替换，够用）。 */
function literalOnly(line) {
  let out = line;
  for (let i = 0; i < 3; i += 1) out = out.replace(/\$\{[^{}]*\}/g, '');
  return out;
}

const hits = [];
for (const rel of TARGETS) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) continue;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (!looksLikeRender(line)) return;
    if (HUMAN_FACING_HINTS.test(line)) return;
    const lit = literalOnly(line);
    for (const b of BANNED_RAW) {
      if (b.re.test(line)) { hits.push({ file: rel, line: i + 1, text: line.trim().slice(0, 100), why: b.why }); return; }
    }
    for (const b of BANNED) {
      if (b.re.test(lit)) { hits.push({ file: rel, line: i + 1, text: line.trim().slice(0, 100), why: b.why }); return; }
    }
  });
}

const baseline = (() => {
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { return { known: [] }; }
})();
// [2026-12-10 修正] 基线按「文件 + 特征子串」认，不按行号：
//   PC 端改动把 person-card 那句从 197 挪到 205 就成了「新增」误报——
//   行号会漂，跟手写测试名单是同一类会腐烂的东西。
const knownList = (baseline.known ?? []).filter((k) => k && k.file);
const isKnown = (h) => knownList.some((k) => k.file === h.file && h.text.includes(k.contains ?? ''));

const fresh = hits.filter((h) => !isKnown(h));
const stale = knownList.filter((k) => !hits.some((h) => h.file === k.file && h.text.includes(k.contains ?? '')));

console.log(`扫描 ${TARGETS.length} 个「产出注入文本」的文件：命中 ${hits.length} 处，其中存量 ${hits.length - fresh.length}、**新增 ${fresh.length}**`);
if (hits.length) {
  for (const h of hits) {
    const tag = isKnown(h) ? '存量' : '新增';
    console.log(`  [${tag}] ${h.file}:${h.line} — ${h.why}`);
    console.log(`         ${h.text}`);
  }
}
if (stale.length) {
  console.log(`\nℹ 基线里有 ${stale.length} 条已不存在（修好了？从 baseline 删掉即可）：`);
  for (const s of stale.slice(0, 5)) console.log(`  · ${s.file}（特征：${s.contains}）`);
}
if (fresh.length) {
  console.log('\n❌ 新增了「机器话漏进她的视野」。改法：把数字/术语换成她能读懂的描述，');
  console.log('   例：「关系 40 份」→「熟人——他帮过我修电脑，吵过一次架」');
  process.exitCode = 1;
}
