import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerReview } from '../plugins/coreecho-plus/host/review.js';
import { REVIEW_STORE_FILE } from '../src/bridge/review-store.js';

function host(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-host-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registered = new Map();
  const tools = {
    register(tool) {
      registered.set(tool.name, tool);
      return () => registered.delete(tool.name);
    },
  };
  const ctx = { get: name => name === 'tools' ? tools : null };
  const dispose = registerReview(ctx, { enabled: true, dir });
  t.after(dispose);
  const write = registered.get('review_write');
  const open = registered.get('review_open');
  assert.ok(write && open);
  return { write, open, file: path.join(dir, REVIEW_STORE_FILE) };
}

const page = { title: '合成页', body: '合成正文' };

test('宿主：坏册读取失败时，两支工具保留错误码与处理提示', async t => {
  const { write, open, file } = host(t);
  const broken = '{"pages":';
  fs.writeFileSync(file, broken);
  const expected = { code: 'REVIEW_READ_FAILED', hint: '请先备份并检查文件格式与读权限', message: /无法读取原整理稿/ };
  await assert.rejects(write.execute(page), expected);
  await assert.rejects(open.execute({ title: page.title }), expected);
  assert.equal(fs.readFileSync(file, 'utf8'), broken);
});

test('宿主：新增与打开计数均不能把落盘失败当作成功', async t => {
  const { write, open, file } = host(t);
  const { id } = await write.execute(page);
  const before = fs.readFileSync(file);
  fs.mkdirSync(`${file}.tmp`);
  const expected = { code: 'REVIEW_SAVE_FAILED', hint: '请检查磁盘空间与写权限后重试', message: /整理稿未保存/ };
  await assert.rejects(open.execute({ id }), expected);
  await assert.rejects(write.execute({ ...page, title: '第二页' }), expected);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('宿主：同册被占用时明确提示重试，不丢打开计数或假报新页成功', async t => {
  const { write, open, file } = host(t);
  const { id } = await write.execute(page);
  const before = fs.readFileSync(file);
  fs.mkdirSync(`${file}.lock`);
  const expected = { code: 'REVIEW_BUSY', hint: /重试/, message: /未保存/ };
  await assert.rejects(write.execute({ ...page, title: '另一页' }), expected);
  await assert.rejects(open.execute({ id }), expected);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.ok(fs.existsSync(`${file}.lock`));
});

test('宿主：未携带存储错误码时，保留各自的默认错误码', async t => {
  const { write, open } = host(t);
  // 参数读取异常由 runTool 捕获，未进入存储层，不会有存储错误码。
  const badArgs = { get title() { throw new Error('参数读取失败'); } };
  await assert.rejects(write.execute(badArgs), { code: 'REVIEW_WRITE_FAILED', message: '参数读取失败' });
  await assert.rejects(open.execute(badArgs), { code: 'REVIEW_OPEN_FAILED', message: '参数读取失败' });
});

test('宿主：成功时仍直接返回新增和打开结果', async t => {
  const { write, open } = host(t);
  const saved = await write.execute(page);
  assert.match(saved.id, /\S/);
  assert.deepEqual(saved, { id: saved.id, title: page.title, chars: page.body.length, pages: 1, updated: false });
  assert.deepEqual(await open.execute({ id: saved.id }), {
    title: page.title, text: page.body, offset: 0, nextOffset: 0, totalChars: page.body.length,
    sourceChars: 0, hasSource: false, openCount: 1, revived: false,
  });
});
