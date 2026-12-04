import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lastDiaryAt, mergeDiaryHintIntoPrompt } from '../plugins/coreecho/lib/memory-card.js';

// 日记冲动提示（MEMORY-ARCHITECTURE §16）：软信号 -> 提示词里的一段注释块，幂等合并、可摘除。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-diary-hint-'));
const prompt = path.join(tmp, 'memory-card-prompt-qq.md');
const diary = path.join(tmp, 'diary.jsonl');
fs.writeFileSync(prompt, '记忆卡正文\n', 'utf8');

// 1) 没有日记文件 -> 0
assert.equal(lastDiaryAt(diary), 0);

// 2) 写入一条 -> 读到它的 at（坏行跳过）
const at = Date.parse('2026-12-04T12:00:00+08:00');
fs.writeFileSync(diary, `${JSON.stringify({ at: new Date(at).toISOString(), text: '昨天' })}\n{broken\n`, 'utf8');
assert.equal(lastDiaryAt(diary), at);

// 3) 注入块
const hint = '你现在有写日记的冲动吗？想写就用 write_diary 记一笔。';
assert.deepEqual(mergeDiaryHintIntoPrompt(prompt, hint, fs), { ok: true });
let text = fs.readFileSync(prompt, 'utf8');
assert.ok(text.startsWith('记忆卡正文'));
assert.ok(text.includes('<!-- diary-hint:start -->'));
assert.ok(text.includes(hint));
assert.equal(text.split('<!-- diary-hint:start -->').length - 1, 1);

// 4) 再合并一次：不叠块，内容替换
mergeDiaryHintIntoPrompt(prompt, '换一句提示', fs);
text = fs.readFileSync(prompt, 'utf8');
assert.equal(text.split('<!-- diary-hint:start -->').length - 1, 1);
assert.ok(text.includes('换一句提示'));
assert.ok(!text.includes(hint));

// 5) hint 为空 -> 摘掉块，正文留着
mergeDiaryHintIntoPrompt(prompt, '', fs);
text = fs.readFileSync(prompt, 'utf8');
assert.ok(!text.includes('<!-- diary-hint'));
assert.ok(text.includes('记忆卡正文'));

// 6) 缺参不进异常
assert.equal(mergeDiaryHintIntoPrompt('', 'x', fs).ok, false);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('diary hint wiring OK');
