// 本地语音转写：SenseVoice（sherpa-onnx-node）+ ffmpeg 重采样。
// 为什么不在桥上做：SurfCore 的桥接只把语音渲染成 "[语音]"（src/bridge.js:1696），
// QQ 自带的转写接口 fetch_ptt_text 在 SnowLuma 上实测一律失败（error=9 / 超时），
// 所以只能本地跑 ASR。模型走 hf-mirror，二进制走 npm（npmmirror），都不依赖 GitHub。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

const ASR_DIR = process.env.SURFCORE_ASR_DIR || 'C:/Users/Muxi/.dsh/surfcore/asr'
const MODEL_DIR = path.join(ASR_DIR, 'sense-voice')
const TMP_DIR = path.join(ASR_DIR, 'tmp')
const MODEL_FILE = path.join(MODEL_DIR, 'model.int8.onnx')
const TOKENS_FILE = path.join(MODEL_DIR, 'tokens.txt')

const FFMPEG_CANDIDATES = [
  process.env.SURFCORE_FFMPEG || '',
  'D:/软件/数据文件/voice-local/tools/bin/ffmpeg.exe',
  path.join(ASR_DIR, 'ffmpeg.exe'),
  'ffmpeg',
].filter(Boolean)

let engine = null

/** 清掉一天前的临时音频，避免 tmp 越攒越大。 */
function cleanupTmp() {
  try {
    const cutoff = Date.now() - 24 * 3600 * 1000
    for (const name of fs.readdirSync(TMP_DIR)) {
      const p = path.join(TMP_DIR, name)
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p)
      } catch { /* ignore */ }
    }
  } catch { /* tmp 还不存在 */ }
}

function loadEngine() {
  if (engine) return engine
  fs.mkdirSync(TMP_DIR, { recursive: true })
  cleanupTmp()
  if (!fs.existsSync(MODEL_FILE)) throw new Error(`ASR 模型缺失：${MODEL_FILE}`)
  if (!fs.existsSync(TOKENS_FILE)) throw new Error(`ASR tokens 缺失：${TOKENS_FILE}`)
  const require = createRequire(path.join(ASR_DIR, 'package.json'))
  const sherpa = require('sherpa-onnx-node')
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: MODEL_FILE, language: 'zh', useInverseTextNormalization: 1 },
      tokens: TOKENS_FILE,
      numThreads: Math.max(2, Math.min(4, Number(process.env.SURFCORE_ASR_THREADS) || 4)),
      provider: 'cpu',
      debug: 0,
    },
  })
  engine = { sherpa, recognizer }
  return engine
}

function findFfmpeg() {
  for (const p of FFMPEG_CANDIDATES) {
    try {
      if (p === 'ffmpeg' || fs.existsSync(p)) return p
    } catch { /* ignore */ }
  }
  return ''
}

/** 读 16bit PCM WAV 的采样与采样率（只支持单/双声道 16bit，够用）。 */
function readWav(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('不是 WAV')
  const channels = buf.readUInt16LE(22)
  const sampleRate = buf.readUInt32LE(24)
  const bits = buf.readUInt16LE(34)
  if (bits !== 16) throw new Error(`只支持 16bit PCM（当前 ${bits}bit）`)
  let off = 12
  while (off < buf.length - 8) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    if (id === 'data') { off += 8; break }
    off += 8 + size + (size % 2)
  }
  const frames = Math.floor((buf.length - off) / (2 * channels))
  const samples = new Float32Array(frames)
  for (let i = 0; i < frames; i++) samples[i] = buf.readInt16LE(off + i * 2 * channels) / 32768
  return { samples, sampleRate, channels, durationSec: frames / sampleRate }
}

/** 用 ffmpeg 把任意音频转成 16k 单声道 PCM WAV。 */
function to16kWav(inputPath, tag) {
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) throw new Error('找不到 ffmpeg（可设环境变量 SURFCORE_FFMPEG 指定路径）')
  const out = path.join(TMP_DIR, `${tag}-16k.wav`)
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', inputPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', out], { stdio: 'ignore' })
  return out
}

/**
 * 转写一段 WAV（Buffer 或文件路径）。
 * 返回 { text, durationSec, elapsedMs, sampleRate }
 */
export function transcribe(input, { tag = 'voice' } = {}) {
  fs.mkdirSync(TMP_DIR, { recursive: true })
  const { recognizer } = loadEngine()
  let wavPath = ''
  let rawBuf = null
  if (Buffer.isBuffer(input)) {
    wavPath = path.join(TMP_DIR, `${tag}-raw.wav`)
    fs.writeFileSync(wavPath, input)
    rawBuf = input
  } else {
    wavPath = input
    rawBuf = fs.readFileSync(input)
  }
  let parsed
  try {
    parsed = readWav(rawBuf)
  } catch {
    parsed = null
  }
  let audio = parsed
  if (!parsed || parsed.sampleRate !== 16000) {
    const converted = to16kWav(wavPath, tag)
    audio = readWav(fs.readFileSync(converted))
  }
  const t0 = Date.now()
  const stream = recognizer.createStream()
  stream.acceptWaveform({ sampleRate: audio.sampleRate, samples: audio.samples })
  recognizer.decode(stream)
  const result = recognizer.getResult(stream)
  const text = String(result?.text ?? '').trim()
  return { text, durationSec: audio.durationSec, elapsedMs: Date.now() - t0, sampleRate: audio.sampleRate }
}

/** 引擎自检：不碰网络、不碰 QQ，只证明模型能加载并解码静音。 */
export function selfTest() {
  const silence = Buffer.alloc(44 + 16000 * 2)
  silence.write('RIFF', 0, 'ascii')
  silence.writeUInt32LE(36 + 16000 * 2, 4)
  silence.write('WAVE', 8, 'ascii')
  silence.write('fmt ', 12, 'ascii')
  silence.writeUInt32LE(16, 16)
  silence.writeUInt16LE(1, 20)
  silence.writeUInt16LE(1, 22)
  silence.writeUInt32LE(16000, 24)
  silence.writeUInt32LE(32000, 28)
  silence.writeUInt16LE(2, 32)
  silence.writeUInt16LE(16, 34)
  silence.write('data', 36, 'ascii')
  silence.writeUInt32LE(16000 * 2, 40)
  const r = transcribe(silence, { tag: 'selftest' })
  return { ok: true, model: 'sense-voice-int8', text: r.text, elapsedMs: r.elapsedMs }
}

export const asrPaths = { ASR_DIR, MODEL_DIR, TMP_DIR }
