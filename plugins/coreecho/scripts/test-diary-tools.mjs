import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerDiary } from '../../coreecho-plus/host/diary.js';

// 设计（MEMORY-ARCHITECTURE §16）：日记本只给本子和笔，动作 = agent-toolbox 的
// write_diary / read_diary，宿主注入 fs / diaryDir / now。这里把「宿主」换成临时目录。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-diary-'));
const registered = [];
const ctx = {
  get: (name) => (name === 'tools' ? { register: (tool) => { registered.push(tool); return () => {}; } } : undefined),
};
const logs = [];
const dispose = registerDiary(ctx, { enabled: true, log: (m) => logs.push(m), diaryDir: tmp });

assert.deepEqual(registered.map((t) => t.name).sort(), ['read_diary', 'write_diary']);
assert.ok(logs.some((l) => l.includes('write_diary')), '注册后应有一条日志');

const write = registered.find((t) => t.name === 'write_diary');
const read = registered.find((t) => t.name === 'read_diary');

// 写：空正文要失败（空日记不写是 diary.js 的规则）。
await assert.rejects(() => write.execute({ text: '   ' }));
const written = await write.execute({
  text: '今天她把一年份的记忆跑完了，看到 600 条上限被挤掉三次，没说什么。',
  mood: '有点闷',
  tags: ['记忆', '夜'],
});
assert.ok(written && typeof written === 'object', '写成功应返回结果对象');

// 盘上真的落了 diary.jsonl，而且正文原样。
const diaryFile = path.join(tmp, 'diary.jsonl');
assert.ok(fs.existsSync(diaryFile), 'diary.jsonl 应该被写出来');
const lines = fs.readFileSync(diaryFile, 'utf8').trim().split('\n').filter(Boolean);
assert.equal(lines.length, 1);
const entry = JSON.parse(lines[0]);
assert.equal(entry.mood, '有点闷');
assert.ok(String(entry.text).includes('600 条上限'));
assert.deepEqual(entry.tags, ['记忆', '夜']);

// 读：能读回刚写的那篇。
const back = await read.execute({ limit: 5 });
const text = typeof back === 'string' ? back : JSON.stringify(back);
assert.ok(text.includes('600 条上限'), '读回来的内容里应有刚写的正文');

// 再写一篇：renderDiary 按时间正序贴（读最近 limit 篇，最早的在前）。
await write.execute({ text: '第二篇：只是想试试笔。' });
const back2 = await read.execute({});
const text2 = typeof back2 === 'string' ? back2 : JSON.stringify(back2);
assert.ok(text2.indexOf('600 条上限') < text2.indexOf('第二篇'), '应保留时间正序');

// 关掉就没有笔（enabled !== true 时不注册任何工具）。
const regOff = [];
const ctxOff = { get: () => ({ register: (t) => { regOff.push(t); } }) };
registerDiary(ctxOff, { enabled: false, log: () => {}, diaryDir: tmp });
assert.equal(regOff.length, 0);

dispose();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('diary tools wiring OK');
