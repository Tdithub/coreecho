// 配置覆盖的单元回归：只覆盖「旧配置里已经存在的叶子」，别的一律不动。
import assert from 'node:assert/strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeExistingLeaves } from '../src/config-overlay.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const bridge = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');

// 1) 交集里的标量被覆盖，并报出路径
{
  const base = { socialV2: { voice: { enabled: true, maxPerHour: 10 }, turnGuard: { maxSteps: 60 } } };
  const overlay = { socialV2: { voice: { maxPerHour: 3 } } };
  const { value, overridden, skipped } = mergeExistingLeaves(base, overlay);
  assert.equal(value.socialV2.voice.maxPerHour, 3, '交集里的值要覆盖');
  assert.equal(value.socialV2.voice.enabled, true, '没写的键保持原值');
  assert.deepEqual(overridden, ['socialV2.voice.maxPerHour']);
  assert.deepEqual(skipped, []);
  assert.equal(base.socialV2.voice.maxPerHour, 10, 'base 不能被就地改（调用方可能还要读文件原文）');
}

// 2) 旧配置里没有的键 → 跳过（不把合体配置的私有结构灌进桥接）
{
  const base = { socialV2: { voice: { enabled: true } } };
  const overlay = { socialV2: { voice: { enabled: false }, persona: { mode: 'split' }, platforms: { enabled: ['qq'] } } };
  const { value, overridden, skipped } = mergeExistingLeaves(base, overlay);
  assert.equal(value.socialV2.voice.enabled, false);
  assert.equal(value.socialV2.persona, undefined, 'persona 不该被灌进来');
  assert.equal(value.socialV2.platforms, undefined);
  assert.deepEqual(skipped.sort(), ['socialV2.persona', 'socialV2.platforms']);
  assert.deepEqual(overridden, ['socialV2.voice.enabled']);
}

// 3) 类型对不上（对象 ↔ 标量）→ 跳过，不硬塞
{
  const base = { socialV2: { media: { maxBytes: 8388608 } } };
  const overlay = { socialV2: { media: 'nonsense' } };
  const { value, skipped } = mergeExistingLeaves(base, overlay);
  assert.deepEqual(value.socialV2.media, { maxBytes: 8388608 });
  assert.deepEqual(skipped, ['socialV2.media']);
}

// 4) 数组整体替换，且只在真的变了时才计入 overridden
{
  const base = { socialV2: { wake: { recommendedKeywords: ['鲸鱼'] } } };
  const same = mergeExistingLeaves(base, { socialV2: { wake: { recommendedKeywords: ['鲸鱼'] } } });
  assert.deepEqual(same.overridden, [], '值一样不算覆盖（否则每次启动都刷一行日志）');
  const changed = mergeExistingLeaves(base, { socialV2: { wake: { recommendedKeywords: ['鲸鱼', 'D老师'] } } });
  assert.deepEqual(changed.value.socialV2.wake.recommendedKeywords, ['鲸鱼', 'D老师']);
  assert.deepEqual(changed.overridden, ['socialV2.wake.recommendedKeywords']);
}

// 5) 多层嵌套只报最深的叶子路径
{
  const base = { socialV2: { voice: { tts: { endpoints: { local: 'a', cloud: 'b' } } } } };
  const overlay = { socialV2: { voice: { tts: { endpoints: { cloud: 'c' } } } } };
  const { overridden } = mergeExistingLeaves(base, overlay);
  assert.deepEqual(overridden, ['socialV2.voice.tts.endpoints.cloud']);
}

// 6) 接线：桥接装载配置时确实调用了覆盖，且只覆盖 socialV2
assert.match(bridge, /overlayUnifiedSocialV2/, '桥接没有把合体配置覆盖进来');
assert.match(bridge, /mergeExistingLeaves\(file\.socialV2/, '覆盖必须只作用于 socialV2（别的段是两套 schema）');
assert.match(bridge, /设置页配置覆盖 socialV2/, '覆盖了就要留一行日志，否则「改了没反应」还是查不出来');

console.log('config-overlay: OK');
