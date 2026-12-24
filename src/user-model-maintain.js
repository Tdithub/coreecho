/**
 * user-model-maintain.js — 用户认知卡的定期重算 + 原子落盘 + 提示词注入（宿主侧接线）。
 *
 * 职责：
 *   · 从记忆卡 records 里重算「她自己写的、关于主人的卡」；
 *   · 已确认的条目按当前证据刷新稳定度（stable/recent），不回退到 hypothesis；
 *   · hypothesis 条目不自动生效（保持“假设不确认不生效”）；
 *   · 写入 user-model.json（原子），并把渲染块合并进 prompt 文件（幂等、带标记）。
 *
 * 不变量：
 *   · 不修改 memory-card.json 的记录、权重、情绪或人格卡；
 *   · 私密事件原文不进卡（进卡的只有抽象 label/statement + 校验过的引文）；
 *   · 只读 memory-card，只写自己的 user-model.json 与 prompt 里的标记段。
 */
import path from 'node:path';
import { correctionState } from '../core/index.js?rev=20261224-v51-correction-note-retry';
import {
  buildSignalInventory, readUserModel, writeUserModel, renderUserCard,
  assessStability, normalizeUserModel,
} from './user-model.js?rev=20261224-v51-correction-note-retry';

const UM_START = '<!-- user-model:start -->';
const UM_END = '<!-- user-model:end -->';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function userModelPath(paths) {
  if (!paths) return '';
  return path.join(paths.dir || path.dirname(paths.promptQq || ''), 'user-model.json');
}

/** 从记忆卡重算并落盘用户认知卡；返回渲染块与条目数。
 *
 * minedEntries：可选的「规则挖矿」候选（src/user-model-miner.js）。
 *   · 已确认（source='confirmed'）的条目永远优先，挖矿结果不得覆盖；
 *   · 其余条目按 id 合并——挖矿结果更新证据，模型提案（hypothesis）保持原样直到被确认。
 */
export function maintainUserModel({ paths, card, config = {}, now = Date.now(), fsMod, minedEntries = null } = {}) {
  const file = userModelPath(paths);
  if (!file || !fsMod) return { ok: false, reason: 'missing-path-or-fs' };
  const records = correctionState.currentMemoryRecords(card?.records);
  const inventory = buildSignalInventory(records, 'owner', now);
  const prev = readUserModel(file, fsMod);
  const umCfg = config.userModel;
  const minedList = Array.isArray(minedEntries) ? minedEntries : null;
  const minedIds = new Set((minedList ?? []).map((e) => e.id));
  // 挖矿结果是「这一轮的全量真话」：上一轮的挖矿条目如果这轮不成立（比如规则收紧了、
  // 那句话被遗忘/被删），必须一起消失；人确认的和模型提案的不受此规则影响。
  const base = minedList ? prev.entries.filter((e) => e.source !== 'mined' || minedIds.has(e.id)) : prev.entries;
  const byId = new Map(base.map((entry) => [entry.id, entry]));
  for (const mined of (minedList ?? [])) {
    const old = byId.get(mined.id);
    if (old && old.source === 'confirmed') continue; // 人确认过的说法，不被规则挖矿改写
    byId.set(mined.id, { ...mined, source: 'mined' });
  }
  const entries = [...byId.values()].map((entry) => {
    if (entry.status === 'hypothesis') return entry; // 假设不确认不生效
    const assessed = assessStability(entry, inventory.signals, now, umCfg);
    const status = assessed.status === 'stable' ? 'stable' : 'recent'; // 已确认不回退到 hypothesis
    return { ...assessed, status, source: entry.source === 'confirmed' ? 'confirmed' : (entry.source ?? 'derived') };
  });
  const model = normalizeUserModel({ ...prev, entries, updatedAt: new Date(now).toISOString() });
  const saved = writeUserModel(file, model, fsMod);
  const maxQq = Number(umCfg?.injectMaxChars?.qq) || 600;
  const maxBili = Number(umCfg?.injectMaxChars?.bili) || 600;
  const qqBlock = renderUserCard(model, { scope: 'qq', maxChars: maxQq });
  const biliBlock = renderUserCard(model, { scope: 'bili', maxChars: maxBili });
  const changed = JSON.stringify(entries) !== JSON.stringify(prev.entries);
  return { ok: saved.ok, model, inventory, qqBlock, biliBlock, entries: entries.length, changed };
}

/** 把 user-model 渲染块幂等地合并进 prompt 文件（带标记段，可反复重算不重复）。 */
export function mergeUserModelIntoPrompt(promptFile, block, fsMod) {
  if (!promptFile || !fsMod) return { ok: false, reason: 'missing-file-or-fs' };
  let text = '';
  try { text = fsMod.readFileSync(promptFile, 'utf8'); } catch { text = ''; }
  const original = text;
  const re = new RegExp(`\\n?${esc(UM_START)}[\\s\\S]*?${esc(UM_END)}`, 'g');
  text = text.replace(re, '');
  if (!block || !String(block).trim()) {
    if (!text.trim()) return { ok: true, unchanged: true };
    // 只有真的删掉了标记段才写盘（保住「空转不重写」的节流契约）。
    if (text === original) return { ok: true, unchanged: true };
    try { fsMod.writeFileSync(promptFile, text, 'utf8'); return { ok: true }; } catch (e) { return { ok: false, reason: String(e?.message ?? e) }; }
  }
  const section = `\n${UM_START}\n【关于你·她自己写的】\n${block}\n${UM_END}\n`;
  const merged = `${text.replace(/\s+$/, '')}${section}`.trim() + '\n';
  if (merged === original) return { ok: true, unchanged: true };
  const tmp = `${promptFile}.tmp-${process.pid}-${Date.now()}`;
  try {
    fsMod.writeFileSync(tmp, merged, 'utf8');
    fsMod.renameSync(tmp, promptFile);
    return { ok: true };
  } catch (e) {
    try { fsMod.unlinkSync(tmp); } catch {}
    return { ok: false, reason: String(e?.message ?? e) };
  }
}
