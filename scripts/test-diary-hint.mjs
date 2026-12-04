import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { diaryHintFile, lastDiaryAt, writeDiaryHint } from '../plugins/coreecho/lib/memory-card.js';

// 日记冲动提示（MEMORY-ARCHITECTURE §16）：软信号 -> 一个小文件，桥接拼提示词时追加。
// 为什么不是直接写 prompt-qq.md：那份文件有「空转不许重写」的节流契约（mtime 不能当心跳），
// 冲动分天天变，混进去节流就失效；这里按内容比较，没变就不碰磁盘。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-diary-hint-'));
const diary = path.join(tmp, 'diary.jsonl');
const hintFile = diaryHintFile(tmp);
assert.equal(hintFile, path.join(tmp, 'diary-hint.md'));

// 1) 没有日记文件 -> 0
assert.equal(lastDiaryAt(diary), 0);

// 2) 写入一条 -> 读到它的 at（坏行跳过）
const at = Date.parse('2026-12-04T12:00:00+08:00');
fs.writeFileSync(diary, `${JSON.stringify({ at: new Date(at).toISOString(), text: '昨天' })}\n{broken\n`, 'utf8');
assert.equal(lastDiaryAt(diary), at);

// 3) 写提示 -> 落地一个小文件，正文原样
const hint = '你现在有写日记的冲动吗？想写就用 write_diary 记一笔。';
assert.deepEqual(writeDiaryHint(tmp, hint, fs), { ok: true });
assert.equal(fs.readFileSync(hintFile, 'utf8').trim(), hint);

// 4) 同样的提示再写一次：内容没变就不动磁盘（mtime 不动）
const mtimeBefore = fs.statSync(hintFile).mtimeMs;
await new Promise((r) => setTimeout(r, 20));
assert.deepEqual(writeDiaryHint(tmp, hint, fs), { ok: true, unchanged: true });
assert.equal(fs.statSync(hintFile).mtimeMs, mtimeBefore, '内容没变时不该重写 hint 文件');

// 5) 换一句 -> 覆盖
writeDiaryHint(tmp, '换一句提示', fs);
assert.equal(fs.readFileSync(hintFile, 'utf8').trim(), '换一句提示');

// 6) hint 为空 -> 删文件
writeDiaryHint(tmp, '', fs);
assert.equal(fs.existsSync(hintFile), false, '没有冲动时不该留提示文件');
assert.deepEqual(writeDiaryHint(tmp, '', fs), { ok: true, unchanged: true }, '文件本来就没有，再删一次应当幂等');

// 7) 缺参不进异常
assert.equal(writeDiaryHint('', 'x', fs).ok, false);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('diary hint wiring OK');
