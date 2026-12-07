// 视频理解：本地抽帧（场景切分优先）+ 音轨转写 + 关键帧 OCR。
// QQ 的 video 段桥接只渲染成 "[视频]"（src/bridge.js:1697），所以这里自己下载 mp4 →
// ffmpeg 挑「画面变化大」的时刻抽帧（交给模型看图）→ 抽音轨给 SenseVoice 转写 →
// 需要时再对少量帧跑 RapidOCR，把画面里的小字（字幕/弹窗/PPT）读出来。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { transcribe } from './voice-asr.mjs'

const ASR_DIR = process.env.SURFCORE_ASR_DIR || 'C:/Users/Muxi/.dsh/surfcore/asr'
const TMP_DIR = path.join(ASR_DIR, 'tmp')
const OCR_DIR = process.env.SURFCORE_OCR_DIR || 'C:/Users/Muxi/.dsh/surfcore/ocr'
const OCR_PY = process.env.SURFCORE_OCR_PY || path.join(OCR_DIR, '.venv', 'Scripts', 'python.exe')
const OCR_SCRIPT = path.join(OCR_DIR, 'ocr.py')

const FFMPEG_CANDIDATES = [
  process.env.SURFCORE_FFMPEG || '',
  'D:/软件/数据文件/voice-local/tools/bin/ffmpeg.exe',
  path.join(ASR_DIR, 'ffmpeg.exe'),
  'ffmpeg',
].filter(Boolean)

export function findFfmpeg() {
  for (const p of FFMPEG_CANDIDATES) {
    try {
      if (p === 'ffmpeg' || fs.existsSync(p)) return p
    } catch { /* ignore */ }
  }
  return ''
}

/** 跑 ffmpeg -i，从 stderr 里读时长 / 分辨率 / 有没有音轨。 */
function probe(ffmpeg, file) {
  let text = ''
  try {
    text = execFileSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    text = String(e.stderr || e.stdout || '')
  }
  const dur = text.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/)
  const durationSec = dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : 0
  const dim = text.match(/Video:.*?,\s*(\d{2,5})x(\d{2,5})/)
  const hasAudio = /Stream #\d+:\d+.*: Audio:/.test(text)
  return {
    durationSec,
    width: dim ? Number(dim[1]) : 0,
    height: dim ? Number(dim[2]) : 0,
    hasAudio,
  }
}

/**
 * 场景切分：先按 2fps 采一串很小的缩略帧（64x36 rgb24），在本地算相邻帧的平均差，
 * 挑出「画面变化最大」的那些时刻。比 ffmpeg 的 select/scene 表达式可靠（不同构建行为不一致），
 * 也比按固定间隔取样更能抓住快速剪辑的关键画面。
 */
function sceneTimes(ffmpeg, file, { frames = 4, maxSeconds = 180, fps = 2, width = 64, height = 36 } = {}) {
  const want = Math.max(1, Math.round(Number(frames) || 4))
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-t', String(maxSeconds),
    '-i', file,
    '-vf', `fps=${fps},scale=${width}:${height}`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { maxBuffer: 256 * 1024 * 1024 })
  if (r.error || !r.stdout?.length) return []
  const frameBytes = width * height * 3
  const buf = r.stdout
  const count = Math.floor(buf.length / frameBytes)
  if (count < 3) return []
  const diffs = []
  for (let i = 1; i < count; i += 1) {
    const a = buf.subarray((i - 1) * frameBytes, i * frameBytes)
    const b = buf.subarray(i * frameBytes, (i + 1) * frameBytes)
    let sum = 0
    for (let j = 0; j < frameBytes; j += 3) {
      sum += Math.abs(a[j] - b[j]) + Math.abs(a[j + 1] - b[j + 1]) + Math.abs(a[j + 2] - b[j + 2])
    }
    diffs.push({ at: i / fps, score: sum / (width * height * 3 * 255) })
  }
  if (!diffs.length) return []
  const sorted = [...diffs].sort((x, y) => y.score - x.score)
  const max = sorted[0].score || 0
  const floor = Math.max(0.08, max * 0.42)
  const picked = []
  for (const d of sorted) {
    if (d.score < floor) break
    if (picked.length >= want) break
    if (picked.every((p) => Math.abs(p - d.at) >= 1)) picked.push(d.at)
  }
  picked.sort((x, y) => x - y)
  return picked
}

/** 均匀取帧（兜底：视频几乎没画面变化时用）。 */
function uniformTimes(span, frames) {
  const n = Math.max(1, Math.round(Number(frames) || 4))
  const times = []
  if (span <= 0.6) return [0]
  for (let i = 0; i < n; i += 1) times.push(((i + 0.5) / n) * span)
  return times
}

/** 在时间点 t 抽一帧，长边缩到 maxEdge，输出 jpeg 文件。 */
function grabFrame(ffmpeg, file, t, out, maxEdge) {
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-ss', String(Math.max(0, t)),
    '-i', file,
    '-frames:v', '1',
    '-vf', `scale='if(gt(a,1),${maxEdge},-2)':'if(gt(a,1),-2,${maxEdge})'`,
    '-q:v', '3',
    out,
  ], { stdio: 'ignore' })
  const buf = fs.readFileSync(out)
  if (!buf.length) throw new Error('抽帧失败（空文件）')
  return buf
}

/** 抽音轨为 16k 单声道 wav，返回路径（没有音轨返回空串）。 */
function extractAudio(ffmpeg, file, out, maxSeconds) {
  try {
    execFileSync(ffmpeg, [
      '-y', '-loglevel', 'error',
      '-i', file,
      '-t', String(maxSeconds),
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
      out,
    ], { stdio: 'ignore' })
    return fs.existsSync(out) && fs.statSync(out).size > 1024 ? out : ''
  } catch {
    return ''
  }
}

/**
 * 对若干张图跑 OCR（RapidOCR / onnxruntime，本地）。一次进程内批量处理，模型只加载一次。
 * @returns {{ok:boolean, reason?:string, items?:Array<{path:string,lines:string[]}>}}
 */
export function ocrImages(files) {
  const list = (files || []).filter((f) => typeof f === 'string' && f && fs.existsSync(f))
  if (!list.length) return { ok: false, reason: '没有可识别的图片' }
  if (!fs.existsSync(OCR_PY)) return { ok: false, reason: `找不到 OCR 运行时：${OCR_PY}` }
  if (!fs.existsSync(OCR_SCRIPT)) return { ok: false, reason: `找不到 OCR 脚本：${OCR_SCRIPT}` }
  const r = spawnSync(OCR_PY, [OCR_SCRIPT, ...list], {
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  if (r.error) return { ok: false, reason: `OCR 进程失败：${r.error.message}` }
  const raw = String(r.stdout || '').trim()
  if (!raw) return { ok: false, reason: `OCR 没有输出（${String(r.stderr || '').slice(0, 200)}）` }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'OCR 输出不是 JSON' }
  }
  if (!Array.isArray(parsed)) return { ok: false, reason: parsed?.error || 'OCR 返回格式异常' }
  const items = parsed.map((it) => ({
    path: it.path,
    lines: (it.lines || []).map((l) => String(l.text || '').trim()).filter(Boolean),
  }))
  return { ok: true, items }
}

/**
 * 决定要给哪几帧做 OCR（CPU 上一次识别要 8~10 秒，所以默认只挑 1 帧）：
 *  - off  → 不做
 *  - on   → 全部（最多 4 帧）
 *  - auto → 1 帧（挑中间的，字幕/弹窗一般都在）
 */
export function pickOcrFrames(files, mode, limit) {
  if (!files.length || mode === 'off') return []
  if (mode === 'on') {
    const cap = Math.min(files.length, limit || 4)
    const out = []
    for (let i = 0; i < cap; i += 1) out.push(files[Math.round((i * (files.length - 1)) / (cap - 1 || 1))])
    return [...new Set(out)]
  }
  return [files[Math.floor(files.length / 2)]]
}

export function normalizeOcrMode(value) {
  if (value === false || value === 0 || value === '0' || value === 'off' || value === 'no') return 'off'
  if (value === true || value === 1 || value === '1' || value === 'on' || value === 'yes') return 'on'
  return 'auto'
}

/**
 * 从视频 buffer 里取「看得到/听得到的东西」。
 * @returns {{durationSec:number,width:number,height:number,hasAudio:boolean,
 *   frames:Array<{at:number,buf:Buffer}>,frameTimes:number[],sceneCuts:number,
 *   transcript:string,transcriptError:string,ocr:{mode:string,ok:boolean,reason?:string,items?:Array<{at:number,lines:string[]}>},maxEdge:number}}
 */
export function inspectVideo(buf, { tag = 'video', frames = 4, maxEdge = 640, maxSeconds = 180, ocr = 'auto', scene = true } = {}) {
  fs.mkdirSync(TMP_DIR, { recursive: true })
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) throw new Error('找不到 ffmpeg（可设环境变量 SURFCORE_FFMPEG 指定路径）')
  const src = path.join(TMP_DIR, `${tag}.mp4`)
  fs.writeFileSync(src, buf)
  const info = probe(ffmpeg, src)
  const duration = info.durationSec || 0
  const want = Math.max(1, Math.min(8, Math.round(Number(frames) || 4)))
  const span = Math.min(duration || 1, maxSeconds)

  // 先按场景切分挑帧；不够（静态画面/录屏）就用均匀取样补满
  let cuts = []
  if (scene) {
    try { cuts = sceneTimes(ffmpeg, src, { frames: want, maxSeconds }) } catch { cuts = [] }
  }
  const times = [...cuts]
  for (const t of uniformTimes(span, want)) {
    if (times.length >= want) break
    if (times.every((x) => Math.abs(x - t) > Math.max(0.55, span / (want * 2.2)))) times.push(t)
  }
  times.sort((a, b) => a - b)
  const useTimes = times.slice(0, want)

  const outFrames = []
  const frameFiles = []
  for (let i = 0; i < useTimes.length; i += 1) {
    const file = path.join(TMP_DIR, `${tag}-f${i}.jpg`)
    try {
      outFrames.push({ at: useTimes[i], buf: grabFrame(ffmpeg, src, useTimes[i], file, maxEdge) })
      frameFiles.push(file)
    } catch { /* 单帧失败就跳过 */ }
  }

  let transcript = ''
  let transcriptError = ''
  if (info.hasAudio) {
    const wav = extractAudio(ffmpeg, src, path.join(TMP_DIR, `${tag}-audio.wav`), maxSeconds)
    if (wav) {
      try {
        transcript = transcribe(wav, { tag: `${tag}-asr` }).text
      } catch (e) {
        transcriptError = String(e?.message || e)
      }
    }
  }

  const ocrMode = normalizeOcrMode(ocr)
  const ocrTargets = pickOcrFrames(frameFiles, ocrMode, 4)
  let ocrResult = { mode: ocrMode, ok: false, reason: '没做 OCR' }
  if (ocrTargets.length) {
    const r = ocrImages(ocrTargets)
    if (r.ok) {
      ocrResult = {
        mode: ocrMode,
        ok: true,
        items: r.items
          .map((it) => ({ at: outFrames[frameFiles.indexOf(it.path)]?.at ?? 0, lines: it.lines }))
          .filter((it) => it.lines.length),
      }
    } else {
      ocrResult = { mode: ocrMode, ok: false, reason: r.reason }
    }
  }

  try { fs.unlinkSync(src) } catch { /* ignore */ }
  return {
    ...info,
    frames: outFrames,
    frameTimes: outFrames.map((f) => f.at),
    sceneCuts: cuts.length,
    transcript,
    transcriptError,
    ocr: ocrResult,
    maxEdge,
  }
}
