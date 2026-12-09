// [localpatch:room-tidy] 房间笔记的「上限 + 归档」：只搬不删，且不碰她的边界。
//
// 这条测试要钉住四件事（任何一条破了都会丢她的字或动到不该动的东西）：
//   ① 超过 80 条 → 最早的搬进 `_归档/`，主文件留 80 条，标题不动；
//   ② 一个字都不丢：归档 + 主文件 = 原来的全部内容行；
//   ③ 边界文件（暗号册、README、`_`/`.` 开头）一行不动；
//   ④ dryRun 与幂等：预演不落盘，跑第二遍不再搬。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeRoomTidyConfig, planRoomTidy, splitNoteFile, tidyRoom, roomDirFor, ROOM_TIDY_VERSION,
} from '../plugins/coreecho/lib/room-tidy.js';

function makeRoom() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'room-tidy-'));
}

function noteLines(n, prefix = '第') {
  return Array.from({ length: n }, (_, i) => `2026-12-01 09:00 ${prefix}${i + 1} 条`);
}

test('splitNoteFile：只认第一行标题，正文里的 # 算她的字', () => {
  const r = splitNoteFile('# 我的册子\n\n2026-12-01 第一行\n## 小节\n正文\n');
  assert.equal(r.title, '# 我的册子');
  assert.ok(r.lines.some((l) => l === '## 小节'));
});

test('planRoomTidy：按行号搬最早的，不按文字比对', () => {
  const lines = ['同样一句', '同样一句', ...noteLines(79)];
  const [plan] = planRoomTidy([{ name: 'a.md', text: lines.join('\n') }], { cap: 80 });
  assert.equal(plan.overflow, 1);
  assert.deepEqual(plan.retire, ['同样一句']);
  assert.equal(plan.lines.filter((l) => l.trim()).length, 80);
});

test('tidyRoom：超 80 条 → 归档最早的、主文件留 80、标题不动', () => {
  const room = makeRoom();
  const original = [`# 记得的事`, '', ...noteLines(100)].join('\n');
  fs.writeFileSync(path.join(room, '记得的事.md'), `${original}\n`, 'utf8');

  const report = tidyRoom({ roomDir: room, cap: 80, log: () => {} });
  assert.equal(report.ok, true);
  assert.equal(report.moved, 20);

  const main = fs.readFileSync(path.join(room, '记得的事.md'), 'utf8');
  assert.ok(main.startsWith('# 记得的事'));
  const content = main.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  assert.equal(content.length, 80);
  // 留的是**最新的**那批
  assert.ok(content.includes('2026-12-01 09:00 第100 条'));
  assert.ok(!content.includes('2026-12-01 09:00 第1 条'));

  const archive = fs.readFileSync(path.join(room, '_归档', '记得的事.md'), 'utf8');
  assert.match(archive, /# 归档自 记得的事\.md/);
  assert.ok(archive.includes('第1 条'));
  assert.ok(archive.includes('第20 条'));
  assert.ok(!archive.includes('第21 条'));

  // 一个字都不丢
  const all = [...archive.split('\n'), ...content].filter((l) => l.trim() && !l.startsWith('#'));
  assert.equal(all.length, 100);
});

test('tidyRoom：边界文件一行不动（暗号册 / README / _ 开头）', () => {
  const room = makeRoom();
  for (const name of ['暗号册.md', 'README.md', '_草稿.md']) {
    fs.writeFileSync(path.join(room, name), `${noteLines(120).join('\n')}\n`, 'utf8');
  }
  const report = tidyRoom({ roomDir: room, cap: 80, log: () => {} });
  assert.equal(report.moved, 0);
  for (const name of ['暗号册.md', 'README.md', '_草稿.md']) {
    assert.equal(fs.readFileSync(path.join(room, name), 'utf8').split('\n').filter(Boolean).length, 120);
  }
  assert.equal(fs.existsSync(path.join(room, '_归档')), false);
});

test('tidyRoom：子目录里的笔记也会收（灵感/），_归档 不会被自己再归档', () => {
  const room = makeRoom();
  fs.mkdirSync(path.join(room, '灵感'), { recursive: true });
  fs.writeFileSync(path.join(room, '灵感', '点子.md'), `${noteLines(85).join('\n')}\n`, 'utf8');
  tidyRoom({ roomDir: room, cap: 80, log: () => {} });
  const archive = path.join(room, '_归档', '灵感', '点子.md');
  assert.equal(fs.existsSync(archive), true);
  assert.equal(fs.readFileSync(archive, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#')).length, 5);

  // 再跑一遍：主文件已 80 条，归档目录被跳过 → 不再搬
  const again = tidyRoom({ roomDir: room, cap: 80, log: () => {} });
  assert.equal(again.moved, 0);
});

test('tidyRoom：dryRun 只算不落盘', () => {
  const room = makeRoom();
  const before = `${noteLines(100).join('\n')}\n`;
  fs.writeFileSync(path.join(room, 'n.md'), before, 'utf8');
  const report = tidyRoom({ roomDir: room, cap: 80, dryRun: true, log: () => {} });
  assert.equal(report.moved, 20);
  assert.equal(fs.readFileSync(path.join(room, 'n.md'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(room, '_归档')), false);
});

test('normalizeRoomTidyConfig：默认开着、cap 跟 core 登记（80）', () => {
  const cfg = normalizeRoomTidyConfig();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.cap, 80);
  assert.equal(cfg.dryRun, false);
  assert.equal(normalizeRoomTidyConfig({ cap: 20 }).cap, 20);
  assert.equal(normalizeRoomTidyConfig({ enabled: false }).enabled, false);
  assert.equal(ROOM_TIDY_VERSION > 0, true);
});

test('roomDirFor：从记忆目录反推房间（退三层，与 memory_find 同口径）', () => {
  const memDir = path.join('C:', 'root', 'characters', 'char-x', 'memory');
  assert.equal(
    roomDirFor(memDir).replace(/\\/g, '/'),
    'C:/root/home/char-x',
  );
  assert.equal(roomDirFor(''), '');
});

test('接线：插件宿主真的启动了 room-tidy，并在 dispose 时停掉', () => {
  const src = fs.readFileSync(new URL('../plugins/coreecho/lib/index.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ startRoomTidyTimer, roomDirFor \} from '\.\/room-tidy\.js'/);
  assert.match(src, /roomTidyTimer = startRoomTidyTimer\(\{/);
  assert.match(src, /getRoomDir: \(\) =>[\s\S]{0,120}roomDirFor\(memoryCardPaths\(\)\.dir\)/);
  assert.match(src, /roomTidyTimer\?\.stop\?\.\(\)/);
});
