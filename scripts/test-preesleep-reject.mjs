// 契约② 的路由级验证：mark-read 被拦 → 计数 +1 并**立刻落盘** → 连续两次后放行。
// 走真实 bridge HTTP handler（隔离文件、fixture 对端），不碰生产进程。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const KEY = 'group:456';
const DIVING = { mode: 'diving', infinite: true, triggers: { atMention: true, anyMessage: false } };
let failures = 0;

async function scenario(name, run, { observe = true } = {}) {
  const h = await bridgeHarness({ config: { socialV2: {
    wake: { preSleepWaitEnabled: observe, preSleepWaitMs: 300000 },
    wait: { minMs: 100, maxMs: 2000, minQuietAfterNewMs: 0 },
    proactive: { enabled: false },
    sticker: { enabled: false },
  } } });
  let server;
  try {
    h.setMode('reserved2');
    const st = h.getSocialV2State(KEY);
    server = h.startConsoleServer();
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
    const call = (route, method, body) => new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1', port: server.address().port,
        path: `/api/socialV2/${route}?key=${encodeURIComponent(KEY)}`, method,
        headers: { 'x-console-token': 'fixture-console-token', 'x-agent-token': st.agentToken, 'content-type': 'application/json' },
      }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
          catch (error) { reject(new Error(`bad json: ${data.slice(0, 120)}`)); }
        });
      });
      req.on('error', reject);
      req.setTimeout(4000, () => req.destroy(new Error('request timed out')));
      req.end(body === undefined ? undefined : JSON.stringify({ key: KEY, ...body }));
    });
    // 先读未读拿水位，再用水位收尾（真实顺序）。
    const rest = async () => {
      const read = await call('unread', 'GET');
      assert.equal(read.status, 200, `unread 失败：${read.data?.error}`);
      return call('mark-read', 'POST', { throughSeq: read.data.readThroughSeq });
    };
    const append = (text) => {
      h.appendSocialV2Message(KEY, 'fixture-person', text, text, false, false, `fixture-${st.lastUnreadSeq + 1}`);
      return st;
    };
    // 真读盘：冒充"重启后的进程"看到的持久化值。
    const onDisk = () => {
      const raw = JSON.parse(fs.readFileSync(path.join(h.temp, 'state/social-v2.json'), 'utf8'));
      return raw?.conversations?.[KEY]?.rejectedStreak ?? null;
    };
    await run({ h, st, rest, append, onDisk });
    console.log('PASS', name);
  } catch (error) {
    failures += 1;
    console.error('FAIL', name, error.stack);
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await h.close();
  }
}

await scenario('被拦一次就把计数写进状态文件（重启不会归零）', async ({ st, rest, append, onDisk }) => {
  append('今天真累');
  st.wakeConfig = { ...DIVING };
  assert.equal(st.rejectedStreak ?? 0, 0);

  const first = await rest();
  assert.equal(first.status, 400);
  assert.equal(first.data.code, 'PRE_SLEEP_WAIT_REQUIRED');
  assert.equal(first.data.nextStep, 'qq_wait_for_messages');
  assert.equal(first.data.preSleepWaitMs, 300000, '拦的时候报的时长应来自 core 判据');
  assert.equal(st.rejectedStreak, 1, '被拒应 +1');
  assert.equal(onDisk(), 1, '计数必须当场落盘，否则重启后又永远等不到第二次');
});

await scenario('连续被拒两次后放行，且放行时把账清掉', async ({ st, rest, append, onDisk }) => {
  append('嗯嗯');
  st.wakeConfig = { ...DIVING };

  assert.equal((await rest()).status, 400);
  assert.equal(st.rejectedStreak, 1);
  assert.equal(onDisk(), 1);

  const second = await rest();
  assert.equal(second.status, 400);
  assert.equal(st.rejectedStreak, 2);
  assert.equal(onDisk(), 2);

  const third = await rest();
  assert.equal(third.status, 200, 'streak 到 2 就该放行');
  assert.equal(third.data.markedCount, 1);
  assert.equal(st.rejectedStreak, 0, '收尾成功，旧账清零');
  assert.equal(onDisk(), 0, '清零也要落盘');
  assert.equal(st.wakeConfig.mode, 'diving');
});

await scenario('对方明确收尾时一次都不用被拒，直接放行', async ({ st, rest, append, onDisk }) => {
  append('今天先到这，晚安');
  st.wakeConfig = { ...DIVING };
  const result = await rest();
  assert.equal(result.status, 200);
  assert.equal(st.rejectedStreak ?? 0, 0, '没被拦过就不该有账');
  assert.equal(onDisk(), 0);
});

await scenario('观察开关关掉时不做拦截（老行为不变）', async ({ st, rest, append }) => {
  append('随便聊聊');
  st.wakeConfig = { ...DIVING };
  assert.equal((await rest()).status, 200);
}, { observe: false });

console.log(`\n${failures ? 'FAILED' : 'OK'}（pree-sleep reject contract）`);
process.exitCode = failures ? 1 : 0;