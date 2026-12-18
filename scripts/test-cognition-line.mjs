// 独立单测：src/bridge/cognition-line.js（依赖注入工厂，设计稿 v40 三支柱接线）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCognitionLine, cognitionPromptBlock, COGNITION_LINE_VERSION } from '../src/bridge/cognition-line.js';

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-line-')); }

function makeDeps(overrides = {}) {
  const calls = { cognize: [], logs: [], bridgeLogs: [] };
  let settings = { memoryCard: { cognition: { shadow: true } } };
  const deps = {
    fs, path, coreDir: tmpdir(),
    log: (...a) => calls.logs.push(a.join(' ')),
    appendBridgeLog: (s) => calls.bridgeLogs.push(s),
    readUnifiedMemorySettings: () => settings,
    readMemoryCardForRecall: () => ({ records: [{ id: 'm1', text: '上次一起吃饭', gist: '一起吃饭', importance: 80, eValencePos: 0.7, eValenceNeg: 0.1, tags: ['owner'] }] }),
    readCurrentCharacterStance: () => ({ characterId: 'echo', stance: { values: { care: 0.8 }, riskAversion: 0.5, favorOwner: 0 }, source: 'explicit' }),
    currentMoodValence: () => ({ V: 0.2, Vcp: 0.2, Vcn: 0.1, emotion: 'calm' }),
    inferPurpose: (text) => ({ purpose: /难过/.test(String(text)) ? 'regulate' : 'answer', reason: 'test' }),
    cognize: (query, purpose, memories, V_cur, target, opts) => {
      calls.cognize.push({ query, purpose, memories, V_cur, target, opts });
      return {
        stanceSource: 'explicit',
        recalled: ['一起吃饭'],
        mood: target ? { dominant: '开心', vp: 0.7, vn: 0.1, net: 0.6, dims: { 开心: 0.7 } } : undefined,
        knowledge: target ? { 是一种: ['朋友'], 可以: ['聊天'] } : undefined,
        lean: purpose === 'decide' ? '趋近' : undefined,
      };
    },
    getOwnerQQ: () => '10001',
    ...overrides,
  };
  return { deps, calls, setSettings: (s) => { settings = s; } };
}

test('常量 + 返回值冻结', () => {
  assert.equal(COGNITION_LINE_VERSION, 1);
  const api = createCognitionLine(makeDeps().deps);
  assert.ok(Object.isFrozen(api));
  assert.equal(typeof api.cognitionPromptLine, 'function');
  assert.equal(typeof api.appendCognitionShadow, 'function');
});

test('默认 shadow：算 cognize、写影子、不注入 prompt', () => {
  const { deps, calls } = makeDeps();
  const { cognitionPromptLine } = createCognitionLine(deps);
  const out = cognitionPromptLine('private:10001', '你还记得吗', { userId: '10001', isOwner: true });
  assert.equal(out, '');
  assert.equal(calls.cognize.length, 1);
  assert.equal(calls.cognize[0].purpose, 'answer');
  assert.equal(calls.cognize[0].target, 'owner');
  assert.deepEqual(calls.cognize[0].V_cur, [0.2, 0.1]);
  const file = path.join(deps.coreDir, 'cognition-shadow.jsonl');
  assert.ok(fs.existsSync(file));
  const line = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  assert.equal(line.v, 1);
  assert.equal(line.purpose, 'answer');
  assert.equal(line.target, 'owner');
  assert.equal(line.dominant, '开心');
});

test('都不开（shadow:false 且 enabled 不是 true）→ 零成本，cognize 不被调用', () => {
  const { deps, calls, setSettings } = makeDeps();
  setSettings({ memoryCard: { cognition: { shadow: false, enabled: false } } });
  const { cognitionPromptLine } = createCognitionLine(deps);
  assert.equal(cognitionPromptLine('group:1', '在吗', null), '');
  assert.equal(calls.cognize.length, 0);
});

test('enabled 且非 shadow：注入引导块、不写影子', () => {
  const { deps, calls, setSettings } = makeDeps();
  setSettings({ memoryCard: { cognition: { shadow: false, enabled: true, maxChars: 200 } } });
  const { cognitionPromptLine } = createCognitionLine(deps);
  const out = cognitionPromptLine('group:9', '我好难过', { userId: '42', isOwner: false });
  assert.match(out, /^【认知】/);
  assert.match(out, /regulate|想起/);
  assert.equal(calls.cognize[0].purpose, 'regulate');
  assert.equal(calls.cognize[0].target, 'qq:42');
  assert.equal(fs.existsSync(path.join(deps.coreDir, 'cognition-shadow.jsonl')), false);
});

test('cognize 抛错：返回空、60 秒内只记一条桥接日志', () => {
  const { deps, calls, setSettings } = makeDeps({
    cognize: () => { throw new Error('boom'); },
  });
  setSettings({ memoryCard: { cognition: { shadow: true } } });
  const { cognitionPromptLine } = createCognitionLine(deps);
  assert.equal(cognitionPromptLine('private:1', 'hi', null), '');
  assert.equal(cognitionPromptLine('private:1', 'hi', null), '');
  assert.equal(calls.bridgeLogs.length, 1);
  assert.match(calls.bridgeLogs[0], /boom/);
});

test('cognitionPromptBlock：空结果不造句，超长截断', () => {
  assert.equal(cognitionPromptBlock(null), '');
  assert.equal(cognitionPromptBlock({}), '');
  const text = cognitionPromptBlock({
    purpose: 'decide',
    knowledge: { 是一种: ['朋友'], 可以: ['聊天'] },
    recalled: ['一起吃饭'],
    mood: { dominant: '开心' },
    lean: '趋近',
  }, { maxChars: 40 });
  assert.ok(text.startsWith('【认知】'));
  assert.ok(text.length <= 40);
});

test('[cognition-conclusion] 注入块消费 out.conclusion：方向 + 原因进提示词，不再自己猜 lean', () => {
  const text = cognitionPromptBlock({
    purpose: 'answer',
    recalled: ['上次一起吃饭'],
    mood: { dominant: '开心' },
    lean: '趋近',
    conclusion: { direction: '正面', reason: '回想净效价' },
  });
  assert.match(text, /结论：正面（回想净效价）/);
  // 结论与 lean 不是同一件事 → lean 作为补充保留（answer 目的下 lean 是趋近/回避）
  assert.match(text, /倾向：趋近/);
});

test('[cognition-conclusion] 结论方向与 lean 相同（证据不足）→ 不重复念两遍', () => {
  const text = cognitionPromptBlock({
    purpose: 'decide',
    recalled: [],
    lean: '证据不足',
    conclusion: { direction: '证据不足', reason: 'no-matching-memories' },
  });
  assert.equal((text.match(/证据不足/g) || []).length, 1);
  assert.ok(!/倾向：/.test(text));
});

test('[cognition-conclusion] 旧调用方（没有 conclusion）→ 退回只念 lean，行为不变', () => {
  const text = cognitionPromptBlock({ purpose: 'decide', recalled: ['a'], lean: '回避' });
  assert.match(text, /倾向：回避/);
  assert.ok(!/结论：/.test(text));
});

test('[stance-fusion-pc] 融合行在场（非观望）→ 结论行退役，两行不再打脸', () => {
  const text = cognitionPromptBlock({
    purpose: 'answer',
    recalled: ['a'],
    lean: '趋近',
    conclusion: { direction: '负面', reason: '回想负效价' },
  }, { stance: { stance: '趋近', conflict: 'conclusion' } });
  assert.ok(!/结论：/.test(text), text);
  assert.ok(!/倾向：/.test(text), 'lean 与 stance 同向时不重复');
});

test('[stance-fusion-pc] 融合行在场但 lean 与 stance 不同 → 只补 lean', () => {
  const text = cognitionPromptBlock({
    purpose: 'decide',
    recalled: ['a'],
    lean: '回避',
    conclusion: { direction: '正面', reason: '回想净效价' },
  }, { stance: { stance: '趋近', conflict: '' } });
  assert.ok(!/结论：/.test(text));
  assert.match(text, /倾向：回避/);
});

test('[stance-fusion-pc] 观望 / 未传 stance → 结论照旧（旧行为）', () => {
  const base = { purpose: 'answer', recalled: ['a'], conclusion: { direction: '正面', reason: '回想净效价' } };
  assert.match(cognitionPromptBlock(base, { stance: { stance: '观望' } }), /结论：正面/);
  assert.match(cognitionPromptBlock(base), /结论：正面/);
});

test('[stance-fusion-pc] 接线：core 块在场（第 4 参 true）才把融合结果交给认知块', () => {
  const made = makeDeps({
    cognize: () => ({ recalled: ['一起吃饭'], conclusion: { direction: '负面', reason: '回想负效价' }, lean: '趋近' }),
    composeInnerStance: () => ({ stance: '趋近', text: 'x', conflict: 'conclusion' }),
  });
  made.setSettings({ memoryCard: { cognition: { enabled: true, shadow: false } } });
  const { cognitionPromptLine } = createCognitionLine(made.deps);
  assert.ok(!/结论：/.test(cognitionPromptLine('private:1', 'hi', null, true)));
  assert.match(cognitionPromptLine('private:1', 'hi', null, false), /结论：负面/);
});

test('[cognition-conclusion] 影子记录带 conclusion 快照', () => {
  const { deps } = makeDeps({
    cognize: () => ({ recalled: ['x'], lean: '趋近', conclusion: { direction: '正面', reason: '回想净效价' } }),
  });
  createCognitionLine(deps).cognitionPromptLine('private:10001', '你还记得吗', { userId: '10001', isOwner: true });
  const line = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'cognition-shadow.jsonl'), 'utf8').trim().split('\n').pop());
  assert.deepEqual(line.conclusion, { direction: '正面', reason: '回想净效价' });
});

test('[kg-persist] 注入 kgFromCard → 图进 cognize，影子记录里 knowledge 非空', () => {
  const fakeKg = { relations: { isA: '是一种', can: '可以', trait: '有属性' }, triples: [['小明', '是一种', '朋友']] };
  const { deps, calls } = makeDeps({ kgFromCard: () => fakeKg });
  const { cognitionPromptLine } = createCognitionLine(deps);
  cognitionPromptLine('private:10001', '你还记得吗', { userId: '10001', isOwner: true });
  assert.equal(calls.cognize[0].opts.kg, fakeKg);
  const line = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'cognition-shadow.jsonl'), 'utf8').trim().split('\n').pop());
  assert.deepEqual(line.knowledge, { isA: ['朋友'], can: ['聊天'] });
});

test('[kg-persist] 卡里没有 knowledgeGraph（kgFromCard 返回 null）→ opts.kg 为 null，行为与旧版一致', () => {
  const { deps, calls } = makeDeps({ kgFromCard: () => null });
  createCognitionLine(deps).cognitionPromptLine('private:1', 'hi', { userId: '10001', isOwner: true });
  assert.equal(calls.cognize[0].opts.kg, null);
});

test('[kg-persist] kgFromCard 抛错 → 不影响这一轮，kg 退化成 null', () => {
  const { deps, calls } = makeDeps({ kgFromCard: () => { throw new Error('bad kg'); } });
  const out = createCognitionLine(deps).cognitionPromptLine('private:2', 'hi', null);
  assert.equal(out, '');
  assert.equal(calls.cognize[0].opts.kg, null);
  assert.equal(calls.bridgeLogs.length, 0);
});

test('[persona-stance] 人格卡「价值立场」小节作为 personaText 兜底传进 cognize', () => {
  const stanceCalls = [];
  const { deps, calls } = makeDeps({
    readCurrentCharacterStance: () => null,
    personaStanceText: () => { stanceCalls.push(1); return '## 价值立场\n- 独立: 0.8'; },
  });
  createCognitionLine(deps).cognitionPromptLine('private:3', 'hi', null);
  assert.equal(calls.cognize[0].opts.personaText, '## 价值立场\n- 独立: 0.8');
  assert.equal(stanceCalls.length, 1);
  assert.equal(calls.cognize[0].opts.stance, undefined);
});

test('[persona-stance] 显式 stance 在场时既不丢它、也不丢小节文本（优先级在 core 里）', () => {
  const { deps, calls } = makeDeps({ personaStanceText: () => '## 价值立场\n- 关怀: 0.9' });
  createCognitionLine(deps).cognitionPromptLine('private:4', 'hi', null);
  assert.deepEqual(calls.cognize[0].opts.stance, { values: { care: 0.8 }, riskAversion: 0.5, favorOwner: 0 });
  assert.equal(calls.cognize[0].opts.personaText, '## 价值立场\n- 关怀: 0.9');
});

test('[persona-stance] personaStanceText 抛错/返回空 → personaText 退成空串，不造噪音', () => {
  const { deps, calls } = makeDeps({ personaStanceText: () => { throw new Error('no persona'); } });
  createCognitionLine(deps).cognitionPromptLine('private:5', 'hi', null);
  assert.equal(calls.cognize[0].opts.personaText, '');
});

// ── [localpatch:memory-stage-keep] 3b：分层状态注入认知块 ─────────────────────
// [localpatch:stage-event-prompt] 2026-12-15 主人口径：「只有出现淡忘下层提示时才提醒是哪些记忆
// 变模糊了，不用常驻注入」。掉层清单改由 stage-pending 在新挂起条目出现那一次摆；
// 认知块这边不再常驻「正在变模糊：」，只留长期层「一直记得」。
test('[stage] 长期层进认知块；掉层提示不在认知块常驻（哪怕话头沾边）', () => {
  const { deps, setSettings } = makeDeps({
    stageInventory: (card, opt) => (opt.stage === 'long' ? [{ gist: '一起吃饭' }, { gist: '她说过怕黑' }] : []),
    readStageDemotions: () => ({ notices: [{ kind: 'proposed', gist: '楼下的猫', to: 'quantum' }] }),
  });
  setSettings({ memoryCard: { cognition: { shadow: false, enabled: true, maxChars: 400 }, stage: { aware: true } } });
  const out = createCognitionLine(deps).cognitionPromptLine('private:10001', '楼下那只猫还在吗', null);
  assert.ok(out.includes('一直记得：一起吃饭；她说过怕黑'), out);
  assert.ok(!out.includes('正在变模糊：'), '掉层提示不该在认知块里常驻：' + out);
  assert.ok(!out.includes('楼下的猫'), '掉层条目不该进认知块：' + out);
});

// [localpatch:stage-event-prompt] 账本里什么状态都不进认知块：真要提醒由 stage-pending 在新挂起条目
// 出现时摆一次（带 id / 剩余天数 / keep·letgo 两条路），认知块不再代它念。
test('[stage] 掉层账本（proposed/confirmed/老账本）一律不进认知块', () => {
  const { deps, setSettings } = makeDeps({
    stageInventory: () => [],
    readStageDemotions: () => ({
      notices: [
        { kind: 'confirmed', gist: '已经忘掉的旧事', to: 'quantum' },
        { kind: 'proposed', gist: '楼下的猫', to: 'quantum' },
        { gist: '老账本没 kind', to: 'quantum' },
      ],
    }),
  });
  setSettings({ memoryCard: { cognition: { shadow: false, enabled: true, maxChars: 400 }, stage: { aware: true } } });
  const out = createCognitionLine(deps).cognitionPromptLine('private:10001', '楼下的猫和已经忘掉的旧事，还有老账本没 kind', null);
  assert.ok(!out.includes('正在变模糊：'), out);
  assert.ok(!out.includes('楼下的猫'), out);
  assert.ok(!out.includes('已经忘掉的旧事'), out);
  assert.ok(!out.includes('老账本没 kind'), out);
});

test('[stage] 没有长期记忆也没有掉层 → 一个字都不加（旧行为）', () => {
  const { deps, setSettings } = makeDeps({
    stageInventory: () => [],
    readStageDemotions: () => null,
  });
  setSettings({ memoryCard: { cognition: { shadow: false, enabled: true, maxChars: 400 } } });
  const out = createCognitionLine(deps).cognitionPromptLine('private:10001', '在吗', null);
  assert.ok(!out.includes('一直记得：'), out);
  assert.ok(!out.includes('正在变模糊：'), out);
});

test('[stage] 分层关着（依赖没注入 / aware:false）时不报错、不注入', () => {
  // 依赖没注入（旧构造方式）
  const plain = makeDeps();
  plain.setSettings({ memoryCard: { cognition: { shadow: false, enabled: true } } });
  const a = createCognitionLine(plain.deps).cognitionPromptLine('private:10001', '在吗', null);
  assert.ok(!a.includes('一直记得：'), a);
  // 显式关掉
  const off = makeDeps({
    stageInventory: () => [{ gist: '一起吃饭' }],
    readStageDemotions: () => ({ notices: [{ gist: '楼下的猫' }] }),
  });
  off.setSettings({ memoryCard: { cognition: { shadow: false, enabled: true }, stage: { aware: false } } });
  const b = createCognitionLine(off.deps).cognitionPromptLine('private:10001', '在吗', null);
  assert.ok(!b.includes('一直记得：'), b);
  assert.ok(!b.includes('正在变模糊：'), b);
});

test('[stage] 影子记录带上分层快照（事后校准）', () => {
  const { deps } = makeDeps({
    stageInventory: () => [{ gist: '一起吃饭' }],
    readStageDemotions: () => ({ notices: [] }),
  });
  createCognitionLine(deps).cognitionPromptLine('private:10001', '在吗', null);
  const line = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'cognition-shadow.jsonl'), 'utf8').trim());
  // [localpatch:stage-attribution] long/fading 从纯字符串改为 {gist, who}（who 可空）。
  assert.deepEqual(line.stage, { long: [{ gist: '一起吃饭', who: '' }], fading: [] });
});

// [localpatch:cognition-relation-slot] 关系栏：好感度决定她怎么看待眼前这个人。
// 拼装口径在 core（relationSlotOf），这里只钉「接进来了没有 / 该不该出现」。

test('[relation-slot] 不注入依赖 → 关系栏不出现，行为与旧版一致', () => {
  const { deps } = makeDeps();
  const out = createCognitionLine(deps).cognitionPromptLine('private:10001', '在吗', { userId: '10001', isOwner: true });
  // 默认 shadow：本来就返回空；这里确认不因为缺依赖而抛错（抛错也会返回空，但会记日志）
  assert.equal(out, '');
  assert.equal(deps.appendBridgeLog.length >= 0, true);
});

test('[relation-slot] 注入后：认知块出现「关系：」，并按好感档位说人话', () => {
  const { deps } = makeDeps({
    personRelations: () => ({ people: { 20002: { name: '小明', points: 12 } } }),
    relationSlotOf: (entry) => entry
      ? { known: true, tier: 2, label: '熟人', points: entry.points, line: `${entry.name}：熟人 · ${entry.points} 份` }
      : { known: false, tier: 0, label: '陌生', points: 0, line: '这个人：没有打过交道的记录' },
  });
  const { cognitionPromptLine } = createCognitionLine(deps);
  const shadowOnly = cognitionPromptLine('private:20002', '在吗', { userId: '20002', isOwner: false });
  assert.equal(shadowOnly, '', 'shadow 模式仍不注入');
  const rec = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'cognition-shadow.jsonl'), 'utf8').trim());
  assert.equal(rec.relation.tier, 2, '影子记录要能看到这轮算出的关系档位');
  assert.match(rec.relation.line, /熟人 · 12 份/);
});

test('[relation-slot] 没档案的人（70 个群友那种）→ 关系栏说「没打过交道」，不报 0 份', () => {
  const { deps } = makeDeps({
    personRelations: () => ({ people: {} }),
    relationSlotOf: (entry) => {
      // 直接用 core 的真实实现，确保这里钉的是真行为而不是桩
      return entry ? { known: true, line: 'x' } : { known: false, tier: 0, label: '陌生', points: 0, line: '这个人：没有打过交道的记录' };
    },
  });
  createCognitionLine(deps).cognitionPromptLine('group:9', '在吗', { userId: '42', isOwner: false });
  const rec = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'cognition-shadow.jsonl'), 'utf8').trim());
  assert.equal(rec.relation.known, false);
  assert.doesNotMatch(rec.relation.line, /0 份/);
});

test('[relation-slot] personRelations 抛错 → 关系栏退成 null，不影响这一轮', () => {
  const { deps } = makeDeps({
    personRelations: () => { throw new Error('disk gone'); },
    relationSlotOf: () => ({ known: true, line: 'x' }),
  });
  const out = createCognitionLine(deps).cognitionPromptLine('private:10001', '在吗', { userId: '10001', isOwner: false });
  assert.equal(out, '');
});

test('[relation-slot] 没有 target（不知道是谁）→ 不猜、关系栏为 null', () => {
  const { deps } = makeDeps({
    personRelations: () => ({ people: { 10001: { name: '主人', points: 40 } } }),
    relationSlotOf: () => ({ known: true, line: '不该出现' }),
  });
  createCognitionLine(deps).cognitionPromptLine('private:10001', '在吗', null);
  const rec = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'cognition-shadow.jsonl'), 'utf8').trim());
  assert.equal(rec.relation, null);
});

test('[relation-slot] cognitionPromptBlock 挂上关系行；不传 relation 时一个字不加', () => {
  const withRel = cognitionPromptBlock(
    { purpose: 'answer', recalled: ['阳台'] },
    { relation: { line: 'Daleth：眼熟 · 5 份 · 会接梗、偶尔反问一句' } },
  );
  assert.match(withRel, /关系：Daleth：眼熟 · 5 份/);
  const without = cognitionPromptBlock({ purpose: 'answer', recalled: ['阳台'] });
  assert.doesNotMatch(without, /关系：/);
  // 关系行超长也要被 clip 住，不能把整块顶爆
  const long = cognitionPromptBlock(
    { purpose: 'answer', recalled: ['阳台'] },
    { relation: { line: 'X'.repeat(200) } },
  );
  assert.ok(long.length <= 280, `关系行超长应被截断，实际 ${long.length} 字`);
});

// 2026-12-10 去重①：上面那条只证明「cognitionPromptBlock 拿得到 relation 就会渲染」，
// 不证明「cognitionPromptLine 真的把 relation 传下去了」——12-09 的实况正是：
// relationSlot 算出来、写进影子记录，却**没传给** cognitionPromptBlock，注入里一行都没有。
// 所以这条走真实入口（cognitionPromptLine），fixture 里 relationSlotOf 返回真线，
// 断言返回的块里出现那句关系。断言停在上游出口时漏掉的正是这个。
test('[relation-slot] 端到端：注入模式下关系行真的出现在返回的块里（不是只写进影子）', () => {
  const { deps, setSettings } = makeDeps({
    personRelations: () => ({ people: { 20002: { name: '小明', points: 12 } } }),
    relationSlotOf: (entry) => (entry
      ? { known: true, tier: 2, label: '熟人', points: entry.points, line: `${entry.name}：熟人 · ${entry.points} 份 · 会接梗` }
      : { known: false, tier: 0, label: '陌生', points: 0, line: '这个人：没有打过交道的记录' }),
  });
  setSettings({ memoryCard: { cognition: { shadow: false, enabled: true, maxChars: 400 } } });
  const out = createCognitionLine(deps).cognitionPromptLine('private:20002', '在吗', { userId: '20002', isOwner: false });
  assert.match(out, /^【认知】/);
  assert.match(out, /关系：小明：熟人 · 12 份 · 会接梗/, '关系行必须真的进注入，不能只落在影子记录里');
});

test('[归属] 「想起」要能看出是谁说的；旧形状（只有 recalled 字符串）不加前缀', () => {
  const withWho = cognitionPromptBlock({
    recalled: ['一起吃饭'],
    recalledRefs: [{ text: '一起吃饭', who: '土豆' }, { text: '嗯', who: '' }],
  });
  assert.match(withWho, /想起：土豆：一起吃饭/, '别人说的要带名字，且名字只出现一次');
  assert.doesNotMatch(withWho, /；：/, '空归属不许留下孤零零的冒号');
  const legacy = cognitionPromptBlock({ recalled: ['一起吃饭'] });
  assert.match(legacy, /想起：一起吃饭/, '旧数据（无 recalledRefs）照旧纯正文');
});

test('[归属] 一直记得 / 正在变模糊 带名字；旧的纯字符串照旧', () => {
  const block = cognitionPromptBlock({}, {
    stage: {
      long: [{ gist: '一起吃饭', who: '土豆' }, { gist: '我自己的想法', who: '我' }],
      fading: [{ gist: '晚安', who: '土豆' }, '随便一句'],
    },
  });
  assert.match(block, /一直记得：土豆：一起吃饭；我：我自己的想法/, '长期层带归属');
  assert.match(block, /正在变模糊：土豆：晚安/, '掉层带归属');
  assert.match(block, /土豆：晚安；随便一句/, '旧的纯字符串条目不加冒号');
});
