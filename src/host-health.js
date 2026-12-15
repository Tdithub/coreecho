// [localpatch:host-health] 宿主「模型轮失败」巡检。
//
// 背景（2026-12-13）：上游通道抖动时，DSH 宿主只把失败写进自己的日志
// （~/.dsh/logs/desktop-next*.jsonl，event=agent.failed，code 多为 PI_AI_ERROR，
// 正文是「当前模型暂时不可用」那种人话 + request id），桥接这边完全看不到，
// 只能事后人工翻日志。这个模块每分钟增量扫一遍，把新出现的失败写进
// bridge.log 告警行和 state/dsh-failures.jsonl 账本。
//
// 命名说明：不叫 dsh-health，那个名字已经是「profile 里 MCP/preset 健康检查」了。
//
// 设计要点：
// - 增量按字节偏移读，不重复解析整份日志；日志按天滚动，新文件从 0 开始。
// - 首次运行（没有 state 文件）只记水位、不报警，避免一上线就把历史失败倒出来。
// - 去重键 time|sessionId|turn，跨重启也去重（seen 存进 state，上限 400 条）。
// - 只读宿主日志，不改宿主任何东西；自身出错只回调，不影响桥接主循环。

import fs from 'node:fs';
import path from 'node:path';

const MAX_SEEN = 400;
const DEFAULT_INTERVAL_MS = 60 * 1000;

function resolveLogDir(explicit) {
  if (explicit) return explicit;
  const home =
    process.env.DSH_HOME ||
    process.env.DSH_DATA_DIR ||
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
  return path.join(home, 'logs');
}

function listLogFiles(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^desktop-next.*\.jsonl$/.test(n));
  } catch {
    return [];
  }
  return names.sort().map((n) => ({ name: n, file: path.join(dir, n) }));
}

/** 从 offset 读到文件末尾，只消费到最后一个换行，返回完整行。 */
function readNewChunk(file, offset) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { lines: [], nextOffset: offset };
  }
  if (stat.size <= offset) return { lines: [], nextOffset: offset };

  const len = stat.size - offset;
  const buf = Buffer.alloc(len);
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, offset);
  } catch {
    return { lines: [], nextOffset: offset };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }

  const text = buf.toString('utf8');
  const cut = text.lastIndexOf('\n');
  if (cut < 0) return { lines: [], nextOffset: offset };
  const consumed = text.slice(0, cut + 1);
  return {
    lines: text.slice(0, cut).split('\n').filter(Boolean),
    nextOffset: offset + Buffer.byteLength(consumed, 'utf8'),
  };
}

function parseFailure(line) {
  if (!line.includes('"event":"agent.failed"')) return null;
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    return null;
  }
  if (rec?.event !== 'agent.failed') return null;
  const fields = rec.fields || {};
  const error = rec.error || {};
  return {
    id: `${rec.time}|${fields.sessionId || ''}|${fields.turn ?? ''}`,
    time: rec.time || '',
    sessionId: fields.sessionId || '',
    turn: fields.turn ?? null,
    code: error.code || '',
    name: error.name || '',
    message: String(error.message || '').replace(/\s+/g, ' ').slice(0, 200),
  };
}

/**
 * 启动巡检。返回 { scanNow(), stop(), logDir }。
 * onAlerts(fresh[]) 只在有新失败时调用；onError(error) 用于记账失败，不抛。
 */
export function startHostHealthWatch(options = {}) {
  const intervalMs =
    Number(options.intervalMs) > 0 ? Number(options.intervalMs) : DEFAULT_INTERVAL_MS;
  const logDir = resolveLogDir(options.logDir);
  const stateFile = options.stateFile || path.join(process.cwd(), 'state', 'host-health.json');
  const historyFile = options.historyFile || path.join(path.dirname(stateFile), 'host-failures.jsonl');
  const onAlerts = typeof options.onAlerts === 'function' ? options.onAlerts : () => {};
  const onError = typeof options.onError === 'function' ? options.onError : () => {};

  const state = { version: 1, seen: [], files: {}, lastScanAt: null };
  let loaded = false;
  try {
    if (fs.existsSync(stateFile)) {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      state.seen = Array.isArray(raw.seen) ? raw.seen : [];
      state.files = raw.files && typeof raw.files === 'object' ? raw.files : {};
      state.lastScanAt = raw.lastScanAt || null;
      loaded = true;
    }
  } catch {
    loaded = false;
  }

  const seen = new Set(state.seen);
  const offsets = new Map(Object.entries(state.files).map(([k, v]) => [k, Number(v) || 0]));

  function saveState() {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(
        stateFile,
        JSON.stringify(
          {
            version: 1,
            seen: [...seen].slice(-MAX_SEEN),
            files: Object.fromEntries(offsets),
            lastScanAt: state.lastScanAt,
          },
          null,
          2,
        ),
      );
    } catch (error) {
      onError(error);
    }
  }

  if (!loaded) {
    // 首跑：把现有日志的水位直接推到末尾，只记账不报警。
    for (const { name, file } of listLogFiles(logDir)) {
      try {
        offsets.set(name, fs.statSync(file).size);
      } catch {}
    }
    state.lastScanAt = new Date().toISOString();
    saveState();
  }

  function scanNow() {
    const fresh = [];
    for (const { name, file } of listLogFiles(logDir)) {
      const offset = offsets.has(name) ? offsets.get(name) : 0;
      const { lines, nextOffset } = readNewChunk(file, offset);
      if (nextOffset !== offset) offsets.set(name, nextOffset);
      for (const line of lines) {
        const rec = parseFailure(line);
        if (!rec || seen.has(rec.id)) continue;
        seen.add(rec.id);
        fresh.push(rec);
      }
    }
    state.lastScanAt = new Date().toISOString();
    if (fresh.length) {
      try {
        fs.appendFileSync(historyFile, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n');
      } catch (error) {
        onError(error);
      }
      try {
        onAlerts(fresh);
      } catch (error) {
        onError(error);
      }
    }
    saveState();
    return fresh;
  }

  const timer = setInterval(() => {
    try {
      scanNow();
    } catch (error) {
      onError(error);
    }
  }, intervalMs);
  timer.unref?.();

  return {
    logDir,
    stateFile,
    scanNow,
    stop() {
      clearInterval(timer);
    },
  };
}

export { resolveLogDir, parseFailure, readNewChunk, listLogFiles };
