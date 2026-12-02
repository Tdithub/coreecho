import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MEMORY_ROUTE_CONFIG,
  MEMORY_ROUTE_VERSION,
  classifyTurn,
  compactMessage,
  normalizeMemoryRouteConfig,
  parseTimeWindow,
  routeDecision,
} from '../src/memory-route.js';

const ON = { enabled: true };

test('常量：版本号与默认关', () => {
  assert.equal(MEMORY_ROUTE_VERSION, 1);
  assert.equal(DEFAULT_MEMORY_ROUTE_CONFIG.enabled, false);
});

test('compactMessage：去 @/[At]/表情码/标点/空白，转小写', () => {
  assert.equal(compactMessage('[At:123456] 你、好 呀'), '你好呀');
  assert.equal(compactMessage('[表情498]'), '');
  assert.equal(compactMessage('  HELLO  World!  '), 'helloworld');
  assert.equal(compactMessage('嗯。'), '嗯');
  assert.equal(compactMessage(null), '');
  assert.equal(compactMessage(undefined), '');
  assert.equal(compactMessage(12345), '');
});

test('parseTimeWindow：marker 与 relative_days 两种来源', () => {
  assert.deepEqual(parseTimeWindow('你昨天说的那个'), { active: true, range: '昨天', source: 'marker' });
  assert.deepEqual(parseTimeWindow('上周我们聊的那个'), { active: true, range: '上周', source: 'marker' });
  assert.deepEqual(parseTimeWindow('前天'), { active: true, range: '前天', source: 'marker' });
  assert.deepEqual(parseTimeWindow('最近三天'), { active: true, range: '最近三天', source: 'relative_days' });
  assert.deepEqual(parseTimeWindow('这几天'), { active: true, range: '这几天', source: 'marker' });
  assert.deepEqual(parseTimeWindow('最近一周'), { active: true, range: '最近一周', source: 'marker' });
  // 没有时间窗口
  assert.deepEqual(parseTimeWindow('帮我查个东西'), { active: false, range: '', source: '' });
  assert.deepEqual(parseTimeWindow(''), { active: false, range: '', source: '' });
  // 注：'今天天气不错' 这类也会命中 '今天'（词表匹配不判语气），实测如此，用例记录现状。
  assert.equal(parseTimeWindow('今天天气不错').active, true);
});

test('classifyTurn：empty / reaction / affection / correction / normal', () => {
  assert.equal(classifyTurn('').kind, 'empty');
  assert.equal(classifyTurn('   ').kind, 'empty');
  assert.equal(classifyTurn('[表情498]').kind, 'empty');
  assert.equal(classifyTurn('嗯').kind, 'reaction');
  assert.equal(classifyTurn('哈哈哈').kind, 'reaction');
  assert.equal(classifyTurn('哦哦').kind, 'reaction');
  assert.equal(classifyTurn('收到').kind, 'reaction');
  assert.equal(classifyTurn('贴贴你').kind, 'affection');
  assert.equal(classifyTurn('抱抱宝宝').kind, 'affection');
  assert.equal(classifyTurn('不对').kind, 'correction');
  assert.equal(classifyTurn('不是吧').kind, 'correction');
  assert.equal(classifyTurn('今天加班到十点，累死了').kind, 'normal');
  assert.equal(classifyTurn('今天加班到十点，累死了').lowInformation, false);
  // 「你错了」不是纯纠错 token（CORRECTION_TOKENS 只认整条消息），走正常层
  assert.equal(classifyTurn('你错了').kind, 'normal');
});

test('routeDecision：默认关时一律 memory_retrieval', () => {
  for (const text of ['嗯', '不对', '你昨天说的那个', '在干嘛']) {
    const out = routeDecision(text, {});
    assert.equal(out.layer, 'memory_retrieval');
    assert.equal(out.suppressMemory, false);
    assert.equal(out.guardLine, '');
    assert.equal(out.reason, 'route_disabled');
  }
  assert.equal(routeDecision('嗯').layer, 'memory_retrieval');
  assert.equal(routeDecision('嗯', null).layer, 'memory_retrieval');
});

test('routeDecision：六层各正例', () => {
  const tw = routeDecision('你昨天说的那个约定是什么来着', ON);
  assert.equal(tw.layer, 'time_window');
  assert.equal(tw.suppressMemory, false);
  assert.match(tw.guardLine, /昨天/);

  const rc = routeDecision('我们刚才聊到哪儿了', ON);
  assert.equal(rc.layer, 'recent_context');
  assert.equal(rc.suppressMemory, true);
  assert.ok(rc.guardLine.length > 0);

  const cc = routeDecision('不对，是星期三不是说星期四', ON);
  assert.equal(cc.layer, 'current_correction');
  assert.equal(cc.suppressMemory, true);

  const cs = routeDecision('你吃了吗', ON);
  assert.equal(cs.layer, 'current_state');
  assert.equal(cs.suppressMemory, false);
  assert.ok(cs.guardLine.length > 0);

  const li = routeDecision('哈哈哈', ON);
  assert.equal(li.layer, 'low_information');
  assert.equal(li.suppressMemory, true);

  const mr = routeDecision('你还记得我们第一次见面在哪吗', ON);
  assert.equal(mr.layer, 'memory_retrieval');
  assert.equal(mr.suppressMemory, false);
  assert.equal(mr.guardLine, '');
});

test('routeDecision：优先级与短路顺序', () => {
  // 时间窗口压过最近上下文
  assert.equal(routeDecision('刚才 昨天说的那个', ON).layer, 'time_window');
  // 最近上下文压过纠错
  assert.equal(routeDecision('刚才那个不对吧', ON).layer, 'recent_context');
  // 纠错压过状态寒暄
  assert.equal(routeDecision('不对 你不是吃了吗', ON).layer, 'current_correction');
  // 纯反应 → 低信息
  assert.equal(routeDecision('嗯', ON).layer, 'low_information');
  // 空消息 → 低信息（抑制）
  const empty = routeDecision('[表情498]', ON);
  assert.equal(empty.layer, 'low_information');
  assert.equal(empty.reason, 'empty_message');
});

test('routeDecision：不误伤正常消息（dry-run 抓到的真实误判）', () => {
  // 单字指代只在开头才算：吉他 / 其他 不是指代「他」
  assert.equal(routeDecision('我想学吉他', ON).layer, 'memory_retrieval');
  assert.equal(routeDecision('其他事情都还好', ON).layer, 'memory_retrieval');
  // 「那/这 + 口语应答」不是指代（dry-run 里 106 条 context_dependent 大半是这类）
  for (const t of ['那肯定', '那行', '那我去咯', '那一起听吧', '那不可能亏待自己', '这边', '那你会打代码吗']) {
    assert.equal(routeDecision(t, ON).layer, 'memory_retrieval', `误判：${t}`);
  }
  // 「再来」不是承接（「再来一碗」「再来找宝贝」）
  assert.equal(routeDecision('ごはん是饭，おかわり是再来一碗', ON).layer, 'memory_retrieval');
  assert.equal(routeDecision('再来找宝贝', ON).layer, 'memory_retrieval');
  // 「是/原来/才是」开头的陈述不是纠错（dry-run 里 44 条 correction 大半是这类）
  for (const t of ['是咱俩的功劳', '是啊，太突然了', '原来是这个意思', '这才是最珍贵的东西', '是这个吗']) {
    assert.equal(routeDecision(t, ON).layer, 'memory_retrieval', `误判：${t}`);
  }
  // 真正的纠错仍要拦住
  assert.equal(routeDecision('不对，是星期三不是说星期四', ON).layer, 'current_correction');
  assert.equal(routeDecision('你记错了，是上周五', ON).layer, 'current_correction');
  // 真正的指代承接仍要拦住
  assert.equal(routeDecision('这个呢', ON).layer, 'recent_context');
  assert.equal(routeDecision('那个 bug 还在吗', ON).layer, 'recent_context');
  // 长消息不算状态寒暄（≤24 字限制）
  assert.notEqual(
    routeDecision('你吃了吗我今天早上六点就起来跑去开会一直到刚才才坐下来歇一会儿', ON).layer,
    'current_state',
  );
  // 含记忆意图词的短句不走状态寒暄
  assert.notEqual(routeDecision('你还记得我吃了吗', ON).layer, 'current_state');
});

test('normalizeMemoryRouteConfig：只有显式 true 才开', () => {
  assert.equal(normalizeMemoryRouteConfig({}).enabled, false);
  assert.equal(normalizeMemoryRouteConfig({ enabled: 'true' }).enabled, false);
  assert.equal(normalizeMemoryRouteConfig({ enabled: 1 }).enabled, false);
  assert.equal(normalizeMemoryRouteConfig({ enabled: true }).enabled, true);
  assert.equal(normalizeMemoryRouteConfig(null).enabled, false);
  assert.deepEqual(normalizeMemoryRouteConfig({ enabled: true }), { enabled: true });
});

test('routeDecision：第二轮 dry-run 收紧（是不是疑问 / 长句描述 / 这+名词陈述）', () => {
  // ① 「是不是」是疑问，不是「不是」——真实消息里 34 条纠错大半是这类
  for (const t of ['你是不是吃醋了', '你是不是也饿了', '嗯你是不是吃醋了', '诶你是不是也想']) {
    assert.equal(routeDecision(t, ON).layer, 'memory_retrieval', `误判：${t}`);
  }
  // ② 长句中间的描述性否定：用户在描述一件事，不是在纠正她
  for (const t of [
    '试出来味道不对',
    '皮套能借锅气借不走换个人穿同一张皮闻着还是不对',
    '删到最后的往往不是最没用的',
    '没有呀我下午不是睡着了嘛',
    '不过有时候我知道你不是故意的',
  ]) {
    assert.equal(routeDecision(t, ON).layer, 'memory_retrieval', `误判：${t}`);
  }
  // ③ 「这/那 + 名词」陈述开头不是承接（原来 46 条 context_dependent 大半是这类）
  for (const t of ['这世界太大了', '这眼神 有点凶', '这首我会，雨爱嘛', '这账记得比我还勤', '这非常重要']) {
    assert.equal(routeDecision(t, ON).layer, 'memory_retrieval', `误判：${t}`);
  }
  // ④ 前缀表没覆盖到的口语应答（第二字不在表里）不再被当指代
  for (const t of ['那确实', '那必然', '那鱼丸给你', '那晚安了', '那先这样了', '那明天看看']) {
    assert.equal(routeDecision(t, ON).layer, 'memory_retrieval', `误判：${t}`);
  }
  // ⑤ 真纠错一条都不能漏：开门见山 / 明确改口来源
  for (const t of ['不是啦', '不对，是星期三不是说星期四', '我错了', '应该是狗尾巴草', '是谁认亲了 我说的是这屏上全是肥鱼', '是大雨，写错了', '你记错了，是上周五']) {
    assert.equal(routeDecision(t, ON).layer, 'current_correction', `漏判：${t}`);
  }
  // ⑥ 真指代一条都不能漏：「这/那 + 量词」仍判承接
  for (const t of ['这个呢', '那个 bug 还在吗', '这句话我没看懂', '那张图再发一次']) {
    assert.equal(routeDecision(t, ON).layer, 'recent_context', `漏判：${t}`);
  }
});
