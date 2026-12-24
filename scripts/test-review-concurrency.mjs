import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createReviewStore, REVIEW_STORE_FILE } from '../src/bridge/review-store.js';
import * as core from '../core/review-anchor.js';

const page = id => ({ id, title: id, body: `正文${id}` });
const store = (memoryDir, io = fs) => createReviewStore({ fs: io, path, memoryDir, core });
const wait = new Int32Array(new SharedArrayBuffer(4));
const input = { title: '同次调用', body: '合成正文' };
const options = { request: { sessionId: 's', callId: 'c' } };

function waitForHolder(dir, release) {
  // 在同一连接上先以零等待确认真正的 SQLITE_BUSY，才让持有者继续并执行产品的限时等待。
  class ObservedDB extends DatabaseSync {
    exec(sql) {
      if (sql === 'BEGIN IMMEDIATE') {
        super.exec('PRAGMA busy_timeout=0');
        assert.throws(() => super.exec(sql), { errcode: 5 });
        super.exec('PRAGMA busy_timeout=120');
        release();
      }
      return super.exec(sql);
    }
  }
  return createReviewStore({ fs, path, core, memoryDir: dir, getDatabaseSync: () => ObservedDB });
}

// 子进程在原子替换前或后停住，直到父进程确认冲突并放行，或被测试强制结束。
if (process.argv[2] === 'hold-book') {
  const dir = process.argv[3];
  const after = process.argv[4] === 'after';
  const writer = store(dir, { ...fs, renameSync(from, to) {
    if (after) fs.renameSync(from, to);
    fs.writeFileSync(path.join(dir, 'ready'), '');
    const until = Date.now() + 10000;
    while (!fs.existsSync(path.join(dir, 'release'))) {
      if (Date.now() >= until) throw new Error('等待测试进程超时');
      Atomics.wait(wait, 0, 0, 2);
    }
    if (!after) fs.renameSync(from, to);
  } });
  if (process.argv[5] === '--request') {
    const result = writer.write(input, options);
    assert.equal(result.ok, true);
    fs.writeFileSync(path.join(dir, 'first-result'), JSON.stringify(result));
  } else {
    assert.equal(writer.write(page(process.argv[5])).ok, true);
  }
} else if (process.argv[2] === 'retry-book') {
  const dir = process.argv[3];
  const writer = process.argv[4] === 'wait'
    ? waitForHolder(dir, () => fs.writeFileSync(path.join(dir, 'release'), ''))
    : store(dir);
  fs.writeFileSync(path.join(dir, 'retry-result'), JSON.stringify(writer.write(input, options)));
} else {
  function fixture(t, { empty = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-race-'));
    t.after(() => {
      assert.equal(fs.realpathSync(dir), path.join(fs.realpathSync(os.tmpdir()), path.basename(dir)));
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const book = store(dir);
    if (empty) fs.writeFileSync(book.file(), JSON.stringify({ pages: [] }));
    else assert.ok(book.write(page('seed')).ok);
    return { dir, book, file: book.file(), lock: `${book.file()}.lock`, guard: `${book.file()}.guard.sqlite` };
  }

  async function contend(dir, run, mode = 'wait', id = 'A') {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'hold-book', dir, mode, id], { stdio: 'inherit' });
    const exit = once(child, 'exit');
    const release = () => fs.writeFileSync(path.join(dir, 'release'), '');
    try {
      const until = Date.now() + 10000;
      while (!fs.existsSync(path.join(dir, 'ready'))) {
        assert.ok(Date.now() < until, '子进程未到达写入屏障');
        Atomics.wait(wait, 0, 0, 5);
      }
      if (mode !== 'wait') {
        assert.ok(child.kill('SIGKILL'));
        assert.equal((await exit)[1], 'SIGKILL');
      }
      run(release);
    } finally {
      if (mode === 'wait') release();
      const [code] = await exit;
      if (mode === 'wait') assert.equal(code, 0);
      fs.unlinkSync(path.join(dir, 'ready'));
    }
  }

  function retryInChild(dir, mode) {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'retry-book', dir, mode], {
      encoding: 'utf8', timeout: 10000,
    });
    assert.equal(child.status, 0, child.error?.message || child.stderr);
    const result = JSON.parse(fs.readFileSync(path.join(dir, 'retry-result'), 'utf8'));
    assert.equal(result.ok, true, result.reason);
    assert.ok(result.id);
    return result;
  }

  test('两个子进程并发提交同一次调用：只生成一页，等待者取回完整首写结果', async t => {
    const { dir, file } = fixture(t, { empty: true });
    let retry;
    await contend(dir, () => { retry = retryInChild(dir, 'wait'); }, 'wait', '--request');
    const first = JSON.parse(fs.readFileSync(path.join(dir, 'first-result'), 'utf8'));
    assert.ok(!Object.hasOwn(first, 'replayed'));
    assert.deepEqual(retry, { ...first, replayed: true });
    const { pages } = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(pages.map(p => p.id), [first.id]);
  });

  for (const mode of ['before', 'after']) {
    test(`替换${mode === 'before' ? '前' : '后'}丢失回执：新进程重试同一次调用，不重复生成页`, async t => {
      const { dir, file } = fixture(t, { empty: true });
      const snapshot = () => ({ bytes: fs.readFileSync(file), ino: fs.statSync(file).ino });
      const original = snapshot();
      await contend(dir, () => {}, mode, '--request');
      assert.ok(!fs.existsSync(path.join(dir, 'first-result')));
      const interrupted = snapshot();
      if (mode === 'before') assert.deepEqual(interrupted, original);
      else assert.equal(JSON.parse(interrupted.bytes).pages.length, 1);

      const result = retryInChild(dir, mode);
      const committed = snapshot();
      if (mode === 'before') assert.ok(!Object.hasOwn(result, 'replayed'));
      else {
        assert.equal(result.replayed, true);
        assert.deepEqual(committed, interrupted);
      }
      const { pages } = JSON.parse(committed.bytes);
      assert.deepEqual(pages.map(p => p.id), [result.id]);
      assert.equal(pages[0].body, input.body);
      const conflict = store(dir).write({ ...input, body: '不同正文' }, options);
      assert.equal(conflict.code, 'REVIEW_REQUEST_CONFLICT');
      assert.ok(!conflict.ok && conflict.hint);
      assert.deepEqual(snapshot(), committed);
    });
  }

  for (const action of ['write', 'open', 'attachSource']) {
    test(`${action} 短冲突：获得写入权后重读，保留两个进程的结果`, async t => {
      const { dir, file, lock } = fixture(t);
      await contend(dir, release => {
        const second = waitForHolder(dir, release);
        const result = second[action](action === 'write' ? page('B') : { id: 'seed', sourceText: '资料' });
        assert.ok(result.ok, result.reason);
      });
      const { pages } = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(pages.map(p => p.id), action === 'write' ? ['seed', 'A', 'B'] : ['seed', 'A']);
      assert.equal(pages[0].openCount, action === 'open' ? 1 : 0);
      assert.equal(pages[0].sourceText, action === 'attachSource' ? '资料' : '');
      assert.ok(!fs.existsSync(lock));
    });
  }

  test('长冲突明确超时，可读原册、另册可写，释放后能重试', async t => {
    const { dir, file, book, guard } = fixture(t);
    await contend(dir, () => {
      const before = fs.readFileSync(file);
      const start = performance.now();
      const result = book.write(page('B'));
      assert.equal(result.code, 'REVIEW_BUSY');
      assert.ok(performance.now() - start >= 95);
      assert.ok(!result.ok && result.hint);
      assert.equal(fs.statSync(guard).size, 0);
      assert.deepEqual(fs.readFileSync(file), before);
      assert.deepEqual(book.load().map(p => p.id), ['seed']);
      assert.ok(store(path.join(dir, 'other')).write(page('X')).ok);
    });
    assert.ok(book.write(page('B')).ok);
    assert.deepEqual(book.load().map(p => p.id), ['seed', 'A', 'B']);
  });

  for (const mode of ['before', 'after']) {
    test(`替换${mode === 'before' ? '前' : '后'}强制退出：两个恢复者依次重读并提交，不删除守卫`, async t => {
      const { dir, book, guard } = fixture(t);
      const original = fs.statSync(guard);
      const expected = mode === 'before' ? ['seed'] : ['seed', 'lost-reply'];
      await contend(dir, () => {
        assert.deepEqual(book.load().map(p => p.id), expected);
      }, mode, 'lost-reply');
      await contend(dir, release => {
        const result = waitForHolder(dir, release).write(page('B'));
        assert.ok(result.ok, result.reason);
      });
      assert.deepEqual(book.load().map(p => p.id), [...expected, 'A', 'B']);
      const current = fs.statSync(guard);
      assert.equal(current.ino, original.ino);
      assert.equal(current.size, 0);
    });
  }

  test('旧目录锁即使锁龄很长也不抢占，悬空旧链接也拒写', t => {
    const { book, file, lock } = fixture(t);
    const before = fs.readFileSync(file);
    fs.mkdirSync(lock);
    fs.utimesSync(lock, 1, 1);
    assert.equal(book.open({ id: 'seed' }).code, 'REVIEW_BUSY');
    assert.ok(fs.statSync(lock).isDirectory());
    fs.rmdirSync(lock);
    fs.symlinkSync('absent', lock);
    assert.equal(book.write(page('B')).code, 'REVIEW_BUSY');
    assert.ok(fs.lstatSync(lock).isSymbolicLink());
    assert.deepEqual(fs.readFileSync(file), before);
  });

  test('异常守卫、侧文件或 SQLite 不可用均拒绝写入，仍可读取原册', t => {
    const { book, file, guard, dir } = fixture(t);
    const before = fs.readFileSync(file);
    function refused(writer = book) {
      const out = writer.write(page('B'));
      assert.equal(out.code, 'REVIEW_LOCK_FAILED');
      assert.ok(out.hint && !out.ok);
      assert.deepEqual(fs.readFileSync(file), before);
      assert.equal(writer.load()[0].id, 'seed');
    }
    refused(createReviewStore({ fs, path, core, memoryDir: dir, getDatabaseSync: () => undefined }));
    for (const suffix of ['-journal', '-shm', '-wal']) {
      fs.writeFileSync(guard + suffix, 'side');
      refused();
      assert.equal(fs.readFileSync(guard + suffix, 'utf8'), 'side');
      fs.unlinkSync(guard + suffix);
    }
    fs.writeFileSync(guard, 'not-a-guard');
    refused();
    assert.equal(fs.readFileSync(guard, 'utf8'), 'not-a-guard');
    fs.renameSync(guard, `${guard}.bad`);
    fs.symlinkSync('absent', guard);
    refused();
    assert.ok(fs.lstatSync(guard).isSymbolicLink());
    fs.unlinkSync(guard);
    fs.mkdirSync(guard);
    refused();
    fs.rmdirSync(guard);
    fs.writeFileSync(guard, '');
    fs.linkSync(guard, `${guard}.alias`);
    refused();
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

  test('写入异常和校验中断后其他进程仍能提交', async t => {
    const { dir, book, lock, file } = fixture(t);
    const before = fs.readFileSync(file);
    const broken = store(dir, { ...fs, renameSync() { throw Error('模拟替换失败'); } });
    assert.equal(broken.write(page('bad')).code, 'REVIEW_SAVE_FAILED');
    assert.ok(!fs.existsSync(lock));
    assert.throws(() => book.attachSource({ id: 'seed', sourceText: '资料' }, { verifyTarget() { throw Error('中断'); } }), /中断/);
    assert.ok(!fs.existsSync(lock));
    assert.deepEqual(fs.readFileSync(file), before);
    assert.ok(book.open({ id: 'seed' }).ok);
    await contend(dir, release => release());
    assert.deepEqual(book.load().map(p => p.id), ['seed', 'A']);
  });
}
