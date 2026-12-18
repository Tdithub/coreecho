// [localpatch:self-memory] 她自己写的记忆层：登记 / 归整 / 上限 / 注入选择。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SELF_MEMORY_LAYERS, SELF_MEMORY_LAYER_IDS, herWrittenLayers, layerOf,
  normalizeSelfWrite, planSelfNoteRetention, selectSelfMemoryLayers,
} from '../src/self-memory.js';

const NOW = Date.parse('2026-12-09T10:05:00+08:00');

test('登记表：她的三层 vs 系统的两层，作者字段一眼可查', () => {
  assert.deepEqual(herWrittenLayers().sort(), ['diary', 'room', 'self']);
  assert.equal(SELF_MEMORY_LAYERS.leaves.author, 'system', '最近常干的是系统算的，不是她的记忆');
  assert.equal(SELF_MEMORY_LAYERS.digest.author, 'generated', '日签是生成物');
  for (const id of SELF_MEMORY_LAYER_IDS) {
    const l = SELF_MEMORY_LAYERS[id];
    assert.ok(l.label && l.budget, `${id} 有标签和预算归口`);
  }
  assert.equal(layerOf('不存在'), null);
});

test('写入规整：房间笔记自动带时间戳，日记/自述不加', () => {
  const room = normalizeSelfWrite('room', '  记住他爱吃麻辣火锅  ', { now: NOW });
  assert.equal(room.ok, true);
  assert.match(room.line, /^2026-12-09 10:05 记住他爱吃麻辣火锅$/, '房间笔记带时间戳');
  const diary = normalizeSelfWrite('diary', '今天他修了一整天电脑。', { now: NOW });
  assert.equal(diary.line, '今天他修了一整天电脑。', '日记不自加时间戳');
  const self = normalizeSelfWrite('self', '我是一头会偷吃 token 的鲸鱼。', { now: NOW });
  assert.equal(self.ok, true);
  assert.equal(self.line.includes('2026-12-09'), false, '自述不加时间');
});

test('写入规整：超长/空/系统层/未知层都拒绝并说明原因', () => {
  assert.equal(normalizeSelfWrite('room', '').reason, 'empty');
  assert.equal(normalizeSelfWrite('nope', 'x').reason, 'unknown-layer');
  assert.equal(normalizeSelfWrite('leaves', 'x').reason, 'not-her-layer', '系统层不许她写');
  const long = normalizeSelfWrite('room', 'x'.repeat(201));
  assert.equal(long.ok, false);
  assert.match(long.reason, /^too-long:201>200$/, '超长整条拒绝并报出长度（不静默截断）');
  assert.equal(normalizeSelfWrite('room', 'x'.repeat(200)).ok, true, '刚好 200 通过');
});

test('房间笔记上限 80 条：超出部分进待归档，旧在前', () => {
  const lines = Array.from({ length: 85 }, (_, i) => `第${i}条`);
  const r = planSelfNoteRetention(lines);
  assert.equal(r.keep.length, 80);
  assert.equal(r.retire.length, 5);
  assert.equal(r.overflow, 5);
  assert.deepEqual(r.retire.slice(0, 2), ['第0条', '第1条'], '最早 5 条被腾出');
  assert.equal(r.keep[0], '第5条', '保留最新 80 条');
  // 未超限：原样
  const small = planSelfNoteRetention(['a', 'b']);
  assert.deepEqual(small.keep, ['a', 'b']);
  assert.equal(small.overflow, 0);
  // 日记不限条数
  const d = planSelfNoteRetention(Array.from({ length: 200 }, (_, i) => `d${i}`), { layerId: 'diary' });
  assert.equal(d.retire.length, 0, '日记不设条数上限');
});

test('注入选择：只给她写的层（自述已撤，只认日记+笔记），空内容跳过，统计字数', () => {
  const contents = { diary: '日记正文', self: '自述正文', room: '笔记', leaves: '系统算的', digest: '摘要' };
  const her = selectSelfMemoryLayers({ contents });
  // 2026-12-09：self 层 inject:false（与日记+认知模型重复）；
  //            room 层 inject:false（册子里有暗号答案，正文绝不进注入，只注入目录）
  assert.deepEqual(her.layers.map((l) => l.id).sort(), ['diary'], '只剩日记可注入');
  assert.equal(her.totalChars, '日记正文'.length);
  assert.equal(SELF_MEMORY_LAYERS.room.inject, false, '房间正文不注入（暗号在里面）');
  const all = selectSelfMemoryLayers({ contents, author: '*' });
  assert.equal(all.layers.length, 3, 'author=* 拿全部可注入的（self/room 都撤）');
  const excluded = selectSelfMemoryLayers({ contents, exclude: ['diary'] });
  assert.equal(excluded.layers.some((l) => l.id === 'diary'), false);
});

// ── [localpatch:diary-positioning] 日记 = 每天一篇、精确、可翻 ──
test('一天一篇：同日多条合成一天，跨日分开，旧的在前', async () => {
  const m = await import('../src/self-memory.js');
  const entries = [
    { at: '2026-12-06T10:00:00+08:00', text: '他早上说修电脑，后来真修好了', mood: '开心' },
    { at: '2026-12-06T22:00:00+08:00', text: '晚上聊到边界' },
    { at: '2026-12-07T09:00:00+08:00', text: '他加班到很晚', mood: '心疼' },
  ];
  const days = m.groupDiaryByDay(entries);
  assert.equal(days.length, 2, '两天两篇');
  assert.equal(days[0].day, '2026-12-06');
  assert.equal(days[0].entries.length, 2, '同日两条合成一篇');
  assert.match(days[0].text, /修电脑[\s\S]*边界/, '当天的多条按时间顺序拼在一起');
  assert.equal(days[0].mood, '开心', '心情取当天第一条非空');
  assert.equal(m.dayKeyOf(Date.parse('2026-12-07T23:30:00+08:00')), '2026-12-07', '按本地日历分天，不按 UTC');
  // 空文本跳过
  assert.equal(m.groupDiaryByDay([{ at: '2026-12-06T10:00:00+08:00', text: '  ' }]).length, 0);
});

test('注入只给最近 N 天且受预算：新的在前，超出记 omitted', async () => {
  const m = await import('../src/self-memory.js');
  const entries = [
    { at: '2026-12-06T10:00:00+08:00', text: 'a'.repeat(50) },
    { at: '2026-12-07T10:00:00+08:00', text: 'b'.repeat(50) },
    { at: '2026-12-08T10:00:00+08:00', text: 'c'.repeat(50) },
  ];
  const r = m.renderDiaryDigest(entries, { days: 2 });
  assert.equal(r.days.length, 2);
  assert.match(r.text, /2026-12-08/, '新的在前');
  assert.equal(r.text.includes('2026-12-06'), false, '更早的不注入（按需翻）');
  assert.equal(r.omitted, 1, 'omitted 可观测：还有几天没进来');
  const tight = m.renderDiaryDigest(entries, { days: 3, maxChars: 120 });
  assert.ok(tight.chars <= 120, `预算内（${tight.chars}）`);
  // 单天超长截断
  const long = m.renderDiaryDigest([{ at: '2026-12-08T10:00:00+08:00', text: 'x'.repeat(1000) }], { days: 1, maxChars: 400 });
  assert.ok(long.text.length <= 400);
  assert.ok(long.text.includes('…'), '超长单天带省略号');
  // 空输入
  assert.equal(m.renderDiaryDigest([]).text, '');
});

// ── [localpatch:diary-digest-fit] 截断按段落收、按天均分（用户 2026-12-18 拍板） ──
test('截断按段落收：整段留，放不下的那一段整段丢；第一段就超预算才按句读收', async () => {
  const m = await import('../src/self-memory.js');
  const paras = ['第一段说晚饭。', '第二段说句号。', '第三段说白天。', '第四段说先记着。'];
  const text = paras.join('\n\n');
  const cut = m.fitDiaryDayText(text, 30);
  assert.ok(cut.endsWith('…'), '被截的那天带省略号');
  assert.ok(cut.length <= 30, `预算内（${cut.length}）`);
  assert.ok(cut.includes('第一段说晚饭。') && cut.includes('第三段说白天。'), '前面整段保留');
  assert.equal(cut.includes('第四段说先记着。'), false, '放不下的整段不进来（不再从中间切开）');
  // 第一段就超预算：按句读收，收在句末
  const one = '今天他问我要不要一起吃饭，我说好。然后他又问我想吃什么，我说都行。最后他点了外卖。';
  const fit = m.fitDiaryDayText(one, 20);
  assert.ok(fit.length <= 20 && fit.endsWith('…'));
  assert.ok(fit.includes('我说好。'), '切在句末，不切在词中间');
  assert.ok(!fit.includes('然后'), '句末之后的没带进来');
  // 装得下就原样
  assert.equal(m.fitDiaryDayText('短。', 40), '短。');
  // 第一段超预算且没有句读 → 硬切（不无限吞）
  const hard = m.fitDiaryDayText('啊'.repeat(100), 30);
  assert.equal(hard.length, 30);
  assert.ok(hard.endsWith('…'));
});

test('按天均分预算：两天里长的那天不再把短的那天挤掉', async () => {
  const m = await import('../src/self-memory.js');
  const entries = [
    { at: '2026-12-16T21:00:00+08:00', text: '甲'.repeat(450) + '。' },
    { at: '2026-12-17T21:00:00+08:00', text: '乙'.repeat(200) + '。' },
  ];
  const r = m.renderDiaryDigest(entries, { days: 2, maxChars: 520 });
  assert.ok(r.chars <= 520, `预算内（${r.chars}）`);
  assert.match(r.text, /【2026-12-16】/, '长的那天在');
  assert.match(r.text, /【2026-12-17】/, '短的那天也在');
  assert.ok(r.text.indexOf('2026-12-17') < r.text.indexOf('2026-12-16'), '新的在前');
});

test('预算按需分（water-fill）：520 装得下 270+209 时两天都整篇，不再被均分截掉', async () => {
  const m = await import('../src/self-memory.js');
  const day17 = '今晚他报了虾、鸡、菜。我说算正经饭，就收了。\n\n真正还挂着的是句号。' + '乙'.repeat(160) + '。';
  const day16 = '今天晚饭是他煲的。\n\n白天他问我无聊不。' + '甲'.repeat(180) + '。\n\n好奇的就这一件。';
  const entries = [
    { at: '2026-12-16T22:00:00+08:00', text: day16 },
    { at: '2026-12-17T22:00:00+08:00', text: day17 },
  ];
  const r = m.renderDiaryDigest(entries, { days: 2, maxChars: 520 });
  assert.ok(r.chars <= 520, `预算内（${r.chars}）`);
  assert.ok(!r.text.includes('…'), '总需求装得下：两天都不截');
  assert.ok(r.text.includes(day16) && r.text.includes(day17), '两天正文都在');
});

test('水满：短的先拿满，余下给长的；总长仍守住预算', async () => {
  const m = await import('../src/self-memory.js');
  const longDay = '长'.repeat(300) + '。\n\n' + '长'.repeat(300) + '。\n\n' + '长'.repeat(200) + '。';
  const shortDay = '今晚他报了虾、鸡、菜。我说算正经饭，就收了。\n\n' + '乙'.repeat(150) + '。';
  const entries = [
    { at: '2026-12-15T22:00:00+08:00', text: longDay },
    { at: '2026-12-17T22:00:00+08:00', text: shortDay },
  ];
  const r = m.renderDiaryDigest(entries, { days: 2, maxChars: 520 });
  assert.ok(r.chars <= 520, `预算内（${r.chars}）`);
  assert.ok(r.text.includes(shortDay), '短的那天整篇保留（209 ≤ 249 的均分份额也不该被截）');
  assert.match(r.text, /【2026-12-15】/, '长的那天也在');
  assert.ok(r.text.includes('…'), '长的那天按段落截并带省略号');
  assert.ok(r.text.indexOf('2026-12-17') < r.text.indexOf('2026-12-15'), '新的在前');
});

// ── [localpatch:diary-cue] 日记一天一篇：昨天没写才提示，一天只提一次 ──
test('跨天提示：昨天没写 → 提示补写；写了就不提；同一天只提一次', async () => {
  const m = await import('../src/self-memory.js');
  const now = Date.parse('2026-12-11T12:00:00+08:00');
  const miss = m.dayRolloverDiaryCue({ now, entries: [] });
  assert.equal(miss.cue, true);
  assert.equal(miss.day, '2026-12-10', '补的是昨天那篇');
  // [2026-12-11] 不列条目、不下命令；也允许她空着
  assert.match(miss.line, /想起什么就随手记两句/);
  assert.doesNotMatch(miss.line, /谁说了什么|我做了什么/, '不许把日记写成填空');
  assert.match(miss.line, /不想写就放着/, '允许空着——不写不是欠账');
  // 昨天写了 → 不提
  assert.equal(m.dayRolloverDiaryCue({ now, entries: [{ at: '2026-12-10T20:00:00+08:00', text: '记了' }] }).reason, 'all-written');
  // 今天已经提过一次 → 不再提（避免每轮刷）
  assert.equal(m.dayRolloverDiaryCue({ now, entries: [], lastCueAt: now - 3_600_000 }).reason, 'already-cued-today');
  // 昨天提过、今天可以再提
  assert.equal(m.dayRolloverDiaryCue({ now, entries: [], lastCueAt: now - 26 * 3_600_000 }).cue, true);
});


// ── [localpatch:diary-cue-hints] 日记提示可以带她自己写过的锚点当线索 ──
test('日记提示：有整理稿时摆小标题当线索（最多 3 条），没有就纯软提示', async () => {
  const m = await import('../src/self-memory.js');
  const now = Date.parse('2026-12-11T12:00:00+08:00');
  const pages = [
    { title: '修电脑那晚', createdAt: '2026-12-10T23:00:00+08:00' },
    { title: '边界', createdAt: '2026-12-10T21:00:00+08:00' },
    { title: '更早的事', createdAt: '2026-12-05T21:00:00+08:00' },
    { title: '标题四', createdAt: '2026-12-10T20:00:00+08:00' },
  ];
  const r = m.dayRolloverDiaryCue({ now, entries: [], pages });
  assert.equal(r.cue, true);
  assert.equal(r.hints.length, 3, '最多 3 条线索，多了就成了布置作业');
  assert.ok(r.hints.includes('修电脑那晚') && r.hints.includes('边界'));
  assert.match(r.line, /「修电脑那晚」/, '线索出现在提示里');
  // 没有那天的整理稿时，退回最近几篇（仍不空手）
  const fallback = m.dayRolloverDiaryCue({ now, entries: [], pages: [{ title: '很久以前', createdAt: '2026-11-01T10:00:00+08:00' }] });
  assert.ok(fallback.hints.includes('很久以前'), '跨天补记时也给线索');
  // 完全没有整理稿：不报错，给纯软提示
  const bare = m.dayRolloverDiaryCue({ now, entries: [] });
  assert.equal(bare.cue, true);
  assert.deepEqual(bare.hints, []);
});
