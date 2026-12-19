// [localpatch:review-store] 会话印象 / 锚点的「宿主这一侧」：存在哪、怎么读回、怎么记「打开过一次」。
//
// 设计稿 docs/cases/2026-12-09-review-anchor.md 的三层：
//   原文层（机器）  不动 —— W/分层/衰减要细粒度，也是唯一能回溯的底稿
//   印象层（她的）  按她想法改，落 <memory>/review-pages.json；她写印象时原文参考留在页下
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
    normalizeReviewConfig,
    recordReviewOpen,
    selectReviewAnchors,
    expandReviewAnchor,
    reviewPagesToDocs,
    reviewCandidates,
    renderReviewCandidates,
    // [localpatch:pre-sleep-moment] 判据从「钟点窗口」换成「此刻是不是睡前那一秒」
    reviewCandidateMoment,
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

  const mergeSource = (a, b) => {
    const x = String(a ?? '').trim();
    const y = String(b ?? '').trim();
    if (!y) return x;
    if (!x) return y;
    if (x === y || x.includes(y)) return x;
    return `${x}\n\n${y}`;
  };

  /**
   * 写/改写一篇会话印象（她可以改口：同 id 覆盖，不同 id 新增）。
   * sourceText：写印象时那段对话的原文参考，留在页下；改写时不传则保留旧原文，传了则追在后面。
   * @returns {{ok:boolean, id?:string, title?:string, chars?:number, pages?:number, reason?:string}}
   */
  function write({ dir, id, title, body, period, at, memberIds, scene, persons, relation, tags, sourceText } = {}, { now } = {}) {
    const ts = Number(now) > 0 ? Number(now) : Date.now();
    const pageId = String(id ?? '').trim() || newId(ts);
    const pages = load(dir);
    const idx = pages.findIndex((p) => String(p?.id ?? '') === pageId);
    const old = idx >= 0 ? pages[idx] : null;
    const draft = {
      id: pageId,
      title, body, period: period || '', at: Number(at) > 0 ? Number(at) : ts,
      memberIds, scene, persons, relation, tags,
      sourceText: mergeSource(old?.sourceText, sourceText),
    };
    const norm = normalizeReviewPage(draft, {});
    if (!norm.ok) return { ok: false, reason: norm.reason };
    if (idx >= 0) {
      // 改写保留打开记录（改口不该抹掉「她确实看过这篇」）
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
   * 把一段原文参考附在刚写好的印象下面（她写 impression 后由宿主调用）。
   * 按 id 找；id 缺失就按标题找最近的匹配；已有同一段则不重复。
   */
  function attachSource({ dir, id, title, sourceText } = {}) {
    const source = String(sourceText ?? '').trim();
    if (!source) return { ok: false, reason: 'empty-source' };
    const pages = load(dir);
    const wantId = String(id ?? '').trim();
    let idx = wantId ? pages.findIndex((p) => String(p?.id ?? '') === wantId) : -1;
    if (idx < 0) {
      const kw = String(title ?? '').trim();
      if (kw) {
        const hits = [];
        for (let i = pages.length - 1; i >= 0; i--) {
          const t = String(pages[i]?.title ?? '');
          if (t && (t === kw || t.includes(kw) || kw.includes(t))) hits.push(i);
        }
        if (hits.length === 1) idx = hits[0];
        else if (hits.length > 1) return { ok: false, reason: 'ambiguous-title' };
      }
    }
    if (idx < 0) return { ok: false, reason: 'not-found' };
    const old = pages[idx];
    const merged = mergeSource(old?.sourceText, source);
    if (merged === String(old?.sourceText ?? '').trim()) {
      return { ok: true, id: old.id, title: old.title, attached: false, sourceChars: merged.length, pages: pages.length };
    }
    const norm = normalizeReviewPage({ ...old, sourceText: merged }, {});
    if (!norm.ok) return { ok: false, reason: norm.reason };
    norm.page.openCount = Number(old?.openCount) || 0;
    norm.page.lastOpenedAt = Number(old?.lastOpenedAt) || 0;
    pages[idx] = norm.page;
    const saved = save(dir, pages);
    return {
      ok: saved.ok, id: norm.page.id, title: norm.page.title, attached: saved.ok,
      sourceChars: String(norm.page.sourceText ?? '').length, pages: pages.length,
      reason: saved.ok ? '' : saved.error,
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
      sourceChars: out.sourceChars ?? 0, hasSource: out.hasSource === true,
      openCount, revived,
    };
  }

  /** 本轮注入的锚点块（只标题；暖冷/酸甜苦辣是系统补的，标题是她的字）。 */
  function anchors({ dir, records = [], config = {}, now } = {}) {
    const pages = load(dir);
    if (!pages.length) return { text: '', chars: 0, used: [], archived: 0, block: '' };
    const out = selectReviewAnchors({ pages, records, config, now: Number(now) > 0 ? Number(now) : Date.now() });
    if (!out.lines?.length) return { text: '', chars: 0, used: [], archived: out.archived ?? 0, block: out.block ?? '' };
    const text = `【我写下的印象】想细看就说要打开哪一篇（review_open 按标题即可）\n${out.lines.join('\n')}`;
    return { text, chars: text.length, used: out.used, archived: out.archived ?? 0, block: out.block ?? '' };
  }

  /** 整理稿 → memory_find 的文档形状（她没有专门检索入口时，帮她翻得到）。 */
  function docs({ dir, config = {} } = {}) {
    const pages = load(dir);
    return typeof reviewPagesToDocs === 'function' ? reviewPagesToDocs(pages, { config }) : [];
  }

  // [localpatch:review-pick] 睡前候选清单（2026-12-10 接线）。
  //   原文层不动：这里只**读**记忆卡的 records，摆几条给她挑；挑中的走 write() 的 memberIds，
  //   没挑的不记也不删（照常按 W/分层衰减）。
  //   三个不摆的理由都是「摆了就是噪声」：不在整理时段 / 今天已经整理过 / 今天确实没东西。
  const clampInt = (v, fb, lo, hi) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
  };
  const sameLocalDay = (a, b) => {
    const x = new Date(Number(a) || 0);
    const y = new Date(Number(b) || 0);
    return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
  };

  /**
   * @param {object} o { dir, records, config, now, maxItems, preSleep }
   * @returns {{text:string, items:Array, chars:number, empty:boolean, reason:string}}
   *   reason: '' | 'not-pre-sleep' | 'already-done' | 'nothing' | 'unsupported'
   *   preSleep：宿主判断的「此刻是不是睡前那一刻」（观察窗已满足 / 对方已收尾 / 她刚收尾）。
   *   2026-12-10 用户纠正：睡前 = 每次休眠，不是固定时段 —— 所以时钟不再参与判断。
   */
  function candidates({ dir, records = [], config = {}, now, maxItems, preSleep = false } = {}) {
    const ts = Number(now) > 0 ? Number(now) : Date.now();
    const empty = (reason) => ({ text: '', items: [], chars: 0, empty: true, reason });
    if (typeof reviewCandidates !== 'function' || typeof renderReviewCandidates !== 'function') {
      return empty('unsupported');
    }
    const cfg = typeof normalizeReviewConfig === 'function' ? normalizeReviewConfig(config) : {};
    if (typeof reviewCandidateMoment === 'function' && !reviewCandidateMoment({ preSleep, config: cfg }).open) {
      return empty('not-pre-sleep');
    }
    const pages = load(dir);
    if (pages.some((p) => sameLocalDay(Number(p?.at) || 0, ts))) return empty('already-done');
    // 已经写进整理稿的不再推荐：推荐她刚写过的东西＝让机器替她做决定
    const taken = new Set();
    for (const p of pages) for (const id of (Array.isArray(p?.memberIds) ? p.memberIds : [])) taken.add(String(id));
    const limit = clampInt(maxItems, cfg.candidateMaxItems ?? 5, 1, 12);
    const startOfDay = new Date(ts); startOfDay.setHours(0, 0, 0, 0);
    const pool = reviewCandidates({ records }, {
      since: startOfDay.getTime(),
      now: ts,
      maxItems: limit + taken.size,
      maxChars: cfg.candidateGistChars ?? 28,
      // [localpatch:review-pick] 「好」「晚安」「明天」不是一件事，别摆给她挑
      minChars: cfg.candidateMinChars ?? 6,
    }).filter((c) => c.id && !taken.has(String(c.id)));
    const out = renderReviewCandidates(pool, { maxItems: limit, now: ts });
    if (out.empty) return empty('nothing');
    const text = `【今天还可以留的】${out.items.length} 条（挑中的用 review_write 的 memberIds 回传；不挑也行，原文不会删）\n${out.text}`;
    return { text, items: out.items, chars: text.length, empty: false, reason: '' };
  }

  return { load, save, write, attachSource, open, anchors, candidates, docs, file: fileOf, dirOf };
}
