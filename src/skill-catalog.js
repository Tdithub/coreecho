// [localpatch:skill-catalog] 技能卡读盘（2026-12-09 接线）：把角色目录下的 skills/*.md
// 读成 core/skill-panel 认的技能目录（catalog）。
//
// 为什么单独一个文件：判据一律住 core（P7）——选哪条、给多少字、「用进退废」都在
// core/skill-panel.js；这里只做两件脏活，都不含判断：
//   1) 读目录（fs），2) 拆 front-matter。
// 和 src/persona-layers.js 的分工同构：那边读人格层，这边读技能层。
//
// 一份文件 = 一条技能。写法：
//   ---
//   id: points-rule                 （可省，默认取文件名）
//   title: 好感份数                 （可省，默认 = id）
//   scenes: qq-group, qq-private    （可省，默认 common；合法 common/qq-group/qq-private/bili/pet）
//   requires: core.relation         （可省；宿主没这个能力，这条就不会注入）
//   weight: 1.4                     （可省，默认 1；大的先给）
//   ---
//   正文……
//
// 文本长度由 core 归一化时钳（normalizeSkillCatalog 的 maxTextChars 800），
// 这里**不预截**——截断口径只能有一处，两处各截一次就会出现「看着有、实际缺半句」。

import fs from 'node:fs';
import path from 'node:path';

export const SKILL_CATALOG_VERSION = 1;

/** 单文件上限：技能卡是经验短文，超这个体积基本是误把人格卡塞进来了。 */
export const SKILL_FILE_MAX_BYTES = 96 * 1024;

const FRONT_MATTER_KEY = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/;

/** 把 `qq-group, qq-private` / `[a, b]` / `a b` 都读成数组（中英文逗号、空白都认）。 */
function splitList(value) {
  return String(value ?? '')
    .replace(/^\[|\]$/g, '')
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 解析一份技能卡文本。
 * @param {string} rawText 文件原文
 * @param {{fallbackId?: string}} [opts] 没有 id 字段时用文件名兜底
 * @returns {{id,title,scenes,requires,weight,text}|null} 没有正文或没有 id 时返回 null
 */
export function parseSkillFile(rawText, { fallbackId = '' } = {}) {
  const text = typeof rawText === 'string' ? rawText.replace(/^\uFEFF/, '') : '';
  if (!text) return null;
  const lines = text.split(/\r?\n/);

  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i += 1;

  const meta = {};
  let bodyStart = i;
  if (i < lines.length && lines[i].trim() === '---') {
    let end = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j].trim() === '---') { end = j; break; }
    }
    // 没闭合的 front-matter 当成普通正文，别悄悄吞掉半张卡。
    if (end > i) {
      for (let j = i + 1; j < end; j += 1) {
        const m = FRONT_MATTER_KEY.exec(lines[j].trim());
        if (m) meta[m[1].toLowerCase()] = m[2].trim();
      }
      bodyStart = end + 1;
    }
  }

  const body = lines.slice(bodyStart).join('\n').trim();
  if (!body) return null;
  const id = String(meta.id || fallbackId || '').trim().slice(0, 64);
  if (!id) return null;
  const weight = Number(meta.weight);
  return {
    id,
    title: String(meta.title || '').trim() || id,
    // 空数组会被 core 归一化成 ['common']，这里不用特意兜底
    scenes: splitList(meta.scenes),
    requires: splitList(meta.requires),
    // [localpatch:skill-triggers] 触发词也走同一套列表解析（中文逗号/空白都认）
    triggers: splitList(meta.triggers),
    weight: Number.isFinite(weight) ? weight : 1,
    text: body,
  };
}

/**
 * 读一个技能目录（不递归）。读不到目录返回空数组——技能板块是可选层，缺了不该让她报错。
 * @param {string} dir 角色目录下的 skills/
 * @param {{fsImpl?: object, maxFiles?: number, maxBytes?: number}} [opts]
 */
export function loadSkillCatalog(dir, { fsImpl = fs, maxFiles = 64, maxBytes = SKILL_FILE_MAX_BYTES } = {}) {
  const root = String(dir ?? '').trim();
  if (!root) return [];
  let names = [];
  try { names = fsImpl.readdirSync(root); } catch { return []; }
  const files = names
    .filter((n) => /\.md$/i.test(n) && !n.startsWith('.') && !n.startsWith('_'))
    .sort();
  const out = [];
  for (const name of files.slice(0, maxFiles)) {
    const file = path.join(root, name);
    try {
      const stat = fsImpl.statSync(file);
      if (!stat.isFile() || stat.size > maxBytes) continue;
      const entry = parseSkillFile(fsImpl.readFileSync(file, 'utf8'), {
        fallbackId: name.replace(/\.md$/i, ''),
      });
      if (entry) out.push(entry);
    } catch {
      // 单份读坏不影响整层；下一条继续。
    }
  }
  return out;
}
