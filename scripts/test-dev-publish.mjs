// dev 通道发布链路（2026-11-01 用户定）：设计契约测试，不联网、不发版。
// 2026-11-27：组件更新子系统整体移除（概览只在本地维护），此处只保留发布脚本与版本规则的契约；
// 更新器相关断言（Pre-release 识别 / 通道切换 / UI 单选）随 updates.js 一起删除。
import fs from 'node:fs';
import path from 'node:path';

let failures = 0;
const ok = (cond, label, extra = '') => {
  if (cond) console.log(`✅ ${label}`);
  else { failures += 1; console.error(`❌ ${label} ${extra}`); }
};

const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');
const publishDev = read('scripts/publish-dev.mjs');
const version = read('scripts/version.mjs');

// 1) 版本规则：dev 版本合法、且比较上低于同号正式版
ok(/\(rc\|beta\|alpha\|dev\)/.test(version), 'version.mjs 允许 -dev.N 版本');

// 2) 发布脚本：只发 dev、只发 Pre-release、不碰 main
ok(publishDev.includes("rev-parse', '--abbrev-ref', 'HEAD') !== 'dev'"), '只允许在 dev 分支发布');
ok(publishDev.includes('prerelease: true'), '发布为 Pre-release');
ok(publishDev.includes('refs/heads/dev'), '推 dev 分支（tag 需要可达 commit）');
ok(!/PATCH', `\/repos\/\$\{repoArg\}\/git\/refs\/heads\/main/.test(publishDev), '发布 dev 不得改 main');
ok(publishDev.includes('verify-ref') && publishDev.includes('问题 0 个'), 'dev 构建也要过清单门禁');

if (failures) { console.error(`\n${failures} 项失败`); process.exit(1); }
console.log('\n✅ dev 通道发布链路通过');