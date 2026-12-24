/**
 * 整理稿 → 稳定认知（交接单 `docs/cases/2026-12-09-handoff-pc-wiring.md` §3 的 PC 接线）。
 *
 * 链路：
 *   她在 review_write 里整理出一页（`review-pages.json`）
 *     → `reviewPagesToSchemas(pages)` 转成 source:'review' 的图式（core 算权重）
 *     → `mergeReviewSchemas(机器图式, 她的)` 合并（按权重排、不去重同主题）
 *     → 交回调用方，由它把这份 card 副本喂给 `renderMemoryCard` 预生成 `memory-card-prompt-qq.md`
 *     → 桥接注入时读的是那份预生成文件（`src/bridge.js` 的 `memoryCardPromptBlock`）
 *
 * 为什么放在预生成这一步（路线 D，而不是另两条）：
 *   · A 在巩固流程里把她的图式并进 `card.schemas` 落盘 → `refreshSchemas` 每轮用
 *     `buildSchemas(records)` 重建，会把她写的覆盖掉，且改卡格式（回滚要动数据）。
 *   · C 在桥接里再拼一节「稳定认知」→ 同一件事两处渲染，读提示词的人会看到两节图式。
 *   · D 只在生成提示词时合成一份副本：不落盘、不动 core、平台可见性过滤（`filterSchemasByVisible`）
 *     照旧生效，关掉开关就回到原样。
 *
 * 权重纪律（P9 认知惯性）：一次整理封顶 2.5 份，机器图式 7 个成员就到 4~10 份，
 * 所以她的整理「能推动印象、但压不过机器从原文聚出的模式」。**不要在这里手抬权重**，
 * 那会把「她越来越像她自己」和「她按自己的想象改记忆」混成一件事。
 */
import fs from 'node:fs';
import path from 'node:path';
import { reviewAnchor, schema } from '../core/index.js?rev=20261224-v51-correction-note-retry';
import { REVIEW_STORE_FILE } from './bridge/review-store.js?rev=20261224-v51-correction-note-retry';

/** 读一页页整理稿（坏文件当没有，绝不因为整理稿坏了就渲染不出记忆卡）。 */
export function loadReviewPages(dir = '') {
  const target = String(dir ?? '').trim();
  if (!target) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(target, REVIEW_STORE_FILE), 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.pages) ? raw.pages : []);
    return list.filter((x) => x && typeof x === 'object');
  } catch {
    return [];
  }
}

/** 她的整理稿转成图式；没开关 / 没稿子都返回空数组。 */
export function reviewSchemasFor(dir = '', reviewConfig = {}, now = Date.now()) {
  if (reviewConfig?.enabled !== true) return [];
  const pages = loadReviewPages(dir);
  if (!pages.length) return [];
  try {
    return reviewAnchor.reviewPagesToSchemas(pages, { config: reviewConfig, now });
  } catch {
    return [];
  }
}

/**
 * 返回「带上她的整理」的 card 副本；任何一步不成立都原样返回入参（同一个引用）。
 *
 * 名额规则（B 方案）：机器图式已经占满 `schemaTopN`（`schemaTopN >= 2`）时，
 * 先留 1 个名额给她的头一条，其余按权重取机器图式；机器没占满就照常一起排。
 * @param {object} card 记忆卡
 * @param {{dir?:string, reviewConfig?:object, schemaTopN?:number, now?:number}} options
 */
export function withReviewSchemas(card, { dir = '', reviewConfig = {}, schemaTopN = 8, now = Date.now() } = {}) {
  if (!card || typeof card !== 'object') return card;
  const hers = reviewSchemasFor(dir, reviewConfig, now);
  if (!hers.length) return card;
  const machine = Array.isArray(card.schemas) ? card.schemas : [];
  const maxTotal = Number.isFinite(Number(schemaTopN)) && Number(schemaTopN) > 0 ? Number(schemaTopN) : 8;
  // [localpatch:review-schema-slot] 她写的东西要能被看见（2026-12-09 用户拍板 B 方案）。
  // 实情：`schemaTopN = 3`，机器图式现在 7 条全在 5.2~7.9，她的整理封顶 2.5 →
  // 纯按权重排永远被 slice 切掉，接好的线等于白接。只在「机器图式已经占满名额」时
  // 给她留 1 个位；有余量就照常全部参与排序（不做无谓的挤占）。
  // 注意：**不是抬权重**（P9 认知惯性不许动），她那条数值仍是 2.5、行内排在最末。
  const byWeight = (list) => [...(Array.isArray(list) ? list : [])].sort((a, b) => (Number(b?.weight) || 0) - (Number(a?.weight) || 0));
  const crowded = machine.length >= maxTotal && maxTotal >= 2;
  const machinePart = crowded ? byWeight(machine).slice(0, maxTotal - 1) : machine;
  const hersPart = crowded ? byWeight(hers).slice(0, 1) : hers;
  const merged = schema.mergeReviewSchemas(machinePart, hersPart, { maxTotal });
  if (merged.length === machine.length && merged.every((s, i) => s?.id === machine[i]?.id)) return card;
  return { ...card, schemas: merged };
}
