import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveDiaryPath, normalizeDiaryEntry, readDiary, appendDiaryEntry, renderDiary, writeDiaryTool, readDiaryTool, diaryImpulse, diaryPromptHint } from '../src/diary.js';

function memFs() {
  const store = new Map();
  return {
    store,
    fs: {
      readFileSync: (f) => { if (!store.has(f)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return store.get(f); },
      writeFileSync: (f, d) => store.set(f, d),
      appendFileSync: (f, d) => store.set(f, (store.get(f) ?? '') + d),
      mkdirSync: () => {},
    },
  };
}

test('路径落在日记目录', () => {
  // [localpatch:cross-platform] 期望值用 path.join 拼，否则 Windows 上 join 出 \c\mem\diary.jsonl 与 POSIX 字面量对不上
  const expected = path.join('/c/mem', 'diary.jsonl');
  assert.equal(resolveDiaryPath({ dir: '/c/mem' }), expected);
  assert.equal(resolveDiaryPath({ promptQq: '/c/mem/prompt-qq.md' }), expected);
});

test('空日记不写，正常日记规范化', () => {
  assert.equal(normalizeDiaryEntry({ text: '   ' }), null);
  const e = normalizeDiaryEntry({ text: '今天想明白一件事', mood: '平静', at: 1700000000000 });
  assert.equal(e.text, '今天想明白一件事');
  assert.equal(e.mood, '平静');
});

test('追加 + 读取（append-only，按时间倒序）', () => {
  const { fs } = memFs();
  const dir = '/c/mem';
  assert.equal(appendDiaryEntry(dir, { text: '第一篇', at: 1000 }, fs).ok, true);
  assert.equal(appendDiaryEntry(dir, { text: '第二篇', at: 2000 }, fs).ok, true);
  const out = readDiary(dir, fs, { maxEntries: 10 });
  assert.equal(out.entries.length, 2);
  assert.equal(out.entries[1].text, '第二篇');
  assert.equal(readDiary('/nope', fs, { maxEntries: 10 }).entries.length, 0, '文件不存在返回空');
});

test('渲染 + 工具契约', async () => {
  const { fs } = memFs();
  const dir = '/c/mem';
  const w = await writeDiaryTool({ text: '想写就写' }, { dir, fs, now: 1700000000000 });
  assert.equal(w.ok, true);
  const r = await readDiaryTool({ limit: 5 }, { dir, fs });
  assert.equal(r.ok, true);
  assert.match(r.result, /想写就写/);
  const empty = await writeDiaryTool({ text: '  ' }, { dir, fs });
  assert.equal(empty.ok, false);
});

test('日记冲动：强情绪/重要事件触发软信号，平静无事则沉默', () => {
  const now = new Date('2026-12-04T22:00:00').getTime();
  const strong = diaryImpulse({
    mood: 0.8,
    recentRecords: [{ importance: 80, createdAt: new Date(now - 1000).toISOString() }],
    lastDiaryAt: now - 8 * 3600 * 1000,
    now,
  });
  assert.equal(strong.worthWriting, true);
  assert.ok(strong.reasons.includes('强情绪'));

  const quiet = diaryImpulse({ mood: 0.1, recentRecords: [], lastDiaryAt: now, now });
  assert.equal(quiet.worthWriting, false);

  const hint = diaryPromptHint(strong);
  assert.match(hint, /写日记/);
  assert.equal(diaryPromptHint(quiet), '');
});
