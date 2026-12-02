import fs from 'node:fs'

const FILE = 'C:/Users/Muxi/coreecho/src/bridge.js'
let src = fs.readFileSync(FILE, 'utf8')
if (src.includes('[patch:extra-keys]')) {
  console.log('已有多余会话键支持，跳过')
  process.exit(0)
}
const backup = FILE + '.bak-extralkeys-' + new Date().toISOString().replace(/[:.]/g, '-')
fs.copyFileSync(FILE, backup)

let n = 0
function rep(a, b, label) {
  const i = src.indexOf(a)
  if (i < 0) throw new Error('找不到锚点：' + label)
  src = src.slice(0, i) + b + src.slice(i + a.length)
  n++
}

// 1) 顶部：把「特殊会话键」变成一个集合
rep(
  "const VOICE_KEY = 'private:voice'; // [top]",
  [
    "const VOICE_KEY = 'private:voice'; // [top]",
    '// [patch:extra-keys] 不需要 QQ 白名单的内部会话（语音、自己在游戏里玩）',
    "const EXTRA_KEYS = new Set(['private:voice', 'private:play']);",
  ].join('\n'),
  'EXTRA_KEYS 常量'
)

// 2) canonicalV2Key 放行
rep(
  "  if (String(key ?? '').trim() === VOICE_KEY) return VOICE_KEY;",
  "  { const k0 = String(key ?? '').trim(); if (EXTRA_KEYS.has(k0)) return k0 }",
  'canonicalV2Key 放行'
)

// 3) isSessionAllowedInCurrentMode 放行
rep(
  "    if (key === VOICE_KEY) return true;",
  "    if (EXTRA_KEYS.has(String(key ?? '').trim())) return true;",
  '白名单放行'
)

// 4) /api/ask 的 key 校验放行
rep(
  "      if (key !== VOICE_KEY && !/^(group|private):\\d+$/.test(key)) {",
  "      if (!EXTRA_KEYS.has(key) && !/^(group|private):\\d+$/.test(key)) {",
  '/api/ask 校验'
)

fs.writeFileSync(FILE, src, 'utf8')
console.log(`已改 ${n} 处 · 备份 ${backup.split('/').pop()}`)
