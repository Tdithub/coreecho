// QQ scoped 工具限制：晚注册的全局危险工具也要补装 Schema 限制。
import assert from 'node:assert/strict';
import { apply } from '../plugins/coreecho/qq-tool-restrict.mjs';

const available = new Set(['bash']);
const installed = new Map();
let listener;
let guard;
let calls = 0;
const originalError = console.error;
try {
  console.error = () => {};
  apply({
    on(event, callback) {
      assert.equal(event, 'tools/change');
      listener = callback;
    },
    tools: {
      restrict({ deny: [name] }) {
        calls += 1;
        if (!available.has(name)) throw new Error('unknown global tool');
        installed.set(name, (installed.get(name) ?? 0) + 1);
        listener?.(); // restrict 同步触发 tools/change，验证重入不会重复安装
      },
      guard(callback) { guard = callback; },
    },
  });
} finally {
  console.error = originalError;
}

assert.equal(installed.get('bash'), 1, '启动时已存在的危险工具要限制一次');
assert.equal(installed.has('pwsh'), false, '尚不存在的工具先跳过');
available.add('pwsh');
listener();
assert.equal(installed.get('pwsh'), 1, '晚注册的全局危险工具要补装限制');
for (let i = 0; i < 3; i += 1) listener();
assert.equal(installed.get('bash'), 1, '成功的限制保持幂等');
assert.equal(installed.get('pwsh'), 1, '重入的 tools/change 不能重复安装');
assert.ok(calls < 1000, '事件重试必须有界');
assert.match(guard({ name: 'future_untrusted_tool' }), /白名单/);
assert.equal(guard({ name: 'todo_write' }), undefined);
assert.equal(guard({ name: 'mcp__web-search-safe__fixture' }), undefined);

// 她自己的记忆/整理本子（2026-12-10）：registerReview / registerMemoryFind 早在 12-09 就注册成功，
// plugin.log 也打了「已注册」，但执行期白名单没跟着放行 —— 真机上她拿到的是
// 「工具 "review_write" 不在 QQ 桥接白名单内」，会话整理整个功能等于没接。
// 这组断言钉死「注册 ≠ 能用」：新增这类工具时，白名单必须同步，否则这里先红。
for (const name of ['review_write', 'review_open', 'memory_find', 'read_diary', 'write_diary', 'keep_memory', 'letgo_memory']) {
  assert.equal(guard({ name }), undefined, `${name} 应当在 QQ 白名单内（她自己的记忆/整理本子）`);
}
// 前缀匹配不能宽到把「长得像」的工具一起放进来。
assert.match(guard({ name: 'review_write_v2' }), /白名单/);
assert.match(guard({ name: 'read_diary2' }), /白名单/);

console.log('✅ QQ 工具晚注册限制测试通过');
