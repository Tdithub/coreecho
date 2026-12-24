// [localpatch:review-store] 记忆锚点 / 锚点的「宿主这一侧」：存在哪、怎么读回、怎么记「打开过一次」。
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
/** 仅限制可见窗口，不能用它裁剪磁盘历史。 */
export const REVIEW_STORE_MAX_PAGES = 200;
export const recentReviewPages = pages => pages.slice(-REVIEW_STORE_MAX_PAGES);

/**
 * @param {object} o
 * @param {object} o.fs     node:fs
 * @param {object} o.path   node:path
 * @param {object} o.core   core/review-anchor.js 的导出（判据住 core）
 * @param {string} o.memoryDir 当前角色记忆目录（activeMemoryPaths().dir）
 * @param {(msg:string)=>void} [o.log]
 * @param {()=>typeof import('node:sqlite').DatabaseSync} [o.getDatabaseSync] 仅在需要写入时加载
 */
export function createReviewStore({ fs, path, core = {}, memoryDir = '', log,
  getDatabaseSync = () => process.getBuiltinModule('node:sqlite')?.DatabaseSync,
} = {}) {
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

  const failure = (code, error, hint) => ({ ok: false, code, error, hint, reason: `${error}；${hint}` });
  const outside = () => failure('REVIEW_OUTSIDE_WINDOW', '不能改写窗口外的历史页', '请先核对历史页编号，不要重复写入');
  const invalidId = () => failure('REVIEW_INVALID_ID', '记忆页编号无效或会被截断', '请核对原册，使用不超过 64 个字符的唯一编号');
  const conflict = () => failure('REVIEW_ID_CONFLICT', '记忆页编号冲突', '请先备份并核对重复编号或超长编号，不要覆盖原页');
  const sourceOverflow = () => failure('REVIEW_SOURCE_TOO_LONG', '合并后的原文参考无法完整保存', '请保留原文，另建新页或分段保存后重试');
  const withReason = (reason, code, error, hint) => ({ ...failure(code, error, hint), reason });
  const notFound = () => withReason('not-found', 'REVIEW_NOT_FOUND', '找不到这篇记忆锚点', '请核对可见页的完整编号或标题');
  const validIdType = id => typeof id === 'string' || Number.isSafeInteger(id);

  // 只用 SQLite 的本地进程锁。守卫始终为空，不建表、不写正文、不删除或替换。
  function checkGuard(guard, required) {
    const stat = fs.lstatSync(guard, { throwIfNoEntry: false });
    if ((!stat && required) || (stat && (!stat.isFile() || stat.size !== 0 || stat.nlink !== 1))) {
      throw new Error('unexpected guard');
    }
    for (const suffix of ['-journal', '-wal', '-shm']) {
      if (fs.lstatSync(guard + suffix, { throwIfNoEntry: false })) throw new Error('unexpected side file');
    }
    return stat;
  }

  function withBookLock(dir, fn) {
    const file = fileOf(dir);
    const guard = `${file}.guard.sqlite`;
    const legacy = () => fs.lstatSync(`${file}.lock`, { throwIfNoEntry: false });
    const busy = hint => failure('REVIEW_BUSY', '整理册写入繁忙，本次未保存', hint);
    let db, locked = false, result;
    try {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const legacyHint = '请先停用全部写入端，核对旧锁后再重试';
        if (legacy()) return busy(legacyHint);
        const DatabaseSync = getDatabaseSync();
        const before = checkGuard(guard, false);
        db = new DatabaseSync(guard);
        db.exec('PRAGMA busy_timeout=120');
        // 即使没有表，默认事务也会产生磁盘日志，强退后会与异常侧文件混淆。
        if (db.prepare('PRAGMA journal_mode=MEMORY').get()?.journal_mode !== 'memory') {
          throw new Error('in-memory journal unavailable');
        }
        db.exec('BEGIN IMMEDIATE');
        locked = true;
        const current = checkGuard(guard, true);
        if (before && (current.dev !== before.dev || current.ino !== before.ino)) throw new Error('guard changed');
        if (legacy()) return busy(legacyHint);
      } catch (e) {
        if (e?.code === 'ERR_SQLITE_ERROR' && e.errcode === 5) return busy('请稍后重试');
        return failure('REVIEW_LOCK_FAILED', '无法建立整理册写入保护', '请检查 Node 的 SQLite 支持、目录权限及守卫文件，勿直接删除');
      }
      result = fn();
      return result;
    } finally {
      let releaseFailed = false;
      try { if (locked) db.exec('ROLLBACK'); } catch { releaseFailed = true; }
      try { db?.close(); } catch { releaseFailed = true; }
      if (releaseFailed) {
        // 已经提交的写入不能报成失败，否则调用方重试可能重复新增。
        const warning = '整理册写入保护释放异常，请核对本次结果，不要重复提交';
        if (result) result.warning = warning;
        try { log?.(`[review-store] ${warning}`); } catch { /* 日志故障不改变提交结果。 */ }
      }
    }
  }

  // 核心展示会截短编号：前缀碰撞只能用来拒绝操作，绝不能据此认定同页。
  function locate(snapshot, id) {
    if (!validIdType(id)) return invalidId();
    const key = String(id).trim();
    if (!key || key.length > 64) return invalidId();
    const all = snapshot.book.pages;
    const start = all.length - snapshot.pages.length;
    let idx = -1;
    for (let i = 0; i < all.length; i++) {
      const raw = all[i]?.id;
      const stored = String(raw ?? '').trim();
      if (stored.slice(0, 64) !== key) continue;
      if (!validIdType(raw) || stored !== key || idx !== -1) return conflict();
      if (i < start) return outside();
      idx = i - start;
    }
    return { ok: true, key, idx };
  }

  // 唤醒可以降级为空；任何需要回写的操作必须区分新册与读取失败。
  function readBook(dir) {
    const file = fileOf(dir);
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const book = Array.isArray(raw) ? { pages: raw } : raw;
      if (!Array.isArray(book?.pages) || ('version' in book && book.version !== REVIEW_STORE_VERSION)) {
        throw new Error('unknown review format');
      }
      return { ok: true, book, pages: recentReviewPages(book.pages) };
    } catch (e) {
      if (e?.code === 'ENOENT') return { ok: true, book: { pages: [] }, pages: [] };
      log?.('[review-store] 旧整理稿不可读，已停止写入');
      return failure('REVIEW_READ_FAILED', '无法读取原整理稿', '请先备份并检查文件格式与读权限');
    }
  }

  const snapshots = new WeakMap();
  function load(dir) {
    const source = readBook(dir);
    if (!source.ok) return [];
    snapshots.set(source.pages, { file: fileOf(dir), original: JSON.stringify(source.pages) });
    return source.pages;
  }

  // 旧的整窗保存接口只接受本实例读出的原数组；校验必须和替换处在同一把锁内。
  function save(dir, pages) {
    const snapshot = snapshots.get(pages);
    const stale = () => failure('REVIEW_STALE_SNAPSHOT', '整理册已变化或快照来源不明', '请重新读取原册，核对修改后再保存');
    if (!snapshot || snapshot.file !== fileOf(dir)) return stale();
    return withBookLock(dir, () => {
      const current = readBook(dir);
      if (!current.ok) return current;
      if (snapshot.original !== JSON.stringify(current.pages)) return stale();
      const result = commit(dir, pages, current);
      if (result.ok) snapshots.delete(pages);
      return result;
    });
  }

  function commit(dir, pages, source) {
    const history = source.book.pages.slice(0, -REVIEW_STORE_MAX_PAGES);
    const all = history.concat(pages);
    const file = fileOf(dir);
    try {
      const body = JSON.stringify({ ...source.book, version: REVIEW_STORE_VERSION, pages: all }, null, 1);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
      return { ok: true, file, pages: all.length };
    } catch (e) {
      log?.(`[review-store] 写 ${file} 失败：${e?.message ?? e}`);
      return failure('REVIEW_SAVE_FAILED', '整理稿未保存', '请检查磁盘空间与写权限后重试');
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
    if (`\n\n${x}\n\n`.includes(`\n\n${y}\n\n`)) return x;
    return `${x}\n\n${y}`;
  };

  // 只存调用标识和入参的摘要；不把会话编号、调用编号或第二份正文写进册子。
  const digest = value => process.getBuiltinModule('node:crypto').createHash('sha256')
    .update(JSON.stringify(value)).digest('hex');
  const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const invalidReceipt = () => failure('REVIEW_RECEIPT_INVALID', '整理册回执记录异常', '请先备份并核对整理册，不要重复提交');

  function prepareReceipt(book, request, fields) {
    if (![request?.sessionId, request?.callId].every(s => typeof s === 'string' && s.trim())) {
      return failure('REVIEW_REQUEST_INVALID', '整理页请求标识不完整', '请核对原会话和调用编号');
    }
    const key = digest(['review_write', request.sessionId, request.callId]);
    // 采用固定字段次序，排除本次执行时间、自动生成的页号和会变化的旧页状态。
    const input = digest(fields);
    if (!Object.hasOwn(book, 'writeReceipts')) book.writeReceipts = { version: 1, entries: {} };
    const index = book.writeReceipts;
    const entries = index?.entries;
    if (index?.version !== 1 || !entries || typeof entries !== 'object' || Array.isArray(entries)) return invalidReceipt();
    for (const [k, r] of Object.entries(entries)) {
      if (!isDigest(k) || !isDigest(r?.input) || typeof r.id !== 'string' || !r.id.trim() || r.id.length > 64
        || !Number.isSafeInteger(r.pages) || r.pages < 1 || typeof r.updated !== 'boolean'
        || typeof r.title !== 'string' || !r.title.trim() || !Number.isSafeInteger(r.chars) || r.chars < 1
        || (r.hint !== undefined && typeof r.hint !== 'string')) return invalidReceipt();
    }
    const old = entries[key];
    if (!old) return { ok: true, key, input };
    if (old.input !== input) return failure('REVIEW_REQUEST_CONFLICT', '同一调用的写入参数已变化', '重试请使用原参数；新记录或改口请发起新调用');
    const { id, title, chars, pages, updated, hint } = old;
    return { ok: true, id, title, chars, pages, updated, ...(hint ? { hint } : {}), reason: '', replayed: true };
  }

  /**
   * 写/改写一篇记忆锚点（她可以改口：同 id 覆盖，不同 id 新增）。
   * sourceText：写印象时那段对话的原文参考，留在页下；改写时不传则保留旧原文，传了则追在后面。
   * @returns {{ok:boolean, id?:string, title?:string, chars?:number, pages?:number, reason?:string}}
   */
  function writeUnlocked({ dir, id, title, body, period, at, memberIds, scene, persons, relation, tags, sourceText } = {}, { now, request, receiptHint } = {}) {
    const ts = Number(now) > 0 ? Number(now) : Date.now();
    const autoId = id == null || (typeof id === 'string' && !id.trim());
    const source = readBook(dir);
    if (!source.ok) return source;
    let receipt;
    if (request !== undefined) {
      receipt = prepareReceipt(source.book, request, { id, title, body, period, at, memberIds, scene, persons, relation, tags, sourceText });
      if (!receipt.ok || receipt.replayed) return receipt;
    }
    const { pages } = source;
    const match = locate(source, autoId ? newId(ts) : id);
    if (!match.ok) return match;
    const { idx, key: pageId } = match;
    if (autoId && idx >= 0) return conflict();
    const old = idx >= 0 ? pages[idx] : null;
    const draft = {
      id: pageId,
      title, body, period: period ?? old?.period ?? '', at: Number(at) > 0 ? Number(at) : ts,
      memberIds: memberIds ?? old?.memberIds, scene: scene ?? old?.scene,
      persons: persons ?? old?.persons, relation: relation ?? old?.relation, tags: tags ?? old?.tags,
      affect: old?.affect,
      sourceText: mergeSource(old?.sourceText, sourceText),
    };
    const norm = normalizeReviewPage(draft, {});
    if (!norm.ok) return withReason(norm.reason, 'REVIEW_INVALID_PAGE', '记忆页内容无效', '请检查标题与正文后重试');
    if (norm.page.id !== pageId) return invalidId();
    if (norm.page.sourceText !== draft.sourceText) return sourceOverflow();
    if (idx >= 0) {
      // 改口只替换本次提供的字段，不让归一化重写历史元数据和扩展字段。
      const patch = { title: norm.page.title, body: norm.page.body, chars: norm.page.chars, at: norm.page.at, sourceText: draft.sourceText };
      for (const [key, value] of Object.entries({ period, memberIds, scene, persons, relation, tags })) {
        if (value !== undefined) patch[key] = norm.page[key];
      }
      pages[idx] = { ...old, ...patch };
    } else {
      pages.push(norm.page);
    }
    const result = {
      id: norm.page.id, title: norm.page.title, chars: norm.page.chars,
      pages: source.book.pages.length + (idx < 0 ? 1 : 0), updated: idx >= 0,
    };
    if (receipt) {
      const hint = receiptHint?.();
      if (typeof hint === 'string' && hint) result.hint = hint;
      // 与本次页变更同一个 JSON、同一次改名。失败时既无新页也无独立的成功凭证。
      source.book.writeReceipts.entries[receipt.key] = { input: receipt.input, ...result };
    }
    const saved = commit(dir, pages, source);
    if (!saved.ok) return saved;
    return { ok: true, ...result, reason: '' };
  }

  function write(args = {}, opts = {}) {
    return withBookLock(args.dir, () => writeUnlocked(args, opts));
  }

  function byTitle(snapshot, title, opening) {
    const query = String(title ?? '').trim();
    if (!query) return notFound();
    const all = snapshot.book.pages;
    const hits = [];
    for (let i = 0; i < all.length; i++) {
      if (!String(all[i]?.title ?? '').includes(query)) continue;
      if (i < all.length - snapshot.pages.length) return notFound();
      hits.push(all[i]);
    }
    if (!hits.length) return notFound();
    if (hits.length > 1) return {
      ...withReason(opening ? 'ambiguous' : 'ambiguous-title', 'REVIEW_AMBIGUOUS_TITLE', '多篇记忆页匹配这个标题', '请提供更完整的标题或唯一编号'),
      ...(opening ? { title: '', candidates: hits.slice(0, 8).map(p => ({ id: p.id, title: p.title, period: p.period ?? '' })) } : {}),
    };
    return locate(snapshot, hits[0].id);
  }

  /**
   * 把一段原文参考附在刚写好的印象下面（她写 impression 后由宿主调用）。
   * 仅缺少 id 时允许按标题唯一匹配；已有同一段则不重复。
   */
  function attachSourceUnlocked({ dir, id, title, sourceText } = {}, { verifyTarget } = {}) {
    const source = String(sourceText ?? '').trim();
    if (!source) return withReason('empty-source', 'REVIEW_EMPTY_SOURCE', '原文为空', '请提供需追加的原文');
    const snapshot = readBook(dir);
    if (!snapshot.ok) return snapshot;
    const { pages } = snapshot;
    const match = id == null || (typeof id === 'string' && !id.trim())
      ? byTitle(snapshot, title, false) : locate(snapshot, id);
    if (!match.ok) return match;
    const { idx } = match;
    if (idx < 0) return notFound();
    const old = pages[idx];
    if (verifyTarget && !verifyTarget(old)) return failure('REVIEW_TARGET_CHANGED', '整理页与写入时不一致', '请核对原页版本');
    const merged = mergeSource(old?.sourceText, source);
    if (merged === String(old?.sourceText ?? '').trim()) {
      return { ok: true, id: old.id, title: old.title, attached: false, sourceChars: merged.length, pages: snapshot.book.pages.length };
    }
    const norm = normalizeReviewPage({ ...old, sourceText: merged }, {});
    if (!norm.ok) return withReason(norm.reason, 'REVIEW_INVALID_PAGE', '原记忆页内容无效', '请先备份并检查标题与正文');
    if (norm.page.id !== match.key) return invalidId();
    if (norm.page.sourceText !== merged) return sourceOverflow();
    pages[idx] = { ...old, sourceText: merged };
    const saved = commit(dir, pages, snapshot);
    if (!saved.ok) return saved;
    return {
      ok: true, id: norm.page.id, title: norm.page.title, attached: true,
      sourceChars: String(norm.page.sourceText ?? '').length, pages: saved.pages, reason: '',
    };
  }

  function attachSource(args = {}, opts = {}) {
    return withBookLock(args.dir, () => attachSourceUnlocked(args, opts));
  }

  /**
   * 「打开」一篇：按 id，未提供 id 时按标题子串唯一匹配。
   * 打开就记一次（openCount+1 / lastOpenedAt），否则冷热永远算不出来。
   */
  function openUnlocked({ dir, id, title, offset = 0, limit, config = {} } = {}, { now } = {}) {
    const ts = Number(now) > 0 ? Number(now) : Date.now();
    const source = readBook(dir);
    if (!source.ok) return source;
    const { pages } = source;
    const match = id == null || (typeof id === 'string' && !id.trim())
      ? byTitle(source, title, true) : locate(source, id);
    if (!match.ok) return match;
    const { idx, key: want } = match;
    if (idx < 0) return notFound();
    const out = expandReviewAnchor({ pages: [pages[idx]], id: want, offset, limit, config });
    if (!out.ok) return withReason(out.reason, 'REVIEW_INVALID_PAGE', '无法展开原记忆页', '请先备份并检查原页内容');
    let openCount = 0;
    let revived = false;
    if (idx >= 0 && typeof recordReviewOpen === 'function') {
      const rec = recordReviewOpen(pages[idx], { now: ts });
      pages[idx] = rec.page;
      openCount = Number(rec.page?.openCount) || 0;
      revived = rec.revived === true;
      const saved = commit(dir, pages, source);
      if (!saved.ok) return saved;
    }
    return {
      ok: true, id: want, title: out.title, text: out.text,
      offset: out.offset, nextOffset: out.nextOffset, totalChars: out.totalChars,
      sourceChars: out.sourceChars ?? 0, hasSource: out.hasSource === true,
      openCount, revived,
    };
  }

  function open(args = {}, opts = {}) {
    return withBookLock(args.dir, () => openUnlocked(args, opts));
  }

  /** 本轮注入的锚点块（只标题；暖冷/酸甜苦辣是系统补的，标题是她的字）。 */
  function anchors({ dir, records = [], config = {}, now } = {}) {
    const pages = load(dir);
    if (!pages.length) return { text: '', chars: 0, used: [], archived: 0, block: '' };
    const out = selectReviewAnchors({ pages, records, config, now: Number(now) > 0 ? Number(now) : Date.now() });
    if (!out.lines?.length) return { text: '', chars: 0, used: [], archived: out.archived ?? 0, block: out.block ?? '' };
    const text = `【记忆锚点】想细看就说要打开哪一篇（review_open 按标题即可）\n${out.lines.join('\n')}`;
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
