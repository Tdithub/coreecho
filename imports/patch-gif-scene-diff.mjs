import fs from 'node:fs'

const FILE = 'C:/Users/Muxi/coreecho/src/bridge.js'
let src = fs.readFileSync(FILE, 'utf8')
if (src.includes('[localpatch:gif-scene-diff]')) {
  console.log('已有差分选帧补丁，跳过')
  process.exit(0)
}

// 1) 在 gifFramesForModel 前插入三个小工具
const HELPERS = `    // [localpatch:gif-scene-diff] 与 video-probe.mjs 的 sceneTimes 同思路：
    // 先降采样成 64x36 原始像素、自己算相邻帧差异分（不依赖 ffmpeg 的 select/scene，构建间不稳），
    // 再按分数挑「画面变化最大」的几个时刻，最后把这几帧拼成一张图。
    function gifSceneTimes(ff, file, want) {
      try {
        const W = 64, H = 36, FPS = 10, MAXS = 30
        const r = spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-t', String(MAXS), '-i', file,
          '-vf', \`fps=\${FPS},scale=\${W}:\${H}\`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
          { maxBuffer: 128 * 1024 * 1024, timeout: 20000 })
        if (r.error || !r.stdout || !r.stdout.length) return []
        const frameBytes = W * H * 3
        const buf = r.stdout
        const count = Math.floor(buf.length / frameBytes)
        if (count < 3) return []
        const diffs = []
        for (let k = 1; k < count; k += 1) {
          const a = buf.subarray((k - 1) * frameBytes, k * frameBytes)
          const b = buf.subarray(k * frameBytes, (k + 1) * frameBytes)
          let sum = 0
          for (let p = 0; p < frameBytes; p += 3) {
            sum += Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2])
          }
          diffs.push({ at: k / FPS, score: sum / (W * H * 3 * 255) })
        }
        if (!diffs.length) return []
        const top = Math.max(...diffs.map((d) => d.score))
        const floor = Math.max(0.01, top * 0.35)
        const gap = Math.max(0.15, (diffs[diffs.length - 1].at || 1) / (want * 2.5))
        const picked = []
        for (const d of [...diffs].sort((x, y) => y.score - x.score)) {
          if (d.score < floor) break
          if (picked.length >= want) break
          if (picked.every((p) => Math.abs(p - d.at) >= gap)) picked.push(d.at)
        }
        return picked.sort((x, y) => x - y)
      } catch {
        return []
      }
    }

    function gifGrabAt(ff, file, at, out) {
      try {
        execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, at)), '-i', file,
          '-frames:v', '1', '-vf', 'scale=630:-2', '-q:v', '3', '-y', out], { stdio: 'ignore', timeout: 15000 })
        return fs.existsSync(out)
      } catch {
        return false
      }
    }

    function tileImages(ff, paths, out) {
      try {
        const args = ['-hide_banner', '-loglevel', 'error', '-y']
        for (const p of paths) args.push('-i', p)
        const n = paths.length
        if (n === 1) {
          args.push('-map', '0:v', '-frames:v', '1', '-q:v', '3', out)
        } else {
          const layouts = { 2: '0_0|w0_0', 3: '0_0|w0_0|0_h0', 4: '0_0|w0_0|0_h0|w0_h0' }
          const layout = layouts[n] || layouts[4]
          const ins = paths.map((_, k) => \`[\${k}:v]\`).join('')
          args.push('-filter_complex', \`\${ins}xstack=inputs=\${n}:layout=\${layout}:fill=black\`, '-frames:v', '1', '-q:v', '3', out)
        }
        execFileSync(ff, args, { stdio: 'ignore', timeout: 20000 })
        return fs.existsSync(out)
      } catch {
        return false
      }
    }

`

const HELP_ANCHOR = '  function gifFramesForModel(buf) {'
const hi = src.indexOf(HELP_ANCHOR)
if (hi < 0) throw new Error('找不到 gifFramesForModel')
src = src.slice(0, hi) + HELPERS.replace(/^ {2}/gm, '') + src.slice(hi)

// 2) 替换 montage 段（从 let montage 到 return）
const START_MARK = 'let montage = null;'
const si = src.lastIndexOf(START_MARK)
if (si < 0) throw new Error('找不到 montage 起点')
const lineStart = src.lastIndexOf('\n', si) + 1
const END_MARK = 'return first ? { first, montage, frames, scene: scenePicked } : null;'
const ei = src.indexOf(END_MARK, si)
if (ei < 0) throw new Error('找不到 return 终点')

const BODY = [
  '      let montage = null;',
  '      let scenePicked = 0;',
  '      if (first && frames >= 3) {',
  '        const want = 4;',
  '        const times = gifSceneTimes(ff, file, want);',
  '        const grabs = [];',
  '        for (let k = 0; k < times.length; k += 1) {',
  "          const gp = path.join(tmp, 'f' + k + '.jpg');",
  '          if (gifGrabAt(ff, file, times[k], gp)) grabs.push(gp);',
  '        }',
  '        if (grabs.length >= 2) {',
  "          const mp = path.join(tmp, 'montage.jpg');",
  '          if (tileImages(ff, grabs.slice(0, 4), mp)) {',
  '            montage = fs.readFileSync(mp);',
  '            scenePicked = Math.min(grabs.length, 4);',
  '          }',
  '        }',
  '        if (!montage) {',
  '          const step = Math.max(1, Math.floor(frames / 4));',
  '          const filter = "select=\'not(mod(n," + step + "))\',scale=630:-2,tile=2x2:margin=2:padding=2";',
  '          const mp2 = path.join(tmp, "montage2.jpg");',
  '          try {',
  "            execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', filter, '-frames:v', '1', '-q:v', '3', '-y', mp2], { stdio: 'ignore', timeout: 15000 });",
  '            if (fs.existsSync(mp2)) montage = fs.readFileSync(mp2);',
  '          } catch {}',
  '        }',
  '      }',
  '    return first ? { first, montage, frames, scene: scenePicked } : null;',
].join('\n')

src = src.slice(0, lineStart) + BODY + src.slice(ei + END_MARK.length)

// 3) 日志文案换成「差分选帧」
src = src.replace(/（变化选帧 ' \+ gf\.scene \+ ' 张）/g, "（差分选帧 ' + gf.scene + ' 帧）")

fs.writeFileSync(FILE, src, 'utf8')
console.log('GIF 已改成「降采样差分选帧 + xstack 拼图」')
