import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { TOOL_LIST, TOOL_NAMES, DANGEROUS_COMMAND_RE, resolveSafePath, runTool } from '../src/agent-toolbox.js';

function memFs(initial = {}) {
  const store = new Map(Object.entries(initial));
  const fsMod = {
    readFileSync: (f, enc) => { if (!store.has(f)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return store.get(f); },
    writeFileSync: (f, d) => store.set(f, d),
    appendFileSync: (f, d) => store.set(f, (store.get(f) ?? '') + d),
    readdirSync: (dir, opts) => Object.keys(initial).filter((k) => k.startsWith(dir + '/') || k === dir).map((k) => ({ name: k, isDirectory: () => false, isFile: () => true })),
    mkdirSync: () => {},
    renameSync: (from, to) => { store.set(to, store.get(from)); store.delete(from); },
    unlinkSync: (f) => store.delete(f),
    existsSync: (f) => store.has(f),
  };
  return { store, fsMod };
}

test('工具集共 17 个（13 通用 + 2 日记 + 2 睡前整理），覆盖文件/终端/网络/JSON/子任务/定时/日记/整理', () => {
  assert.equal(TOOL_LIST.length, 17);
  assert.deepEqual(TOOL_NAMES, ['read_file', 'write_file', 'edit_file', 'append_file', 'list_dir', 'grep_file', 'run_command', 'web_fetch', 'http_request', 'parse_json', 'write_json', 'call_llm', 'schedule', 'write_diary', 'read_diary', 'review_write', 'review_open']);
});

test('路径越界被拦截，文件工具只能落在 workspaceRoot 内', () => {
  const root = path.resolve('mem-ws-root');
  assert.equal(resolveSafePath(root, 'a.txt'), path.join(root, 'a.txt'));
  assert.equal(resolveSafePath(root, '../etc/passwd'), null);
  assert.equal(resolveSafePath(root, path.join(root, '..', 'etc', 'passwd')), null);
});

test('run_command 拦截危险命令', () => {
  for (const cmd of ['rm -rf /', 'sudo rm x', 'mkfs.ext4 /dev/sda', 'dd if=/dev/zero', 'shutdown now', 'rm -r x']) {
    assert.match(cmd, DANGEROUS_COMMAND_RE, `应拦截: ${cmd}`);
  }
  assert.doesNotMatch('ls -la', DANGEROUS_COMMAND_RE);
  assert.doesNotMatch('node scripts/test.mjs', DANGEROUS_COMMAND_RE);
});

test('文件工具读写改追加都在注入 fs 上，且限界', async () => {
  const { fsMod } = memFs({});
  const root = path.resolve('mem-ws-root');
  const w = await runTool('write_file', { path: 'a.txt', content: 'hello world' }, { fs: fsMod, workspaceRoot: root });
  assert.equal(w.ok, true);
  const r = await runTool('read_file', { path: 'a.txt', content: '' }, { fs: fsMod, workspaceRoot: root });
  assert.equal(r.result, 'hello world');
  const e = await runTool('edit_file', { path: 'a.txt', old: 'world', new: 'DSH' }, { fs: fsMod, workspaceRoot: root });
  assert.equal(e.ok, true);
  assert.equal((await runTool('read_file', { path: 'a.txt' }, { fs: fsMod, workspaceRoot: root })).result, 'hello DSH');
  const app = await runTool('append_file', { path: 'a.txt', content: '!' }, { fs: fsMod, workspaceRoot: root });
  assert.equal(app.ok, true);
  assert.equal(fsMod.readFileSync(path.join(root, 'a.txt')), 'hello DSH!');
  const bad = await runTool('read_file', { path: '../secret' }, { fs: fsMod, workspaceRoot: root });
  assert.equal(bad.ok, false);
});

test('JSON 工具解析与序列化', async () => {
  assert.deepEqual((await runTool('parse_json', { text: '{"a":1}' })).result, { a: 1 });
  assert.equal((await runTool('parse_json', { text: 'not json' })).ok, false);
  const { fsMod } = memFs({});
  const root = path.resolve('mem-ws-root');
  const wj = await runTool('write_json', { path: 'o.json', value: { a: 1 } }, { fs: fsMod, workspaceRoot: root });
  assert.equal(wj.ok, true);
  assert.equal(JSON.parse(fsMod.readFileSync(path.join(root, 'o.json'))).a, 1);
});

test('write_diary / read_diary 走日记本（注入 diaryDir）', async () => {
  const { fsMod } = memFs({});
  const w = await runTool('write_diary', { text: '想写就写', mood: '平静' }, { fs: fsMod, diaryDir: '/ws' });
  assert.equal(w.ok, true);
  const r = await runTool('read_diary', { limit: 5 }, { fs: fsMod, diaryDir: '/ws' });
  assert.equal(r.ok, true);
  assert.match(r.result, /想写就写/);
});

test('call_llm / schedule / run_command 委托注入的依赖', async () => {
  const llm = await runTool('call_llm', { prompt: 'hi' }, { complete: async () => 'result' });
  assert.equal(llm.result, 'result');
  const sched = await runTool('schedule', { when: 'tomorrow', message: 'x' }, { scheduler: async (x) => ({ id: 1, ...x }) });
  assert.equal(sched.result.id, 1);
  const exec = await runTool('run_command', { command: 'echo hi' }, { exec: async (c) => ({ stdout: 'hi\n', stderr: '', code: 0 }), workspaceRoot: '/ws' });
  assert.equal(exec.result.stdout, 'hi\n');
  const denied = await runTool('run_command', { command: 'rm -rf /' }, { exec: async () => ({ stdout: '', stderr: '', code: 0 }), workspaceRoot: '/ws' });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /危险命令/);
});

test('工具分类映射：sceneToolPolicy 按 category 判场景，今天这 17 件都是 generic', async () => {
  const { TOOL_CATEGORY_BY_NAME, categoryOf } = await import('../src/agent-toolbox.js');
  assert.equal(Object.keys(TOOL_CATEGORY_BY_NAME).length, TOOL_LIST.length, '每个工具都要有 category');
  for (const tool of TOOL_LIST) {
    assert.equal(typeof tool.category, 'string');
    assert.equal(categoryOf(tool.name), 'generic', `${tool.name} 是本地通用工具，应归 generic`);
  }
  assert.equal(categoryOf('不存在的工具'), 'generic', '未知工具兜底 generic，不让场景闸误杀');
});

test('review_write / review_open 走注入的 reviewStore；没注入时说清楚缺什么', async () => {
  const calls = [];
  const stub = {
    write: (a) => { calls.push(['write', a]); return { ok: true, id: 'rv-1', title: a.title, chars: 12, pages: 1, updated: false }; },
    open: (a) => { calls.push(['open', a]); return { ok: true, title: a.title, text: '正文', offset: 0, nextOffset: 2, totalChars: 2, openCount: 1, revived: false }; },
  };
  const w = await runTool('review_write', { id: 'rv-1', title: '和土豆修电脑那晚', body: '正文' }, { reviewStore: stub });
  assert.equal(w.ok, true);
  assert.equal(w.result.id, 'rv-1');
  assert.equal(calls[0][0], 'write');
  assert.equal(calls[0][1].body, '正文');

  const r = await runTool('review_open', { title: '修电脑' }, { reviewStore: stub });
  assert.equal(r.ok, true);
  assert.equal(r.result.openCount, 1);

  const miss = await runTool('review_write', { title: 'x', body: 'y' }, {});
  assert.equal(miss.ok, false);
  assert.match(miss.error, /reviewStore/);
});

// [localpatch:review-venue-hint] 跨场地的整理稿注入时会被整页丢掉（过滤口径没放宽），
// 所以写的时候就得让她知道——不然又是「静默失效」。判据用 core 的真实现，不在这里另写一份。
test('review_write：引用了跨场地的记忆 → 返回里带 hint，说清会被丢+两条出路', async () => {
  const { reviewAnchor } = await import('../core/index.js');
  const records = [
    { id: 'm1', platform: 'qq', conversationKey: 'private:1' },
    { id: 'm2', platform: 'qq', conversationKey: 'group:99' },
    { id: 'm3', platform: 'qq', conversationKey: 'private:1' },
  ];
  const hintOf = (ids) => reviewAnchor.reviewVenueHint(reviewAnchor.reviewVenueMismatch(ids, records));
  const deps = {
    reviewStore: { write: (a) => ({ ok: true, id: 'rv-2', title: a.title, chars: 4, pages: 2, updated: false }) },
    reviewVenueHint: hintOf,
  };

  const mixed = await runTool('review_write', { title: 't', body: 'b', memberIds: ['m1', 'm2'] }, deps);
  assert.equal(mixed.ok, true);
  assert.match(mixed.result.hint, /2 个不同场地/, `要报出跨了几个场地；实际：${mixed.result.hint}`);
  assert.match(mixed.result.hint, /私聊 1/);
  assert.match(mixed.result.hint, /群 99/);
  assert.match(mixed.result.hint, /拆成两页/);

  const same = await runTool('review_write', { title: 't', body: 'b', memberIds: ['m1', 'm3'] }, deps);
  assert.equal(same.ok, true);
  assert.equal('hint' in same.result, false, '同场地不许塞 hint');

  const noHook = await runTool('review_write', { title: 't', body: 'b', memberIds: ['m1', 'm2'] }, { reviewStore: deps.reviewStore });
  assert.equal(noHook.ok, true, '没有判据钩子时照常写页');
  assert.equal('hint' in noHook.result, false);

  const boom = await runTool('review_write', { title: 't', body: 'b', memberIds: ['m1', 'm2'] }, { reviewStore: deps.reviewStore, reviewVenueHint: () => { throw new Error('读卡失败'); } });
  assert.equal(boom.ok, true, '判据炸了也不能把写页带崩');
  assert.equal('hint' in boom.result, false);
});
