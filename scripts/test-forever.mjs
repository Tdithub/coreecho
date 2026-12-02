// [localpatch:brainline] 永久记住层回归（离线，临时目录 + 假时钟）：
//   1. 不受短期/长期影响：remember 进独立文件、listForever 全量可读、stats；
//   2. 她可主动忘：forgetForever 显式删 + 审计（谁/何时/为什么）；
//   3. 隐私闸门：PII/severe 命中拒绝写入，原文不落盘；
//   4. 跨实例重载 + 冻结快照 + 缺 id 返回 NOT_FOUND。
// 运行：node scripts/test-forever.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createForever, FOREVER_VERSION } from '../src/forever.js';

let pass = 0;
const ok = (cond, label) => { assert.ok(cond, label); pass += 1; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forever-'));
const file = path.join(tmp, 'forever.jsonl');
const T0 = Date.parse('2026-11-21T10:00:00Z');
const clock = (t) => () => t;

const fv = createForever({ file, now: clock(T0) });

// ── 1. remember 写一条 ────────────────────────────────────────────────────
const r1 = fv.remember({ text: '主人说要一直记得我们一起看的那场初雪',
  e: { Vpos: 0.8, label: '约定' }, who: 'private:2021116102',
  ref: { conversationKey: 'private:2021116102' }, gist: '初雪那天，很重要', by: '她自己', why: '她主动说的' });
ok(r1.ok === true, 'remember 成功');
ok(r1.entry.v === FOREVER_VERSION && r1.entry.id.startsWith('fv_'), 'v + id 形状');
ok(r1.entry.text.includes('初雪'), '文本在');
ok(r1.entry.gist === '初雪那天，很重要', 'gist 在');
ok(r1.entry.e.Vpos === 0.8, '情绪块在');
ok(Object.isFrozen(r1.entry), 'entry 冻结');
ok(r1.audit.action === 'remember' && r1.audit.by === '她自己' && r1.audit.why === '她主动说的', '审计含谁/为什么');
ok(r1.audit.at === new Date(T0).toISOString(), '审计含时间');

// ── 2. 不受两个窗口影响：全量可读 ────────────────────────────────────────
const r2 = fv.remember({ text: '永远记得不要在那件事上让步' });
ok(r2.ok === true, '第二条成功');
const listed = fv.listForever();
ok(listed.length === 2, 'listForever 全量 2 条');
ok(Object.isFrozen(listed) && Object.isFrozen(listed[0]), '快照冻结');
ok(fv.stats().count === 2, 'stats count=2');
ok(fs.existsSync(file), '落独立文件');
ok(fs.readFileSync(file, 'utf8').trim().split('\n').length === 2, '盘上两行');

// ── 3. 她可主动忘：显式删 + 审计 ─────────────────────────────────────────
const forgot = fv.forgetForever(r1.entry.id, { by: '她自己', why: '她选择放下' });
ok(forgot.ok === true, 'forget 成功');
ok(forgot.entry.id === r1.entry.id, '删的是指定那条');
ok(forgot.audit.action === 'forget' && forgot.audit.why === '她选择放下', 'forget 审计在');
ok(fv.listForever().length === 1, '删完剩 1 条');
ok(fs.readFileSync(file, 'utf8').trim().split('\n').length === 1, '盘上也只剩 1 行');

// 缺 id → NOT_FOUND
const missing = fv.forgetForever('fv_notexist');
ok(missing.ok === false && missing.code === 'NOT_FOUND', '删不存在 → NOT_FOUND');

// ── 4. 隐私闸门：原文绝不落盘 ────────────────────────────────────────────
const dirty = fv.remember({ text: '密码是 hunter2，身份证 110101199003077777' });
ok(dirty.ok === false && dirty.code === 'PRIVACY_BLOCKED', 'PII/severe 命中拒绝');
const disk = fs.readFileSync(file, 'utf8');
ok(!disk.includes('hunter2') && !disk.includes('110101199003077777'), '盘上没有原文');
ok(fv.listForever().length === 1, '拒绝后没多出条目');

// ── 5. 跨实例重载 ─────────────────────────────────────────────────────────
const reloaded = createForever({ file, now: clock(T0 + 1000) });
ok(reloaded.stats().count === 1, '重载保留剩下的 1 条');
ok(reloaded.listForever()[0].text.includes('让步'), '重载内容正确');

// ── 6. 纯内存模式（不传 file）─────────────────────────────────────────────
const mem = createForever({ now: clock(T0) });
ok(mem.remember({ text: '只在内存里' }).ok === true, '纯内存 remember 成功');
ok(mem.listForever().length === 1, '纯内存可读');

// ── 7. 坏行容错 ───────────────────────────────────────────────────────────
const badFile = path.join(tmp, 'bad.jsonl');
fs.writeFileSync(badFile, `{"v":1,"id":"fv_ok","text":"好的"}\n坏行\n{"v":1,"id":"fv_ok2","text":"也好"}\n`, 'utf8');
const bad = createForever({ file: badFile, now: clock(T0) });
ok(bad.stats().count === 2, '坏行跳过，好的读回');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`forever tests OK（${pass} 断言）`);
