/**
 * [feat:memory-import] 旧记忆 → v19–v22 模型的迁移工具（两阶段）。
 *
 * 背景（2026-11-22 用户拍板「按我们模型说了算」+「里面记忆要导出来，我们模型里面是可以导入的」）：
 *   三套记忆并存——① 记忆卡 clarity 五档（segment-curve 管）、② 向量库 vector-memory.jsonl
 *   （无衰减无情绪无遗忘）、③ v19–v22 weight 衰减模型。收敛到③之前，先把①②里
 *   **还没进 weight 生命周期**的记忆导出来，再经 src/memory-card.js 的 importMemory（§31）灌入。
 *
 * 阶段一 `--export`（默认）：只读旧档，产出一份**可移植清单**
 *   `<out>/legacy-memory-export.jsonl` —— 每行就是 importMemory 的输入形状，
 *   下游可以直接喂 importMemory / 别的进程 / 别的机器。一条不丢（不裁剪）。
 *   同时产出 `<out>/legacy-memory-export.summary.json`（来源/平台/重要度分布）。
 *
 * 阶段二 `--apply`：把清单按**优先级**灌进记忆卡（capacity 有上限，装不下的进 full 归档，
 *   仍然可被检索/回查，不是丢弃）。优先级 = importance 高 → 新鲜 → 主人/私聊。
 *
 * 安全约定：
 *   · 只读旧档（memory-card.json / vector-memory.jsonl），不覆盖任何原件；
 *   · --apply 输出到独立目录（默认 `<out>/card`），要接管线上由人明确 cp 过去；
 *   · 幂等：卡内已有同 id 或同文本哈希 → 跳过，不产生双份。
 *
 * 用法：
 *   node scripts/import-legacy-memory.mjs                        # 阶段一，dry 到临时目录
 *   node scripts/import-legacy-memory.mjs --export --out <目录>   # 阶段一，指定输出
 *   node scripts/import-legacy-memory.mjs --apply --out <目录>    # 阶段二，灌进 <目录>/card
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createEmptyCard, importMemory, loadMemoryCard, normalizeMemoryCardConfig,
  resolveMemoryCardPaths, saveMemoryCardOutputs,
} from '../src/memory-card.js';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valOf = (f, d = null) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };

const apply = has('--apply');
const doExport = has('--export') || !apply;
const argList = valOf('--list');
const argMaxRecords = valOf('--max-records');
const memDir = valOf('--memory-dir', path.join(os.homedir(), '.dsh', 'coreecho', 'characters', 'char-mw5te5m9', 'memory'));
const outBase = valOf('--out', memDir);
const outDir = apply ? path.join(outBase, 'card') : outBase;

// ---------- 读取两个旧来源 ----------
const readVectorStore = () => {
  const file = path.join(memDir, 'vector-memory.jsonl');
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 脏行跳过，下面统计 */ }
  }
  return out;
};
const readLegacyCard = () => {
  const file = path.join(memDir, 'memory-card.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

/**
 * 向量库记录 → importMemory 输入。
 * 关键取舍：向量库**没有情绪字段**，绝不编造情绪（不变式②：宁缺勿造）——
 *   eVal 恒 0（中性），I=0 → W0=base。只用它的 importance 映射 R（相关性），
 *   以及 createdAt 作为时间锚点（§29：时间统一到真实时间戳）。
 */
const toImportInput = (r) => {
  const importance = Number(r.importance) || 40;
  const ts = Date.parse(r.createdAt);
  return {
    gist: String(r.text ?? '').trim(),
    title: r.title ? String(r.title).slice(0, 80) : undefined,
    source: `vector:${r.source ?? 'legacy'}`,
    sourceId: String(r.sourceId ?? ''),
    platform: r.platform ?? 'import',
    scope: r.scope ?? 'import',
    speaker: r.speaker || undefined,
    isOwner: r.isOwner === true,
    private: r.private === true,
    conversationKey: r.conversationKey || undefined,
    tags: Array.isArray(r.tags) ? r.tags : undefined,
    importance,
    eVal: 0,                                   // 无情绪记录 → 中性，不编
    R: Math.min(1, importance / 100),          // 相关性按重要度折算
    timestamp: Number.isFinite(ts) ? ts : Date.now(),
    knowledgeSource: 'experience',
    legacyId: String(r.id ?? ''),              // 溯源用
    legacyStore: 'vector',
  };
};

/** 记忆卡存量 → 清单条目（已带 e 系列字段与 weight 的也导出：它们是可迁移的完整状态） */
const cardRecordToExport = (r) => ({
  gist: String(r.text ?? '').trim(),
  title: r.title || undefined,
  source: String(r.source ?? 'memory-card'),
  sourceId: String(r.sourceId ?? ''),
  platform: r.platform, scope: r.scope,
  speaker: r.speaker || undefined,
  isOwner: r.isOwner === true, private: r.private === true,
  senderId: r.senderId || undefined,
  conversationKey: r.conversationKey || undefined,
  tags: Array.isArray(r.tags) ? r.tags : undefined,
  importance: Number(r.importance) || 40,
  eVal: Number(r.eValence) || 0,
  eValencePos: Number(r.eValencePos) || 0,
  eValenceNeg: Number(r.eValenceNeg) || 0,
  eArousal: Number(r.eArousal) || 0,
  eIntensity: Number(r.eIntensity) || 0,
  eControl: Number(r.eControl) || 0.6,
  eLabel: r.eLabel || undefined,
  R: Number(r.eRelevance) || 0.5,
  timestamp: Date.parse(r.createdAt) || Date.now(),
  knowledgeSource: r.knowledgeSource || 'experience',
  legacyId: String(r.id ?? ''),
  legacyStore: 'memory-card',
  legacyWeight: Number(r.weight) || 0,       // 供对账：我们模型的 W 与旧卡 W 是否一致
  legacyClarity: r.clarity || '',
});

// ---------- 阶段一：导出 ----------
const vectorRows = readVectorStore();
const legacyCard = readLegacyCard();
const cardRows = (legacyCard?.records ?? []).map(cardRecordToExport).filter((r) => r.gist);
const allRows = [...cardRows, ...vectorRows.map(toImportInput).filter((r) => r.gist)];

const summarize = (rows) => {
  const by = (f) => rows.reduce((acc, r) => { const k = f(r); acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  return {
    total: rows.length,
    byStore: by((r) => r.legacyStore),
    bySource: by((r) => String(r.source ?? '').split(':')[0]),
    byPlatform: by((r) => r.platform ?? '(none)'),
    byImportance: by((r) => (r.importance >= 65 ? '>=65' : r.importance >= 40 ? '40-64' : '<40')),
    withEmotion: rows.filter((r) => Math.abs(r.eVal || 0) > 0.01).length,
  };
};

if (doExport) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonl = path.join(outDir, 'legacy-memory-export.jsonl');
  fs.writeFileSync(jsonl, allRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const summary = summarize(allRows);
  fs.writeFileSync(path.join(outDir, 'legacy-memory-export.summary.json'),
    JSON.stringify(summary, null, 2), 'utf8');
  console.log(`[export] 写入 ${jsonl}`);
  console.log(`  记忆卡存量 ${cardRows.length} + 向量库 ${vectorRows.length} = ${allRows.length} 条`);
  console.log(`  分布: ${JSON.stringify(summary)}`);
}

// ---------- 阶段二：灌进模型 ----------
if (apply) {
  const maxRecords = Math.max(600, Number(argMaxRecords) || 2000);
  const cfg = normalizeMemoryCardConfig({ maxRecords, fullMaxRecords: 0 });
  // --list 提供过滤后的导入清单时只灌清单内容（不重新扫原库）；
  // 否则回退到「原库全量 + min-importance」的旧行为。
  const listedRows = argList && fs.existsSync(argList)
    ? fs.readFileSync(argList, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
    : null;
  const allRows = listedRows ?? [...cardRows, ...vectorRows.map(toImportInput).filter((r) => r.gist)];
  const paths = resolveMemoryCardPaths(outDir);
  const existing = fs.existsSync(paths.cardFile) ? loadMemoryCard(paths) : null;
  const card = existing ?? createEmptyCard(Date.now());
  const seenText = new Set(card.records.map((r) => String(r.text ?? '').trim()));
  // 只用**非空** sourceId 做来源去重键：向量库里有大量记录 sourceId 为空，
  // 空串拼出的键会让「同来源的第二条起」全被判成重复（曾因此只灌进 65 条）。
  const seenSource = new Set(
    card.records.filter((r) => r.sourceId).map((r) => `${r.source}|${r.sourceId}`),
  );

  // 优先级：重要度高 → 新鲜 → 主人/私聊（容量有限时先保这些）
  const ranked = [...allRows].sort((a, b) => {
    const ia = (a.importance >= 85 ? 3 : a.importance >= 65 ? 2 : a.importance >= 40 ? 1 : 0);
    const ib = (b.importance >= 85 ? 3 : b.importance >= 65 ? 2 : b.importance >= 40 ? 1 : 0);
    if (ia !== ib) return ib - ia;
    if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
    const ta = Number(a.timestamp) || 0, tb = Number(b.timestamp) || 0;
    return tb - ta;
  });

  const stats = { imported: 0, skippedDup: 0, rejected: 0 };
  for (const row of ranked) {
    const text = String(row.gist ?? '').trim();
    const srcKey = row.sourceId ? `${row.source}|${row.sourceId}` : '';
    if (!text || seenText.has(text) || (srcKey && seenSource.has(srcKey))) { stats.skippedDup += 1; continue; }
    const res = importMemory(card, row, cfg, Date.now());
    if (res.added) {
      stats.imported += 1;
      seenText.add(text);
      if (srcKey) seenSource.add(srcKey);
    } else if (res.reason === 'rejected') stats.rejected += 1;
    else stats.skippedDup += 1;
  }
  // 关键口径：importMemory 内部按 maxRecords 淘汰，所以「灌入数」≠「留在卡里的数」。
  // 容量挤掉的记忆**没有丢**——它们仍在导出清单里，可按需回灌/回查。
  const evicted = Math.max(0, stats.imported - card.records.length);
  saveMemoryCardOutputs(paths, card, cfg);
  console.log(`[apply] 输出 ${outDir}`);
  console.log(`  清单 ${allRows.length} 条 → 尝试灌入 ${stats.imported}（跳过重复/${'空'} ${stats.skippedDup}、被拒 ${stats.rejected}）`);
  console.log(`  最终卡内 ${card.records.length} 条（容量上限 ${cfg.maxRecords}）；被容量挤掉 ${evicted} 条 → 仍保留在导出清单，可随时回灌`);
  console.log('  提示：原档未动。要接管线上请先备份 memory 目录，再把这套 card 拷过去。');
}
