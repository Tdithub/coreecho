/**
 * test-user-model-miner.mjs —— 用户认知卡的「生产者」：挖矿规则 + 合并语义。
 *
 * 钉住四件事：
 *   1) 只认明确句式，且每条都必须带逐字引文（编不出来的东西不进口袋）；
 *   2) 同一个人反复说同一件事 → 证据合计、跨度够 7 天才升 stable；
 *   3) 人确认过的条目不被规则挖矿覆盖；
 *   4) 提示词里的标记段幂等：内容没变就不写盘（否则整点维护会把节流契约捅破）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mineUserEntries } from '../src/user-model-miner.js';
import { maintainUserModel, mergeUserModelIntoPrompt, userModelPath } from '../src/user-model-maintain.js';

const DAY = 24 * 3600 * 1000;
const now = Date.parse('2026-12-04T12:00:00.000Z');
const iso = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();
const rec = (id, text, daysAgo = 1, extra = {}) => ({
  id, text, tags: ['owner'], scope: 'qq', platform: 'qq', confidence: 0.8, importance: 60,
  createdAt: iso(daysAgo), lastSeenAt: iso(daysAgo), ...extra,
});

const records = [
  rec('r1', '我最近很喜欢听门德尔松的钢琴曲', 20),
  rec('r2', '我还是喜欢门德尔松的钢琴曲', 2),
  rec('r3', '我不喜欢太喧闹的场合', 3),
  rec('r4', '我住在杭州，离西湖不远', 10),
  rec('r5', '不要半夜给我发消息', 1),
  rec('r6', '今天天气不错', 1),
  rec('r7', '这是私事', 1, { sensitive: true }), // 私密记录不参与
];

const mined = mineUserEntries({ records, now });
const byKind = (kind) => mined.entries.filter((e) => e.kind === kind);
assert.ok(byKind('preference').length >= 1, '应挖出偏好');
assert.ok(byKind('dislike').length >= 1, '应挖出不喜欢');
assert.ok(byKind('fact').length >= 1, '应挖出事实');
assert.ok(byKind('boundary').length >= 1, '应挖出边界');
assert.ok(!mined.entries.some((e) => /私事/.test(e.quote)), '私密记录不得进候选');

// 引文必须逐字来自原文。
const texts = records.map((r) => r.text);
for (const entry of mined.entries) {
  assert.ok(texts.some((t) => t.includes(entry.quote)), `引文必须来自原文：${entry.quote}`);
  assert.ok(entry.evidenceIds.length >= 1, '每条都要有证据 id');
}

// 「喜欢门德尔松」两条证据、跨 18 天 → stable。
const like = byKind('preference').find((e) => /门德尔松/.test(e.quote));
assert.ok(like, '应合并出「喜欢门德尔松」');
assert.equal(like.occurrences, 2, '两条证据合计');
assert.equal(like.status, 'stable', `跨度 18 天、两次提及应判稳定（实际 ${like.status}）`);

// 单次提及 → recent，不是 stable。
const dislike = byKind('dislike')[0];
assert.equal(dislike.status, 'recent');

// 同输入两次结果完全一致（去重与排序都要确定性）。
assert.deepEqual(mineUserEntries({ records, now }), mined);
// 同样的说法重复五次、但都在同一天 → 仍不 stable（跨度不足）。
const sameDay = Array.from({ length: 5 }, (_, i) => rec(`s${i}`, '我喜欢喝冰美式', 1));
const tight = mineUserEntries({ records: sameDay, now }).entries[0];
assert.equal(tight.occurrences, 5);
assert.equal(tight.status, 'recent', '跨度 0 天不能判稳定');

// —— 合并进 user-model.json ——
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'user-model-'));
const dir = path.join(tmp, 'mem');
fs.mkdirSync(dir, { recursive: true });
const paths = { dir };
const file = userModelPath(paths);
assert.equal(file, path.join(dir, 'user-model.json'));

const card = { records };
const config = { userModel: { enabled: true } };
const first = maintainUserModel({ paths, card, config, now, fsMod: fs, minedEntries: mined.entries });
assert.equal(first.ok, true);
assert.ok(fs.existsSync(file), 'user-model.json 应写出来');
const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.ok(saved.entries.length >= 4);
assert.ok(saved.entries.some((e) => e.status === 'stable'), '应至少有一条 stable');
assert.ok(saved.entries.every((e) => e.quote && saved.entries.length), '条目都留引文');

// 人确认过的条目：挖矿不得覆盖。
const confirmed = {
  ...saved.entries[0],
  status: 'stable',
  source: 'confirmed',
  label: '她自己确认过的说法',
  statement: '她自己确认过的说法',
};
fs.writeFileSync(file, JSON.stringify({ ...saved, entries: [confirmed, ...saved.entries.slice(1)] }, null, 2), 'utf8');
const second = maintainUserModel({ paths, card, config, now, fsMod: fs, minedEntries: mined.entries });
const after = JSON.parse(fs.readFileSync(file, 'utf8'));
const survived = after.entries.find((e) => e.id === confirmed.id);
assert.equal(survived.label, '她自己确认过的说法', '确认过的说法不被挖矿改写');
assert.equal(survived.source, 'confirmed');
assert.equal(second.ok, true);

// —— 提示词标记段：幂等，不重复写 ——
const prompt = path.join(tmp, 'prompt-qq.md');
fs.writeFileSync(prompt, '正文\n', 'utf8');
const a = mergeUserModelIntoPrompt(prompt, '喜欢门德尔松', fs);
assert.equal(a.ok, true);
const textA = fs.readFileSync(prompt, 'utf8');
assert.match(textA, /<!-- user-model:start -->/);
const mtimeA = fs.statSync(prompt).mtimeMs;
const b = mergeUserModelIntoPrompt(prompt, '喜欢门德尔松', fs);
assert.equal(b.unchanged, true, '同样内容不重写');
assert.equal(fs.statSync(prompt).mtimeMs, mtimeA, 'mtime 不应变化');
const c = mergeUserModelIntoPrompt(prompt, '', fs);
assert.equal(c.ok, true);
assert.ok(!/user-model:start/.test(fs.readFileSync(prompt, 'utf8')), '空块应摘掉标记段');

// 挖矿结果是这一轮的全量真话：上一轮挖到、这一轮不再成立的条目要消失（人确认的除外）。
const stale = { ...saved.entries.find((e) => e.source === 'mined' && e.id !== confirmed.id), id: 'um-stale-x', label: '上一轮的旧挖矿条目', source: 'mined', status: 'recent' };
fs.writeFileSync(file, JSON.stringify({ ...saved, entries: [confirmed, stale, ...saved.entries.filter((e) => e.id !== confirmed.id && e.id !== stale.id)] }, null, 2), 'utf8');
const third = maintainUserModel({ paths, card, config, now, fsMod: fs, minedEntries: mined.entries });
const cleaned = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.ok(!cleaned.entries.some((e) => e.id === 'um-stale-x'), '过期的挖矿条目应被清掉');
assert.ok(cleaned.entries.some((e) => e.id === confirmed.id), '确认条目仍在');
assert.equal(third.ok, true);


fs.rmSync(tmp, { recursive: true, force: true });
console.log(`user model miner: OK（候选 ${mined.stats.candidates} / 保留 ${mined.stats.kept} / 稳定 ${mined.stats.stable}）`);
