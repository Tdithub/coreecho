// [localpatch:review-store] 睡前整理 / 锚点的「宿主这一侧」：存在哪、怎么读回、怎么记「打开过一次」。
//
// 设计稿 docs/cases/2026-12-09-review-anchor.md 的三层：
//   原文层（机器）  不动 —— W/分层/衰减要细粒度，也是唯一能回溯的底稿
//   整理层（她的）  按她想法改，落 <memory>/review-pages.json
//   锚点层          只进注入一行标题，正文按需 review_open 打开
//
// 判据全部住 core（core/review-anchor.js）：这里只做三件事——文件、落盘、把「打开」记下来。
// 少记一次打开，退后规则就永远不生效：系统分不清「天天打开」和「写完没人看」。
//
// 为什么单开文件：bridge.js 顶层 import 会被 VM harness 整段删掉（靠 context 注入），
// 与 core-line / cognition-line / review-line 同一范式——**零顶层 import**，依赖构造时传入。

export const REVIEW_STORE_VERSION = 1;
export const REVIEW_STORE_FILE = 'review-pages.json';
/** 文件里最多留多少篇（再多由 planReviewRetention 给「下次合并」建议，**不删**）。 */
export const REVIEW_STORE_MAX_PAGES = 200;

/**
 * @param {object} o
 * @param {object} o.fs     node:fs
 * @param {object} o.path   node:path
 * @param {object} o.core   core/review-anchor.js 的导出（判据住 core）
 * @param {string} o.memoryDir 当前角色记忆目录（activeMemoryPaths().dir）
 * @param {(msg:string)=>void} [o.log]
 */
export function createReviewStore({ fs, path, core = {}, memoryDir = '', log } = {}) {
  const {
    normalizeReviewPage,
    recordReviewOpen,
    selectReviewAnchors,
    expandReviewAnchor,
    reviewPagesToDocs,
  } = core;

  const dirOf = (dir) => String(dir ?? memoryDir ?? '');
  const fileOf = (dir) => path.join(dirOf(dir), REVIEW_STORE_FILE);

  /** 读整理稿（容错：坏文件当空，不让一本坏册子弄坏唤醒）。 */
  function load(dir) {
    const file = fileOf(dir);
    try {
      if (!fs.existsSync(file)) return [];
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const pages = Array.isArray(raw) ? raw : (Array.isArray(raw?.pages) ? raw.pages : []);
      return pages.slice(-REVIEW_STORE_MAX_PAGES);
    } catch (e) {
      log?.(`[review-store] 读 ${file} 失败：${e?.message ?? e}`);
      return [];
    }
  }

  /** 落盘（先写临时文件再改名：写一半断电也不会留下半个 JSON）。 */
  function save(dir, pages) {
    const file = fileOf(dir);
    const body = JSON.stringify({ version: REVIEW_STORE_VERSION, pages: pages.slice(-REVIEW_STORE_MAX_PAGES) }, null, 1);
    try {
      if (!fs.existsSync(dirOf(dir))) fs.mkdirSync(dirOf(dir), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, body, 'utf8');
      fs.renameSync(tmp, file);
      return { ok: true, file, pages: pages.length };
    } catch (e) {
      log?.(`[review-store] 写 ${file} 失败：${e?.message ?? e}`);
      return { ok: false, file, error: String(e?.message ?? e) };
    }
  }

  const newId = (now) => {
    const d = new Date(now ?? Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}`;
    return `rv-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
  };

  /**
   * 写/改写一篇整理稿（她可以改口：同 id 覆盖，不同 id 新增）。
   * @returns {{ok:boolean, id?:string, title?:string, chars?:number, pages?:number, reason?:string}}
   */
  function write({ dir, id, title, body, period, at, memberIds, scene, persons, relation, tags } = {}, { now } = {}) {
    const ts = Number(now) > 0 ? Number(now) : Date.now();
    const pageId = String(id ?? '').trim() || newId(ts);
    const draft = {
      id: pageId,
      title, body, period: period || '', at: Number(at) > 0 ? Number(at) : ts,
      memberIds, scene, persons, relation, tags,
    };
    const norm = normalizeReviewPage(draft, {});
    if (!norm.ok) return { ok: false, reason: norm.reason };
    const pages = load(dir);
    const idx = pages.findIndex((p) => String(p?.id ?? '') === norm.page.id);
    if (idx >= 0) {
      // 改写保留打开记录（改口不该抹掉「她确实看过这篇」）
      const old = pages[idx];
      norm.page.openCount = Number(old?.openCount) || 0;
      norm.page.lastOpenedAt = Number(old?.lastOpenedAt) || 0;
      pages[idx] = norm.page;
    } else {
      pages.push(norm.page);
    }
    const saved = save(dir, pages);
    return {
      ok: saved.ok, id: norm.page.id, title: norm.page.title, chars: norm.page.chars,
      pages: pages.length, updated: idx >= 0, reason: saved.ok ? '' : saved.error,
    };
  }

  /**
   * 「打开」一篇：按 id，找不到就按标题子串（她记不住 id，只记得标题）。
   * 打开就记一次（openCount+1 / lastOpenedAt），否则冷热永远算不出来。
   */
  function open({ dir, id, title, offset = 0, limit, config = {} } = {}, { now } = {}) {
    const ts = Number(now) > 0 ? Number(now) : Date.now();
    const pages = load(dir);
    let want = String(id ?? '').trim();
    if (!want) {
      const kw = String(title ?? '').trim();
      const hits = kw ? pages.filter((p) => String(p?.title ?? '').includes(kw)) : [];
      if (hits.length > 1) {
        return {
          ok: false, reason: 'ambiguous', title: '',
          candidates: hits.slice(0, 8).map((p) => ({ id: p.id, title: p.title, period: p.period ?? '' })),
        };
      }
      want = hits[0] ? String(hits[0].id) : '';
    }
    const out = expandReviewAnchor({ pages, id: want, offset, limit, config });
    if (!out.ok) return { ok: false, reason: out.reason, title: '', text: '' };
    const idx = pages.findIndex((p) => String(p?.id ?? '') === want);
    let openCount = 0;
    let revived = false;
    if (idx >= 0 && typeof recordReviewOpen === 'function') {
      const rec = recordReviewOpen(pages[idx], { now: ts });
      pages[idx] = rec.page;
      openCount = Number(rec.page?.openCount) || 0;
      revived = rec.revived === true;
      save(dir, pages);
    }
    return {
      ok: true, id: want, title: out.title, text: out.text,
      offset: out.offset, nextOffset: out.nextOffset, totalChars: out.totalChars,
      openCount, revived,
    };
  }

  /** 本轮注入的锚点块（只标题；暖冷/酸甜苦辣是系统补的，标题是她的字）。 */
  function anchors({ dir, records = [], config = {}, now } = {}) {
    const pages = load(dir);
    if (!pages.length) return { text: '', chars: 0, used: [], archived: 0, block: '' };
    const out = selectReviewAnchors({ pages, records, config, now: Number(now) > 0 ? Number(now) : Date.now() });
    if (!out.lines?.length) return { text: '', chars: 0, used: [], archived: out.archived ?? 0, block: out.block ?? '' };
    const text = `【我整理过的】想细看就说要打开哪一篇（review_open 按标题即可）\n${out.lines.join('\n')}`;
    return { text, chars: text.length, used: out.used, archived: out.archived ?? 0, block: out.block ?? '' };
  }

  /** 整理稿 → memory_find 的文档形状（她没有专门检索入口时，帮她翻得到）。 */
  function docs({ dir, config = {} } = {}) {
    const pages = load(dir);
    return typeof reviewPagesToDocs === 'function' ? reviewPagesToDocs(pages, { config }) : [];
  }

  return { load, save, write, open, anchors, docs, file: fileOf, dirOf };
}
