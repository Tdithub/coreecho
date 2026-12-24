/**
 * plugins/coreecho-plus/host/memory-find.js — 她「自己翻」的那只手（memory_find）
 *
 * 为什么非做不可：桥接的提示词里已经写着「细节记不清的时候，用 memory_find 按原话里的字 /
 * 日期 / 谁说的翻一次就够」（src/bridge.js 的【说不准就翻原文】）——话说出口了，手却不长在身上：
 * 19 件工具里没有 memory_find，core 的 findDocuments 一直只有测试在调。
 *
 * 分工照旧（P7 判据住 core）：
 *   core/memory-find.js   解析查询 / 字面匹配 / 排序 / missing / 游标   ← 判据
 *   本文件                 去哪儿翻、翻到什么形状的文档                  ← 只做取材
 *
 * 取材范围（都在她自己的记忆目录里，零外部请求）：
 *   记忆卡 records（原文层，最全）· 会话整理稿（review 层，只给标题和摘录）· 房间笔记（册子）
 * 注意：房间笔记里可能有暗号答案——**能翻到是对的**（她自己翻册子理解法），
 * 但绝不进常驻注入（那条在 core/self-memory.js 的 room.inject === false）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { createReviewStore } from '../../../src/bridge/review-store.js?rev=20261224-v51-correction-note-retry';
import { correctionState, memoryFind, reviewAnchor } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';

const DESCRIPTION =
  '按原话里的字 / 日期 / 谁说的，翻自己的记忆原文。一次翻一次就够：翻不到就直说记不清，'
  + '别反复搜，也别凭印象编。命中的是摘录，想看整篇（记忆锚点）再用 review_open 打开。';

const PARAMETERS = {
  type: 'object',
  properties: {
    query: { type: 'string', description: '要翻的原话/字（空白分隔，最多 5 个词），例：修电脑 生日' },
    kinds: { type: 'array', items: { type: 'string' }, description: '只看某几类：memory / review / room（可选）' },
    scenes: { type: 'array', items: { type: 'string' }, description: '限定场景（可选）' },
    persons: { type: 'array', items: { type: 'string' }, description: '限定人物（可选）' },
    limit: { type: 'integer', description: '这次最多几条（默认 8，上限 8）' },
    cursor: { type: 'string', description: '接着上次往下翻（上一次返回的 nextCursor）' },
  },
  required: ['query'],
};

const DOCS_TTL_MS = 5000;

function render(_args, value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
}

/** 记忆卡里的一条记录 → findDocuments 认识的文档。 */
function recordToDoc(rec) {
  const at = Date.parse(String(rec?.createdAt ?? rec?.lastSeenAt ?? '')) || 0;
  const text = [rec?.title, rec?.text, rec?.detail].map((s) => String(s ?? '').trim()).filter(Boolean).join('\n');
  return {
    id: String(rec?.id ?? ''),
    kind: 'memory',
    title: String(rec?.title ?? '').slice(0, 40),
    text,
    at,
    source: String(rec?.platform ?? rec?.scope ?? ''),
    scene: String(rec?.scope ?? ''),
    persons: [rec?.speaker, rec?.groupName].map((s) => String(s ?? '').trim()).filter(Boolean),
  };
}

/**
 * 注册 memory_find。（`memoryFind.enabled === false` 可关：默认开——它只读、不进注入）
 */
export function registerMemoryFind(ctx, { enabled, log, dir: dirOverride } = {}) {
  if (enabled === false) return () => {};
  const tools = ctx?.get?.('tools');
  if (!tools) {
    log?.('[memory-find] 未找到 tools 服务，未注册');
    return () => {};
  }

  const memoryDir = () => String(dirOverride ?? activeMemoryPaths().dir ?? '');
  let cache = { at: 0, dir: '', cardKey: '', docs: [] };

  const collectDocs = () => {
    const dir = memoryDir();
    const now = Date.now();
    let cardKey = '';
    try {
      const st = fs.statSync(path.join(dir, 'memory-card.json'));
      cardKey = `${st.mtimeMs}:${st.size}`;
    } catch {}
    if (cache.dir === dir && cache.cardKey === cardKey && now - cache.at < DOCS_TTL_MS) return cache.docs;
    const docs = [];
    let correctedAnchorSourceIds = new Set();
    // ① 记忆卡原文
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'memory-card.json'), 'utf8'));
      const allRecords = Array.isArray(raw?.records) ? raw.records : [];
      const activeIds = new Set(correctionState.currentMemoryRecords(allRecords).map((record) => String(record?.id ?? '').trim()));
      correctedAnchorSourceIds = new Set(allRecords
        .filter((record) => record?.source === 'review-anchor' && !activeIds.has(String(record.id ?? '').trim()))
        .map((record) => String(record.sourceId ?? '').trim()).filter(Boolean));
      for (const rec of correctionState.currentMemoryRecords(allRecords)) {
        if (!rec) continue;
        const doc = recordToDoc(rec);
        if (doc.text) docs.push(doc);
      }
    } catch (e) {
      log?.(`[memory-find] 记忆卡读不到：${e?.message ?? e}`);
    }
    // ② 会话整理稿（只标题/摘录，正文仍要 review_open 打开）
    try {
      const store = createReviewStore({ fs, path, memoryDir: dir, log, core: reviewAnchor });
      for (const doc of store.docs()) {
        if (!doc || !doc.text) continue;
        if (correctedAnchorSourceIds.has(String(doc.sourceId ?? doc.id ?? '').trim())) continue;
        docs.push({ ...doc, kind: doc.kind || 'review' });
      }
    } catch (e) {
      log?.(`[memory-find] 整理稿读不到：${e?.message ?? e}`);
    }
    // ③ 房间笔记（她的册子：暗号、群友托记的…）
    //    房间在 <root>/home/<角色 id>/，而记忆在 <root>/characters/<角色 id>/memory ——
    //    所以从 memory 往上退三层才到 root，不能少退一层（退错了就是「翻了本不存在的册子」）。
    try {
      const charDir = path.dirname(dir);              // <root>/characters/<id>
      const roomRoot = path.dirname(path.dirname(charDir)); // <root>
      const roomDir = path.join(roomRoot, 'home', path.basename(charDir));
      if (fs.existsSync(roomDir)) {
        for (const name of fs.readdirSync(roomDir)) {
          if (name.startsWith('.') || name.startsWith('_')) continue;
          const full = path.join(roomDir, name);
          const st = fs.statSync(full);
          if (st.isDirectory()) continue;
          if (!/\.(md|txt)$/i.test(name)) continue;
          const text = fs.readFileSync(full, 'utf8');
          docs.push({ id: `room:${name}`, kind: 'room', title: name, text, at: st.mtimeMs, source: 'room' });
        }
      }
    } catch (e) {
      log?.(`[memory-find] 房间笔记读不到：${e?.message ?? e}`);
    }
    cache = { at: now, dir, cardKey, docs };
    return docs;
  };

  let dispose;
  try {
    dispose = tools.register({
      name: 'memory_find',
      description: DESCRIPTION,
      parameters: PARAMETERS,
      output: { schema: {}, render },
      async execute(args) {
        const docs = collectDocs();
        const out = memoryFind.findDocuments({
          query: args?.query ?? '',
          docs,
          kinds: args?.kinds ?? null,
          scenes: args?.scenes ?? null,
          persons: args?.persons ?? null,
          limit: args?.limit,
          cursor: args?.cursor ?? '',
        });
        if (!out.terms?.length) throw new Error('没给要翻的字（query 不能为空）');
        log?.(`[memory-find] 「${out.terms.join(' ')}」→ ${out.total} 命中，翻出 ${out.hits.length}`);
        return {
          terms: out.terms,
          hits: out.hits.map((h) => ({
            id: h.id, kind: h.kind, title: h.title, when: h.at ? new Date(h.at).toISOString().slice(0, 16).replace('T', ' ') : '',
            excerpt: h.snippet, matched: h.matches,
          })),
          total: out.total,
          remaining: out.remaining,
          nextCursor: out.nextCursor,
          missing: out.missing,
          note: out.hits.length === 0 ? '一条都没翻到——换个词，或者直接说记不清。' : '',
        };
      },
    });
  } catch (e) {
    log?.(`[memory-find] 注册失败：${e?.message ?? e}`);
    return () => {};
  }

  log?.('[memory-find] 已注册 memory_find（按原话翻记忆/整理稿/册子）');
  return () => { try { dispose?.(); } catch { /* 忽略 */ } };
}
