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
assert.match(String(written.day || ''), /^\d{4}-\d{2}-\d{2}$/, '返回里带「哪天」这一篇');
assert.ok(Number(written.chars) > 0, '返回里带字数');

// [localpatch:diary-md] 盘上落的是 markdown 那本（一天一篇），不是 diary.jsonl。
// 定位文档 §四：真档案只该有一本——两支笔写 jsonl、注入读 md 就等于写了她自己看不见。
const diaryFile = path.join(tmp, 'whale-diary.md');
assert.ok(fs.existsSync(diaryFile), '没有 bili 层时应落到 <memory>/whale-diary.md');
assert.equal(fs.existsSync(path.join(tmp, 'diary.jsonl')), false, '不再分叉出 diary.jsonl');
const raw = fs.readFileSync(diaryFile, 'utf8');
assert.match(raw, /^# 鲸鱼日记/, '空文件落地时补抬头');
assert.match(raw, new RegExp(`## ${written.day}`), '按天开节');
assert.ok(raw.includes('600 条上限'), '正文原样落盘');

// 读：能读回刚写的那篇（md 渲染成「【日期】正文」）。
const back = await read.execute({ limit: 5 });
const text = typeof back === 'string' ? back : JSON.stringify(back);
assert.ok(text.includes('600 条上限'), '读回来的内容里应有刚写的正文');
assert.ok(text.includes(written.day), '读回来的行首带日期');

// 同一天再写一篇：追加到当天那一节，不新开节（一天只有一篇）。
await write.execute({ text: '第二篇：只是想试试笔。' });
const raw2 = fs.readFileSync(diaryFile, 'utf8');
assert.equal((raw2.match(/^## /gm) || []).length, 1, '同一天再写不新开日期节');
const back2 = await read.execute({});
const text2 = typeof back2 === 'string' ? back2 : JSON.stringify(back2);
assert.ok(text2.indexOf('600 条上限') < text2.indexOf('第二篇'), '同一篇里保持书写顺序');
assert.equal(text2.match(/【\d{4}-\d{2}-\d{2}】/g)?.length, 1, '读只出一篇（一天一篇）');

// 按日期区间翻：since 在未来 → 读不到。
const none = await read.execute({ since: '2999-01-01' });
assert.ok(String(typeof none === 'string' ? none : JSON.stringify(none)).includes('还没写过'), '区间外返回空态而不是报错');

// 关掉就没有笔（enabled !== true 时不注册任何工具）。
const regOff = [];
const ctxOff = { get: () => ({ register: (t) => { regOff.push(t); } }) };
registerDiary(ctxOff, { enabled: false, log: () => {}, diaryDir: tmp });
assert.equal(regOff.length, 0);

dispose();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('diary tools wiring OK');
