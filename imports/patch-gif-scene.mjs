import fs from 'node:fs'

const FILE = 'C:/Users/Muxi/coreecho/src/bridge.js'
let src = fs.readFileSync(FILE, 'utf8')
if (src.includes('[localpatch:gif-scene]')) {
  console.log('已有场景选帧补丁，跳过')
  process.exit(0)
}

const END = '    return first ? { first, montage, frames } : null;'
const j = src.indexOf(END)
if (j < 0) throw new Error('找不到 return 锚点')

// 从「let montage = null;」开始（6 空格缩进）到 return 行
const i = src.lastIndexOf('let montage = null;', j)
if (i < 0) throw new Error('找不到 montage 起始锚点')
const lineStart = src.lastIndexOf('\n', i) + 1

const REPLACEMENT = [
  '      let montage = null;',
  '      let scenePicked = 0;',
  '      // [localpatch:gif-scene] 按「画面变化量」挑帧：先用 ffmpeg 的 scene 分数筛出"真的变了"的帧，',
  '      // 挑不到 4 帧以上再退回均匀切（借鉴 dsh-see-now 的变化分采样思路）。',
  "      const montagePath = path.join(tmp, 'montage.jpg');",
  '      const THS = [0.02, 0.01, 0.006, 0.003];',
  '      if (first && frames >= 3) {',
  '        for (const th of THS) {',
  '          try {',
  '            const sel = "select=\'gt(scene," + th + ")\'";',
  "            const probe2 = spawnSync(ff, ['-hide_banner', '-i', file, '-vf', sel, '-f', 'null', '-'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024 });",
  "            const st2 = String(probe2?.stderr || '');",
  '            const m2 = [...st2.matchAll(/frame=\\s*(\\d+)/g)];',
  '            const picked = m2.length ? Number(m2[m2.length - 1][1]) : 0;',
  '            if (picked < 4 || picked > 12) continue;',
  '            const filter = sel + ",scale=630:-2,tile=2x2:margin=2:padding=2";',
  "            execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', filter, '-frames:v', '1', '-q:v', '3', '-y', montagePath], { stdio: 'ignore', timeout: 15000 });",
  '            if (fs.existsSync(montagePath)) {',
  '              montage = fs.readFileSync(montagePath);',
  '              scenePicked = picked;',
  '              break;',
  '            }',
  '          } catch {}',
  '        }',
  '        if (!montage) {',
  '          const step = Math.max(1, Math.floor(frames / 4));',
  '          const filter = "select=\'not(mod(n," + step + "))\',scale=630:-2,tile=2x2:margin=2:padding=2";',
  "          try {",
  "            execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', filter, '-frames:v', '1', '-q:v', '3', '-y', montagePath], { stdio: 'ignore', timeout: 15000 });",
  '            if (fs.existsSync(montagePath)) montage = fs.readFileSync(montagePath);',
  '          } catch {}',
  '        }',
  '      }',
  '    return first ? { first, montage, frames, scene: scenePicked } : null;',
].join('\n')

src = src.slice(0, lineStart) + REPLACEMENT + src.slice(j + END.length)

src = src.replace(
  "log(`[media] 动图已拆帧（parts）：${gf.frames || '?'} 帧 → ${Math.round(gifBuf.length / 1024)}KB`)",
  "log(`[media] 动图已拆帧（parts）：${gf.frames || '?'} 帧${gf.scene ? '（变化选帧 ' + gf.scene + ' 张）' : '（均匀切）'} → ${Math.round(gifBuf.length / 1024)}KB`)"
)
src = src.replace(
  "log(`[media] 动图已拆帧（media）：${gf.frames || '?'} 帧 → ${Math.round(gifBuf.length / 1024)}KB`)",
  "log(`[media] 动图已拆帧（media）：${gf.frames || '?'} 帧${gf.scene ? '（变化选帧 ' + gf.scene + ' 张）' : '（均匀切）'} → ${Math.round(gifBuf.length / 1024)}KB`)"
)

fs.writeFileSync(FILE, src, 'utf8')
console.log('已改成按变化量选帧（scene 分数）+ 630 对齐 + 兜底均匀切')
