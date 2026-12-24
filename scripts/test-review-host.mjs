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
const exec = { agent: { id: 'session-a' }, callId: 'call-1' };

test('宿主：同一调用重放原回执，不重算场地提示；换正文拒绝且原册不变', async t => {
  const { write, file } = host(t);
  const args = { ...page, memberIds: ['a', 'b'] };
  const first = await write.execute(args, exec);
  assert.deepEqual(first, { id: first.id, title: page.title, chars: page.body.length, pages: 1, updated: false });
  fs.writeFileSync(path.join(path.dirname(file), 'memory-card.json'), JSON.stringify({ records: [
    { id: 'a', conversationKey: 'group:1' }, { id: 'b', conversationKey: 'private:2' },
  ] }));
  const next = await write.execute(args, { ...exec, callId: 'call-2' });
  assert.match(next.hint, /不同场地/);
  assert.notEqual(next.id, first.id);
  assert.equal(next.pages, 2);
  const before = fs.readFileSync(file);
  fs.writeFileSync(path.join(path.dirname(file), 'memory-card.json'), '{"records":[]}');
  assert.deepEqual(await write.execute(args, { ...exec, callId: 'call-2' }), { ...next, replayed: true });
  assert.deepEqual(await write.execute({ ...args }, exec), { ...first, replayed: true });
  await assert.rejects(write.execute({ ...args, body: '换了正文' }, exec), {
    code: 'REVIEW_REQUEST_CONFLICT', message: /\S/, hint: /\S/,
  });
  assert.deepEqual(fs.readFileSync(file), before);
});

test('宿主：同内容同调用号在不同会话或不同册各自独立', async t => {
  const { write } = host(t);
  const first = await write.execute(page, exec);
  const second = await write.execute(page, { ...exec, agent: { id: 'session-b' } });
  assert.notEqual(second.id, first.id);
  assert.equal(second.pages, 2);
  assert.equal(second.replayed, undefined);
  const other = host(t);
  const separate = await other.write.execute(page, exec);
  assert.equal(separate.pages, 1);
  assert.equal(separate.replayed, undefined);
  assert.equal(JSON.parse(fs.readFileSync(other.file, 'utf8')).pages.length, 1);
  assert.deepEqual(await write.execute(page, exec), { ...first, replayed: true });
});

test('宿主：参数不能伪造请求身份；旧宿主、残缺或非字符串身份均不合并', async t => {
  const { write } = host(t);
  const request = { sessionId: exec.agent.id, callId: exec.callId };
  const forged = { ...page, ...request, agent: exec.agent, request, reviewRequest: request };
  for (const key of ['sessionId', 'callId', 'agent', 'request', 'reviewRequest']) {
    assert.ok(!Object.hasOwn(write.parameters.properties, key));
  }
  const first = await write.execute(page, exec);
  let count = 1;
  for (const context of [
    undefined, { agent: exec.agent }, { callId: exec.callId },
    { ...exec, callId: ' ' }, { ...exec, agent: { id: '' } },
    { ...exec, callId: 1 }, { ...exec, agent: { id: 1 } },
  ]) {
    for (let i = 0; i < 2; i++) {
      const saved = await write.execute(forged, context);
      assert.equal(saved.pages, ++count);
      assert.equal(saved.replayed, undefined);
    }
  }
  assert.deepEqual(await write.execute({ ...forged, callId: 'fake', request: {} }, exec), { ...first, replayed: true });
});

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
