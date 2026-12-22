// [localpatch:golden-wake] §7.1 行为对照黄金样本：固定输入 → buildWakePromptV2 固定输出。
// 用途：Phase 5 拆 bridge.js（或任何改唤醒提示词的改动）前后跑同一组夹具，diff 行为是否漂移。
//   node scripts/golden-wake.mjs            # check：比对当前输出与 scripts/golden/wake-prompt.json
//   node scripts/golden-wake.mjs --record   # record：重新录制（仅在你确认行为变更是有意的时候）
// 规范化只抹 agentToken（crypto.randomBytes 每次启动都变，已实测是唯一浮动量）；其余逐字比对，
// 宁可让真实回归报出来，也不要过度规范化把它盖住。
// 运行需要 VM harness（scripts/audit-bridge-harness.mjs），不连 QQ / DSH / 真实文件。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const GOLDEN_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'golden', 'wake-prompt.json');
const GOLDEN_VERSION = 1;

/** 只抹 agentToken：会话令牌每次启动随机，不属于行为。其余一律逐字比对。 */
export function canonicalize(text) {
  return String(text ?? '').replace(/【会话令牌】[0-9a-f]{16,64}/g, '【会话令牌】<TOKEN>');
}

// 固定输入集。config 走 bridge 的 temp/config.json；core 开关/记忆卡走 temp/dsh/coreecho/*。
// 每个场景都是 (key, reason, config, files) 的确定性组合。
//
// [localpatch:golden-hermetic] 角色目录下的「活数据」（daily digest / 日记 / leaves / 房间）
// 必须用夹具喂进去，不能靠真实文件：harness 把 USERPROFILE 桩到 temp/home 后，角色根 =
// temp/home/.dsh/coreecho/characters/<id>，不喂就整段落空（覆盖率归零）。真实踩过：2026-11-21
// 夜里真实 daily digest 落盘，旧版（只桩 DSH_HOME）的黄金样本 6 场景全部报漂移，代码其实没动。
const CHAR_ROOT = 'home/.dsh/coreecho/characters/char-mw5te5m9';

/** 昨天/这周的摘要夹具（latestDailyLine → 【昨天】…；latestDigestLine → 【这周】…）。
 *  真实目录里周摘要叫 2026-W46.json（字典序排在 *-daily.json 之后，所以「这周」取它），
 *  两份夹具内容不同，才能分辨两段各自走对了数据源。 */
const DIGEST_FIXTURE = {
  [`${CHAR_ROOT}/memory/digests/2026-11-20-daily.json`]: {
    line: '群里聊到半夜还在说饿 | 有点累但想陪着 | 想问问她今天吃了什么',
  },
  [`${CHAR_ROOT}/memory/digests/2026-W46.json`]: {
    line: '这周聊过夜里听雨声、上班通勤、还有半夜饿',
  },
};

/** 公开日记夹具（diaryPromptLine → 【我 … 写的日记】）。 */
const DIARY_PUBLIC_FIXTURE = {
  [`${CHAR_ROOT}/bili/whale-diary.md`]: '## 2026-11-19\n今天在评论区看到有人说夜里听雨声最安心，我也这么觉得，就把这句留下了。\n',
};

/** 只给主人看的私密日记夹具（diaryPrivateLine，仅主人私聊）。 */
const DIARY_PRIVATE_FIXTURE = {
  [`${CHAR_ROOT}/bili/whale-diary-private.md`]: '## 2026-11-19\n其实今天有点想他，但没好意思说。\n',
};

const BASE_FIXTURES = { ...DIGEST_FIXTURE, ...DIARY_PUBLIC_FIXTURE };

/** 记忆锚点夹具（v45 起锚点是短时记忆里的普通记录，由记忆卡注入；只在主人私聊）。
 *  原始锚点页仍在 review-pages.json（正文/原文留那边），QQ 提示词里只出现记忆卡给的标题。
 *  activeMin 压到 -1 是**为了锁住冷热档**：档位按真实 now 算分，不锁的话这页会随时间
 *  翻成 archived，黄金样本天天漂（2026-12-10 加这段时踩过的同一个坑）。 */
const REVIEW_OWNER_FIXTURE = {
  [`${CHAR_ROOT}/memory/review-pages.json`]: {
    version: 1,
    pages: [{
      id: 'rv-fixture-1', title: '修电脑那晚', period: '2026-11-19',
      at: Date.parse('2026-11-19T20:00:00'), chars: 12, body: '正文不该进注入。',
      memberIds: [], tags: [], scene: '', persons: [], relation: '', openCount: 1,
      lastOpenedAt: Date.parse('2026-11-19T21:00:00'), affect: null,
    }],
  },
  // reserved2 下记忆卡按会话读 group map，所以主人私聊的锚点要落在 blocks['private:10001']。
  'dsh/coreecho/memory/memory-card-prompt-qq-groups.json': {
    version: 1,
    updatedAt: '2026-11-19T22:00:00+08:00',
    blocks: {
      'private:10001': [
        '【记忆卡 · 你自己的记忆】',
        '',
        '## 记忆锚点（我写下来的）',
        '（想细看哪篇，说「打开」+标题，我按标题就能开）',
        '- 2026-11-19 20:00【记忆锚点】修电脑那晚',
        '',
      ].join('\n'),
    },
  },
};

export const SCENARIOS = [
  {
    name: 'group-question',
    desc: '群聊 · question · 默认（core 关）：覆盖绝大多数段的基线形态',
    key: 'group:456', reason: 'question', config: { ownerQQ: '10001' }, files: { ...BASE_FIXTURES },
  },
  {
    name: 'private-owner',
    desc: '主人私聊 · question：覆盖 owner 专属段（管理员温柔、私密日记、整理稿锚点）',
    key: 'private:10001', reason: 'question',
    config: { ownerQQ: '10001', review: { enabled: true, activeMin: -1 } },
    files: { ...BASE_FIXTURES, ...DIARY_PRIVATE_FIXTURE, ...REVIEW_OWNER_FIXTURE },
  },
  {
    name: 'bootstrap',
    desc: '首次唤醒：覆盖初始提示词 + 引导唤醒分支',
    key: 'group:456', reason: 'bootstrap', config: { ownerQQ: '10001' }, files: { ...BASE_FIXTURES },
  },
  {
    name: 'core-shadow',
    desc: 'CORE 影子模式：决策脑全开但只记不注入——不出现倾向块、不出现 undefined',
    key: 'group:456', reason: 'question', config: { ownerQQ: '10001' },
    files: { ...BASE_FIXTURES, 'dsh/coreecho/config.json': { memoryCard: { core: { shadow: true } } } },
  },
  {
    name: 'core-off',
    desc: 'CORE 全关：与 core-shadow 对照，确认影子模式的提示词和默认态逐字相同',
    key: 'group:456', reason: 'question', config: { ownerQQ: '10001' }, files: { ...BASE_FIXTURES },
  },
  {
    // reserved2 下 memoryCardPromptBlock 在 key 非空时只读按会话的 group map
    // （memory-card-prompt-qq-groups.json 的 blocks[key]），没有 map 就直接 return '' 防止串群——
    // 不读全局 promptQq、也不读原始 memory-card.json。故注入点必须是 group map 的对应块。
    name: 'with-memory',
    desc: '注入固定会话记忆块：覆盖记忆卡/affect/路由/情绪段在“有内容”时的形态',
    key: 'group:456', reason: 'question', config: { ownerQQ: '10001' },
    files: {
      ...BASE_FIXTURES,
      'dsh/coreecho/memory/memory-card-prompt-qq-groups.json': {
        blocks: {
          'group:456':
            '【记忆·最近】\n- 群友甲：他说喜欢夜里听雨声\n- 群友乙：上次为等太久吵过一架\n',
        },
      },
    },
  },
];

/** 跑一组场景，返回 { name: {desc, key, reason, sha256, text} }。 */
export async function capture() {
  const out = {};
  for (const s of SCENARIOS) {
    // 固定在日报夹具次日；不能让「昨天」随跑测试的日期漂移。
    const h = await bridgeHarness({ config: s.config, files: s.files,
      globals: { Date: class extends Date { static now() { return +new Date(2026, 10, 21, 12); } } },
    });
    try {
      h.setMode('reserved2');
      const raw = h.buildWakePromptV2(s.key, s.reason);
      const text = canonicalize(raw);
      out[s.name] = {
        desc: s.desc, key: s.key, reason: s.reason,
        sha256: crypto.createHash('sha256').update(text).digest('hex'),
        text,
      };
    } finally {
      await h.close();
    }
  }
  return out;
}

function diffLines(a, b) {
  const la = String(a).split('\n'), lb = String(b).split('\n');
  const rows = [];
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) rows.push(`  L${i + 1}:\n    - ${JSON.stringify(la[i])}\n    + ${JSON.stringify(lb[i])}`);
  }
  return rows.join('\n');
}

async function main() {
  const record = process.argv.includes('--record');
  const current = await capture();

  if (record) {
    // 自检：连跑两次，规范化后必须完全一致（否则说明还有没抹掉的浮动量，录下来也没用）。
    const again = await capture();
    for (const name of Object.keys(current)) {
      if (current[name].sha256 !== again[name].sha256) {
        console.error(`✗ 场景 ${name} 两次运行输出不一致（存在未规范化的浮动量）：\n${diffLines(current[name].text, again[name].text)}`);
        process.exit(2);
      }
    }
    const payload = { version: GOLDEN_VERSION, recordedAt: new Date().toISOString(), note: '§7.1 行为对照黄金样本：buildWakePromptV2 固定输入→固定输出。规范化仅抹 agentToken。改动唤醒提示词后若确认是有意的，用 --record 重录。', scenarios: current };
    fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
    fs.writeFileSync(GOLDEN_FILE, JSON.stringify(payload, null, 2) + '\n');
    console.log(`✓ 已录制 ${Object.keys(current).length} 个场景到 ${GOLDEN_FILE}（两次自检一致）`);
    return;
  }

  if (!fs.existsSync(GOLDEN_FILE)) {
    console.error(`✗ 黄金样本不存在：${GOLDEN_FILE}\n  先跑 node scripts/golden-wake.mjs --record`);
    process.exit(3);
  }
  const golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  if (golden.version !== GOLDEN_VERSION) {
    console.error(`✗ 黄金样本版本不符：期望 ${GOLDEN_VERSION}，实际 ${golden.version}；确认后重录`);
    process.exit(3);
  }
  let bad = 0;
  for (const [name, now] of Object.entries(current)) {
    const was = golden.scenarios?.[name];
    if (!was) { console.error(`✗ 缺场景 ${name}（golden 里没有，可能需要重录）`); bad++; continue; }
    if (was.sha256 !== now.sha256) {
      console.error(`✗ 行为漂移：${name}（${now.desc}）\n${diffLines(was.text, now.text)}`);
      bad++;
    }
  }
  for (const name of Object.keys(golden.scenarios ?? {})) {
    if (!(name in current)) { console.error(`✗ golden 里的场景 ${name} 已不存在（SCENARIOS 被删？）`); bad++; }
  }
  if (bad) {
    console.error(`\n✗ ${bad} 个场景行为漂移。若是**有意**改了唤醒提示词，逐字确认 diff 后跑 --record 重录；否则这是回归，必须修。`);
    process.exit(1);
  }
  console.log(`✓ 行为黄金样本通过（${Object.keys(current).length} 场景逐字一致）`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
