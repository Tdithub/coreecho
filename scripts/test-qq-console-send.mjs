// 只用注入的 fetch，不连接 bridge、不发送 QQ。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQqConsoleSend, isValidQqKey, resolveConsoleToken, resolveConsoleBase } from '../src/qq-console-send.js';
import { createQqAdapter } from '../surface/adapters/qq.js';
const consoleToken = 'console_0123456789abcdef';
const sessionToken = 'session_0123456789abcdef';
const response = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => typeof body === 'string' ? body : JSON.stringify(body) });
const make = (opts = {}) => createQqConsoleSend({ env: {}, token: consoleToken, getSessionToken: async () => sessionToken, ...opts });

test('目标严格校验，拒绝零和精度溢出', () => {
  assert.equal(isValidQqKey(' group:123 '), true);
  for (const key of ['group:0', 'group:9007199254740992', 'private:-1', 'group:x']) assert.equal(isValidQqKey(key), false);
});
test('控制台令牌和地址的优先级', () => {
  assert.equal(resolveConsoleToken({ token: consoleToken, env: { COREECHO_CONSOLE_TOKEN: 'other' } }).source, 'opts');
  assert.equal(resolveConsoleBase({ base: 'http://127.0.0.1:3333/', env: {} }), 'http://127.0.0.1:3333');
});
test('缺少或无法获取会话令牌时失败关闭，不请求', async () => {
  let called = 0;
  for (const provider of [null, async () => '', async () => { throw new Error(sessionToken); }]) {
    const ch = make({ getSessionToken: provider, fetchImpl: async () => { called++; } });
    const result = await ch.send('group:1', 'hello');
    assert.equal(result.ok, false); assert.ok(result.code && result.hint);
    assert.ok(!JSON.stringify(result).includes(sessionToken));
  }
  assert.equal(called, 0);
});
test('拒绝不安全地址且诊断不含用户信息或参数', async () => {
  for (const base of ['http://example.com', 'https://127.0.0.1', `http://${consoleToken}@127.0.0.1`, `http://127.0.0.1/?token=${consoleToken}`, 'http://127.0.0.1/path', 'http://localhost:3100']) {
    let called = false;
    const ch = make({ base, fetchImpl: async () => { called = true; } });
    const result = await ch.send('group:1', 'hello');
    assert.equal(result.code, 'qq.console-base-invalid'); assert.equal(called, false);
    assert.ok(!JSON.stringify([ch.describe(), result]).includes(consoleToken));
  }
});
test('正式端点携带两种授权并禁止重定向', async () => {
  for (const [target, endpoint, field, id] of [['group:123', '/api/send/group', 'groupId', '123'], ['private:456', '/api/send/private', 'userId', '456']]) {
    let seen;
    const ch = make({ getSessionToken: async key => { assert.equal(key, target); return sessionToken; }, fetchImpl: async (url, init) => { seen = { url, init }; return response(200, { ok: true, sent: 1, failed: 0 }); } });
    assert.equal((await ch.send(target, 'hello')).sent, true);
    assert.equal(seen.url, `http://127.0.0.1:3100${endpoint}`);
    assert.equal(seen.init.redirect, 'error');
    assert.equal(seen.init.headers['x-agent-call'], '1');
    assert.equal(seen.init.headers['x-agent-token'], sessionToken);
    assert.equal(seen.init.headers['x-console-token'], consoleToken);
    assert.deepEqual(JSON.parse(seen.init.body), { [field]: id, message: 'hello', token: sessionToken });
  }
});
test('适配器保留门面的结构化失败码与建议', async () => {
  const channel = make({ getSessionToken: null });
  const adapter = createQqAdapter({ send: (key, text) => channel.send(key, text) });
  const result = await adapter.execute({ type: 'send_text', target: 'group:1', text: 'hello' });
  assert.equal(result.code, 'qq.session-token-missing');
  assert.ok(result.hint.includes('会话'));
});
test('响应错误、异常和重定向不泄令牌，不误报成功', async () => {
  for (const fetchImpl of [
    async () => { throw new Error(consoleToken + sessionToken); },
    async () => response(302, ''), async () => response(403, { error: consoleToken + sessionToken }),
    async () => response(500, consoleToken), async () => response(200, { ok: true, sent: 0, failed: 1 }),
    async () => response(200, { ok: false, error: sessionToken }),
  ]) {
    const result = await make({ fetchImpl }).send('group:1', 'hello');
    assert.equal(result.ok, false); assert.ok(result.code && result.hint);
    assert.ok(!JSON.stringify(result).includes(consoleToken)); assert.ok(!JSON.stringify(result).includes(sessionToken));
  }
});
