// 看图的闸门 + 黑话学习会话工作目录，两处 2026-11-24 修复的回归。
//
// 一、vision-guard（src/vision-guard.js）
//   - dashscope 的 400 原话是「图片宽或高必须大于 10」，图不行就该在本地拦掉，
//     而不是往三家服务各打一轮再全挂（日志里 6 组「三连失败」都是这么来的）。
//   - apapi / apaisub 403 INSUFFICIENT_BALANCE（账号余额为 0）→ 2026-11-24 已从候选里摘掉，
//     换成桥接自己在用的 dodo；余额/鉴权类失败仍要进冷却，别每张图都再叫。
// 二、slang-workspace（src/bridge.js）
//   - 会话 working-directory 建时固定，仓库改名后老会话每轮 turn 都 error，
//     所以复用前必须核对记录的 dir 与当前 STATE_DIR 一致。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseImageDimensions, checkImageSendable, createProviderCooldown, VISION_GUARD } from '../src/vision-guard.js?rev=20261203-v12-memory';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { failed += 1; console.log('  ✗ ' + name + '：' + (e?.message ?? e)); }
}

function pngOf(w, h) {
  const b = Buffer.alloc(33);
  b.writeUInt8(0x89, 0); b.writeUInt8(0x50, 1); b.writeUInt8(0x4e, 2); b.writeUInt8(0x47, 3);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
function gifOf(w, h) {
  const b = Buffer.alloc(20);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}
function jpegOf(w, h) {
  // FF D8 | FF E0 APP0(16 字节段) | FF C0 SOF0(len=11, prec, h, w)
  const app = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.alloc(13);
  sof.writeUInt8(0xff, 0); sof.writeUInt8(0xc0, 1);
  sof.writeUInt16BE(11, 2);
  sof.writeUInt8(8, 4);
  sof.writeUInt16BE(h, 5);
  sof.writeUInt16BE(w, 7);
  sof.writeUInt8(3, 9);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app, sof]);
}

console.log('§1 尺寸解析');
check('PNG 宽高', () => {
  const d = parseImageDimensions(pngOf(640, 480));
  assert.equal(d.format, 'png'); assert.equal(d.width, 640); assert.equal(d.height, 480);
});
check('GIF 宽高（小端）', () => {
  const d = parseImageDimensions(gifOf(120, 90));
  assert.equal(d.format, 'gif'); assert.equal(d.width, 120); assert.equal(d.height, 90);
});
check('JPEG 走 SOF0 段', () => {
  const d = parseImageDimensions(jpegOf(800, 600));
  assert.equal(d.format, 'jpeg'); assert.equal(d.width, 800); assert.equal(d.height, 600);
});
check('坏数据/未知格式返回 null（不抛）', () => {
  assert.equal(parseImageDimensions(null), null);
  assert.equal(parseImageDimensions(Buffer.from('not an image at all')), null);
  assert.equal(parseImageDimensions(Buffer.alloc(4)), null);
});

console.log('§2 送不送');
check('1x1 拦掉（dashscope 400 的原话就是这条）', () => {
  const v = checkImageSendable(parseImageDimensions(pngOf(1, 1)));
  assert.equal(v.ok, false); assert.equal(v.reason, 'too-small'); assert.match(v.detail, /1x1/);
});
check('10x10 拦掉（要大于 10）', () => {
  const v = checkImageSendable(parseImageDimensions(pngOf(10, 10)));
  assert.equal(v.ok, false); assert.equal(v.reason, 'too-small');
});
check('11x11 放行', () => {
  assert.equal(checkImageSendable(parseImageDimensions(pngOf(11, 11))).ok, true);
});
check('超大边长拦掉', () => {
  const v = checkImageSendable(parseImageDimensions(pngOf(9000, 100)));
  assert.equal(v.ok, false); assert.equal(v.reason, 'too-large');
});
check('尺寸读不出时不拦（宁可让上游自己拒）', () => {
  assert.equal(checkImageSendable(null).ok, true);
  assert.equal(checkImageSendable({ width: 0, height: 0 }).ok, true);
});
check('正常图放行', () => {
  assert.equal(checkImageSendable(parseImageDimensions(pngOf(1024, 768))).ok, true);
});
check('阈值常量可被文档引用', () => {
  assert.equal(VISION_GUARD.MIN_SIDE, 10);
  assert.ok(VISION_GUARD.MAX_PIXELS > 0);
});

console.log('§3 供应商冷却');
check('默认不冷却', () => {
  const cd = createProviderCooldown();
  assert.equal(cd.isCooling('dodo-sol'), false);
  assert.equal(cd.remainingMs('dodo-sol'), 0);
});
check('mark 后冷却、到期自动恢复', () => {
  let t = 1000;
  const cd = createProviderCooldown({ now: () => t });
  cd.mark('dodo-sol', { ms: 60_000 });
  assert.equal(cd.isCooling('dodo-sol'), true);
  assert.equal(cd.remainingMs('dodo-sol'), 60_000);
  t += 59_999;
  assert.equal(cd.isCooling('dodo-sol'), true);
  t += 1;
  assert.equal(cd.isCooling('dodo-sol'), false);
  assert.equal(cd.remainingMs('dodo-sol'), 0);
});
check('按供应商隔离 + clear', () => {
  const cd = createProviderCooldown();
  cd.mark('dodo-sol');
  assert.equal(cd.isCooling('dashscope'), false);
  cd.clear('dodo-sol');
  assert.equal(cd.isCooling('dodo-sol'), false);
  cd.mark('dodo-sol'); cd.mark('dodo-terra'); cd.clear();
  assert.equal(cd.isCooling('dodo-sol'), false);
  assert.equal(cd.isCooling('dodo-terra'), false);
});

console.log('§4 bridge.js 接线（读源码文本断言）');
const bridgeSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
check('已 import vision-guard', () => {
  assert.match(bridgeSrc, /from '\.\/vision-guard\.js\?rev=[^']*'/);
});
check('送图前先做尺寸闸', () => {
  assert.match(bridgeSrc, /const dims = parseImageDimensions\(buffer\);\s*\n\s*const sendable = checkImageSendable\(dims\);/);
  assert.match(bridgeSrc, /看图跳过：图片尺寸不合格/);
});
check('失败要把上游原话打出来（不再只记状态码）', () => {
  assert.match(bridgeSrc, /看图失败\(" \+ cand\.name \+ "\) HTTP " \+ res\.status \+ \(detail \? "：" \+ detail : ""\)/);
});
check('401/402/403 进冷却', () => {
  assert.match(bridgeSrc, /res\.status === 401 \|\| res\.status === 402 \|\| res\.status === 403/);
  assert.match(bridgeSrc, /describeProviderCooldown\.mark\(cand\.name\)/);
});
check('视觉候选按 DSH 供应商配置现读（不再钉死常量表）', () => {
  // 2026-11-24：apapi / apaisub 实测 403 INSUFFICIENT_BALANCE（账号死了），换掉。
  assert.ok(!/apiapiapi\.pw/.test(bridgeSrc), 'bridge.js 里不应再有 apiapiapi.pw');
  assert.ok(!/sub\.apiapiapi\.cn/.test(bridgeSrc), 'bridge.js 里不应再有 sub.apiapiapi.cn');
  assert.ok(!/APIAPI_SUB_API_KEY/.test(bridgeSrc), 'bridge.js 里不应再读 APIAPI_SUB_API_KEY');
  // 2026-12-03：常量表整张退休。a6api 的 dodo + DODO_API_KEY 在凭据文件里根本不存在，
  // 于是每张图都在循环第一行被 continue 掉，日志里连尝试痕迹都没有（「三个供应商全失败」的真因）。
  assert.ok(!/DODO_API_KEY/.test(bridgeSrc), 'bridge.js 里不应再出现 DODO_API_KEY');
  assert.ok(!/api\.a6api\.vip/.test(bridgeSrc), 'bridge.js 里不应再钉 a6api 的地址');
  assert.ok(!/keyVar: 'DODO_API_KEY'/.test(bridgeSrc), '视觉候选不应再用 keyVar 常量');
  assert.match(bridgeSrc, /from '\.\/vision-providers\.js\?rev=[^']*'/, '应 import vision-providers');
  assert.match(bridgeSrc, /planDescribeCandidates\(\{ providers: describeProviders\(\)/);
  assert.match(bridgeSrc, /for \(const cand of describeCandidates\)/);
  assert.match(bridgeSrc, /const key = cand\.key;/);
  // 配置读不出来时才退回旧常量，且只剩一家（dashscope）
  assert.equal((bridgeSrc.match(/DESCRIBE_LEGACY_CANDIDATES/g) ?? []).length, 2); // 定义 + 使用各一处
  // 死代码：两个已无使用点的旧常量
  assert.ok(!/const DESCRIBE_ENDPOINT =/.test(bridgeSrc), 'DESCRIBE_ENDPOINT 已无使用点，应删除');
  assert.ok(!/const DESCRIBE_MODEL =/.test(bridgeSrc), 'DESCRIBE_MODEL 已无使用点，应删除');
});
check('图片能力判定要问供应商配置（目录 RPC 不返回 inputModalities）', () => {
  // 2026-12-03：模型目录只给 id/name/reasoning，查不到能力是常态；
  // 旧逻辑 "查不到 + 不是默认 provider ⇒ false" 会把声明了 image 的第三方模型误判成不吃图，
  // 图在进上下文前就被换成文字标签（chengxuji/deepseek-v4.1-flash 就是这么被误伤的）。
  assert.match(bridgeSrc, /function declaredImageInput\(provider, model\) \{/);
  assert.match(bridgeSrc, /const declared = declaredImageInput\(provider, model\);/);
  assert.match(bridgeSrc, /if \(declared !== null\) support = declared;/);
});
check('空 content 日志带 finish/reasoning 线索', () => {
  assert.match(bridgeSrc, /看图返回空\(" \+ cand\.name \+ \(finish \? "，finish=" \+ finish : ""\)/);
});
check('黑话会话复用前核对工作目录', () => {
  assert.match(bridgeSrc, /saved\?\.dir !== dir/);
  assert.match(bridgeSrc, /工作目录\(\$\{saved\.dir \|\| '未记录'\}\)与当前/);
});
check('新建会话把 dir 写进记录', () => {
  assert.match(bridgeSrc, /atomicWriteJson\(SLANG_SESSION_FILE, \{ sessionId: slangLearnerSessionId, preset, dir \}\)/);
});
check('dir 只声明一次（防重复 const）', () => {
  const hits = bridgeSrc.match(/const dir = path\.join\(STATE_DIR, 'slang-agent'\);/g) ?? [];
  assert.equal(hits.length, 1);
});

console.log(`\nvision-guard/slang-workspace: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);