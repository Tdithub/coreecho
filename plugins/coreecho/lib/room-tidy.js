/**
 * room-tidy.js — 房间笔记的「上限 + 归档」执行者（宿主侧）。
 *
 * 为什么需要（core/self-memory.js 里登记的 contract）：
 *   `room` 层的登记是 `maxNotes: 80 / maxChars: 200`，但登记只是登记 ——
 *   真正写房间的是外部 MCP（`home_write`），我们不控制它的写入路径，
 *   所以没人执行上限。结果：笔记文件会一直长，她翻起来全是噪音。
 *
 * 本模块只做两件事，且都不改她的字：
 *   ① 超过 80 条 → 把**最早的**那些行原样搬到 `<房间>/_归档/<文件名>`（append，不覆盖）
 *   ② 主文件保留最后 80 条（标题行不计入、不搬）
 *
 * 明确不做的事（写在这里，免得下次的我以为是漏了）：
 *   · 不给她写的行补时间戳 —— 事后补是编造时间。要「写入即打戳」得改写入方（外部 MCP），
 *     或者另开一支我们自己的笔记工具；两者都不是本模块能替她决定的。
 *   · 不删任何内容。归档也是她的字，只是搬了地方。
 *   · 不碰暗号册（文件名含「暗号」）与 `_` / `.` 开头的文件：那是她自己划的边界。
 *
 * 判据住在 core（`planSelfNoteRetention`），本模块只做 IO —— 与 P7「文件 IO 归宿主」一致。
 */
import fsBase from 'node:fs';
import pathBase from 'node:path';
import { selfMemory } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';

export const ROOM_TIDY_VERSION = 1;

const DEFAULT_CAP = 80;            // 与 core SELF_MEMORY_LAYERS.room.maxNotes 同值
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function normalizeRoomTidyConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const roomCap = selfMemory.layerOf('room')?.maxNotes;
  const cap = Number.isFinite(Number(src.cap)) && Number(src.cap) > 0
    ? Math.min(2000, Math.floor(Number(src.cap)))
    : (Number.isFinite(Number(roomCap)) ? Number(roomCap) : DEFAULT_CAP);
  const intervalMs = Number.isFinite(Number(src.intervalMs)) && Number(src.intervalMs) >= 60_000
    ? Math.floor(Number(src.intervalMs))
    : DEFAULT_INTERVAL_MS;
  return {
    enabled: src.enabled !== false,     // 默认开：只搬不删，开着的代价是零
    dryRun: src.dryRun === true,        // 只算不搬（第一次上生产想观察就开这个）
    cap,
    intervalMs,
  };
}

/** 该不该动这个文件（她的边界优先）。 */
function tidable(name) {
  if (!name) return false;
  if (name.startsWith('_') || name.startsWith('.')) return false;
  if (name === 'README.md') return false;
  if (/暗号/.test(name)) return false;   // 硬边界：答案那一半永远不搬、不动
  return /\.(md|txt)$/i.test(name);
}

/**
 * 拆文件：标题行单独拿出来（不计数、不归档），其余按行。
 * 空行保留在正文里（她的排版），但不算「条」。
 */
export function splitNoteFile(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  let start = 0;
  // 只认**第一行**是标题：中间的 # 是她的小节，属于正文
  if (lines.length && /^#{1,2}\s+\S/.test(lines[0])) {
    title = lines[0];
    start = 1;
  }
  return { title, lines: lines.slice(start) };
}

/**
 * 纯规划：给「文件名 → 正文」，返回每个文件该搬走哪些行。
 * 用**行号**定位（不用行内容比对），否则两行文字一样时会把留着的也搬走。
 */
export function planRoomTidy(files, { cap = DEFAULT_CAP } = {}) {
  const out = [];
  for (const { name, text } of files) {
    const { title, lines } = splitNoteFile(text);
    const positions = lines.map((line, i) => ({ line, i })).filter((x) => String(x.line).trim());
    if (positions.length <= cap) {
      out.push({ name, title, lines, retire: [], overflow: 0 });
      continue;
    }
    // 判据住在 core：它假定「旧在前」，retire = 最早的那几条
    const plan = selfMemory.planSelfNoteRetention(positions.map((x) => x.line), { layerId: 'room' });
    const retirePositions = new Set(positions.slice(0, plan.overflow).map((x) => x.i));
    const kept = [];
    const retire = [];
    lines.forEach((line, i) => (retirePositions.has(i) ? retire.push(line) : kept.push(line)));
    out.push({ name, title, lines: kept, retire, overflow: plan.overflow });
  }
  return out;
}

function stampOf(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 真正执行（IO 都在这里）。
 * @returns {{ok:boolean, scanned:number, moved:number, files:Array, reason?:string}}
 */
export function tidyRoom({
  roomDir = '', cap = DEFAULT_CAP, dryRun = false, now = Date.now(),
  fs = fsBase, path = pathBase, log = () => {},
} = {}) {
  const report = { ok: true, scanned: 0, moved: 0, files: [] };
  if (!roomDir || !fs.existsSync(roomDir)) return { ...report, ok: false, reason: 'no-room-dir' };

  const targets = [];
  const collect = (dir, depth) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        // 她的边界：_ 与 . 开头的目录不翻（_归档 就在里面，别再归档自己）
        if (depth < 2 && !ent.name.startsWith('_') && !ent.name.startsWith('.')) collect(full, depth + 1);
        continue;
      }
      if (!tidable(ent.name)) continue;
      targets.push({ full, rel: path.relative(roomDir, full) });
    }
  };
  collect(roomDir, 0);

  const plans = planRoomTidy(
    targets.map((t) => ({ name: t.rel, text: fs.readFileSync(t.full, 'utf8') })),
    { cap },
  );
  for (const plan of plans) {
    report.scanned += 1;
    if (!plan.overflow) continue;
    const target = targets.find((t) => t.rel === plan.name);
    if (!target) continue;
    report.files.push({ name: plan.name, overflow: plan.overflow, retired: plan.retire.length });
    report.moved += plan.retire.length;
    if (dryRun) continue;

    // 归档：append 到 _归档/<rel>.md，带一行来源抬头（不是改她的行）
    const archivePath = path.join(roomDir, '_归档', plan.name);
    fs.mkdirSync(path.dirname(archivePath), { recursive: true });
    const header = fs.existsSync(archivePath) ? '' : `# 归档自 ${plan.name}（${stampOf(now)} 起）\n\n`;
    fs.appendFileSync(archivePath, `${header}${plan.retire.join('\n')}\n`);

    // 主文件：标题（若有）+ 保留下来的行，原子替换
    const parts = plan.title ? [plan.title, '', ...plan.lines] : plan.lines;
    const body = `${parts.join('\n').replace(/\n{3,}$/, '\n').replace(/\n*$/, '')}\n`;
    const tmp = `${target.full}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, target.full);
  }
  if (report.files.length) {
    const detail = report.files.map((f) => `${f.name} 搬 ${f.retired}`).join('、');
    log(`${dryRun ? '[预演] ' : ''}房间笔记归档：${report.moved} 条（${detail}）`);
  }
  return report;
}

/** 从记忆目录反推房间目录：<root>/characters/<id>/memory → <root>/home/<id>。
 *  与 memory_find 的口径必须一致（退错一层就是「收了个不存在的房间」）。 */
export function roomDirFor(memoryDir, path = pathBase) {
  const dir = String(memoryDir ?? '');
  if (!dir) return '';
  const charDir = path.dirname(dir);                    // <root>/characters/<id>
  const root = path.dirname(path.dirname(charDir));     // <root>
  return path.join(root, 'home', path.basename(charDir));
}

/** 定时器：启动后延迟 30s 跑一次，之后每 intervalMs 一次。饿死不影响主流程。 */
export function startRoomTidyTimer({ getRoomDir, getConfig, log = () => {} } = {}) {
  let stopped = false;
  let initial = null;
  let interval = null;
  const tick = () => {
    if (stopped) return;
    let cfg;
    try { cfg = normalizeRoomTidyConfig(getConfig?.() ?? {}); } catch { return; }
    if (!cfg.enabled) return;
    try {
      const roomDir = typeof getRoomDir === 'function' ? getRoomDir() : getRoomDir;
      if (!roomDir) return;
      tidyRoom({ roomDir, cap: cfg.cap, dryRun: cfg.dryRun, log });
    } catch (error) {
      log('[room-tidy] 归档失败（已忽略）：', String(error?.message ?? error).slice(0, 160));
    }
  };
  initial = setTimeout(tick, 30_000);
  initial.unref?.();
  interval = setInterval(tick, normalizeRoomTidyConfig(getConfig?.() ?? {}).intervalMs);
  interval.unref?.();
  return {
    started: true,
    runOnce: tick,
    stop() {
      stopped = true;
      if (initial) clearTimeout(initial);
      if (interval) clearInterval(interval);
    },
  };
}
