/**
 * 记忆卡「空转维护不许写盘」的回归测试。
 *
 * 背景（2026-11-25 事故）：维护器 60 秒一跳，每跳都无条件
 *   ① 把 6.09MB 的 memory-card.json + 372KB 的 md + 两份 prompt + 分组块全量重写；
 *   ② 追加 2 行注入日志（18.9KB/行，含完整 ids 数组）；
 *   ③ 备份一份 5.8MB 的卡 —— 因为节流判据挂在 `card.lastDecayDate` 上，而写它的
 *      `applyDailyDecay()` 被 `cfg.legacyDecay === true` 挡着、该键又不在默认配置里，
 *      于是判据恒真。
 * 合计 ≈12MB/分钟 ≈17GB/天，backups 涨到 761 文件 / 467MB。
 *
 * 这个测试盯三件事，任何一件回退都会让上面的事故重演：
 *   A. 没有新消息的空转维护：memory-card.json / .md / prompt 的 mtime 与字节数不变；
 *   B. 空转维护不再往注入日志追加行；
 *   C. 一天之内只备份一次（不管维护跑多少跳）。
 * 另外验证 D：有真变更时照旧全量落盘（别把 throttle 写成「永不写」）。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-throttle-'));
const dshHome = path.join(tempRoot, 'dsh');
const qqbotRoot = path.join(tempRoot, 'qqbot');
fs.mkdirSync(path.join(dshHome, 'coreecho', 'characters', 'char-test'), { recursive: true });
fs.writeFileSync(path.join(dshHome, 'coreecho', 'characters', 'current.json'), JSON.stringify({
  version: 1,
  id: 'char-test',
  name: 'Throttle Test',
  epoch: 1,
  switchedAt: new Date().toISOString(),
}) + '\n');
const memoryDir = path.join(dshHome, 'coreecho', 'characters', 'char-test', 'memory');
fs.mkdirSync(memoryDir, { recursive: true });
fs.mkdirSync(path.join(qqbotRoot, 'state'), { recursive: true });
fs.mkdirSync(path.join(qqbotRoot, 'src'), { recursive: true });
fs.writeFileSync(path.join(qqbotRoot, 'config.json'), '{"ownerQQ":10001}\n');
fs.writeFileSync(path.join(qqbotRoot, 'src', 'bridge.js'), '// fake root for test\n');
fs.writeFileSync(path.join(dshHome, 'coreecho', 'config.json'), `${JSON.stringify({
  admin: { qq: '10001', biliMid: '', biliName: '', displayName: '主人', gentle: true },
  memoryCard: {
    enabled: true,
    ownerLabel: '主人',
    maxChars: 3000,
    injectMaxChars: { qq: 800, bili: 600 },
    notifyOwner: false,
    // 注入日志开着：这正是「空转也别记」要覆盖的场景。
    injectionLog: { enabled: true, maxBytes: 8 * 1024 * 1024 },
  },
}, null, 2)}\n`);

process.env.DSH_HOME = dshHome;
process.env.COREECHO_QQBOT_ROOT = qqbotRoot;
process.env.COREECHO_DISABLE_MEMORY_TIMER = '1';

const now = Date.now();
const inbox = path.join(memoryDir, 'memory-inbox.jsonl');
fs.writeFileSync(inbox, `${JSON.stringify({
  at: new Date(now - 60_000).toISOString(),
  kind: 'private',
  sender: '主人',
  senderId: '10001',
  isOwner: true,
  private: true,
  direct: true,
  text: '第一次跟角色说：以后就是一家人了',
})}\n`);

const mod = await import('../plugins/coreecho/lib/memory-card.js');
const paths = mod.memoryCardPaths();
const backupDir = path.join(dshHome, 'coreecho', 'backups');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const statOf = (file) => {
  const s = fs.statSync(file);
  return { mtimeMs: s.mtimeMs, size: s.size };
};

const fail = (msg) => { throw new Error(msg); };

try {
  // ── 第 1 跳：把 inbox 收进来，应当完整落盘一次 ──
  const first = await mod.runMemoryCardMaintenance({ now });
  assert.equal(first.ok, true);
  assert.equal(first.changed, true, '首次摄取必须算「有变更」');
  for (const file of [paths.json, paths.markdown, paths.promptQq, paths.promptBili]) {
    assert.equal(fs.existsSync(file), true, `缺少输出文件：${file}`);
  }

  // ── A：连续两跳空转，输出文件的 mtime 与字节数都不能动 ──
  // 中间 sleep 一下，保证「写了」和「没写」在 mtime 上能区分开（文件系统时间粒度）。
  await sleep(30);
  const before = {
    json: statOf(paths.json),
    markdown: statOf(paths.markdown),
    promptQq: statOf(paths.promptQq),
    promptBili: statOf(paths.promptBili),
  };
  const logFile = path.join(memoryDir, 'memory-injection-log.jsonl');
  const logBefore = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0;

  const idle1 = await mod.runMemoryCardMaintenance({ now: now + 60_000 });
  const idle2 = await mod.runMemoryCardMaintenance({ now: now + 120_000 });
  assert.equal(idle1.changed, false, '没有新消息时不该报告 changed');
  assert.equal(idle2.changed, false, '没有新消息时不该报告 changed');

  for (const [name, file] of [['json', paths.json], ['markdown', paths.markdown], ['promptQq', paths.promptQq], ['promptBili', paths.promptBili]]) {
    const after = statOf(file);
    assert.equal(after.size, before[name].size, `${name} 空转时字节数变了（说明又全量重写了一遍）`);
    assert.equal(after.mtimeMs, before[name].mtimeMs,
      `${name} 空转时 mtime 变了（说明又全量重写了一遍；mtime 不能变成「维护器心跳」）`);
  }

  // 卡片本身也不该被空转改脏：updatedAt 只在真变更时推进。
  const cardOnDisk = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  assert.equal(cardOnDisk.lastMaintenanceAt, new Date(now).toISOString(), 'idle maintenance should not bump lastMaintenanceAt');

  // 跨本地日只刷新日期相关渲染，不追加重复的注入审计，也不让 schema 时间戳漂移。
  const nextDay = new Date(now);
  nextDay.setDate(nextDay.getDate() + 1);
  nextDay.setHours(0, 5, 0, 0);
  const crossDayAt = nextDay.getTime();
  const crossDay = await mod.runMemoryCardMaintenance({ now: crossDayAt });
  assert.equal(crossDay.changed, false, '跨日刷新不应伪报记忆内容变更');
  assert.equal(fs.statSync(paths.markdown).mtimeMs > before.markdown.mtimeMs, true, '跨日应刷新日期相关 markdown');
  assert.equal(JSON.parse(fs.readFileSync(paths.json, 'utf8')).updatedAt, cardOnDisk.updatedAt, '跨日刷新不应改内容 updatedAt');

  // ── B：空转不许追加注入日志 ──
  const logAfter = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0;
  assert.equal(logAfter, logBefore, `空转维护仍在追加注入日志（${logBefore} → ${logAfter} 行）`);

  // ── C：一天之内只备份一次 ──
  // 关键回归点：旧实现借 card.lastDecayDate 节流，而它只在 legacyDecay 开着时前进。
  const roleScope = crypto.createHash('sha256').update(path.resolve(paths.dir)).digest('hex').slice(0, 10);
  const backupRe = new RegExp(`^memory-card-${roleScope}-(?:corrupt-)?\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z\\.json$`);
  let backups = fs.existsSync(backupDir)
    ? fs.readdirSync(backupDir).filter((n) => backupRe.test(n))
    : [];
  assert.equal(backups.length, 2, `两个本地日应各有 1 份 memory-card 备份，实际 ${backups.length} 份`);
  // 再跑几跳，仍然不许涨。
  for (let i = 3; i <= 6; i += 1) await mod.runMemoryCardMaintenance({ now: crossDayAt + i * 60_000 });
  backups = fs.existsSync(backupDir)
    ? fs.readdirSync(backupDir).filter((n) => backupRe.test(n))
    : [];
  assert.equal(backups.length, 2, `多跳之后备份份数涨到了 ${backups.length}（节流失效）`);

  // 强制衰减仍遵守每日备份上限，重复管理操作不能重复复制大卡。
  const beforeForced = backups.length;
  await mod.runMemoryCardMaintenance({ now: crossDayAt + 10 * 60_000, forceDecay: true });
  await mod.runMemoryCardMaintenance({ now: crossDayAt + 11 * 60_000, forceDecay: true });
  backups = fs.readdirSync(backupDir).filter((n) => backupRe.test(n));
  assert.equal(backups.length, beforeForced, '同一天重复 forceDecay 不应绕过每日备份上限');

  // 角色 B 应有自己独立的每日名额，不受角色 A 的备份影响。
  const secondMemoryDir = path.join(dshHome, 'coreecho', 'characters', 'char-second', 'memory');
  fs.mkdirSync(secondMemoryDir, { recursive: true });
  fs.writeFileSync(path.join(secondMemoryDir, 'memory-card.json'), JSON.stringify({ version: 1, records: [] }));
  fs.writeFileSync(path.join(dshHome, 'coreecho', 'characters', 'current.json'), JSON.stringify({
    version: 1, id: 'char-second', name: 'Second', epoch: 2, switchedAt: new Date().toISOString(),
  }) + '\n');
  await mod.runMemoryCardMaintenance({ now: crossDayAt + 12 * 60_000 });
  const secondScope = crypto.createHash('sha256').update(path.resolve(secondMemoryDir)).digest('hex').slice(0, 10);
  assert.ok(fs.readdirSync(backupDir).some((n) => n.startsWith(`memory-card-${secondScope}-`)), '角色 B 不应被角色 A 的备份占用名额');
  fs.writeFileSync(path.join(dshHome, 'coreecho', 'characters', 'current.json'), JSON.stringify({
    version: 1, id: 'char-test', name: 'Throttle Test', epoch: 1, switchedAt: new Date().toISOString(),
  }) + '\n');

  // 损坏卡只留一份当天原始快照；恢复后的后续 tick 不再重复备份。
  const thirdDay = new Date(crossDayAt);
  thirdDay.setDate(thirdDay.getDate() + 1);
  fs.writeFileSync(paths.json, '{corrupt');
  await mod.runMemoryCardMaintenance({ now: thirdDay.getTime() });
  await mod.runMemoryCardMaintenance({ now: thirdDay.getTime() + 60_000 });
  backups = fs.readdirSync(backupDir).filter((n) => backupRe.test(n));
  assert.equal(backups.length, beforeForced + 1, '损坏卡的日常快照也应计入当天限额');

  // ── D：真有新消息时照旧全量落盘（throttle 不能写成「永不写」）──
  fs.appendFileSync(inbox, `${JSON.stringify({
    at: new Date(now + 180_000).toISOString(),
    kind: 'private',
    sender: '主人',
    senderId: '10001',
    isOwner: true,
    private: true,
    direct: true,
    text: '今天一起去看海了，风很大',
  })}\n`);
  const withNews = await mod.runMemoryCardMaintenance({ now: now + 240_000 });
  assert.equal(withNews.changed, true, '有新消息时必须算 changed');
  assert.equal(withNews.addedQq, 1, '新消息要真的进卡');
  const afterNews = statOf(paths.json);
  assert.notEqual(afterNews.mtimeMs, before.json.mtimeMs, '有新消息时 memory-card.json 必须重写');
  const cardAfterNews = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  assert.ok(cardAfterNews.records.some((r) => String(r.text).includes('一起去看海')),
    '新记忆必须出现在盘上的卡里');
  assert.notEqual(cardAfterNews.updatedAt, cardOnDisk.updatedAt, '真变更时 updatedAt 要前进');
  const logAfterNews = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length;
  assert.ok(logAfterNews > logAfter, '有真变更时应当恢复记注入日志');

  console.log('memory-card throttle: OK');
} catch (error) {
  fail(error?.stack || String(error));
} finally {
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
}