// 人物卡「接线」静态回归：核心模块单测通过，不代表桥接真的把它拼进了提示词。
// 这里只读源码断言关键接线，不启动服务、不写真实数据（与 test-memory-card-wiring.mjs 同一套手法）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const bridge = read('src/bridge.js');
const memoryCore = read('core/memory-card.js');
const personCore = read('src/person-card.js');
const audit = read('scripts/test-audit.mjs');

// 1) 桥接引入了人物卡，且只用读接口（写关系档在 P0-a2 的搬迁范围里，桥接不许写）。
assert.match(bridge, /from '\.\/person-card\.js(\?rev=[^']*)?'/, '桥接没有引入人物卡模块');
assert.match(bridge, /\bbuildPersonCard\b/, '桥接没有调用 buildPersonCard');
assert.match(bridge, /\brelationsPathFor\(MEMORY_CARD_PATHS\)/, '人物卡没有用记忆卡同源的 relations.json 路径');
assert.match(bridge, /\bloadRelations\(/, '桥接没有读取 relations.json');
assert.doesNotMatch(bridge, /relationsSave\(/, '桥接不应该写 relations.json（写者在 MCP 侧，P0-a2 再搬）');

// 2) 唤醒主路径：拼进 base，且次序是「此刻 → 眼前这个人 → 记忆卡」。
// 2026-12-10 去重①：唤醒路径要把「认知块这轮有没有报关系」传下去，
// 人物卡才不会和认知块各念一遍档位。断言直接钉这两个形状。
// 换行写成 \r?\n：本机 core.autocrlf=true，工作副本来是 CRLF，
// 这里若只认 \n，同一份源码在签出后就会假红（2026-12-10 实际踩到）。
assert.match(
  bridge,
  /const relationInCognition = [^;]+;\r?\n\s*const personLine = personCardBlockV2\(key, st, \{ relationInjected: relationInCognition \}\);/,
  'buildWakePromptV2 没有生成人物卡（或没有把认知块的关系栏判据传下去）',
);
assert.match(
  bridge,
  /liveLine \+ personLine \+ routeGuardLine \+ memoryCardLine/,
  '人物卡没有插在即时记忆和记忆卡之间（先说眼前这个人，再说我们的事）',
);
assert.match(bridge, /person: personLine\.length/, 'lastWakePromptMeta 没有记录人物卡长度（观测用）');
assert.match(bridge, /personCard: lastPersonCardStats/, 'lastWakePromptMeta 没有记录人物卡生成原因');

// 3) 另一条注入路径（qq_get_prompt / 角色提示）也要有，且在记忆卡之前。
// 2026-12-09 [localpatch:prompt-budget-wire]：roleHintForMode 改成「先收集四块 → 再统一分配」，
// 人物卡与记忆卡并进同一个 memory 块。`personCardBlockV2(key) + memoryCardPromptBlock(key)`
// 这个加号本身就是「人物卡在记忆卡之前」的顺序保证——顺序反了被截时先没的就是眼前这个人。
assert.match(bridge, /const memoryText = personCardBlockV2\(key\) \+ memoryCardPromptBlock\(key\);/, 'roleHintForMode 没有注入人物卡');
assert.match(
  bridge,
  // 2026-12-09 [localpatch:self-first]：认知卡（self）提到 persona 前面（交接单 §1.4）；
  // [localpatch:skill-catalog]：技能层（叶）插在 misc 之后、tools 之前
  // （「怎么做」贴着操作性说明，且永远排在 memory 前面——记忆该被截时先截它）。
  // [localpatch:anchor-meta] 2026-12-19：会话整理的锚点由 notes 全局段给，旧 review 候选档已删；
  //   roleHint 这里只剩 persona→misc→skills→tools→memory（人物卡+记忆卡同归 memory）。
  /const joinBlocks = \(b\) => \[b\.persona, b\.misc, b\.skills, b\.tools, b\.memory\]\.filter\(Boolean\)\.join\('\\n\\n'\)/,
  'roleHintForMode 的块次序不对（persona→misc→skills→tools→memory；人物卡+记忆卡同归 memory）',
);

// 4) 眼前这个人怎么认：私聊取对方，群聊取最近一条非自己的消息；没 QQ 号就放弃（不猜）。
assert.match(bridge, /function personFocusV2\(key, st\)/, '缺少 personFocusV2');
assert.match(bridge, /\^private:\(\\d\+\)\$/, '私聊没有按 QQ 号取人');
assert.match(bridge, /m && !m\.isSelf && String\(m\.userId \?\? ''\)\.trim\(\)/, '群聊没有取最近一条非自己发言的发送者');
assert.match(bridge, /if \(!last\) return null;/, '群聊没有人说过话时应该返回 null 而不是猜一个');

// 5) 失败必须可见且不挡唤醒（AGENTS.md §1.7）：catch 里记日志、返回空串。
assert.match(bridge, /notePersonCardFailure\(err\)/, '人物卡失败没有留痕');
assert.match(bridge, /\[person-card\] 生成人物卡失败/, '失败日志缺少可搜索的 [person-card] 标记');
assert.match(bridge, /appendBridgeLog\(`\[person-card\]/, '失败没有写进桥接日志');
assert.match(bridge, /return '';\s*\}\s*\}\s*\n\s*let personCardFailAt/, '失败路径没有降级成空串');

// 6) 称呼与记忆卡同源，不另造默认值。
assert.match(bridge, /normalizeMemoryCardConfig\(cfg\.memoryCard \?\? \{\}\)\.ownerLabel/, '主人称呼没有复用记忆卡的 ownerLabel');

// 7) 记忆卡侧补的字段：不说话人 QQ 号，人物卡就没法按人取事。
assert.match(memoryCore, /senderId: String\(raw\.senderId \?\? ''\)\.slice\(0, 40\)/, 'normalizeRecord 白名单缺 senderId（存盘往返会被抹掉）');
assert.match(memoryCore, /senderId: short\(String\(input\.senderId \?\? ''\), 40\)/, 'makeRecord 没有写 senderId');
assert.match(memoryCore, /senderId: String\(item\.senderId \?\? ''\)/, 'ingestInboxLines 没有把 inbox 里的 senderId 搬进记录');

// 8) 人物卡模块自己的隐私防线（与单测互相印证）。
assert.match(personCore, /conv !== key\) continue/, '人物卡没有挡住别的会话的记忆');
assert.match(personCore, /if \(!isPrivate && sid !== uin\) continue/, '群聊记忆没有校验说话人');
assert.match(personCore, /rec\.sensitive === true\) continue/, 'sensitive 记录没有挡在人物卡外');
assert.match(personCore, /rec\.isSelf === true\) continue/, '她自己的话没有挡在「他记得他的事」外');

// 9) 新测试已登记进审计清单。
assert.match(audit, /'test-person-card\.mjs'/, 'test-person-card 没登记进 test-audit 清单');

console.log('person-card wiring: all assertions passed');
