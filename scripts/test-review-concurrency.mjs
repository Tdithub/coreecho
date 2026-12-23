import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createReviewStore, REVIEW_STORE_FILE } from '../src/bridge/review-store.js';
import * as core from '../core/review-anchor.js';

const page = id => ({ id, title: id, body: `正文${id}` });
const store = (memoryDir, io = fs) => createReviewStore({ fs: io, path, memoryDir, core });
const wait = new Int32Array(new SharedArrayBuffer(4));

// 子进程读完旧册后，停在实际写入前。由另一个进程的抢锁动作放行，不靠启动时间猜顺序。
if (process.argv[2] === 'hold-book') {
  const dir = process.argv[3];
  const writer = store(dir, { ...fs, writeFileSync(file, ...args) {
    if (String(file).endsWith(`${REVIEW_STORE_FILE}.tmp`)) {
      fs.writeFileSync(path.join(dir, 'ready'), '');
      if (process.argv[4] === 'crash') process.exit(42);
      const until = Date.now() + 10000;
      while (!fs.existsSync(path.join(dir, 'release'))) {
        if (Date.now() >= until) throw new Error('等待测试进程超时');
        Atomics.wait(wait, 0, 0, 2);
      }
    }
    return fs.writeFileSync(file, ...args);
  } });
  assert.equal(writer.write(page('A')).ok, true);
} else {
  function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-race-'));
    t.after(() => {
      assert.equal(fs.realpathSync(dir), path.join(fs.realpathSync(os.tmpdir()), path.basename(dir)));
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const book = store(dir);
    assert.ok(book.write(page('seed')).ok);
    return { dir, book, file: book.file(), lock: `${book.file()}.lock` };
  }

  async function contend(dir, run, mode = 'wait') {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'hold-book', dir, mode], { stdio: 'inherit' });
    const exit = once(child, 'exit');
    const release = () => fs.writeFileSync(path.join(dir, 'release'), '');
    try {
      const until = Date.now() + 10000;
      while (!fs.existsSync(path.join(dir, 'ready'))) {
        assert.ok(Date.now() < until, '子进程未到达写入屏障');
        Atomics.wait(wait, 0, 0, 5);
      }
      if (mode === 'crash') assert.equal((await exit)[0], 42);
      run(release);
    } finally {
      release();
      assert.equal((await exit)[0], mode === 'crash' ? 42 : 0);
    }
  }

  for (const action of ['write', 'open', 'attachSource']) {
    test(`${action} 短冲突：获得写入权后重读，保留两个进程的结果`, async t => {
      const { dir, file, lock } = fixture(t);
      let contended = false;
      await contend(dir, release => {
        const second = store(dir, { ...fs, mkdirSync(name, opts) {
          try { return fs.mkdirSync(name, opts); } catch (e) {
            if (name === lock && e.code === 'EEXIST') { contended = true; release(); }
            throw e;
          }
        } });
        const result = second[action](action === 'write' ? page('B') : { id: 'seed', sourceText: '资料' });
        assert.ok(result.ok, result.reason);
      });
      const { pages } = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(pages.map(p => p.id), action === 'write' ? ['seed', 'A', 'B'] : ['seed', 'A']);
      assert.equal(pages[0].openCount, action === 'open' ? 1 : 0);
      assert.equal(pages[0].sourceText, action === 'attachSource' ? '资料' : '');
      assert.ok(contended);
      assert.ok(!fs.existsSync(lock));
    });
  }

  test('长冲突明确超时，可读原册、另册可写，释放后能重试', async t => {
    const { dir, file, book, lock } = fixture(t);
    await contend(dir, () => {
      const before = fs.readFileSync(file);
      const result = book.write(page('B'));
      assert.equal(result.code, 'REVIEW_BUSY');
      assert.ok(!result.ok && result.hint);
      assert.ok(fs.existsSync(lock));
      assert.deepEqual(fs.readFileSync(file), before);
      assert.deepEqual(book.load().map(p => p.id), ['seed']);
      assert.ok(store(path.join(dir, 'other')).write(page('X')).ok);
    });
    assert.ok(book.write(page('B')).ok);
    assert.deepEqual(book.load().map(p => p.id), ['seed', 'A', 'B']);
  });

  test('持锁进程退出：即使锁龄很长也不抢占，原册不变', async t => {
    const { dir, book, file, lock } = fixture(t);
    const before = fs.readFileSync(file);
    await contend(dir, () => {
      fs.utimesSync(lock, 1, 1);
      assert.equal(book.open({ id: 'seed' }).code, 'REVIEW_BUSY');
      assert.ok(fs.existsSync(lock));
      assert.deepEqual(fs.readFileSync(file), before);
    }, 'crash');
  });

  test('旧窗、跨册、来源不明的整批保存不能覆盖新内容', t => {
    const { dir, book, file } = fixture(t);
    const old = book.load();
    assert.ok(store(dir).attachSource({ id: 'seed', sourceText: '原话' }).ok);
    const before = fs.readFileSync(file);
    for (const pages of [old, [], [...book.load()]]) assert.equal(book.save(dir, pages).code, 'REVIEW_STALE_SNAPSHOT');
    assert.deepEqual(fs.readFileSync(file), before);
    const fresh = book.load();
    assert.equal(book.save(path.join(dir, 'other'), fresh).code, 'REVIEW_STALE_SNAPSHOT');
    fresh[0].title = '新标题';
    assert.ok(book.save(dir, fresh).ok);
    assert.equal(book.load()[0].sourceText, '原话');
    assert.equal(book.load()[0].title, '新标题');
  });

  test('写入异常和校验中断均释放本进程的锁', t => {
    const { dir, book, lock, file } = fixture(t);
    const before = fs.readFileSync(file);
    const broken = store(dir, { ...fs, renameSync() { throw Error('模拟替换失败'); } });
    assert.equal(broken.write(page('bad')).code, 'REVIEW_SAVE_FAILED');
    assert.ok(!fs.existsSync(lock));
    assert.throws(() => book.attachSource({ id: 'seed', sourceText: '资料' }, { verifyTarget() { throw Error('中断'); } }), /中断/);
    assert.ok(!fs.existsSync(lock));
    assert.deepEqual(fs.readFileSync(file), before);
    assert.ok(book.open({ id: 'seed' }).ok);
  });
}
