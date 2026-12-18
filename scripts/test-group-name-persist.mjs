/**
 * 群名落盘（2026-12-18）。
 *
 * 现象：群名以前只在进程内缓存（groupMetaCache / fishGroupNames），桥接一重启就只剩群号；
 *   当天消息摘要抬头只能写 `· 群聊 616202223（6 条）`，记忆入库 / 写日记参照里的 groupName 也是空。
 * 修法：群名写进 state/social-v2.json 的会话状态（`groupName`），只在首次拿到 / 改名时落一次；
 *   加载 / 保存各带一程，重启后 groupNameForMemory / fishGuardGroupName / 摘要都能读到。
 *
 * 为什么必须单独钉一遍：
 *   · 只测「群名落盘」没用——群里来消息的时机、ensureGroupMeta 的 await、会话还没建，
 *     这三种先后顺序都会让落盘悄悄失效（旧版就是 90% 的时候空）。
 *   · 拿不到群名（网关报错/空名）不能把已存的旧名覆盖成空。
 *   · 旧状态文件没有 groupName 也要能加载，不能整份丢弃。
 *
 * 全部在 fixture 里跑（虚拟网关 + 临时目录），不连真实 QQ / DSH。
 * 运行：node scripts/test-group-name-persist.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeHarness } from './audit-bridge-harness.mjs';

let failures = 0;
async function test(name, run, options) {
  const h = await bridgeHarness(options);
  try { await run(h); console.log('PASS', name); }
  catch (error) { failures++; console.error('FAIL', name, error.message); }
  finally { await h.close(); }
}

const groupEvent = (text = '你好') => ({
  post_type: 'message',
  message_type: 'group',
  group_id: 456,
  user_id: 777,
  self_id: 1,
  message_id: 1001,
  sender: { user_id: 777, nickname: 'fixture-777' },
  message: [{ type: 'text', data: { text } }],
});
const readSocial = (h) => JSON.parse(fs.readFileSync(path.join(h.temp, 'state', 'social-v2.json'), 'utf8'));

// ── 主路径：群消息进来 → 群名落进 social-v2.json ────────────────────────────
await test('群消息进来后，群名落进 state/social-v2.json，groupNameForMemory 读得到', async (h) => {
  h.setMode('reserved2');
  await h.handleIncoming('group', '456', groupEvent(), h.cfg);
  const disk = readSocial(h);
  assert.equal(disk.conversations['group:456']?.groupName, 'fixture-group-456', '落盘群名（FakeBot.getGroupInfo 返回的）');
  assert.equal(h.groupNameForMemory('group:456'), 'fixture-group-456', '内存里也认');
  // 私聊没有群名
  assert.equal(h.groupNameForMemory('private:999'), '');
});

// ── 重启：从磁盘加载 groupName，旧缓存为空也能读到 ──────────────────────────
await test('重启后从 social-v2.json 读回 groupName（内存缓存还没查群时也认）', async (h) => {
  assert.equal(h.getSocialV2State('group:456').groupName, '摸鱼肥鱼窝', '加载时带回来');
  assert.equal(h.groupNameForMemory('group:456'), '摸鱼肥鱼窝', 'groupNameForMemory 回退到落盘群名');
  // 没有群名的旧会话 → 空串，不崩
  assert.equal(h.groupNameForMemory('group:789'), '');
}, {
  files: {
    'state/social-v2.json': {
      conversations: {
        'group:456': { groupName: '摸鱼肥鱼窝', recentMessages: [], unread: [] },
        'group:789': { recentMessages: [], unread: [] },
      },
    },
  },
});

// ── 空名/失败不覆盖已存群名 ─────────────────────────────────────────────────
await test('网关群信息报错时不把已存的旧群名盖成空', async (h) => {
  h.setMode('reserved2');
  await h.handleIncoming('group', '456', groupEvent(), h.cfg);
  const disk = readSocial(h);
  assert.equal(disk.conversations['group:456']?.groupName, '摸鱼肥鱼窝', '旧群名保留');
}, {
  files: { 'state/social-v2.json': { conversations: { 'group:456': { groupName: '摸鱼肥鱼窝', recentMessages: [], unread: [] } } } },
  groupInfo: { 456: false },
});

await test('网关返回空群名时不把已存的旧群名盖成空', async (h) => {
  h.setMode('reserved2');
  await h.handleIncoming('group', '456', groupEvent(), h.cfg);
  const disk = readSocial(h);
  assert.equal(disk.conversations['group:456']?.groupName, '摸鱼肥鱼窝', '旧群名保留');
}, {
  files: { 'state/social-v2.json': { conversations: { 'group:456': { groupName: '摸鱼肥鱼窝', recentMessages: [], unread: [] } } } },
  groupInfo: { 456: '' },
});

// ── 改名：新群名落盘并盖过缓存 ───────────────────────────────────────────────
await test('群改名后新名落盘，旧缓存被盖掉', async (h) => {
  h.setMode('reserved2');
  const changed = h.rememberGroupName('456', '新群名');
  assert.equal(changed, true, '名变了要写盘');
  assert.equal(readSocial(h).conversations['group:456'].groupName, '新群名');
  assert.equal(h.groupNameForMemory('group:456'), '新群名', '缓存跟着改名走，不能还读旧名');
  // 同名再写 → 不重复落盘（返回 false），不跟着每条消息刷盘
  assert.equal(h.rememberGroupName('456', '新群名'), false, '同名不重复写');
  assert.equal(h.rememberGroupName('456', ''), false, '空名不写');
}, {
  files: { 'state/social-v2.json': { conversations: { 'group:456': { groupName: '旧群名', recentMessages: [], unread: [] } } } },
});

// ── ensureGroupMeta（群画像路径）也落盘 ─────────────────────────────────────
await test('ensureGroupMeta 拿到的群名也落盘，并带成员数', async (h) => {
  const meta = await h.ensureGroupMeta('456');
  assert.equal(meta?.name, 'fixture-group-456');
  assert.equal(meta?.memberCount, 3);
  const disk = readSocial(h);
  assert.equal(disk.conversations['group:456']?.groupName, 'fixture-group-456');
  // 已有群名 + 缓存空 + 无 state？只有建立会话后才有得写；先建会话再查
  const meta2 = await h.ensureGroupMeta('456');
  assert.equal(meta2?.name, 'fixture-group-456', '缓存命中仍返回');
}, {
  files: { 'state/social-v2.json': { conversations: { 'group:456': { groupName: '', recentMessages: [], unread: [] } } } },
});

// ── 启动预热：重启后连上网关补拉缺名的群（2026-12-18）───────────────────────
await test('warmGroupNames 启动预热：给缺群名的白名单群补群名并落盘，已有名的不再查', async (h) => {
  h.setMode('reserved2');
  await h.warmGroupNames();
  const disk = readSocial(h);
  assert.equal(disk.conversations['group:456']?.groupName, 'fixture-group-456', '缺名的群被补上并落盘');
  assert.equal(h.groupNameForMemory('group:456'), 'fixture-group-456', 'groupNameForMemory 读得到');
  assert.equal(disk.conversations['group:789']?.groupName, '旧名', '已有名的不被覆盖');
  assert.equal(disk.conversations['group:999']?.groupName, '旧名2', '不在白名单的群也保留旧名');
  assert.ok(!h.calls.groupInfo.includes(789), '已有群名的群不应重复查网关');
  assert.ok(!h.calls.groupInfo.includes(999), '不在当前模式白名单里的群不查');
  assert.equal(h.groupNameForMemory('private:123'), '', '私聊不参与');
}, {
  config: { allow: { private: ['123'], groups: ['456', '789'] } },
  files: {
    'state/social-v2.json': {
      conversations: {
        'group:456': { groupName: '', recentMessages: [], unread: [] },
        'group:789': { groupName: '旧名', recentMessages: [], unread: [] },
        'group:999': { groupName: '旧名2', recentMessages: [], unread: [] },
        'private:123': { recentMessages: [], unread: [] },
      },
    },
  },
});

await test('warmGroupNames 网关报错时安静跳过，不把已有名盖空', async (h) => {
  h.setMode('reserved2');
  await h.warmGroupNames();
  const disk = readSocial(h);
  assert.equal(disk.conversations['group:456']?.groupName, '', '拿不到就保持空');
  assert.equal(disk.conversations['group:789']?.groupName, '旧名', '旧名保留');
}, {
  files: {
    'state/social-v2.json': {
      conversations: {
        'group:456': { groupName: '', recentMessages: [], unread: [] },
        'group:789': { groupName: '旧名', recentMessages: [], unread: [] },
      },
    },
  },
  groupInfo: { 456: false, 789: false },
});

// 源码级接线（VM 夹具在 `bot.on('open')` 之前就 return 了，自动触发只能静态钉住）：
// 连上网关后必须触发预热，防止以后重构把入口删掉却仍让手动调用测试通过。
{
  const source = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  assert.match(source, /bot\.on\('open'[\s\S]{0,900}warmGroupNames\(\)/, 'bot open 后必须触发启动预热群名');
}

if (failures) process.exitCode = 1;
console.log(failures ? `\n${failures} 项失败` : '\ngroup-name-persist tests OK');
