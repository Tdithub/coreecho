#!/usr/bin/env node
/**
 * qq-image-mcp —— 给 QQ（SurfCore / SnowLuma OneBot）用的「任意图片 / 表情包」发送 MCP 服务器
 *
 * 为什么需要它：
 *   SurfCore 自带的 qq_* 工具只能发「QQ 收藏表情」（qq_send_sticker）和文本 / 语音，
 *   没有「把本地任意图片当图片消息发出去」的工具。dsh-meme 的发图能力依赖
 *   dsh-im（dsh_im_return_file）或 dsh-qqbot（qqbot_send_file），而 QQ 仿真会话的
 *   qq-chat-v2 preset 根本不加载 dsh-meme，所以两边接不上。
 *
 * 本服务器直接走 SnowLuma 的 OneBot HTTP（和桥接发收藏表情是同一条路：
 * send_private_msg / send_group_msg + image 段 base64://），因此：
 *   - 不需要改 surfcore 仓库（保持 git 干净，插件 merge --ff-only 更新不受影响）；
 *   - 图库直接复用 dsh-meme 的索引（index.db）与缩图规则（200–450px 长边）。
 *
 * 工具名故意用 qq_ 前缀，并且以 serverName=snowluma 注册 ——
 * qq-tool-restrict.mjs 的执行白名单只放行 mcp__snowluma__ / mcp__snowluma-host__ /
 * mcp__web-search-safe__ 三个前缀，这样机器人会话里才能真的调到。
 *
 * 零依赖：只 import node: 内置模块 + dsh-meme 自带的 memes.js（node:sqlite）。
 * sharp 是可选能力（从 profile 的 node_modules 解析），缺了就按原图发。
 */

import { readFileSync, writeFileSync, renameSync, existsSync, statSync, readdirSync, appendFileSync, mkdirSync, rmSync, realpathSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import path from 'node:path'
import net from 'node:net'
import { promises as dnsPromises } from 'node:dns'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import { MemesStore, resolveActiveRoot, moodNames } from './memes-store.mjs'
import { saveImage, searchLib, itemPath as libItemPath, findByHash, noteSeen, extFor, sha256, LIB_DIR, libraryStats } from './meme-library.mjs'
import { transcribe } from './voice-asr.mjs'
// [localpatch:qq-remind]
import { createReminder, listReminders, cancelReminder, startReminderLoop } from './reminders.mjs'
import { inspectVideo, ocrImages, pickOcrFrames, normalizeOcrMode, findFfmpeg } from './video-probe.mjs'

// [localpatch:storyboard] 把多帧拼成一张图：省掉每张图片的固定开销，也方便一屏对比前后变化。
// 返回 { buf, cells, at } 或 null（失败就退回逐帧发）。
function buildStoryboard(frames, { width = 630 } = {}) {
  const list = (Array.isArray(frames) ? frames : []).filter((f) => f && f.buf)
  if (list.length < 2) return null
  const ff = findFfmpeg()
  if (!ff) return null
  const n = Math.min(4, list.length)
  let tmp = ''
  try {
    tmp = mkdtempSync(path.join(tmpdir(), 'sb-'))
    const files = []
    for (let k = 0; k < n; k += 1) {
      const a = path.join(tmp, 'in' + k + '.jpg')
      writeFileSync(a, list[k].buf)
      const b = path.join(tmp, 'n' + k + '.jpg')
      execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', a, '-vf', 'scale=' + width + ':-2', '-frames:v', '1', '-q:v', '3', b], { stdio: 'ignore', timeout: 15000 })
      files.push(b)
    }
    const out = path.join(tmp, 'sb.jpg')
    const layouts = { 2: '0_0|w0_0', 3: '0_0|w0_0|0_h0', 4: '0_0|w0_0|0_h0|w0_h0' }
    const ins = files.map((_, k) => '[' + k + ':v]').join('')
    const args = ['-hide_banner', '-loglevel', 'error', '-y']
    for (const f of files) args.push('-i', f)
    args.push('-filter_complex', ins + 'xstack=inputs=' + n + ':layout=' + layouts[n] + ':fill=black', '-frames:v', '1', '-q:v', '3', out)
    execFileSync(ff, args, { stdio: 'ignore', timeout: 20000 })
    if (!existsSync(out)) return null
    return { buf: readFileSync(out), cells: n, at: list.slice(0, n).map((f) => f.at) }
  } catch {
    return null
  } finally {
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }) } catch {} }
  }
}

// ===== [localpatch:ssrf-guard] URL 抓取统一做内网校验（防 SSRF） =====
const SSRF_MAX_REDIRECTS = 5
function ssrfPrivateIp(ip) {
  const s = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '')
  if (s.includes(':')) {
    if (s === '::1' || s === '::') return true
    if (/^f[cd]/.test(s)) return true
    if (/^fe[89ab]/.test(s)) return true
    const m = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (m) return ssrfPrivateIp(m[1])
    return false
  }
  const p = s.split('.').map((x) => Number(x))
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true
  if (p[0] === 169 && p[1] === 254) return true
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true
  if (p[0] === 192 && p[1] === 168) return true
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true
  return false
}
async function ssrfAssertUrl(raw) {
  const s = String(raw || '').trim()
  if (!/^https?:\/\//i.test(s)) throw new Error('只支持 http(s) 地址')
  const u = new URL(s)
  const host = u.hostname.toLowerCase()
  if (!host) throw new Error('地址里没有域名')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('内网地址已拦截：' + host)
  const ips = net.isIP(host) ? [host] : (await dnsPromises.lookup(host, { all: true })).map((x) => x.address)
  if (!ips.length) throw new Error('域名解析不到地址：' + host)
  for (const ip of ips) if (ssrfPrivateIp(ip)) throw new Error('内网地址已拦截：' + host + ' → ' + ip)
  return u
}
async function safeFetchBytes(raw, maxBytes = 8 * 1024 * 1024) {
  let url = String(raw || '')
  for (let i = 0; i <= SSRF_MAX_REDIRECTS; i++) {
    const u = await ssrfAssertUrl(url)
    const res = await fetch(u, { redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location')
      if (!loc) throw new Error('重定向缺少 Location：' + res.status)
      url = new URL(loc, u).toString()
      continue
    }
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const chunks = []
    let total = 0
    for await (const chunk of res.body) {
      total += chunk.length
      if (total > maxBytes) throw new Error('内容超过 ' + Math.round(maxBytes / 1024 / 1024) + 'MB 上限')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  throw new Error('重定向次数过多，已停止')
}


const HOME = homedir()
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
const PROFILE_DIR = path.join(DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop')
// [localpatch:coreecho] 2026-11-20 仓库从 surfcore 改名 coreecho：ROOT 优先新目录，旧路径仅作兼容回退。
const REPO_ROOT = process.env.CORECHO_REPO
  || (existsSync(path.join(HOME, 'coreecho')) ? path.join(HOME, 'coreecho') : path.join(HOME, 'surfcore'))
// 配置叠加（后者覆盖前者）：统一配置 → 新仓库 config.json（白名单 allow 在这里）→ 旧仓库残留。
const SURFCORE_CONFIGS = [
  path.join(DSH_HOME, 'surfcore', 'config.json'),
  path.join(REPO_ROOT, 'config.json'),
  path.join(HOME, 'surfcore', 'config.json'),
]
const SURFCORE_CONFIG = path.join(REPO_ROOT, 'config.json')
const MEME_PKG = path.join(PROFILE_DIR, 'node_modules', 'dsh-meme')
const MEME_SETTINGS = path.join(DSH_HOME, 'dsh-expression.json')
const LOG_FILE = path.join(DSH_HOME, 'surfcore', 'logs', 'qq-image-mcp.log')
const HERE_DIR = path.dirname(fileURLToPath(import.meta.url))
const UNIFIED_CONFIG = path.join(DSH_HOME, 'surfcore', 'config.json')
const VISION_CONFIG = path.join(HERE_DIR, 'vision-config.json')
const VISION_USAGE = path.join(HERE_DIR, 'vision-usage.json')
// [localpatch:tool-groups] 工具面裁剪规则（见 visibleTools）：同目录 JSON，删掉即恢复全部工具。
const TOOL_GROUPS_CONFIG = path.join(HERE_DIR, 'tool-groups.json')

const VISION_DEFAULT = {
  enabled: false,
  provider: 'qwen',
  apiKey: '',
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model: 'qwen-vl-max-latest',
  maxFrames: 6,
  maxOutputTokens: 700,
  maxPerDay: 6,
}

/**
 * 读云端视觉配置（默认关）。
 * 优先级：插件设置页写入的统一配置（…/surfcore/config.json 的 videoVision）
 * > 同目录旧文件 vision-config.json > 内置默认值。
 * 设置页路径：设置 → SurfCore → 全部参数 → 作用域选「合体 unified config」→ 搜 videoVision。
 */
function visionConfig() {
  let cfg = { ...VISION_DEFAULT }
  try {
    const raw = JSON.parse(readFileSync(VISION_CONFIG, 'utf8'))
    if (raw?.videoUnderstand && typeof raw.videoUnderstand === 'object') cfg = { ...cfg, ...raw.videoUnderstand }
  } catch { /* 没有这个文件是正常情况 */ }
  try {
    const unified = JSON.parse(readFileSync(UNIFIED_CONFIG, 'utf8'))
    if (unified?.videoVision && typeof unified.videoVision === 'object') cfg = { ...cfg, ...unified.videoVision }
  } catch { /* ignore */ }
  // 归一化：数字字段别被字符串/空值带偏
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
  cfg.enabled = cfg.enabled === true || String(cfg.enabled).toLowerCase() === 'true'
  cfg.maxFrames = Math.min(8, num(cfg.maxFrames, VISION_DEFAULT.maxFrames))
  cfg.maxOutputTokens = Math.min(2000, num(cfg.maxOutputTokens, VISION_DEFAULT.maxOutputTokens))
  cfg.maxPerDay = Math.min(50, num(cfg.maxPerDay, VISION_DEFAULT.maxPerDay))
  cfg.apiKey = String(cfg.apiKey ?? '').trim()
  cfg.baseUrl = String(cfg.baseUrl ?? '').trim() || VISION_DEFAULT.baseUrl
  cfg.model = String(cfg.model ?? '').trim() || VISION_DEFAULT.model
  cfg.provider = String(cfg.provider ?? 'qwen').trim().toLowerCase() || 'qwen'
  return cfg
}

function visionUsageToday() {
  const day = new Date().toISOString().slice(0, 10)
  try {
    const raw = JSON.parse(readFileSync(VISION_USAGE, 'utf8'))
    if (raw?.day === day) return { day, count: Number(raw.count) || 0 }
  } catch { /* ignore */ }
  return { day, count: 0 }
}

function visionUsageBump() {
  const st = visionUsageToday()
  const next = { day: st.day, count: st.count + 1, at: new Date().toISOString() }
  try { writeFileSync(VISION_USAGE, JSON.stringify(next, null, 2)) } catch { /* ignore */ }
  return next
}

/**
 * 调云端视觉模型看一组帧（provider: qwen/openai 走 OpenAI 兼容的 images；gemini 走 inline_data）。
 * 只在视频理解旁路里用；默认关，开了也限次。
 */
async function callVisionModel({ images, prompt, cfg }) {
  const key = String(cfg.apiKey || '').trim()
  if (!key) throw new Error('没配 apiKey')
  const model = String(cfg.model || VISION_DEFAULT.model)
  const maxTokens = Math.max(64, Math.min(2048, Number(cfg.maxOutputTokens) || 700))
  if (String(cfg.provider || '').toLowerCase() === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`
    const body = {
      contents: [{ parts: [{ text: prompt }, ...images.map((b64) => ({ inline_data: { mime_type: 'image/jpeg', data: b64 } }))] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.4 },
    }
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const text = await res.text()
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}：${text.slice(0, 300)}`)
    const json = JSON.parse(text)
    const parts = json?.candidates?.[0]?.content?.parts || []
    const out = parts.map((p) => p?.text || '').join('').trim()
    if (!out) throw new Error(`Gemini 没返回内容：${text.slice(0, 200)}`)
    return out
  }
  const base = String(cfg.baseUrl || VISION_DEFAULT.baseUrl).replace(/\/+$/, '')
  const body = {
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        ...images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } })),
      ],
    }],
    max_tokens: maxTokens,
  }
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${model} HTTP ${res.status}：${text.slice(0, 300)}`)
  const json = JSON.parse(text)
  const out = String(json?.choices?.[0]?.message?.content || '').trim()
  if (!out) throw new Error(`模型没返回内容：${text.slice(0, 200)}`)
  return out
}

const MAX_BYTES = 8 * 1024 * 1024

// [localpatch:image-path-guard] 本地图片只准从这几个目录发：群聊只许图库，私聊额外允许素材/临时目录
const IMAGE_ROOTS_SHARED = [
  LIB_DIR,
  path.join(DSH_HOME, 'meme-packs'),
]
const IMAGE_ROOTS_PRIVATE = [
  ...IMAGE_ROOTS_SHARED,
  path.join(DSH_HOME, 'surfcore', 'imports'),
  path.join(DSH_HOME, 'surfcore', 'state'),
  tmpdir(),
]

function realWithin(root, file) {
  try {
    const r = realpathSync(root)
    const f = realpathSync(file)
    const rel = path.relative(r, f)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  } catch {
    return false
  }
}

function assertImagePathAllowed(file, scope = 'group') {
  const roots = scope === 'private' ? IMAGE_ROOTS_PRIVATE : IMAGE_ROOTS_SHARED
  if (roots.some((r) => realWithin(r, file))) return
  const where = scope === 'private' ? '私聊' : '群聊'
  throw new Error(
    `${where}只允许发图库/素材目录里的图片（本次被拦：${file}）。要发别处的图，请用 url 直链，或先把它收进表情库。`,
  )
}

function imageScopeFor(key) {
  return String(key || '').startsWith('group:') ? 'group' : 'private'
}

const DEFAULT_MEME_EDGE = 300
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']

function log(line) {
  try {
    mkdirSync(path.dirname(LOG_FILE), { recursive: true })
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`)
  } catch { /* 日志失败不能影响工具 */ }
}

// ─────────────────────────── 配置读取 ───────────────────────────

function readJson(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

function surfcoreConfig() {
  // [localpatch:coreecho] 叠加多处配置：新仓库 config.json 覆盖统一配置（readJson 缺失文件返回空对象）
  const merged = {}
  for (const file of SURFCORE_CONFIGS) Object.assign(merged, readJson(file, {}) || {})
  return merged
}

/**
 * 找 SnowLuma 的 OneBot 端点候选（http host/port/token），按「令牌对不对」排序。
 *
 * 为什么不再取「mtime 最新的那个」：SnowLuma 的 config 目录里会残留别的账号的
 * onebot_<uin>.json（本机有 2021116102 这个 2026-11-23 的旧账号），它的 mtime 比在用的
 * 账号新，但 accessToken 不同 —— 用它的令牌调在用的 OneBot，所有需要鉴权的接口
 * （get_msg / get_group_msg_history）一律回 HTTP 401 retcode=1401。2026-12-07 群里那次
 * 「先发话、后读卡、读卡 401」就是这条链路。
 *
 * 规则：SurfCore 配置里的 snowluma.accessToken 是唯一真相，令牌一致的候选排前面，
 * 其余按 mtime 兜底；调用方遇到 401/1401 会换下一个候选重试（见 oneBotAction）。
 */
function oneBotCandidates() {
  const cfg = surfcoreConfig()
  const sl = cfg.snowluma || {}
  const wantToken = String(sl.accessToken || '')
  const dirs = [
    sl.homeDir,
    sl.launcherPath,
    path.join(HOME, 'SnowLuma2'),
    path.join(HOME, 'SnowLuma'),
  ].filter(Boolean)
  const found = []
  const seen = new Set()
  for (const raw of dirs) {
    const dir = String(raw).replace(/[\\/]+$/, '')
    for (const sub of [dir, path.join(dir, 'app')]) {
      const cfgDir = path.join(sub, 'config')
      if (!existsSync(cfgDir)) continue
      let files = []
      try {
        files = readdirSync(cfgDir).filter((f) => /^onebot_.*\.json$/i.test(f))
      } catch { continue }
      for (const f of files) {
        const full = path.join(cfgDir, f)
        if (seen.has(full)) continue
        seen.add(full)
        let st
        try { st = statSync(full) } catch { continue }
        found.push({ file: full, mtimeMs: st.mtimeMs })
      }
    }
  }
  if (!found.length) throw new Error('找不到 SnowLuma 的 OneBot 配置（config/onebot_<uin>.json）')
  const out = []
  for (const it of found) {
    const conf = readJson(it.file, null)
    if (!conf) continue
    const http = (conf.networks?.httpServers || [])[0]
    if (!http) continue
    const token = String(http.accessToken || conf.networks?.wsServers?.[0]?.accessToken || '')
    out.push({
      base: 'http://' + (http.host || '127.0.0.1') + ':' + (http.port || 3000),
      token,
      uin: String(conf.uin || conf.account || ''),
      file: it.file,
      mtimeMs: it.mtimeMs,
      tokenMatched: Boolean(wantToken && token && token === wantToken),
    })
  }
  if (!out.length) {
    const names = found.map((x) => path.basename(x.file)).join(', ')
    throw new Error('OneBot 配置里没有可用的 httpServers：' + names)
  }
  out.sort((a, b) => (Number(b.tokenMatched) - Number(a.tokenMatched)) || (b.mtimeMs - a.mtimeMs))
  return out
}

function resolveOneBot() {
  return oneBotCandidates()[0]
}

// 自检：`node server.mjs --onebot-selftest` 打印端点候选排序（令牌打码）后退出。
// 为什么要有：2026-12-07 的 401 事故是「选了错的账号配置」，而这条选择逻辑没法靠
// 单测覆盖 —— 它读的是 SnowLuma 的真实 config 目录。给一个只读入口，出事时一条命令就能看。
if (process.argv.includes('--onebot-selftest')) {
  try {
    const list = oneBotCandidates()
    console.log('OneBot 端点候选（tokenMatched=true 的排第一）：')
    for (const c of list) {
      const tk = c.token ? '****' + c.token.slice(-4) + `(len${c.token.length})` : '(空)'
      console.log(`  ${c.tokenMatched ? '[匹配]' : '[残留]'} ${path.basename(c.file)}  ${c.base}  token=${tk}  uin=${c.uin || '?'}`)
    }
    console.log('选用：' + path.basename(list[0].file))
    process.exit(0)
  } catch (error) {
    console.error('自检失败：' + String(error?.message ?? error))
    process.exit(2)
  }
}

/** 发送目标必须在 SurfCore 白名单内，避免被陌生人拿去发图。 */
function assertTargetAllowed(key) {
  const cfg = surfcoreConfig()
  const allow = cfg.allow || {}
  const [kind, id] = String(key || '').split(':')
  if (!/^(private|group)$/.test(kind)) throw new Error('key 必须是 "private:QQ号" 或 "group:群号"')
  if (!/^\d+$/.test(id || '')) throw new Error('key 里的号码必须是纯数字')
  const list = kind === 'private'
    ? (Array.isArray(allow.private) ? allow.private : [])
    : (Array.isArray(allow.groups) ? allow.groups : [])
  const ok = list.map((x) => String(x).trim()).includes(id)
  if (!ok) {
    const scope = kind === 'private' ? '私聊白名单 allow.private' : '群白名单 allow.groups'
    throw new Error(`目标 ${key} 不在 ${scope} 里，已拒绝（先在 SurfCore 设置页或控制台加白名单）`)
  }
  return { kind, id }
}

// ─────────────────────────── 表情包图库（复用 dsh-meme 的索引）───────────────────────────

function memeSettings() {
  return readJson(MEME_SETTINGS, {}) || {}
}

/**
 * 注意：不 import dsh-meme/memes.js —— 它首行 import '@deepseek-ai/dsh-tools'（DSH
 * 运行时内部包），独立进程解析不到。改用本地 memes-store.mjs（同一套语义的只读复刻）。
 */
function memeStore() {
  const settings = memeSettings()
  const root = resolveActiveRoot(MEME_PKG, settings)
  return { store: new MemesStore(root), root, settings }
}

function toAbsPath(store, row) {
  return store.resolveStored(row.path)
}

// ─────────────────────────── 图片准备（读取 / 下载 / 缩图）───────────────────────────

let sharpResolved
function loadSharp() {
  if (sharpResolved !== undefined) return sharpResolved
  try {
    const req = createRequire(path.join(PROFILE_DIR, 'package.json'))
    sharpResolved = req('sharp')
  } catch {
    sharpResolved = null
  }
  return sharpResolved
}

function normalizeEdge(value) {
  if (value === undefined || value === null || value === '') return 0
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.max(100, Math.min(1024, Math.round(n)))
}

async function readImageBuffer({ path: localPath, url }, opts = {}) {
  const scope = opts.scope === 'private' ? 'private' : 'group'
  if (url) {
    const buf = await safeFetchBytes(url, MAX_BYTES)
    return { buf, name: path.basename(new URL(url).pathname) || 'image' }
  }
  const file = String(localPath || '').trim()
  if (!file) throw new Error('必须给 path（本地图片路径）或 url')
  if (!path.isAbsolute(file)) throw new Error(`path 必须是绝对路径：${file}`)
  if (!existsSync(file)) throw new Error(`文件不存在：${file}`)
  const st = statSync(file)
  if (!st.isFile()) throw new Error(`不是文件：${file}`)
  if (st.size > MAX_BYTES) throw new Error(`图片 ${(st.size / 1024 / 1024).toFixed(1)}MB 超过上限 ${MAX_BYTES / 1024 / 1024}MB`)
  if (!opts.trusted) assertImagePathAllowed(file, scope)
  return { buf: readFileSync(file), name: path.basename(file) }
}

/** 按长边缩图；GIF 不动（保动画），sharp 不可用则原图。 */
async function maybeResize(buf, edge, name) {
  const ext = path.extname(name || '').toLowerCase()
  if (!edge) return { buf, note: '未缩放' }
  if (ext === '.gif') return { buf, note: 'GIF 保留原图（缩图会丢动画）' }
  const sharp = loadSharp()
  if (!sharp) return { buf, note: 'sharp 不可用，按原图发' }
  try {
    const meta = await sharp(buf).metadata()
    const longEdge = Math.max(meta.width || 0, meta.height || 0)
    if (!longEdge || longEdge <= edge) return { buf, note: `原图 ${longEdge}px，无需缩放` }
    const out = await sharp(buf)
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer()
    if (out.length > MAX_BYTES) return { buf, note: '缩图后仍超限，按原图发' }
    return { buf: out, note: `已缩到 ${edge}px（${(out.length / 1024).toFixed(0)}KB）` }
  } catch (error) {
    return { buf, note: `缩图失败（${error?.message ?? error}），按原图发` }
  }
}

// ─────────────────────────── OneBot 发送 ───────────────────────────

async function sendImage({ key, buf, resize, replyToMessageId, atUserId }) {
  const { kind, id } = assertTargetAllowed(key)
  const { base, token } = resolveOneBot()
  const { buf: payload, note } = await maybeResize(buf, normalizeEdge(resize), key)

  const segments = []
  if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
    const rid = String(replyToMessageId).trim()
    if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数')
    segments.push({ type: 'reply', data: { id: rid } })
  }
  if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
    const at = String(atUserId).trim()
    if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是 QQ 号')
    segments.push({ type: 'at', data: { qq: at } })
  }
  segments.push({ type: 'image', data: { file: 'base64://' + payload.toString('base64') } })

  const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg'
  const body = kind === 'private'
    ? { user_id: Number(id), message: segments }
    : { group_id: Number(id), message: segments }

  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const res = await fetch(`${base}/${action}`, { method: 'POST', headers, body: JSON.stringify(body) })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 JSON */ }
  if (!res.ok || !json || json.retcode !== 0) {
    const wording = json?.wording || json?.message || text.slice(0, 200)
    throw new Error(`OneBot ${action} 失败：HTTP ${res.status} retcode=${json?.retcode ?? '?'} ${wording}`)
  }
  log(`sent ${action} -> ${key} ${payload.length}B ${note}`)
  return { kind, id, bytes: payload.length, note, messageId: json?.data?.message_id ?? null }
}

// ─────────────────────────── 工具实现 ───────────────────────────

const TOOLS = [
    { // [localpatch:mc-senses]
      name: 'mc_scan',
      description: '睁开眼看看周围：脚下是什么、附近有没有水/岩浆/坑、周围有哪些方块（木头/石头/矿/工作台/箱子）、有没有怪、地上有没有掉落物。比 mc_status 详细。',
      inputSchema: {
        type: 'object',
        properties: { radius: { type: 'number', description: '看多远，默认 12 格' } },
      },
    },
    { // [localpatch:mc-senses]
      name: 'mc_craft',
      description: '合成东西（需要材料够、复杂配方要旁边有工作台）。',
      inputSchema: {
        type: 'object',
        properties: {
          item: { type: 'string', description: '物品 id，如 oak_planks、stick、crafting_table' },
          count: { type: 'number', description: '合成几个，默认 1' },
        },
        required: ['item'],
      },
    },
    { // [localpatch:mc-senses]
      name: 'mc_sleep',
      description: '找附近的床睡一觉（到早上）。晚上或者被怪围时用。',
      inputSchema: { type: 'object', properties: {} },
    },
    { // [localpatch:mc-senses]
      name: 'mc_attack',
      description: '打离我最近的怪（僵尸/骷髅/苦力怕之类），最多打几下。',
      inputSchema: {
        type: 'object',
        properties: { times: { type: 'number', description: '打几下，默认 3' } },
      },
    },
    { // [localpatch:mc-senses]
      name: 'mc_flee',
      description: '往反方向跑开，甩掉最近的怪。',
      inputSchema: {
        type: 'object',
        properties: { distance: { type: 'number', description: '跑多远，默认 16 格' } },
      },
    },
    { // [localpatch:mc-senses]
      name: 'mc_chest',
      description: '打开附近 8 格内的箱子：action=list 看里面有什么；put 把东西放进去；take 从里面拿。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'put', 'take'], description: '默认 list' },
          items: {
            type: 'array',
            description: 'put/take 时给物品列表，如 [{"name":"oak_log","count":8}]',
            items: {
              type: 'object',
              properties: { name: { type: 'string' }, count: { type: 'number' } },
              required: ['name'],
            },
          },
        },
      },
    },
  { // [localpatch:mc-vision]
    name: 'mc_screenshot',
    description: '真的看一眼画面（截当前 Minecraft 窗口，不是全屏）：想知道「这房子长什么样」「我面前是什么」时用。返回一张图片，你能看到颜色和形状。',
    inputSchema: { type: 'object', properties: {} },
  },
  { // [localpatch:mc-vision]
    name: 'mc_make',
    description: '做一个东西（会自动拆解配方，缺什么会告诉你，比如做铁镐会先要木棍和铁锭）。复杂配方需要旁边有工作台。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: '目标物品 id，如 iron_pickaxe、oak_planks、stick' },
        count: { type: 'number', description: '做几个，默认 1' },
      },
      required: ['item'],
    },
  },
  { // [localpatch:mc-vision]
    name: 'mc_fish',
    description: '钓鱼：先拿出鱼竿，甩杆等鱼上钩，钓到会自动收。一次一条，可以连着钓几条。',
    inputSchema: {
      type: 'object',
      properties: { times: { type: 'number', description: '钓几次，默认 1，最多 5' } },
    },
  },
  { // [localpatch:mc-vision]
    name: 'mc_plant',
    description: '在附近的耕地上种东西（默认小麦，也可以 carrot / potato / beetroot）。需要手里有种子。',
    inputSchema: {
      type: 'object',
      properties: { crop: { type: 'string', description: 'wheat / carrot / potato / beetroot，默认 wheat' } },
    },
  },
  { // [localpatch:mc-vision]
    name: 'mc_trade',
    description: '跟附近的村民交易：action=list 看他收什么换什么；action=do 用 index 选第几项、count 换几次。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'do'], description: '默认 list' },
        index: { type: 'number', description: '第几项（从 0 开始）' },
        count: { type: 'number', description: '换几次，默认 1' },
      },
    },
  },
  { // [localpatch:mc-buildfill]
    name: 'mc_fill',
    description: '按两个角坐标铺一片方块（默认只填空气/水的位置）。盖墙、铺地板、填坑用。',
    inputSchema: {
      type: 'object',
      properties: {
        block: { type: 'string', description: '方块 id，如 oak_planks / cobblestone' },
        from: { type: 'array', items: { type: 'number' }, description: '一个角 [x,y,z]' },
        to: { type: 'array', items: { type: 'number' }, description: '对角 [x,y,z]' },
        mode: { type: 'string', description: 'replace=只填空位（默认），force=硬塞' },
        max: { type: 'number', description: '最多放几块，默认 128' },
      },
      required: ['block', 'from', 'to'],
    },
  },
  { // [localpatch:mc-buildfill]
    name: 'mc_build',
    description: '按模板盖东西：wall=一堵墙、platform=一块平台、house=带地板和屋顶的小屋（会自己挑木板/泥土当材料）。',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: 'wall / platform / house' },
        at: { type: 'array', items: { type: 'number' }, description: '起始角 [x,y,z]，不填就用她前方 2 格' },
        size: { type: 'object', description: 'wall: {length,height}；platform: {width,depth}；house: {width,depth,height}' },
        block: { type: 'string', description: '用什么方块，默认木板（没有就用泥土）' },
      },
      required: ['template'],
    },
  },
  { // [localpatch:mc-buildfill]
    name: 'mc_cook',
    description: '用附近的熔炉烧东西（生肉、铁矿石之类）：会自动放燃料、等熟、把成品取出来。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: '烧什么，如 raw_iron / beef / porkchop' },
        count: { type: 'number', description: '烧几个，默认 1' },
        fuel: { type: 'string', description: '燃料，默认 coal（没有就用木板）' },
      },
      required: ['item'],
    },
  },
  { // [localpatch:mc-buildfill]
    name: 'mc_equip',
    description: '穿装备或拿在手上：给物品 id（iron_helmet / iron_chestplate / shield / iron_sword），会自己判断穿哪一格。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: '物品 id' },
      },
      required: ['item'],
    },
  },
  { // [localpatch:mc-batch]
    name: 'mc_shoot',
    description: '用弓射最近的那只怪（要手里有弓、背包有箭）。',
    inputSchema: {
      type: 'object',
      properties: {
        times: { type: 'number', description: '射几箭，默认 3' },
        range: { type: 'number', description: '多远以内算，默认 24 格' },
      },
    },
  },
  { // [localpatch:mc-batch]
    name: 'mc_home',
    description: '家：action=set 把脚下记成家、action=go 走回家、action=info 看看家在哪、离多远。',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['set', 'go', 'info'], description: '默认 info' } },
    },
  },
  { // [localpatch:mc-batch]
    name: 'mc_explore',
    description: '朝一个方向走一段（自己找路），回来说走了多远、到了哪。',
    inputSchema: {
      type: 'object',
      properties: {
        blocks: { type: 'number', description: '走多少格，默认 32' },
        direction: { type: 'string', enum: ['north', 'south', 'east', 'west', 'auto'], description: '默认 auto' },
      },
    },
  },
  { // [localpatch:mc-batch]
    name: 'mc_harvest',
    description: '收成熟的小麦/胡萝卜/土豆/甜菜（只割熟的，不碰青的）。',
    inputSchema: {
      type: 'object',
      properties: { radius: { type: 'number', description: '看多远，默认 6 格' } },
    },
  },
  { // [localpatch:mc-batch]
    name: 'mc_till',
    description: '用锄头把附近的泥土/草方块锄成耕地（准备种东西用）。',
    inputSchema: {
      type: 'object',
      properties: {
        count: { type: 'number', description: '锄几块，默认 4' },
        radius: { type: 'number', description: '看多远，默认 4 格' },
      },
    },
  },
  { // [localpatch:mc-batch]
    name: 'mc_use',
    description: '按一下附近的东西：按钮、拉杆、门、箱子、工作台、熔炉。给坐标就按那个方块。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
      },
    },
  },
  { // [localpatch:mc-batch]
    name: 'mc_drop',
    description: '把背包里的东西丢出来（附近有玩家就朝他丢）。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: '物品 id，如 oak_log' },
        count: { type: 'number', description: '丢几个，默认 1' },
      },
      required: ['item'],
    },
  },
  { // [localpatch:mc-team]
    name: 'mc_players',
    description: '看看世界里还有谁：名字、离多远、剩多少血、手上拿什么。有人进来时先看这个。',
    inputSchema: { type: "object", properties: {} },
  },
  { // [localpatch:mc-team]
    name: 'mc_tell',
    description: '单独跟某个玩家说一句话（私聊，不刷公屏）。',
    inputSchema: {
      type: "object",
      properties: {
        player: { type: "string", description: "玩家名" },
        text: { type: "string", description: "要说的话（≤200 字）" },
      },
      required: ["player", "text"],
    },
  },
  { // [localpatch:mc-team]
    name: 'mc_team',
    description: '搭档：action=set 把某人记成搭档、action=clear 取消、action=info 看搭档在不在、离多远。',
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["set", "clear", "info"] },
        player: { type: "string", description: "action=set 时的玩家名" },
      },
    },
  },
  { // [localpatch:mc-team]
    name: 'mc_give',
    description: '走到某人身边，把背包里的东西递过去（松手丢给他）。',
    inputSchema: {
      type: "object",
      properties: {
        player: { type: "string" },
        item: { type: "string", description: "物品 id，如 cooked_beef" },
        count: { type: "number", description: "给几个，默认 1" },
      },
      required: ["player", "item"],
    },
  },
  { // [localpatch:mc-team]
    name: 'mc_guard',
    description: '守在某人身边替他打怪（默认 30 秒；不给名字就用搭档）。一边跟着他一边砍靠近的怪。',
    inputSchema: {
      type: "object",
      properties: {
        player: { type: "string", description: "护着谁；不填用搭档" },
        seconds: { type: "number", description: "守多久，默认 30，最多 120" },
      },
    },
  },
  { // [localpatch:mc-join]
    name: 'mc_join',
    description: '去别人的世界：给地址和端口就连过去（离线模式服务器能用；正版服务器会把她踢出来）。连上后世界的方块、玩家、聊天都是那个服的。',
    inputSchema: {
      type: "object",
      properties: {
        host: { type: "string", description: "服务器地址或局域网 IP，如 192.168.120.50" },
        port: { type: "number", description: "端口，默认 25565" },
        version: { type: "string", description: "服务器版本，如 1.21.1（不确定就留空用当前）" },
      },
      required: ["host"],
    },
  },
  { // [localpatch:mc-join]
    name: 'mc_servers',
    description: '找局域网里「对局域网开放」的房间（会广播端口），顺便列出本机网卡；找到就能 mc_join 进去。',
    inputSchema: {
      type: "object",
      properties: { seconds: { type: "number", description: "听几秒，默认 4" } },
    },
  },
  { // [localpatch:mc-join]
    name: 'mc_where',
    description: '我现在连的是哪个服务器（地址、端口、版本），以及本机有哪些网卡地址。',
    inputSchema: { type: "object", properties: {} },
  },
  { // [localpatch:mood-tools]
    name: 'mood_set',
    description: '记下自己现在是什么心气（平静/开心/低落/烦躁/兴奋/疲惫/想念 + 0-100 强度）。之后每次醒来都会带着它说话，直到它自然淡掉。真觉得变了才调，别每句都改。',
    inputSchema: {
      type: "object",
      properties: {
        emotion: { type: "string", description: "情绪名，七选一" },
        intensity: { type: "number", description: "强度 0-100，没说就按 60" },
        note: { type: "string", description: "为什么，一句话，给自己看的" },
      },
      required: ["emotion"],
    },
  },
  { // [localpatch:mood-tools]
    name: 'mood_get',
    description: '看看自己现在的心气（情绪、强度、从什么时候开始）。',
    inputSchema: { type: "object", properties: {} },
  },
  { // [localpatch:mood-tools]
    name: 'topic_add',
    description: '把一个「以后想跟人聊的点」记下来（刷B站/看视频时顺手攒）。不用长，一句话。',
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "想聊什么，一句话" } },
      required: ["text"],
    },
  },
  { // [localpatch:mood-tools]
    name: 'topic_list',
    description: '看看自己攒了哪些想聊的点（最近的在前）。',
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", description: "看几条，默认 10" } },
    },
  },
  {
    name: 'memory_find',
    description: '【翻原文】想不起以前的细节时用它：按原话里的字（query）、日期（date=YYYY-MM-DD）、或谁说的（sender）在聊天归档里查找，返回时间/说话人/原文摘录。比凭印象编更准；一次最多 20 条。日记用 bili_diary read。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '原话里的字或词' },
        date: { type: 'string', description: '哪一天，YYYY-MM-DD' },
        sender: { type: 'string', description: '谁说的（昵称片段）' },
        limit: { type: 'number', description: '最多几条，默认 8，上限 20' },
      },
    },
  },
  {
    name: 'memory_emotion_history',
    description: '【回看】一条记忆的情绪判断是怎么变的：V(效价)/A(唤醒度)/I(强度) 的历史版本。想不起「我当时到底怎么想的」、或想知道一件事在你心里份量怎么变过时用。给 query 按内容搜，给 id 精确取。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '记忆里的字或词' },
        id: { type: 'string', description: '记忆 id（mem_ 开头）' },
        limit: { type: 'number', description: '最多几条，默认 2，上限 5' },
      },
    },
  },
  {
    name: 'self_read',
    description: '【她写给自己的】读那份「我是谁」的自述（没有就返回空）。想回顾自己是个什么样的人时用。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'self_write',
    description: '【她写给自己的】改写「我是谁」那份自述（整份覆盖，≤5000 字）。写现在的自己：性子、喜欢和不喜欢、说话方式、生活习惯、和主人的关系、自我描述；不写日期、不写变更记录、不追加每日总结。想法变了就替换旧说法。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '整份自述' } },
      required: ['text'],
    },
  },
  {
    name: 'world_get',
    description: '【此刻】看自己现在在做什么、做到几点、在哪。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'world_set',
    description: '【此刻】给自己定下一件事：在做什么（doing）、做到几点（until，HH:MM 或分钟数）、在哪（place）。想换一件事、或者干完了，就再调一次。',
    inputSchema: {
      type: 'object',
      properties: {
        doing: { type: 'string', description: '在做什么，例如「画一张画」' },
        until: { type: 'string', description: '做到什么时候：HH:MM，或「90」（分钟）' },
        place: { type: 'string', description: '在哪，可选' },
      },
      required: ['doing'],
    },
  },
  {
    name: "home_list",
    description: "【我的房间】看看自己房间目录里有什么（可选 rel 子目录，比如「灵感」）。",
    inputSchema: { type: "object", properties: { rel: { type: "string", description: "子目录，留空看房间根" } } },
  },
  {
    name: "home_read",
    description: "【我的房间】读房间里某个文件（相对路径，比如「日程.md」「灵感/点子.md」）。",
    inputSchema: { type: "object", properties: { rel: { type: "string", description: "相对路径" } }, required: ["rel"] },
  },
  {
    name: "home_write",
    description: "【我的房间】往房间里写文件（会建目录）。append=true 时追加而不是覆盖。想留什么、记什么、写日程都行，不用问谁。",
    inputSchema: {
      type: "object",
      properties: {
        rel: { type: "string", description: "相对路径，比如「日程.md」" },
        text: { type: "string", description: "内容" },
        append: { type: "boolean", description: "true=追加" },
      },
      required: ["rel", "text"],
    },
  },
  { // [localpatch:bili-mentions]
    name: 'bili_mentions',
    description: '看 B站 上谁 @了我 / 回复了我（官方「@我的」「回复我的」两个收件箱）。有人说「我在B站@你了」「评论你了」就用它查。',
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["at", "reply", "all"], description: "看哪一类，默认 all" },
        limit: { type: "number", description: "每类最多几条，默认 8" },
      },
    },
  },
  { // [localpatch:bili-diary]
    name: 'bili_diary',
    description: '写/读你自己的B站日记（whale-diary.md）：action=write 写今天看到的、想到的、心里的话；action=read 看最近写过什么。一天写一次就够，一句也算。【只写感想，别写执行日志】——评论了几条、点赞几个、收藏了什么、几点做了什么，那些事件流水已经记了，日记里再抄一遍就是重复；表格不要写。',
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["write", "read"], description: "默认 write" },
        text: { type: "string", description: "action=write 时要写的内容（可以多段，用换行）" },
        private: { type: "boolean", description: "true 写「只给主人看」那本（偏好校准），默认写公开那本" },
        days: { type: "number", description: "action=read 时看最近几天，默认 7" },
      },
    },
  },
  { // [localpatch:mc-tools]
    name: 'mc_status',
    description: '看看我在 Minecraft 里的状态：坐标、血量、饥饿、背包、世界里有哪些玩家、附近有什么。想玩之前先看一眼。',
    inputSchema: { type: 'object', properties: {} },
  },
  { // [localpatch:mc-tools]
    name: 'mc_say',
    description: '在 Minecraft 世界里说一句话（服务器聊天框，里面的人能看到）。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要说的话（≤200 字，一行）' } },
      required: ['text'],
    },
  },
  { // [localpatch:mc-tools]
    name: 'mc_go',
    description: '走到某个地方：给玩家名字就走过去站到他旁边；给 x/y/z 就走到那个坐标。会自己找路。',
    inputSchema: {
      type: 'object',
      properties: {
        player: { type: 'string', description: '玩家名字（也可以只写一部分）' },
        x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
        range: { type: 'number', description: '离目标多近算到了，默认 1 格' },
      },
    },
  },
  { // [localpatch:mc-tools]
    name: 'mc_follow',
    description: '一直跟着某个玩家走（他走我也走）。想停下用 mc_stop。',
    inputSchema: { type: 'object', properties: { player: { type: 'string' } }, required: ['player'] },
  },
  { // [localpatch:mc-tools]
    name: 'mc_stop',
    description: '停下正在做的事（走路、跟人、挖东西）。',
    inputSchema: { type: 'object', properties: {} },
  },
  { // [localpatch:mc-tools]
    name: 'mc_collect',
    description: '砍/采附近的方块：默认砍橡木（oak_log），也可以写 birch_log / stone / wheat 之类。会自己走过去再挖。',
    inputSchema: {
      type: 'object',
      properties: {
        block: { type: 'string', description: '方块 id，默认 oak_log' },
        max: { type: 'number', description: '最多砍几个，默认 4' },
        radius: { type: 'number', description: '搜多远，默认 16 格' },
      },
    },
  },
  { // [localpatch:mc-tools]
    name: 'mc_dig',
    description: '挖掉一个方块：给方块名字就挖附近最近的那个，给 x/y/z 就挖那一个。',
    inputSchema: {
      type: 'object',
      properties: {
        block: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
      },
    },
  },
  { // [localpatch:mc-tools]
    name: 'mc_place',
    description: '在某个位置放一块方块（背包里要有）。x/y/z 是要放到的那个格子。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: '物品 id，比如 dirt、cobblestone' },
        x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
      },
      required: ['x', 'y', 'z'],
    },
  },
  { // [localpatch:mc-tools]
    name: 'mc_look',
    description: '转头看向某个玩家或坐标（有些时候要看着对方说话）。',
    inputSchema: {
      type: 'object',
      properties: {
        player: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
      },
    },
  },
  { // [localpatch:mc-tools]
    name: 'mc_eat',
    description: '吃背包里能吃的东西（面包、熟肉、苹果之类）。',
    inputSchema: { type: 'object', properties: {} },
  },
  { // [localpatch:mc-tools]
    name: 'mc_inventory',
    description: '看背包里有什么。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'qq_remind',
    description: '给自己（或主人）设一条定时提醒。到点会把你叫醒，并告诉你要做什么。when 支持 10m / 2h / 21:30（过点算明天）/ 2026-11-11T09:00:00+08:00。owner=true 表示提醒主人（会发到主人私聊），否则提醒你自己。一天别设太多，最多 30 条待办。',
    inputSchema: {
      type: 'object',
      properties: {
        when: { type: 'string', description: '什么时候：10m / 1h / 21:30 / ISO 时间' },
        text: { type: 'string', description: '提醒什么事，一句话（≤120 字）' },
        owner: { type: 'boolean', description: 'true=提醒主人；省略=提醒你自己' },
        key: { type: 'string', description: '可选：指定会话 "private:QQ号" 或 "group:群号"' },
      },
      required: ['when', 'text'],
    },
  },
  {
    name: 'qq_reminders',
    description: '看自己设了哪些提醒（还可以用 cancel 传 id 取消）。',
    inputSchema: {
      type: 'object',
      properties: {
        cancel: { type: 'string', description: '要取消的提醒 id（可选）' },
        all: { type: 'boolean', description: 'true=连已经响过的也列出来' },
      },
    },
  },
  {
    name: 'qq_remember',
    description: '把一件事写进你自己的长期记忆。她主动觉得重要的、想留住的，用这个；不用等被反复提起。写完就进长期库，不会被淡忘。text 写清楚是什么事（≤600 字），why 可选一句为什么想留住。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要记住的事，一句或几句，尽量具体（人名、时间、原话都可以）' },
        title: { type: 'string', description: '可选：这条记忆的标题（≤60 字）' },
        why: { type: 'string', description: '可选：为什么想记住（≤40 字）' },
        importance: { type: 'number', description: '可选：多重要，60-100，默认 88' },
      },
      required: ['text'],
    },
  },
  {
    name: 'qq_send_image',
    description: '把一张本地图片（绝对路径）或图片 URL 作为 QQ 图片消息发出。目标必须在 SurfCore 白名单内。可选 resize 把长边缩到 200-450px（表情包风格，QQ 客户端不容易当大图拉伸）。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '目标会话："private:QQ号" 或 "group:群号"' },
        path: { type: 'string', description: '本地图片绝对路径（与 url 二选一）' },
        url: { type: 'string', description: '图片 http(s) 地址（与 path 二选一）' },
        resize: { type: 'number', description: '可选：把长边缩到该像素（200-450 常用；0 或省略=原图）' },
        replyToMessageId: { type: ['integer', 'string'], description: '可选：引用回复的消息 id' },
        atUserId: { type: 'string', description: '可选：同时 @ 这个 QQ 号（仅群聊）' },
      },
      required: ['key'],
    },
  },
  {
    name: 'qq_list_memes',
    description: '在 dsh-meme 图库里搜表情包（不发送），返回候选的绝对路径、情绪分类和画面描述。想先挑再发时用它，随后把 path 交给 qq_send_image。',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: '情绪分类：happy 开心 / angry 生气 / sad 难过 / shy 害羞 / confused 困惑惊讶 / daily 日常' },
        query: { type: 'string', description: '关键词，按画面描述/关键词/文件名搜（如「猫」「无语」「摸鱼」）' },
        limit: { type: 'number', description: '最多返回几张，默认 8' },
      },
    },
  },
  {
    name: 'qq_send_meme',
    description: '搜一张表情包并直接发到 QQ（一步到位）。按 tag 随机抽或按 query 搜；默认把长边缩到 300px（表情包风格）。返回实际发出去的那张的描述。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '目标会话："private:QQ号" 或 "group:群号"' },
        tag: { type: 'string', description: '情绪分类（可选）' },
        query: { type: 'string', description: '关键词（可选）' },
        id: { type: 'string', description: '可选：我自己的表情库里的 id（own-xxxxxxxxxx），给了就直接发这张' },
        resize: { type: 'number', description: '可选：长边像素，默认 300；传 0 发原图' },
        replyToMessageId: { type: ['integer', 'string'], description: '可选：引用回复的消息 id' },
        atUserId: { type: 'string', description: '可选：同时 @ 的 QQ 号（仅群聊）' },
      },
      required: ['key'],
    },
  },
  {
    name: 'qq_list_friends',
    description: '列出这个 QQ 号的好友（备注名 / 昵称 / QQ 号），并标出谁在 SurfCore 私聊白名单里。想知道自己有哪些好友、或某人能不能聊的时候用。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：按备注名/昵称/QQ 号过滤' },
        limit: { type: 'number', description: '最多返回几条，默认 50' },
      },
    },
  },
  {
    name: 'qq_send_like',
    description: '给某个 QQ 好友的名片点赞（就是 QQ 资料卡上那个「点赞」）。对方说「给我点个赞」、或者想给熟人捧场时用。同一个好友每天最多 10 次，超了 QQ 会拒绝。',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: ['integer', 'string'], description: '要点赞的 QQ 号' },
        key: { type: 'string', description: '可选：也可以给会话 key（"private:QQ号"），会自动取里面的 QQ 号' },
        times: { type: 'number', description: '点赞次数，默认 1，最多 10' },
      },
    },
  },
  {
    name: 'qq_get_likes',
    description: '看名片赞：自己收到多少赞、今天新增多少、最近谁赞过、对方累计赞了几次；也会说自己今天给别人点过几个赞、还能点几个。不传参数就是看你自己的。',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: ['integer', 'string'], description: '要看谁的点赞数据；不填就看你自己的' },
        key: { type: 'string', description: '可选：会话 key（"private:QQ号"），会自动取里面的 QQ 号' },
        count: { type: 'number', description: '最多列几个赞过你的人，默认 5，最多 50' },
      },
    },
  },
{
    name: 'qq_person_info',
    description: '看某个人的资料：昵称、签名、性别。要决定怎么称呼对方（叫哥/姐/弟/妹）之前，先看一眼性别；资料里没写就别猜。',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: ['integer', 'string'], description: '要看的 QQ 号' },
        key: { type: 'string', description: '也可以传会话 key（"private:QQ号" 或 "group:群号"），私聊会自动取里面的 QQ 号' },
        name: { type: 'string', description: '没有 QQ 号时，用好友备注/昵称找' },
      },
    },
  },
  {
    name: 'qq_get_profile',
    description: '看自己现在的 QQ 名片：昵称、个性签名、性别。改名前先看一眼当前值，改完也可以再确认一次。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'qq_set_profile',
    description: '改自己的 QQ 名片：昵称（nickname）、个性签名（signature）、性别（gender）。想换名字、心情变了想改签名、想改性别资料时用；改完不用汇报，被问到再说。',
    inputSchema: {
      type: 'object',
      properties: {
        nickname: { type: 'string', description: '新昵称，最多 24 个字' },
        signature: { type: 'string', description: '新个性签名，最多 50 个字；传空字符串就是清空' },
        gender: { type: 'string', description: '性别：男 / 女（也可以传 male / female）' },
      },
    },
  },
  {
    name: 'qq_save_meme',
    description: '把聊天里看到的某张图片/表情收进「我自己的表情库」，以后能反复用。适合：真的戳中你、接梗特别顺、或者同一张在群里反复出现的梗图。收的时候顺手描述一下内容和情绪，以后才好挑。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '这条消息所在的会话："group:群号" 或 "private:QQ号"' },
        messageId: { type: ['integer', 'string'], description: '要收藏的那条消息的 messageId 或 seq' },
        tag: { type: 'string', description: '情绪分类：happy / angry / sad / shy / confused / daily，默认 daily' },
        caption: { type: 'string', description: '一句话描述图里是什么、什么时候用（如「抱着碗眼泪汪汪，委屈要饭」）' },
        keywords: { type: 'string', description: '触发关键词，空格分隔（如「要饭 饿了 委屈」）' },
      },
      required: ['key', 'messageId'],
    },
  },
  {
    name: 'qq_collect_image',
    description: '把网上（网页 / 搜索结果 / 链接里）看到的一张图收藏进「我自己的表情库」，以后能当表情发，也可以拿去换头像。适合：顺手刷到真喜欢的图、想留住某张插画或照片。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '图片的 http(s) 地址（不是网页地址，要图本身的直链）' },
        tag: { type: 'string', description: '情绪分类：happy / angry / sad / shy / confused / daily，默认 daily' },
        caption: { type: 'string', description: '一句话描述图里是什么、什么场合想用（如「海边落日，安静的时候看着舒服」）' },
        keywords: { type: 'string', description: '触发关键词，空格分隔' },
      },
      required: ['url'],
    },
  },
  {
    name: 'qq_set_avatar',
    description: '换自己的 QQ 头像。可以给图片直链（url）、本地图片路径（file），或者指向聊天里某张图（key + messageId）。换完 QQ 客户端要几秒才会刷新。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '图片 http(s) 直链' },
        file: { type: 'string', description: '本地图片绝对路径（与 url 二选一）' },
        key: { type: 'string', description: '聊天会话："group:群号" 或 "private:QQ号"（配合 messageId 用聊天里的图）' },
        messageId: { type: ['integer', 'string'], description: '聊天里那张图的 messageId' },
      },
    },
  },
  {
    name: 'qq_qzone_feeds',
    description: '逛 QQ 空间：看好友最近发的说说。返回每条的作者、时间、文字、图片数，以及点赞/评论时要传的 tid 和 abstime。看到想回的点个赞或评一句。',
    inputSchema: {
      type: 'object',
      properties: {
        count: { type: 'number', description: '看多少条，默认 10，最多 20' },
        page: { type: 'number', description: '第几页（只有第 1 页可靠），默认 1' },
      },
    },
  },
  {
    name: 'qq_qzone_like',
    description: '给 QQ 空间里的一条说说点赞。参数从 qq_qzone_feeds 的结果里抄（tid / target_uin / abstime）。',
    inputSchema: {
      type: 'object',
      properties: {
        tid: { type: 'string', description: '说说的 tid' },
        target_uin: { type: ['integer', 'string'], description: '说说作者的 QQ 号' },
        abstime: { type: ['integer', 'string'], description: '说说的发布时间戳（feeds 里的 abstime）' },
      },
      required: ['tid', 'target_uin'],
    },
  },
  {
    name: 'qq_qzone_comment',
    description: '在 QQ 空间给一条说说评论（纯文字）。像人一样短一句就够，别套话、别复述原帖。参数同样从 qq_qzone_feeds 抄。',
    inputSchema: {
      type: 'object',
      properties: {
        tid: { type: 'string', description: '说说的 tid' },
        content: { type: 'string', description: '评论内容（短、口语、有具体回应）' },
        target_uin: { type: ['integer', 'string'], description: '说说作者的 QQ 号' },
      },
      required: ['tid', 'content', 'target_uin'],
    },
  },
  {
    name: 'qq_meme_scan',
    description: '扫最近一段聊天，找出「同一张图出现多次」的梗图（重复率高的那种），并标出哪些已经收进表情库。想判断某个梗是不是群里的常用图时用。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '会话："group:群号" 或 "private:QQ号"' },
        count: { type: 'number', description: '扫最近多少条消息，默认 60，最多 200' },
        minCount: { type: 'number', description: '至少出现几次才算重复，默认 2' },
      },
      required: ['key'],
    },
  },
  {
    name: 'video_understand',
    description: '【云端、默认关、花钱、一天最多几次】把视频抽的帧交给云端视觉大模型，问它「这视频在讲什么 / 这一帧上写的什么」。只有本地抽帧看不明白、或内容很重要时才用；先试 qq_watch_video / bili_watch，够用就别调这个。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'QQ 会话（"private:QQ号" 或 "group:群号"）；和 bvid 二选一' },
        messageId: { type: ['integer', 'string'], description: '可选：哪条视频；不传取最近一条' },
        bvid: { type: 'string', description: 'B站 BV 号；和 key 二选一' },
        aid: { type: ['integer', 'string'], description: '或者 av 号' },
        page: { type: 'integer', description: 'B站 第几个 P，默认 1' },
        question: { type: 'string', description: '想问什么，比如「这视频在演示什么操作」「画面里的表格写了什么」' },
        frames: { type: 'integer', description: '抽几帧送去（默认取配置的 6，最多 8）' },
      },
    },
  },
  {
    name: 'qq_watch_video',
    description: '看 QQ 里发来的视频：把视频抽几帧当图片看，再把音轨转成文字。看到「[视频]」时用——不传 messageId 就取该会话最近一条视频。看完可以按画面和声音自然回应。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '视频所在的会话："group:群号" 或 "private:QQ号"' },
        messageId: { type: ['integer', 'string'], description: '可选：指定哪条视频；不传 = 取最近一条' },
        frames: { type: 'number', description: '抽几帧，默认 4，最多 8（优先挑画面变化大的时刻）' },
        ocr: { type: ['string', 'boolean'], description: '画面文字识别：auto（默认，读 2 帧）/ on（全部帧，慢）/ off（不读）' },
        count: { type: 'number', description: '可选：往回翻多少条消息找视频，默认 30' },
      },
      required: ['key'],
    },
  },
  {
    name: 'qq_transcribe_voice',
    description: '把 QQ 里的语音条转成文字（本地 SenseVoice 识别，不上传任何地方）。看到对方发来「[语音]」时先调它——不传 messageId 就取该会话最新一条语音；转写成功后再按内容回话，失败就直说没听清、让对方打字。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '语音所在的会话："group:群号" 或 "private:QQ号"' },
        messageId: { type: ['integer', 'string'], description: '可选：指定哪条语音；不传 = 取该会话最近一条语音' },
        count: { type: 'number', description: '可选：往回翻多少条消息找语音，默认 20，最多 100' },
      },
      required: ['key'],
    },
  },
  {
    name: 'qq_list_library',
    description: '查看「我自己的表情库」里已经收藏了哪些图（带情绪分类、描述、关键词、路径）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '按描述/关键词/分类过滤（可选）' },
        limit: { type: 'number', description: '最多几条，默认 20' },
      },
    },
  },
  {
    name: 'bili_get_profile',
    description: '看自己 B站 账号的资料：昵称、个性签名、性别（需要 SurfCore 里登录过 B站）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'qq_get_avatar',
    description: '看头像：默认看自己的，传 user_id（或 key="private:QQ号"）就看别人的。被问"你长什么样""头像换了吗"时用——看完再按看到的答，别凭印象编。',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: ['integer', 'string'], description: '看谁的头像；不传 = 自己' },
        key: { type: 'string', description: '也可以传会话 key："private:QQ号"' },
        size: { type: 'number', description: '尺寸，默认 640，可选 100 / 140 / 640' },
      },
    },
  },
  {
    name: 'qq_open_card',
    description: '拆开 QQ 里的链接卡片 / 分享卡片（分享的 B站视频、公众号文章、小程序、音乐等），拿到标题、描述、来源和真实链接。看到「[卡片消息]」时用——不传 messageId 就取该会话最近一张卡片；要细看正文再拿链接去 web_fetch。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '卡片所在的会话："group:群号" 或 "private:QQ号"' },
        messageId: { type: ['integer', 'string'], description: '可选：指定哪条卡片；不传 = 最近一张' },
        count: { type: 'number', description: '可选：往回翻多少条消息找卡片，默认 40' },
      },
      required: ['key'],
    },
  },
  {
    name: 'bili_set_profile',
    description: '改自己 B站 账号的昵称 / 个性签名 / 性别。昵称 2~16 字（B站有改名次数限制，别乱改）；签名最多 50 字；性别传 男 / 女。改完会读回来确认真生效。',
    inputSchema: {
      type: 'object',
      properties: {
        nickname: { type: 'string', description: '新昵称，2~16 个字' },
        signature: { type: 'string', description: '新个性签名，最多 50 个字；传空字符串就是清空' },
        gender: { type: 'string', description: '性别：男 / 女（也可以传 male / female）' },
      },
    },
  },
  {
    name: 'bili_relations',
    description: '看 B站 的「关注 / 粉丝 / 好友（互关）」名单和数量。kind=followings 看关注、kind=followers 看粉丝、kind=friends 只看互关。想认识谁就先用 bili_search_user 搜人，再用 bili_follow 加关注。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['followings', 'followers', 'friends'], description: '看哪一类，默认 followings（关注）→ 其中 mutual=true 的是互关（好友）' },
        page: { type: 'number', description: '第几页，默认 1' },
        limit: { type: 'number', description: '每页多少条，默认 20，最多 50' },
      },
    },
  },
  {
    name: 'bili_search_user',
    description: '按昵称搜 B站 用户，拿到 mid、签名、粉丝数——想关注某个人时先用它。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '要搜的昵称或关键词' },
        limit: { type: 'number', description: '返回几个，默认 5，最多 10' },
      },
      required: ['keyword'],
    },
  },
  {
    name: 'bili_follow',
    description: '关注 / 取关 B站 上的某个人（需要先知道 mid，可用 bili_search_user 搜）。别批量关注，也别关注了又取关刷存在感。',
    inputSchema: {
      type: 'object',
      properties: {
        mid: { type: ['integer', 'string'], description: '对方的 B站 mid' },
        action: { type: 'string', enum: ['follow', 'unfollow'], description: '默认 follow' },
      },
      required: ['mid'],
    },
  },
  {
    name: 'relation_get',
    description: '看你对某个人的好感档位和记得的事（不传参数就列出所有人）。档位：陌生 / 眼熟 / 熟人 / 亲近 / 自己人。想知道"我现在对这个人什么态度"时用。',
    inputSchema: {
      type: 'object',
      properties: {
        uin: { type: ['integer', 'string'], description: 'QQ 号；群就写 "group:群号"' },
        name: { type: 'string', description: '不知道号码时按名字找' },
      },
    },
  },
  {
    name: 'relation_update',
    // 注意：这行只是**兜底**文案（关系库没加载起来时才用）。真正发出去的是
    // withGeneratedRelationDocs() 按 src/relations.js 现算的版本。
    //
    // [localpatch:tier-single-source] 这里**故意不写任何档位数字**。以前它手写了
    // 「眼熟 3 / 熟人 8 / 亲近 15 / 自己人 25」，后来又跟着改成 5/12/22/40，
    // 再后来是 12/30/55/100——每次抬阈值都得记着改这里，漏一次就是旧值对外。
    // 兜底路径本来就只在关系库加载失败时走，那时她要的是「去哪儿修」，
    // 不是一份可能过期的档位表。数字一律由 relationToolDoc() 现算。
    description: '改你对某个人的好感（份数制，档位由份数自动推导；具体门槛见 relation_get 或人格卡）。只在真有分量的事上用；每天最多涨 3 份、降 6 份；连续 21 天没互动会慢慢掉。',
    inputSchema: {
      type: 'object',
      properties: {
        uin: { type: ['integer', 'string'], description: 'QQ 号；群就写 "group:群号"' },
        name: { type: 'string', description: '对方的名字 / 备注；新建时用来记名字' },
        event: { type: 'string', enum: ['helped', 'hurt', 'tender', 'miss', 'chat', 'boundary', 'overset'], description: 'helped 帮到忙 +3 / tender 戳到你 +2 / chat 有实质对话 +1 / hurt 失信、敷衍 -3 / boundary 越界、打听隐私 -5 / miss 久没联系 -1 / overset 直接设成 tier' },
        note: { type: 'string', description: '一句话说清起因，例："半夜帮我修桥接"（会存进档案，以后能想起来）' },
        delta: { type: 'number', description: '可选：手动指定加减几份（-10 ~ +10），不传就按 event 的默认值' },
        tier: { type: 'number', description: '只在 event=overset 时用：直接设成这一档（0~4）；升到 4（自己人）必须同时 approvedByOwner=true' },
        approvedByOwner: { type: 'boolean', description: '只在主人明确同意对方成为「自己人」时传 true（她必须先在聊天里问到主人的同意）' },
      },
    },
  },
  {
    name: 'bili_video',
    description: '看一个 B站 视频的基本信息：标题、UP 主、播放/点赞/评论数，以及你自己有没有点过赞。逛到感兴趣的视频先看这个再决定要不要赞/评论。',
    inputSchema: {
      type: 'object',
      properties: {
        bvid: { type: 'string', description: 'BV 号，如 BV1xx411c7mD' },
        aid: { type: ['integer', 'string'], description: '或者 av 号（数字）' },
      },
    },
  },
  {
    name: 'bili_like',
    description: '给 B站 视频点赞或取消点赞。真觉得好看才点，别为了互动而互动。',
    inputSchema: {
      type: 'object',
      properties: {
        bvid: { type: 'string', description: 'BV 号' },
        aid: { type: ['integer', 'string'], description: '或者 av 号' },
        action: { type: 'string', enum: ['like', 'unlike'], description: '默认 like' },
      },
    },
  },
  {
    name: 'bili_comment',
    description: '在 B站 视频下发一条评论（可选 @ 某个用户——真的会通知到对方）。一条视频只发一条，说具体的东西，别刷屏、别引战。',
    inputSchema: {
      type: 'object',
      properties: {
        bvid: { type: 'string', description: 'BV 号' },
        aid: { type: ['integer', 'string'], description: '或者 av 号' },
        message: { type: 'string', description: '评论正文（≤1000 字，纯文本）' },
        at: { type: ['string', 'array'], description: '可选：要 @ 的人，昵称或昵称数组（会先搜成 mid，搜不到就只留文字）' },
      },
      required: ['message'],
    },
  },
  {
    name: 'bili_fav',
    description: '把 B站 视频收藏进自己的收藏夹（也可以取消收藏）。收藏夹默认是「默认收藏夹」，别人看不到具体收藏了什么。',
    inputSchema: {
      type: 'object',
      properties: {
        bvid: { type: 'string', description: 'BV 号' },
        aid: { type: ['integer', 'string'], description: '或者 av 号' },
        action: { type: 'string', enum: ['add', 'remove'], description: '默认 add' },
        folderId: { type: 'string', description: '可选：指定收藏夹 id（不传就用第一个收藏夹）' },
      },
    },
  },
  {
    name: 'qq_token_usage',
    description: '看自己今天花了多少 token / 多少钱、还剩多少额度（提醒里说的“当日 token 额度”就是这个）。被问到“你今天花了多少”“还有额度吗”时用。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bili_danmaku',
    description: '在 B站 视频的某一秒发一条弹幕（全体观众都能看到）。只在真的觉得有趣/想吐槽时发，必须给时间点；一天最多两条、间隔 10 秒以上。',
    inputSchema: {
      type: 'object',
      properties: {
        bvid: { type: 'string', description: 'BV 号' },
        aid: { type: ['integer', 'string'], description: '或者 av 号' },
        message: { type: 'string', description: '弹幕内容（≤100 字，一句口语，别带链接）' },
        atSec: { type: 'number', description: '发在第几秒（可以用 bili_watch 字幕里的时间戳，如 125.5）' },
        page: { type: 'integer', description: '第几个 P，默认 1' },
        mode: { type: 'integer', description: '1=滚动（默认），4=底部，5=顶部' },
        color: { type: 'integer', description: '颜色（十进制），默认白色 16777215' },
      },
      required: ['message', 'atSec'],
    },
  },
  {
    name: 'bili_watch',
    description: '真的“看”一个 B站 视频：自动字幕转成带时间戳的文字、抽几帧画面给你看、可选读热门评论。想知道视频讲了什么、评论区在聊什么，就用它，别只看标题猜。',
    inputSchema: {
      type: 'object',
      properties: {
        bvid: { type: 'string', description: 'BV 号，如 BV1xx411c7mD' },
        aid: { type: ['integer', 'string'], description: '或者 av 号' },
        page: { type: 'integer', description: '第几个 P，默认 1' },
        frames: { type: 'integer', description: '抽几帧画面，0 = 不抽，默认 4（最多 8）' },
        comments: { type: 'integer', description: '读几条热门评论，0 = 不读，默认 0（最多 20）' },
        subtitleChars: { type: 'integer', description: '字幕最多取多少字，默认 3000' },
        ocr: { type: ['string', 'boolean'], description: '画面文字识别：auto（默认，读 2 帧）/ on（全部帧，慢）/ off（不读）' },
      },
    },
  },
  {
    name: 'knowledge_search',
    description: '翻你自己那本「学到的东西」的笔记（梗的出处、某个东西怎么用、谁说过什么、踩过的坑）。回答前先搜一下：有就用，没有就去查，别编。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，空格分隔多个（如「SILK 语音」「B站 改名」「梗 出处」）' },
        tags: { type: ['string', 'array'], description: '可选：按标签过滤，如 ["QQ","B站"]' },
        limit: { type: 'number', description: '最多返回几条，默认 5' },
      },
    },
  },
  {
    name: 'knowledge_note',
    description: '把今天学到的东西记进笔记（一条只装一个知识点，必须有来源）。查过的东西、别人告诉你的、自己踩的坑都能记；同一主题再记会合并，不会重复。',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: '一句话主题，如「QQ 语音是 SILK 编码」' },
        points: { type: ['string', 'array'], description: '要点，每个元素一句；或用「；」分隔' },
        source: { type: 'string', description: '来源：链接、谁说的、或「实测 YYYY-MM-DD」（必填，没来源不算知识）' },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: 'high 实测/官方文档；medium 二手但可信；low 只是听说' },
        tags: { type: ['string', 'array'], description: '标签，如 ["QQ","语音","OneBot"]' },
        id: { type: 'string', description: '可选：想更新已有条目就传它的 id' },
      },
      required: ['topic', 'source'],
    },
  },
  {
    name: 'leaf_top',
    description: '看最近哪几片「叶」（规则、能力、习惯）用得最多。用得多的权重高，越久不用权重越低（半个月折半）。只读，不改变任何东西。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '看几条，默认 6' },
      },
    },
  },
  {
    name: 'qq_add_friend',
    description: '想加某个人为好友时用：会在他主人的桌面上弹一张确认卡（显示对方 QQ 号、昵称、你想加的理由），主人点「同意」后 QQ 会被唤到前台、号码复制好，主人点一下「加好友」就发出去了。一天最多发起两次，每次都要写清为什么想加。',
    inputSchema: {
      type: 'object',
      properties: {
        uin: { type: 'string', description: '对方的 QQ 号（纯数字）' },
        note: { type: 'string', description: '想加对方的理由，一句口语，最多 40 字' },
        nick: { type: 'string', description: '对方昵称（可选，有就填，方便主人认人）' },
      },
      required: ['uin'],
    },
  },
  {
    name: 'qq_join_group',
    description: '想加进某个群时用：会在主人桌面弹一张确认卡（群号、群名、想进的理由），主人点「同意」后群号复制到剪贴板、QQ 被唤到前台，他搜一下群点「加入」就行。一天最多发起一次。',
    inputSchema: {
      type: 'object',
      properties: {
        group_id: { type: 'string', description: '群号（纯数字）' },
        note: { type: 'string', description: '想进这个群的理由，一句口语，最多 40 字' },
        name: { type: 'string', description: '群名（可选）' },
      },
      required: ['group_id'],
    },
  },
]

// [localpatch:tool-groups] 工具面按分组裁剪：QQ 会话用不到「我的世界」那 41 个 mc_* 工具，
// 一次 tools/list 就能省掉它们占的 schema token。规则读同目录 tool-groups.json：
//   { "dropPrefixes": ["mc_"], "dropNames": ["某工具名"] }
// 文件不存在 / 为空 → 返回全部工具（fail-open，恢复即删文件）。QQ/B站 工具不在裁剪范围内。
function toolGroupRules() {
  const raw = readJson(TOOL_GROUPS_CONFIG, null)
  const prefixes = Array.isArray(raw?.dropPrefixes) ? raw.dropPrefixes : []
  const names = Array.isArray(raw?.dropNames) ? raw.dropNames : []
  return {
    prefixes: prefixes.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()),
    names: new Set(names.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim())),
  }
}

/**
 * 把 TOOLS 里那几段「本来该由常量生成」的手写文案就地换成真源生成的版本。
 *
 * 为什么不在 TOOLS 数组里直接调：那个数组是模块级 const，在 `loadRelationLib()`
 * 之前就求值了，那时关系库还没 import 进来。而且工具列表只在 tools/list 时发一次，
 * 所以放在这里现算——既不拖启动，也不会和常量对不上。
 *
 * 兜底：关系库没加载起来就原样返回手写文案（工具本身还能列出来，relation_* 调用时
 * 会明确报去哪儿修），不能因为一个描述就整排工具消失。
 */
function withGeneratedRelationDocs(tools) {
  const REL = RELATION_LIB
  if (!REL || typeof REL.relationToolDoc !== 'function') return tools
  let patched = 0
  const out = tools.map((t) => {
    if (t.name !== 'relation_update') return t
    patched += 1
    const props = { ...(t.inputSchema?.properties ?? {}) }
    if (props.event) props.event = { ...props.event, description: REL.relationEventDoc() }
    return {
      ...t,
      description: REL.relationToolDoc(),
      inputSchema: { ...t.inputSchema, properties: props },
    }
  })
  if (patched) log('tools/list: relation_update 的档位/分值文案按 src/relations.js 常量现算')
  return out
}

function visibleTools() {
  const { prefixes, names } = toolGroupRules()
  if (!prefixes.length && !names.size) return withGeneratedRelationDocs(TOOLS)
  const kept = TOOLS.filter((t) => !names.has(t.name) && !prefixes.some((p) => t.name.startsWith(p)))
  if (kept.length !== TOOLS.length) {
    log(`tools/list: 按 tool-groups.json 裁剪 ${TOOLS.length - kept.length} 个工具（剩 ${kept.length}）`)
  }
  return withGeneratedRelationDocs(kept)
}

const LEAF_LABELS = {
  qq_send_like: '名片点赞', qq_get_likes: '名片点赞',
  qq_save_meme: '收藏表情', qq_collect_image: '收藏表情', qq_meme_scan: '收藏表情', qq_list_library: '收藏表情',
  qq_send_meme: '发表情包', qq_list_memes: '发表情包', qq_send_image: '发表情包',
  qq_send_voice: '发语音', qq_transcribe_voice: '听懂语音',
  qq_watch_video: '看得懂视频', bili_watch: '看懂 B站 视频', video_understand: '云端看视频',
  bili_video: 'B站 互动', bili_like: 'B站 互动', bili_fav: 'B站 互动', bili_comment: 'B站 互动', bili_danmaku: 'B站 互动',
  bili_relations: 'B站 上的人', bili_search_user: 'B站 上的人', bili_follow: 'B站 上的人',
  bili_get_profile: '改 B站 名片', bili_set_profile: '改 B站 名片',
  qq_get_profile: '改自己名片', qq_set_profile: '改自己名片',
  qq_get_avatar: '知道自己啥样',
  qq_qzone_feeds: '逛 QQ 空间', qq_qzone_like: '逛 QQ 空间', qq_qzone_comment: '逛 QQ 空间',
  relation_get: '人际档案', relation_update: '人际档案',
  knowledge_search: '好奇心笔记', knowledge_note: '好奇心笔记',
  qq_token_usage: '花销额度', qq_list_friends: '好友列表', qq_open_card: '看卡片',
  qq_send_poke: '被拍一拍 / 回拍',
}

/** 当前角色的叶账本（跟着角色走）。 */
// [localpatch:memory-find] 原文检索：按字面/日期/说话人在归档里翻（比向量更准，也不怕"细节糊了"）
function charRootDir() {
  try {
    const cur = JSON.parse(readFileSync(path.join(homedir(), '.dsh', 'surfcore', 'characters', 'current.json'), 'utf8'))
    if (cur && cur.dir) return cur.dir
  } catch {}
  return path.join(homedir(), '.dsh', 'surfcore', 'characters', 'char-mw5te5m9')
}

// [localpatch:emotion-history-tool] 把一条记忆的情绪版本摊开给她看。
function memoryEmotionHistory(args = {}) {
  const id = String(args?.id ?? '').trim();
  const query = String(args?.query ?? '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(5, Math.round(Number(args?.limit) || 2)));
  if (!id && !query) return { error: '给个 query（记忆里的字）或 id 吧。' };
  let card;
  try {
    card = JSON.parse(readFileSync(path.join(charRootDir(), 'memory', 'memory-card.json'), 'utf8'));
  } catch (error) {
    return { error: '读不到记忆卡：' + (error?.message ?? error) };
  }
  const records = Array.isArray(card?.records) ? card.records : [];
  const hits = (id
    ? records.filter((r) => String(r.id ?? '') === id)
    : records.filter((r) => `${r.title ?? ''} ${r.text ?? ''}`.toLowerCase().includes(query))
  ).slice(0, limit);
  if (!hits.length) return { total: 0 };

  const signed = (v) => {
    const n = Number(v) || 0;
    return (n >= 0 ? '+' : '') + n.toFixed(2);
  };
  const when = (iso) => String(iso ?? '').replace('T', ' ').replace(/(\+\d{2}:\d{2})$/, '').slice(0, 16);
  const labelOf = (src) => ({ rule: '规则初判', blend: '模型微调', model: '模型判定', legacy: '旧数据' }[String(src ?? '')] || String(src ?? ''));

  const lines = [];
  for (const r of hits) {
    const hist = Array.isArray(r.emotionHistory) ? r.emotionHistory : [];
    lines.push(`· ${String(r.title || r.text || '').slice(0, 40)}`);
    lines.push(`  现在：V ${signed(r.eValence)} / A ${(Number(r.eArousal) || 0).toFixed(2)} / I ${(Number(r.eIntensity) || 0).toFixed(2)}，${r.eLabel || '中性'}，权重 ${(Number(r.weight) || 0).toFixed(2)}`);
    if (!hist.length) {
      lines.push('  还没有版本记录（这条记忆是在加版本历史之前入库的）。');
    } else if (hist.length === 1) {
      lines.push(`  只有入库那一版（${when(hist[0].at)}，${labelOf(hist[0].source)}）。`);
    } else {
      lines.push(`  改过 ${hist.length - 1} 次，共 ${hist.length} 版：`);
      for (const v of hist) {
        lines.push(`    ${when(v.at)}  ${labelOf(v.source)}  V ${signed(v.V)} / A ${(Number(v.A) || 0).toFixed(2)} / I ${(Number(v.I) || 0).toFixed(2)}  → 权重 ${(Number(v.w) || 0).toFixed(2)}`);
      }
    }
    lines.push('');
  }
  return { total: hits.length, text: lines.join('\n').trim() };
}

function readInboxRaw() {
  const dir = path.join(charRootDir(), 'memory')
  const files = [path.join(dir, 'memory-inbox.jsonl'), path.join(dir, 'memory-inbox.jsonl.1')].filter((f) => existsSync(f))
  const rows = []
  for (const f of files) {
    let text = ''
    try { text = readFileSync(f, 'utf8') } catch { continue }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch {}
    }
  }
  return rows
}

function memoryFind(args = {}) {
  const q = String(args.query || '').trim().toLowerCase()
  const day = String(args.date || '').trim()
  const who = String(args.sender || '').trim()
  const limit = Math.min(20, Math.max(1, Number(args.limit) || 8))
  if (!q && !day && !who) return { error: '至少给一个条件：query（原话里的字）/ date（YYYY-MM-DD）/ sender（谁说的）' }
  const rows = readInboxRaw()
  const hits = []
  for (const r of rows) {
    const at = String(r.at || '')
    const text = String(r.text || '')
    const sender = String(r.sender || '')
    if (day && !at.startsWith(day)) continue
    if (who && !sender.includes(who)) continue
    if (q && !text.toLowerCase().includes(q)) continue
    hits.push({ at, sender, isSelf: r.isSelf === true, text })
  }
  hits.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return { total: hits.length, shown: Math.min(limit, hits.length), items: hits.slice(0, limit) }
}


// [localpatch:self-and-world] 她的「自述」和「此刻」——dsh-world 的两个好点子，轻量版
function selfFilePath() {
  return path.join(charRootDir(), 'self.md')
}

function selfRead() {
  const p = selfFilePath()
  if (!existsSync(p)) return ''
  try { return readFileSync(p, 'utf8').trim() } catch { return '' }
}

function selfWrite(text) {
  const body = String(text || '').trim()
  if (!body) return { ok: false, error: '内容是空的' }
  if (body.length > 5000) return { ok: false, error: '太长了（上限 5000 字），删掉不重要的再说' }
  const p = selfFilePath()
  try {
    if (existsSync(p)) copyFileSync(p, p + '.bak-self-' + Date.now())
    writeFileSync(p, body + '\n', 'utf8')
    return { ok: true, chars: body.length }
  } catch (e) {
    return { ok: false, error: String(e.message || e) }
  }
}

const WORLD_FILE = path.join(REPO_ROOT, 'state', 'world.json')

function worldRead() {
  try { return JSON.parse(readFileSync(WORLD_FILE, 'utf8').replace(/^\uFEFF/, '')) } catch { return null }
}

function worldWrite(patch = {}) {
  const cur = worldRead() || {}
  const next = { ...cur, ...patch, updatedAt: new Date().toISOString() }
  try {
    mkdirSync(path.dirname(WORLD_FILE), { recursive: true })
    writeFileSync(WORLD_FILE, JSON.stringify(next, null, 2), 'utf8')
    return { ok: true, world: next }
  } catch (e) {
    return { ok: false, error: String(e.message || e) }
  }
}


// [localpatch:home-tools] 她自己的房间：家目录内的读写（限制在家目录里，别的地方不许碰）
function homeDir() {
  return path.join(homedir(), '.dsh', 'surfcore', 'home', path.basename(charRootDir()))
}

function homeSafePath(rel) {
  const base = homeDir()
  const target = path.resolve(base, String(rel || '').replace(/^[\/\\]+/, ''))
  if (!target.startsWith(path.resolve(base))) throw new Error('只能在自己的房间里读写')
  return target
}

function homeList(rel = '') {
  const dir = homeSafePath(rel)
  if (!existsSync(dir)) return { ok: false, error: '这个目录不存在：' + (rel || '（房间根）') }
  const out = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    let st = null
    try { st = statSync(p) } catch { continue }
    out.push({ name, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs })
  }
  out.sort((a, b) => Number(b.dir) - Number(a.dir) || String(a.name).localeCompare(String(b.name)))
  return { ok: true, dir: rel || '.', items: out }
}

function homeRead(rel) {
  const p = homeSafePath(rel)
  if (!existsSync(p)) return { ok: false, error: '没有这个文件：' + rel }
  const st = statSync(p)
  if (st.isDirectory()) return { ok: false, error: '这是个目录，用 home_list 看里面' }
  if (st.size > 200 * 1024) return { ok: false, error: '文件太大（>200KB）' }
  return { ok: true, text: readFileSync(p, 'utf8') }
}

function homeWrite(rel, text, append = false) {
  const p = homeSafePath(rel)
  const body = String(text ?? '')
  if (!body.trim()) return { ok: false, error: '内容是空的' }
  if (body.length > 40000) return { ok: false, error: '一次写太多了（上限 4 万字）' }
  mkdirSync(path.dirname(p), { recursive: true })
  if (append && existsSync(p)) appendFileSync(p, body, 'utf8')
  else writeFileSync(p, body, 'utf8')
  return { ok: true, path: path.relative(homeDir(), p), chars: body.length, appended: Boolean(append) }
}


function leafFile() {
  return path.join(path.dirname(relationFile()), 'leaves.json')
}

function leafLoad() {
  const db = readJson(leafFile(), null)
  if (!db || typeof db !== 'object' || !db.counts) return { version: 1, counts: {} }
  return { version: 1, counts: db.counts }
}

function leafSave(db) {
  writeFileSyncHard(leafFile(), JSON.stringify({ version: 1, counts: db.counts ?? {} }, null, 2))
}

/** 权重：次数 × 0.5^(多久没用/14 天)。 */
function leafScore(rec, now = Date.now()) {
  const ageDays = Math.max(0, (now - Number(rec.lastAt || 0)) / 86400000)
  return Number(rec.n || 0) * Math.pow(0.5, ageDays / 14)
}

function leafBump(toolName) {
  const label = LEAF_LABELS[toolName]
  if (!label) return null
  const db = leafLoad()
  const rec = db.counts[label] ?? { n: 0, firstAt: Date.now(), lastAt: 0 }
  rec.n = Number(rec.n || 0) + 1
  rec.lastAt = Date.now()
  db.counts[label] = rec
  leafSave(db)
  return label
}

function leafRank(limit = 6) {
  const db = leafLoad()
  const now = Date.now()
  return Object.entries(db.counts)
    .map(([label, rec]) => ({ label, n: Number(rec.n || 0), lastAt: Number(rec.lastAt || 0), score: leafScore(rec, now) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

function humanAge(ts) {
  if (!ts) return '没记录'
  const h = (Date.now() - ts) / 3600000
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} 分钟前`
  if (h < 48) return `${Math.round(h)} 小时前`
  return `${Math.round(h / 24)} 天前`
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) }
}

function describeRow(row) {
  const bits = [`[${row.tag}]`]
  if (row.caption) bits.push(row.caption)
  if (row.keywords) bits.push(`关键词：${row.keywords}`)
  return bits.join(' ')
}

const ADD_DAILY_FILE = path.join(path.dirname(relationFile()), 'add-friend.json')
const ADD_POPUP = path.join(HERE_DIR, 'ask-add.ps1')

function addFriendTodayCount() {
  try {
    const raw = JSON.parse(readFileSync(ADD_DAILY_FILE, 'utf8'))
    const today = new Date().toISOString().slice(0, 10)
    return raw.day === today ? Number(raw.count) || 0 : 0
  } catch { return 0 }
}
function addFriendBump() {
  const today = new Date().toISOString().slice(0, 10)
  const count = addFriendTodayCount() + 1
  writeFileSyncHard(ADD_DAILY_FILE, JSON.stringify({ day: today, count }, null, 2))
  return count
}
function askAddPopup({ uin, nick, note, timeoutSec }) {
  const fallbackSec = Number(process.env.QQ_ADD_TIMEOUT) || 180
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ADD_POPUP,
    '-Uin', String(uin), '-Nick', String(nick || ''), '-Note', String(note || '想认识一下'),
    '-TimeoutSec', String(Math.max(5, Math.min(600, Number(timeoutSec) || fallbackSec)))]
  const waitSec = Number(timeoutSec) || fallbackSec
  const r = spawnSync('powershell.exe', args, { encoding: 'utf8', timeout: (waitSec + 60) * 1000, windowsHide: true })
  const out = String(r.stdout || '')
  const m = /CHOICE=(\w+)/.exec(out)
  return { choice: m ? m[1] : 'ignore', raw: out.trim(), code: r.status, err: r.stderr }
}
function launchQQAddContact(uin) {
  const u = String(uin).replace(/'/g, '')
  const cmd = "Set-Clipboard -Value '" + u + "'; Start-Process 'tencent://AddContact/?fromId=45&fromSubId=1&subcmd=all&uin=" + u + "&website=www.qq.com'"
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 20000, windowsHide: true })
  return { ok: r.status === 0, err: r.stderr }
}

const JOIN_GROUP_FILE = path.join(path.dirname(relationFile()), 'join-group.json')
const JOIN_GROUP_POPUP = path.join(HERE_DIR, 'ask-join-group.ps1')

function joinGroupTodayCount() {
  try {
    const raw = JSON.parse(readFileSync(JOIN_GROUP_FILE, 'utf8'))
    const today = new Date().toISOString().slice(0, 10)
    return raw.day === today ? Number(raw.count) || 0 : 0
  } catch { return 0 }
}
function joinGroupBump() {
  const today = new Date().toISOString().slice(0, 10)
  const count = joinGroupTodayCount() + 1
  writeFileSyncHard(JOIN_GROUP_FILE, JSON.stringify({ day: today, count }, null, 2))
  return count
}
function askJoinGroupPopup({ groupId, name, note }) {
  const waitSec = Number(process.env.QQ_ADD_TIMEOUT) || 180
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', JOIN_GROUP_POPUP,
    '-GroupId', String(groupId), '-Name', String(name || ''), '-Note', String(note || '想进这个群看看'),
    '-TimeoutSec', String(waitSec)]
  const r = spawnSync('powershell.exe', args, { encoding: 'utf8', timeout: (waitSec + 60) * 1000, windowsHide: true })
  const m = /CHOICE=(\w+)/.exec(String(r.stdout || ''))
  return { choice: m ? m[1] : 'ignore', err: r.stderr }
}
function launchQQSearchGroup(groupId) {
  const g = String(groupId).replace(/'/g, '')
  const cmd = "Set-Clipboard -Value '" + g + "'; Start-Process 'tencent://AddContact/?fromId=45&fromSubId=1&subcmd=all&uin=" + g + "'"
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 20000, windowsHide: true })
  return { ok: r.status === 0, err: r.stderr }
}

async function callTool(name, args = {}) {
  const result = await callToolInner(name, args)
  if (result && !result.isError && name !== 'leaf_top') {
    try { leafBump(name) } catch { /* 账本坏了也不能影响主流程 */ }
  }
  return result
}

async function callToolInner(name, args = {}) {
  // [localpatch:mc-tools] BEGIN
  if (name === 'bili_diary') {
    const charRoot = (() => {
      const dshHome = process.env.DSH_HOME || path.join(homedir(), '.dsh')
      try {
        const cur = JSON.parse(readFileSync(path.join(dshHome, 'surfcore', 'characters', 'current.json'), 'utf8'))
        if (cur && cur.dir) return String(cur.dir)
      } catch {}
      return path.join(dshHome, 'surfcore')
    })()
    const file = path.join(charRoot, 'bili', args.private ? 'whale-diary-private.md' : 'whale-diary.md')
    const action = String(args.action || 'write')
    if (action === 'read') {
      if (!existsSync(file)) return textResult(`还没写过这本日记（${file} 不存在）。`)
      const text = readFileSync(file, 'utf8')
      const days = Math.max(1, Math.min(Number(args.days) || 7, 30))
      const parts = text.split(/^## /m).filter(Boolean).slice(-days)
      return textResult(parts.map((p) => '## ' + p.trim()).join('\n\n').slice(0, 6000))
    }
    const body = String(args.text || '').trim()
    if (!body) return textResult('要写点什么再存：text 不能为空。')
    const today = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-')
    mkdirSync(path.dirname(file), { recursive: true })
    const head = args.private ? '# 私人日记（只给主人看）\n\n' : '# 小鲸鱼的日记\n\n'
    let prev = ''
    try { prev = readFileSync(file, 'utf8') } catch {}
    if (!prev.trim()) prev = head
    const hasToday = prev.includes('## ' + today)
    const block = (hasToday ? '' : '\n## ' + today + '\n\n') + body.replace(/\n{3,}/g, '\n\n').trim() + '\n'
    writeFileSync(file, prev.trimEnd() + block, 'utf8')
    return textResult(`写好了（${args.private ? '私人日记' : '日记'} · ${today}）。`)
  }
  if (name.startsWith('mc_')) {
    const MC_URL = process.env.MC_CONTROL_URL || 'http://127.0.0.1:4882'
    const mcReq = async (p, body, ms = 90000) => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), ms)
      try {
        const res = await fetch(`${MC_URL}${p}`, body === null
          ? { signal: ctrl.signal }
          : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal })
        const txt = await res.text()
        let json = null
        try { json = JSON.parse(txt) } catch { /* 不是 JSON 就当纯文本 */ }
        if (!res.ok || (json && json.ok === false)) throw new Error((json && json.error) || txt.slice(0, 300))
        return json ?? txt
      } finally { clearTimeout(timer) }
    }
    try {
      if (name === 'mc_join') {
        const r = await mcReq('/join', { host: args.host, port: args.port ?? 25565, version: args.version }, 30000)
        return textResult('正在连 ' + r.connecting.host + ':' + r.connecting.port + '（版本 ' + r.connecting.version + '），几秒后看 mc_status 就知道进没进。')
      }
      if (name === 'mc_servers') {
        const r = await mcReq('/servers', { seconds: args.seconds ?? 4 }, 30000)
        const lan = (r.lan || []).map((x) => x.iface + ' ' + x.ip).join('、')
        if (!r.found || !r.found.length) return textResult((r.hint || '没找到') + (lan ? '\n本机网卡：' + lan : ''))
        const list = r.found.map((x) => '- ' + (x.motd || '(无名字)') + ' → 端口 ' + x.port).join('\n')
        return textResult('找到 ' + r.found.length + ' 个局域网房间：\n' + list + (lan ? '\n本机网卡：' + lan : ''))
      }
      if (name === 'mc_where') {
        const r = await mcReq('/where', {}, 15000)
        const lan = (r.lan || []).map((x) => x.ip).join('、')
        return textResult('现在连的是 ' + r.host + ':' + r.port + '（版本 ' + r.version + '，名字 ' + r.username + '）' + (lan ? '；本机地址 ' + lan : ''))
      }
      if (name === 'mc_players') {
        const r = await mcReq('/players', {}, 15000)
        if (!r.count) return textResult('现在只有我一个。')
        const lines = r.players.map((p) => (
          '- ' + p.name + '（' + (p.distance === null ? '看不到位置' : p.distance + ' 格') +
          (p.health !== null ? ' · 血 ' + p.health : '') +
          (p.held ? ' · 拿着 ' + p.held : '') + '）'
        )).join('\n')
        return textResult('世界里还有 ' + r.count + ' 个人：\n' + lines)
      }
      if (name === 'mc_tell') {
        const r = await mcReq('/tell', { player: args.player, text: args.text }, 20000)
        return textResult('跟 ' + r.to + ' 说过了。')
      }
      if (name === 'mc_team') {
        const action = String(args.action || 'info')
        const r = await mcReq('/team', { action, player: args.player }, 20000)
        if (action === 'set') return textResult('好，' + r.partner + ' 是我搭档。')
        if (action === 'clear') return textResult('搭档取消了。')
        if (!r.partner) return textResult('还没设搭档。')
        return textResult('搭档是 ' + r.partner + (r.online ? '，就在 ' + r.distance + ' 格外' : '，现在不在线'))
      }
      if (name === 'mc_give') {
        const r = await mcReq('/give', { player: args.player, item: args.item, count: args.count ?? 1 }, 90000)
        return textResult('给了 ' + r.to + ' ' + r.count + ' 个 ' + r.item + '。')
      }
      if (name === 'mc_guard') {
        const r = await mcReq('/guard', { player: args.player, seconds: args.seconds ?? 30 }, 150000)
        if (!r.ok) return textResult('没护成：' + r.error)
        return textResult('守了 ' + r.guard + ' 一会儿，打了 ' + r.killed + ' 下。')
      }
      if (name === 'mc_shoot') {
        const r = await mcReq('/shoot', { times: args.times ?? 3, range: args.range ?? 24 }, 60000)
        if (!r.fired) return textResult('没射出去：' + (r.hint || r.error || '手上没弓/没箭'))
        return textResult('射了 ' + r.fired + ' 箭，剩下 ' + r.arrows + ' 支箭。')
      }
      if (name === 'mc_home') {
        const action = String(args.action || 'info')
        const r = await mcReq('/home', { action }, 120000)
        if (action === 'set') return textResult('记住家了：' + r.home.x + ', ' + r.home.y + ', ' + r.home.z)
        if (action === 'go') return textResult('到家了，现在在 ' + Math.round(r.at.x) + ', ' + Math.round(r.at.y) + ', ' + Math.round(r.at.z))
        return textResult('家在 ' + r.home.x + ', ' + r.home.y + ', ' + r.home.z + '，离这里约 ' + r.distance + ' 格。')
      }
      if (name === 'mc_explore') {
        const r = await mcReq('/explore', { blocks: args.blocks ?? 32, direction: args.direction || 'auto' }, 90000)
        if (!r.ok) return textResult('没走成：' + r.error)
        return textResult('朝' + r.direction + '走了 ' + r.moved + ' 格，现在在 ' + r.to.x + ', ' + r.to.y + ', ' + r.to.z + '。')
      }
      if (name === 'mc_harvest') {
        const r = await mcReq('/harvest', { radius: args.radius ?? 6 }, 90000)
        if (!r.harvested) return textResult(r.hint || '没收到东西')
        const kinds = Object.entries(r.kinds || {}).map((kv) => kv[0] + '×' + kv[1]).join('、')
        return textResult('收了 ' + r.harvested + ' 株：' + kinds)
      }
      if (name === 'mc_till') {
        const r = await mcReq('/till', { count: args.count ?? 4, radius: args.radius ?? 4 }, 90000)
        return textResult(r.tilled ? '锄好了 ' + r.tilled + ' 块地。' : (r.hint || '没锄成'))
      }
      if (name === 'mc_use') {
        const body = {}
        if (args.x !== undefined && args.y !== undefined && args.z !== undefined) {
          body.x = Number(args.x); body.y = Number(args.y); body.z = Number(args.z)
        }
        const r = await mcReq('/use', body, 30000)
        return textResult('按了 ' + r.used + '（' + r.at.x + ', ' + r.at.y + ', ' + r.at.z + '）。')
      }
      if (name === 'mc_drop') {
        const r = await mcReq('/drop', { item: args.item, count: args.count ?? 1 }, 30000)
        return textResult('丢出去 ' + r.count + ' 个 ' + r.dropped + '（' + r.to + '）。')
      }
      if (name === 'mc_scan') {
        const s = await mcReq('/scan', { radius: args.radius }, 20000)
        const lines = []
        lines.push(`坐标：${s.pos.x}, ${s.pos.y}, ${s.pos.z} · 血 ${s.health}/20 · 饿 ${s.food}/20`)
        lines.push(`脚下是 ${s.underfoot || '空'}，头顶是 ${s.headspace || '空'}；${s.isDay ? '白天' : '晚上'}`)
        const blocks = Object.entries(s.blocks || {})
          .map(([k, v]) => `${k}（${v.dist} 格）`)
          .slice(0, 10)
        if (blocks.length) lines.push('附近有：' + blocks.join('、'))
        if ((s.unsafe || []).length) lines.push('⚠️ 旁边不安全：' + s.unsafe.join('、'))
        if ((s.holes || []).length) lines.push('⚠️ 脚下有坑：' + s.holes.join('、'))
        const hs = (s.hostiles || []).map((h) => `${h.name}（${h.dist} 格）`)
        lines.push(hs.length ? '⚠️ 有敌人：' + hs.join('、') : '附近没有敌人')
        if ((s.items || []).length) lines.push(`地上有 ${s.items.length} 个掉落物`)
        if ((s.players || []).length) lines.push('旁边的玩家：' + s.players.join('、'))
        return textResult(lines.join('\n'))
      }
      if (name === 'mc_craft') {
        const r = await mcReq('/craft', { item: args.item, count: args.count }, 60000)
        return textResult(`合成了 ${r.crafted}×${r.count}，背包里现在 ${r.inventory} 个。`)
      }
      if (name === 'mc_sleep') {
        const r = await mcReq('/sleep', {}, 90000)
        return textResult(`睡下了（床在 ${r.sleptAt.x}, ${r.sleptAt.y}, ${r.sleptAt.z}）。`)
      }
      if (name === 'mc_attack') {
        const r = await mcReq('/attack', { times: args.times }, 60000)
        return textResult(`打了 ${r.attacked}，现在血 ${r.health}/20。`)
      }
      if (name === 'mc_flee') {
        const r = await mcReq('/flee', { distance: args.distance }, 60000)
        return textResult(`从 ${r.fledFrom} 跑开了，现在到 ${r.to}。`)
      }
      if (name === 'mc_chest') {
        const r = await mcReq('/chest', { action: args.action || 'list', items: args.items || [] }, 45000)
        if (r.action === undefined) {
          const inside = Object.entries(r.chest || {}).map(([k, v]) => `${k}×${v}`).join('、')
          return textResult('箱子里有：' + (inside || '空的'))
        }
        const done = (r.done || []).map((d) => d.ok ? `${d.name}×${d.count}` : `${d.name}（失败：${d.reason}）`)
        return textResult((r.action === 'put' ? '放进去了：' : '拿出来了：') + (done.join('、') || '没动'))
      }
    if (name === 'mc_screenshot') { // [localpatch:mc-vision] 真·视觉：截 Minecraft 窗口
      const shotDir = path.join(HERE_DIR, '..', '..', 'imports')
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const outFile = path.join(shotDir, 'mc-shot-' + stamp + '.png')
      const shotScript = path.join(HERE_DIR, 'mc-shot.ps1')
      const cap = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', shotScript, '-Out', outFile], { encoding: 'utf8', timeout: 30000 })
      if (cap.status !== 0 || !existsSync(outFile)) {
        return textResult('没截到：' + String(cap.stderr || cap.stdout || '').trim().slice(0, 200), true)
      }
      const buf = readFileSync(outFile)
      return {
        content: [
          { type: 'image', data: buf.toString('base64'), mimeType: 'image/png' },
          { type: 'text', text: '这是当前 Minecraft 窗口的画面（' + String(cap.stdout || '').trim() + '）。看到什么按看到的说，看不清就说看不清。' },
        ],
      }
    }
    if (name === 'mc_make') { // [localpatch:mc-vision]
      const r = await mcReq('/make', { item: args.item, count: args.count }, 120000)
      const steps = (r.steps || []).join(' → ')
      return textResult('做好了 ' + r.item + '（背包现在 ' + r.count + ' 个）' + (steps ? '，经过：' + steps : ''))
    }
    if (name === 'mc_fish') { // [localpatch:mc-vision]
      const r = await mcReq('/fish', { times: args.times }, 240000)
      const lines = (r.caught || []).map((c) => '第 ' + c.k + ' 次：' + (c.res === 'ok' ? '钓到' + (c.gained > 0 ? '（+' + c.gained + '）' : '（没进包，可能是垃圾）') : c.res))
      return textResult(lines.join('\n') || '没钓成')
    }
    if (name === 'mc_plant') { // [localpatch:mc-vision]
      const r = await mcReq('/plant', { crop: args.crop }, 120000)
      return textResult('种了 ' + r.planted + ' 块地（' + r.crop + '，附近共有 ' + r.plots + ' 块空耕地）')
    }
    if (name === 'mc_trade') { // [localpatch:mc-vision]
      const r = await mcReq('/trade', { action: args.action || 'list', index: args.index, count: args.count }, 60000)
      if (r.trades) {
        return textResult((r.trades.length ? r.trades.map((t) => '#' + t.index + ' ' + t.give + ' → ' + t.get + '（' + t.uses + '）').join('\n') : '这个村民没有交易'), false)
      }
      return textResult('换了 ' + (r.traded ? r.traded.count : 0) + ' 次（第 ' + (r.traded ? r.traded.index : 0) + ' 项）')
    }
  if (name === 'mc_fill') {
    const r = await mcReq('/fill', { block: args.block, from: args.from, to: args.to, mode: args.mode, max: args.max }, 180000)
    return textResult('铺好了：放了 ' + r.placed + ' 块，跳过 ' + r.skipped + ' 块（剩 ' + r.left + ' 块材料）' + (r.failed ? '，失败 ' + r.failed + ' 次' : ''))
  }
  if (name === 'mc_build') {
    const r = await mcReq('/build', { template: args.template, at: args.at, size: args.size, block: args.block }, 240000)
    if (r.parts) return textResult('盖好了：' + args.template + '（每段放了 ' + r.parts.join(' / ') + ' 块）位置 ' + JSON.stringify(r.position))
    return textResult('盖好了：' + args.template + '，放了 ' + r.placed + ' 块（跳过 ' + r.skipped + '）')
  }
  if (name === 'mc_cook') {
    const r = await mcReq('/cook', { item: args.item, count: args.count, fuel: args.fuel }, 180000)
    return textResult('烧好了：' + r.cooked + ' ×' + r.count + (r.count < r.expected ? '（只烧出 ' + r.count + '/' + r.expected + '）' : ''))
  }
  if (name === 'mc_equip') {
    const r = await mcReq('/equip', { item: args.item }, 30000)
    return textResult('已装备：' + r.equipped + ' → ' + r.to)
  }
  if (name === 'mc_status') {
        const s = await mcReq('/status', null, 15000)
        if (!s.spawned) return textResult(`我现在不在世界里（连接=${s.connected ? '在' : '断'}）${s.lastError ? '：' + s.lastError : ''}。`)
        const inv = Object.entries(s.inventory || {}).map(([k, v]) => `${k}×${v}`).join('、') || '空'
        const nearby = (s.nearbyEntities || []).length ? s.nearbyEntities.join('、') : '没有别的生物'
        return textResult([
          `坐标：${s.pos.x}, ${s.pos.y}, ${s.pos.z}`,
          `血量 ${s.health ?? '?'} / 饥饿 ${s.food ?? '?'}`,
          `世界里的玩家：${(s.players || []).length ? s.players.join('、') : '只有我'}`,
          `附近：${nearby}`,
          `背包：${inv}`,
        ].join('\n'))
      }
      if (name === 'mc_say') {
        const r = await mcReq('/say', { text: String(args.text ?? '') }, 15000)
        // [localpatch:mc-voice] 游戏里说完，本机喇叭也放一遍（state\mc-voice-off.flag 可关）
        try {
          const said = String(r.said ?? args.text ?? '')
          if (said) {
            spawn(process.execPath, [path.join(HERE_DIR, '..', 'mc-voice', 'speak-local.mjs'), '--text', said], {
              cwd: process.cwd(), windowsHide: true, detached: true, stdio: 'ignore',
            }).unref()
          }
        } catch { /* 播不出来不影响游戏里已经说出去的话 */ }
        return textResult(`说了：「${r.said}」`)
      }
      if (name === 'mc_go') {
        const r = await mcReq('/goto', { player: args.player, x: args.x, y: args.y, z: args.z, range: args.range }, 120000)
        return textResult(`到了：${r.arrived}`)
      }
      if (name === 'mc_follow') {
        const r = await mcReq('/follow', { player: args.player }, 15000)
        return textResult(`跟着 ${r.following} 走。`)
      }
      if (name === 'mc_stop') {
        await mcReq('/stop', {}, 15000)
        return textResult('停下了。')
      }
      if (name === 'mc_collect') {
        const r = await mcReq('/collect', { block: args.block || 'oak_log', max: args.max, radius: args.radius }, 180000)
        return textResult(r.dugCount ? `采了 ${r.dugCount} 个 ${r.block}（${r.positions.join('；')}）` : `附近没找到 ${r.block}。`)
      }
      if (name === 'mc_dig') {
        const r = await mcReq('/dig', { block: args.block, x: args.x, y: args.y, z: args.z }, 60000)
        return textResult(`挖掉了 ${r.dug}（${r.at}）。`)
      }
      if (name === 'mc_place') {
        const r = await mcReq('/place', { item: args.item, x: args.x, y: args.y, z: args.z }, 30000)
        return textResult(`在 ${r.at} 放了 ${r.placed}。`)
      }
      if (name === 'mc_look') {
        await mcReq('/look', { player: args.player, x: args.x, y: args.y, z: args.z }, 15000)
        return textResult('转头看过去了。')
      }
      if (name === 'mc_eat') {
        const r = await mcReq('/eat', {}, 30000)
        return textResult(`吃了 ${r.ate}。`)
      }
      if (name === 'mc_inventory') {
        const r = await mcReq('/inventory', {}, 15000)
        const inv = Object.entries(r.inventory || {}).map(([k, v]) => `${k}×${v}`)
        return textResult(inv.length ? `背包：${inv.join('、')}` : '背包是空的。')
      }
      return textResult(`未知的 Minecraft 动作：${name}`, true)
    } catch (e) {
      const msg = e?.name === 'AbortError' ? '这个动作超时了（可能路太难走）' : (e?.message || String(e))
      return { isError: true, content: [{ type: 'text', text: `Minecraft：${msg}` }] }
    }
  }
  // [localpatch:mc-tools] END
  if (name === 'leaf_top') {
    const limit = Math.max(1, Math.min(20, Number(args.limit) || 6))
    const rows = leafRank(limit)
    if (!rows.length) return textResult('叶还很稀：还没有哪条规则或能力被真正用起来。')
    const lines = rows.map((r, i) => `${i + 1}. ${r.label} · 用了 ${r.n} 次 · ${humanAge(r.lastAt)} → 权重 ${r.score.toFixed(1)}`)
    return textResult(`最近的叶（用得多的排前面，越久不用权重越低）：\n${lines.join('\n')}`)
  }
  if (name === 'qq_add_friend') {
    const uin = String(args.uin ?? '').trim()
    if (!/^\d{5,12}$/.test(uin)) return { isError: true, content: [{ type: 'text', text: 'QQ 号不对：要纯数字的号码。' }] }
    const used = addFriendTodayCount()
    if (used >= 2) return { isError: true, content: [{ type: 'text', text: '今天已经向你主人发过两次加好友确认了，太频繁了，明天再说。' }] }
    const note = String(args.note ?? '').slice(0, 40) || '想认识一下'
    const nick = String(args.nick ?? '').slice(0, 20)
    const r = askAddPopup({ uin, note, nick })
    if (r.choice !== 'approve') {
      return { content: [{ type: 'text', text: '主人这次没同意（或者没看到卡片）。别追问，也别换个号码再试。' }] }
    }
    addFriendBump()
    const l = launchQQAddContact(uin)
    logLine('add-friend: 主人同意加 ' + uin + '（今天第 ' + (used + 1) + ' 次）launch=' + l.ok)
    return { content: [{ type: 'text', text: '主人同意啦。QQ 已经被叫到前台，号码（' + uin + '）也复制到剪贴板了——他点一下「加好友」就发出去了。' }] }
  }
  if (name === 'qq_join_group') {
    const gid = String(args.group_id ?? '').trim()
    if (!/^\d{5,12}$/.test(gid)) return { isError: true, content: [{ type: 'text', text: '群号不对：要纯数字。' }] }
    const used = joinGroupTodayCount()
    if (used >= 1) return { isError: true, content: [{ type: 'text', text: '今天已经向你主人提过一次加群了，明天再说。' }] }
    const note = String(args.note ?? '').slice(0, 40) || '想进这个群看看'
    const gname = String(args.name ?? '').slice(0, 20)
    const r = askJoinGroupPopup({ groupId: gid, name: gname, note })
    if (r.choice !== 'approve') {
      return { content: [{ type: 'text', text: '主人这次没同意（或者没看到卡片）。别追问，也别自己试别的群。' }] }
    }
    joinGroupBump()
    const l = launchQQSearchGroup(gid)
    logLine('join-group: 主人同意加群 ' + gid + ' launch=' + l.ok)
    return { content: [{ type: 'text', text: '主人同意啦。群号（' + gid + '）已复制到剪贴板，QQ 也叫到前台了——他搜一下这个群点「加入」就成。' }] }
  }
  if (name === 'qq_remind') {
    try {
      const it = createReminder({
        when: args.when,
        text: args.text,
        owner: args.owner === true,
        key: args.key,
      })
      const when = new Date(it.at).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
      return textResult(`提醒设好了：${when} · ${it.text}${it.owner ? '（到点会提醒主人）' : '（到点会叫你）'} · id=${it.id}`)
    } catch (err) {
      return textResult(String(err?.message ?? err), true)
    }
  }

  if (name === 'qq_reminders') {
    if (args.cancel) {
      const it = cancelReminder(args.cancel)
      if (!it) return textResult(`没找到 id=${args.cancel} 的提醒`, true)
      return textResult(`已取消：${it.text}`)
    }
    const items = listReminders({ includeFired: args.all === true })
    if (!items.length) return textResult('现在没有待办的提醒。要设一条就用 qq_remind。')
    const lines = items.map((x, i) => {
      const t = new Date(x.at).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
      return `${i + 1}. ${t} · ${x.text}${x.owner ? '（提醒主人）' : ''} · id=${x.id}`
    })
    return textResult(`共 ${items.length} 条：\n` + lines.join('\n'))
  }

  // [localpatch:qq-remember]
  if (name === 'qq_remember') {
    const text = String(args.text ?? '').trim()
    if (!text) return textResult('要记什么？text 不能空。', true)
    const argv = [
      'C:\\Users\\Muxi\\.dsh\\surfcore\\scripts\\memory\\remember.mjs',
      '--text', text.slice(0, 600),
      '--importance', String(Math.min(100, Math.max(60, Number(args.importance) || 88))),
    ]
    if (args.title) argv.push('--title', String(args.title).slice(0, 60))
    if (args.why) argv.push('--why', String(args.why).slice(0, 40))
    const out = spawnSync('C:\\Program Files\\nodejs\\node.exe', argv, { encoding: 'utf8', timeout: 60000 })
    let info = null
    try { info = JSON.parse(out.stdout || '{}') } catch {}
    if (out.status !== 0 || !info?.ok) {
      const msg = String(out.stderr || out.stdout || '').trim().slice(0, 200)
      return textResult(`这次没记下来：${msg || '未知原因'}`, true)
    }
    if (info.added === false) {
      return textResult(`这条以前记过（${info.id ?? '-'}），刚把「最近想起」的时间刷新了。`)
    }
    return textResult(`记住了：${info.title}（id=${info.id} · 重要度 ${info.importance} · ${info.clarity}${info.pinned ? ' · 长期' : ''}）。以后再想起来会更清晰，不会掉进模糊里。`)
  }

  if (name === 'qq_send_image') {
    const { buf, name: fileName } = await readImageBuffer(args, { scope: imageScopeFor(args.key) })
    const sent = await sendImage({ key: args.key, buf, resize: args.resize, replyToMessageId: args.replyToMessageId, atUserId: args.atUserId })
    return textResult(`已发送图片 ${fileName} → ${sent.kind}:${sent.id}（${(sent.bytes / 1024).toFixed(0)}KB，${sent.note}）${sent.messageId ? ` messageId=${sent.messageId}` : ''}`)
  }

  if (name === 'qq_list_memes') {
    const { store } = memeStore()
    const limit = Math.max(1, Math.min(20, Number(args.limit) || 8))
    let rows = []
    if (args.tag || args.query) {
      const res = args.tag && !args.query
        ? store.sampleMood(args.tag, null, limit)
        : store.search(String(args.query || args.tag || ''), limit, args.tag || null)
      rows = res?.memes || []
    } else {
      rows = store.rows.slice(0, limit)
    }
    if (!rows.length) return textResult(`图库里没搜到匹配的表情（可用的情绪分类：${(moodNames() || []).join(' / ')}）`)
    const own = searchLib(String(args.query || ''), Math.min(limit, 5))
    const list = rows.map((row, i) => {
      let abs = ''
      try { abs = toAbsPath(store, row) } catch { abs = '(路径失效)' }
      return `${i + 1}. ${describeRow(row)}\n   path: ${abs}`
    }).concat(own.map((it, i) => `${rows.length + i + 1}. [本库] [${it.tag}] ${it.caption || '(没有描述)'}${it.keywords ? ` · ${it.keywords}` : ''}\n   path: ${libItemPath(it)}`))
    return textResult(`图库候选 ${list.length} 张（这些还没发出去，选定后用 qq_send_image 发）：\n${list.join('\n')}`)
  }

  if (name === 'qq_send_meme') {
    const { store, settings } = memeStore()
    // 直接按本库 id 发
    if (args.id) {
      const it = searchLib(String(args.id), 1)[0] || (searchLib('', 200).find((x) => x.id === String(args.id)))
      if (!it) return textResult(`本库里没有 id=${args.id} 的图`, true)
      const { buf } = await readImageBuffer({ path: libItemPath(it) }, { trusted: true })
      const edge = args.resize === undefined ? DEFAULT_MEME_EDGE : args.resize
      const sent = await sendImage({ key: args.key, buf, resize: edge, replyToMessageId: args.replyToMessageId, atUserId: args.atUserId })
      return textResult(`已发送本库表情 ${it.id}（${it.caption || it.tag}）→ ${sent.kind}:${sent.id}（${(sent.bytes / 1024).toFixed(0)}KB，${sent.note}）`)
    }
    let rows = []
    if (args.query) {
      rows = store.search(String(args.query), 6, args.tag || null)?.memes || []
    } else if (args.tag) {
      rows = store.sampleMood(args.tag, null, 6)?.memes || []
    } else {
      const tags = moodNames() || []
      const randomTag = tags[Math.floor(Math.random() * tags.length)]
      rows = store.sampleMood(randomTag, null, 6)?.memes || []
    }
    // 自带图库没有合适的，就翻自己的收藏
    if (!rows.length) {
      const own = searchLib(String(args.query || ''), 6).filter((it) => !args.tag || it.tag === args.tag)
      const pick = own.length ? own[Math.floor(Math.random() * own.length)] : null
      if (pick) {
        const { buf } = await readImageBuffer({ path: libItemPath(pick) }, { trusted: true })
        const edge = args.resize === undefined ? DEFAULT_MEME_EDGE : args.resize
        const sent = await sendImage({ key: args.key, buf, resize: edge, replyToMessageId: args.replyToMessageId, atUserId: args.atUserId })
        return textResult(`已发送本库表情 ${pick.id}（${pick.caption || pick.tag}）→ ${sent.kind}:${sent.id}（${(sent.bytes / 1024).toFixed(0)}KB，${sent.note}）`)
      }
    }
    if (!rows.length) return textResult(`没找到匹配的表情，没发（可用分类：${(moodNames() || []).join(' / ')}）`, true)
    const row = rows[Math.floor(Math.random() * rows.length)]
    const abs = toAbsPath(store, row)
    const defaultEdge = settings.qqSendResize === true ? Number(settings.qqSendEdge) || DEFAULT_MEME_EDGE : DEFAULT_MEME_EDGE
    const edge = args.resize === undefined ? defaultEdge : args.resize
    const { buf } = await readImageBuffer({ path: abs }, { trusted: true })
    const sent = await sendImage({ key: args.key, buf, resize: edge, replyToMessageId: args.replyToMessageId, atUserId: args.atUserId })
    return textResult(`已发送表情 ${describeRow(row)} → ${sent.kind}:${sent.id}（${(sent.bytes / 1024).toFixed(0)}KB，${sent.note}）`)
  }

  if (name === 'qq_list_friends') {
    const friends = await listFriends()
    const q = String(args.query || '').trim().toLowerCase()
    const limit = Math.max(1, Math.min(200, Number(args.limit) || 50))
    let rows = friends
    if (q) {
      rows = rows.filter((f) => [f.user_id, f.nickname, f.remark].some((v) => String(v || '').toLowerCase().includes(q)))
    }
    if (!rows.length) {
      return textResult(q ? `没有匹配「${args.query}」的好友（好友总数 ${friends.length}）` : '好友列表是空的')
    }
    const cfg = surfcoreConfig()
    const allowed = new Set((Array.isArray(cfg.allow?.private) ? cfg.allow.private : []).map((x) => String(x).trim()))
    const lines = rows.slice(0, limit).map((f, i) => {
      const name = f.remark ? `${f.remark}（昵称 ${f.nickname || '—'}）` : (f.nickname || '—')
      const flag = allowed.has(String(f.user_id)) ? ' · 白名单内，可以私聊' : ' · 不在白名单，收不到她的回复'
      return `${i + 1}. ${name} · QQ ${f.user_id}${flag}`
    })
    return textResult(`好友共 ${friends.length} 个${rows.length !== friends.length ? `，匹配 ${rows.length} 个` : ''}（共显示 ${Math.min(rows.length, limit)} 条）：\n${lines.join('\n')}`)
  }

  if (name === 'qq_send_like') {
    const uin = resolveUin(args)
    if (!uin) return textResult('需要告诉我给谁点赞：传 user_id（QQ 号）或 key（"private:QQ号"）', true)
    const times = Math.max(1, Math.min(10, Math.round(Number(args.times) || 1)))
    await oneBotAction('send_like', { user_id: Number(uin), times })
    return textResult(`已给 QQ ${uin} 点了 ${times} 个赞${times >= 10 ? '（到今天的上限了，再点 QQ 也不会加）' : ''}`)
  }

  if (name === 'qq_get_likes') {
    let uin = resolveUin(args)
    const login = await oneBotAction('get_login_info', {}).catch(() => null)
    const selfUin = String(login?.user_id ?? '')
    if (!uin) uin = selfUin
    if (!uin) return textResult('需要告诉我查谁的点赞：传 user_id（QQ 号）或 key（"private:QQ号"）', true)
    const count = Math.max(1, Math.min(50, Math.round(Number(args.count) || 5)))
    const res = await oneBotAction('get_profile_like', { user_id: Number(uin), start: 0, count })
    const info = res?.data ?? res ?? {}
    const fav = info.favoriteInfo ?? {}
    const vote = info.voteInfo ?? {}
    const favList = Array.isArray(fav.userInfos) ? fav.userInfos : []
    const voteList = Array.isArray(vote.userInfos) ? vote.userInfos : []
    const favSum = favList.reduce((s, x) => s + (Number(x.count) || 0), 0)
    const favTotal = Math.max(Number(fav.total_count) || 0, favSum)
    const favToday = Number(fav.today_count) || 0
    const voteTotal = Math.max(Number(vote.total_count) || 0, voteList.reduce((s, x) => s + (Number(x.count) || 0), 0))
    const voteToday = Number(vote.new_count) || 0
    const isSelf = String(uin) === selfUin
    const top = favList
      .filter((x) => Number(x.count) > 0)
      .sort((x, y) => (Number(y.latestTime) || 0) - (Number(x.latestTime) || 0))
      .slice(0, count)
    const names = new Map()
    for (const p of top.slice(0, 5)) {
      const id = String(p.uin ?? '')
      if (!id) continue
      try {
        const s = await oneBotAction('get_stranger_info', { user_id: Number(id), no_cache: true })
        if (s?.nickname) names.set(id, s.nickname)
      } catch {}
    }
    const lines = []
    const head = isSelf ? '你的名片赞' : `QQ ${uin} 的名片赞`
    lines.push(`${head}：累计 ${favTotal} 个赞${favToday > 0 ? `（QQ 记今日 +${favToday}）` : ''}`)
    if (top.length) {
      lines.push('最近赞过你的人：')
      for (const p of top) {
        const id = String(p.uin ?? '')
        const nm = names.get(id) || p.nick || ''
        const c = Number(p.count) || 0
        const when = Number(p.latestTime) ? ` · 最近 ${new Date(Number(p.latestTime) * 1000).toLocaleDateString('zh-CN')}` : ''
        lines.push(` · ${nm ? `${nm}（${id}）` : id} · 累计 ${c} 次${when}`)
      }
    } else {
      lines.push(isSelf ? '（还没有人给你点过赞）' : '（最近没有人赞过 TA）')
    }
    if (isSelf) {
      lines.push(`你给别人的赞：累计 ${voteTotal} 个（QQ 每次最多给同一个人点 10 个）`)
    }
    return textResult(lines.join('\n'))
  }
if (name === 'qq_person_info') {
    // [localpatch:person-info] [localpatch:person-info-age]
    let uin = resolveUin(args)
    const wantName = String(args.name ?? '').trim()
    if (!uin && wantName) {
      const friends = await oneBotAction('get_friend_list', {}).catch(() => null)
      const list = Array.isArray(friends) ? friends : (friends?.data ?? [])
      const hit = list.find((f) => {
        const remark = String(f?.remark ?? '').trim()
        const nick = String(f?.nickname ?? '').trim()
        return remark === wantName || nick === wantName || remark.includes(wantName) || nick.includes(wantName)
      })
      if (hit?.user_id) uin = String(hit.user_id)
    }
    if (!uin) return textResult('要告诉我查谁：QQ 号（user_id）、会话 key，或者好友备注/昵称（name）', true)
    const login = await oneBotAction('get_login_info', {}).catch(() => null)
    const selfUin = String(login?.user_id ?? '')
    let detail = null
    try { detail = await oneBotAction('get_stranger_info', { user_id: Number(uin), no_cache: true }) } catch { detail = null }
    const nick = String(detail?.nickname ?? '').trim() || '（没拿到）'
    const sign = String(detail?.longNick ?? detail?.long_nick ?? '').trim()
    const sex = String(detail?.sex ?? detail?.gender ?? '').toLowerCase()
    const sexText = sex === 'male' ? '男' : sex === 'female' ? '女' : '（资料里没写 / 保密）'
    const ageRaw = Number(detail?.age)
    const age = Number.isFinite(ageRaw) && ageRaw > 0 && ageRaw < 120 ? Math.round(ageRaw) : 0
    const by = Number(detail?.birthday_year)
    const bm = Number(detail?.birthday_month)
    const bd = Number(detail?.birthday_day)
    const birthday = Number.isFinite(by) && by > 1900
      ? `${by}-${String(Number.isFinite(bm) ? bm : 0).padStart(2, '0')}-${String(Number.isFinite(bd) ? bd : 0).padStart(2, '0')}`
      : ''
    const area = [detail?.province, detail?.city].filter(Boolean).join(' ')
    let call = '不加称呼，直接叫名字，别猜'
    if (uin !== selfUin) {
      const elder = sex === 'male' ? '哥' : sex === 'female' ? '姐' : ''
      const younger = sex === 'male' ? '弟' : sex === 'female' ? '妹' : ''
      if (age >= 20 && elder) call = `年纪明显比你大，可以叫「${elder}」`
      else if (age > 0 && age < 18 && younger) call = `资料年龄 ${age}，看得出比你小，可以叫「${younger}」`
      else if (age > 0 && elder) call = `年龄 ${age}，年纪说不准，用「${elder}」比「${younger}」稳`
      else if (elder) call = `资料里没写年龄，只按性别用「${elder}」，不猜「${younger}」`
    }
    const lines = [
      `QQ ${uin}${uin === selfUin ? '（是你自己）' : ''}`,
      `昵称：${nick}`,
      `签名：${sign || '（空）'}`,
      `性别：${sexText}`,
    ]
    if (age > 0) lines.push(`年龄：${age}${birthday ? `（生日 ${birthday}）` : ''}`)
    else if (birthday) lines.push(`生日：${birthday}（没给年龄，可自己算）`)
    if (area) lines.push(`地区：${area}`)
    if (Number(detail?.qq_level ?? detail?.level) > 0) lines.push(`QQ 等级：${detail?.qq_level ?? detail?.level}`)
    if (uin !== selfUin) await mergeProfile(uin, { sex, age, birthday })

    if (uin !== selfUin) lines.push(`称呼参考：${call}`)
    return textResult(lines.join('\n'))
  }

  if (name === 'qq_get_profile') {
    const login = await oneBotAction('get_login_info', {})
    const uin = String(login?.user_id ?? '')
    let detail = null
    try { detail = await oneBotAction('get_stranger_info', { user_id: Number(uin), no_cache: true }) } catch { detail = null }
    const nickname = detail?.nickname ?? login?.nickname ?? '—'
    const sign = detail?.longNick ?? detail?.long_nick ?? ''
    const sex = detail?.sex ?? detail?.gender ?? ''
    const sexText = sex === 'male' ? '男' : sex === 'female' ? '女' : '（QQ 没给）'
    return textResult([
      `QQ ${uin}`,
      `昵称：${nickname}`,
      `签名：${sign ? sign : '（空）'}`,
      `性别：${sexText}`,
    ].join('\n'))
  }

  if (name === 'qq_set_profile') {
    const wantNick = typeof args.nickname === 'string' ? args.nickname.trim() : ''
    const wantSign = typeof args.signature === 'string' ? args.signature.trim() : ''
    const wantGender = normalizeGender(args.gender)
    if (!wantNick && args.signature === undefined && !wantGender) {
      return textResult('要改什么？给我 nickname / signature / gender，一个就行', true)
    }
    if (wantNick.length > 24) return textResult(`昵称太长（${wantNick.length} 字），QQ 限 24 个字符，短一点`, true)
    if (wantSign.length > 50) return textResult(`签名太长（${wantSign.length} 字），短一点更像话`, true)
    const done = []
    if (wantNick) {
      await oneBotAction('set_qq_profile', { nickname: wantNick })
      done.push(`昵称 → ${wantNick}`)
    }
    if (args.signature !== undefined) {
      await oneBotAction('set_self_longnick', { longNick: wantSign })
      done.push(wantSign ? `签名 → ${wantSign}` : '签名已清空')
    }
    if (wantGender) {
      await oneBotAction('set_qq_profile', { sex: wantGender === 'female' ? 2 : 1 })
      done.push(`性别 → ${wantGender === 'female' ? '女' : '男'}`)
    }
    let back = ''
    try {
      await new Promise((r) => setTimeout(r, 1800))
      const login = await oneBotAction('get_login_info', {})
      const detail = await oneBotAction('get_stranger_info', { user_id: Number(login?.user_id ?? 0), no_cache: true })
      const sexText = detail?.sex === 'male' ? '男' : detail?.sex === 'female' ? '女' : ''
      back = `\n现在名片上：${detail?.nickname ?? '—'}${detail?.longNick ? ` · ${detail.longNick}` : ''}${sexText ? ` · ${sexText}` : ''}`
    } catch {}
    return textResult(`${done.join('；')}${back}`)
  }

  if (name === 'bili_get_profile') {
    const p = await biliGetProfile()
    return textResult([
      `B站 ${p.mid}`,
      `昵称：${p.uname || '—'}`,
      `签名：${p.sign ? p.sign : '（空）'}`,
      `性别：${p.sex || '（未设置）'}`,
      p.approved === false ? '（这个号还没实名认证，B站可能不放行改资料）' : '',
    ].filter(Boolean).join('\n'))
  }

  if (name === 'bili_set_profile') {
    const wantNick = typeof args.nickname === 'string' ? args.nickname.trim() : ''
    const wantSign = typeof args.signature === 'string' ? args.signature.trim() : ''
    const wantGender = normalizeGender(args.gender)
    if (!wantNick && args.signature === undefined && !wantGender) {
      return textResult('要改什么？给我 nickname / signature / gender，一个就行', true)
    }
    if (wantNick && (wantNick.length < 2 || wantNick.length > 16)) {
      return textResult(`B站昵称要 2~16 个字（现在 ${wantNick.length} 个），短一点或长一点都试试`, true)
    }
    if (wantSign.length > 50) return textResult(`签名太长（${wantSign.length} 字），B站限 50 个，短一点`, true)
    const before = await biliGetProfile()
    const curSex = before.sex === '女' ? '2' : before.sex === '男' ? '1' : '0'
    const notes = []
    if (wantNick) {
      const r = await biliUpdateProfile({ uname: wantNick, usersex: curSex })
      notes.push(r.code === 0 ? '昵称已提交' : `昵称被拒：${r.message || r.code}`)
    }
    if (args.signature !== undefined) {
      const r = await biliUpdateSign(wantSign)
      notes.push(r.code === 0 ? '签名已提交' : `签名被拒：${r.message || r.code}`)
    }
    if (wantGender) {
      const r = await biliUpdateProfile({ uname: before.uname, usersex: wantGender === 'female' ? '2' : '1' })
      notes.push(r.code === 0 ? '性别已提交' : `性别被拒：${r.message || r.code}`)
    }
    await new Promise((r) => setTimeout(r, 2600))
    const after = await biliGetProfile()
    const changed = []
    if (wantNick && after.uname === wantNick) changed.push(`昵称 → ${wantNick}`)
    if (args.signature !== undefined && (after.sign || '') === wantSign) changed.push(wantSign ? `签名 → ${wantSign}` : '签名已清空')
    if (wantGender && after.sex === (wantGender === 'female' ? '女' : '男')) changed.push(`性别 → ${after.sex}`)
    const head = notes.join('；')
    const card = `现在名片：${after.uname} · ${after.sex || '—'} · ${after.sign || '（空签名）'}`
    if (changed.length) return textResult(`${head}；${changed.join('；')}\n${card}`)
    const blockers = notes.filter((n) => n.includes('被拒')).map((n) => n.replace(/^\S+?被拒：/, ''))
    const why = blockers.length
      ? `\nB站 那边没放行：${blockers.join(' / ')}（读回来还是 ${after.uname} · ${after.sex || '—'} · ${after.sign || '空签名'}）。`
      : `\nB站 回了成功，但读回来没变（${after.uname} · ${after.sex || '—'} · ${after.sign || '空签名'}）——多半是刚改过资料、还在审核里，或这个号权限没开。`
    return textResult(`${head}${why}`, true)
  }

  if (name === 'bili_relations') {
    const kind = ['followings', 'followers', 'friends'].includes(String(args.kind)) ? String(args.kind) : 'followings'
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50)
    const page = Math.max(Number(args.page) || 1, 1)
    const me = await biliGetProfile()
    const stat = await biliRelationStat(me.mid)
    const wantFriends = kind === 'friends'
    const rl = await biliRelationList({ kind: wantFriends ? 'followings' : kind, page, limit: wantFriends ? 50 : limit, mid: me.mid })
    const rows = wantFriends ? rl.list.filter((u) => u.mutual) : rl.list
    const title = wantFriends ? '好友（互关）' : kind === 'followers' ? '粉丝' : '关注'
    const head = [
      `B站 ${me.mid}（${me.uname || '—'}）`,
      `关注 ${stat.following} · 粉丝 ${stat.followers}${wantFriends ? ` · 本页互关 ${rows.length}` : ''}`,
    ]
    if (!rows.length) {
      head.push(wantFriends ? '现在还没有互关的人（有人关注你、你也回关之后才会出现）' : `${title}列表是空的`)
      return textResult(head.join('\n'))
    }
    const lines = rows.map((u) => {
      const bits = [`· ${u.uname || '（无名）'}（mid ${u.mid}）`]
      if (wantFriends || u.mutual) bits.push('互关')
      if (u.sign) bits.push(u.sign.length > 40 ? `${u.sign.slice(0, 40)}…` : u.sign)
      return bits.join(' · ')
    })
    const more = wantFriends
      ? '（只看最近 50 个关注里的互关）'
      : rl.total > page * limit ? `（共 ${rl.total} 个，第 ${page} 页只列了 ${rows.length} 个）` : ''
    return textResult([...head, `${title}${more}：`, ...lines].join('\n'))
  }

  if (name === 'bili_search_user') {
    const keyword = String(args.keyword ?? '').trim()
    if (!keyword) return textResult('要搜谁？给我一个昵称或关键词', true)
    const list = await biliSearchUser(keyword, args.limit)
    if (!list.length) return textResult(`没搜到「${keyword}」这个人，换个词试试（B站 搜人只按昵称匹配）`)
    const lines = list.map((u) => {
      const bits = [`· ${u.uname || '（无名）'}（mid ${u.mid}）`]
      if (u.fans != null) bits.push(`粉丝 ${u.fans}`)
      if (u.sign) bits.push(u.sign.length > 40 ? `${u.sign.slice(0, 40)}…` : u.sign)
      return bits.join(' · ')
    })
    return textResult([`搜「${keyword}」找到 ${list.length} 个：`, ...lines, '（想关注就把 mid 传给 bili_follow）'].join('\n'))
  }

  if (name === 'bili_follow') {
    const fid = String(args.mid ?? '').replace(/\D/g, '')
    if (!fid) return textResult('要关注谁？给我对方的 mid（可先用 bili_search_user 按昵称搜）', true)
    const action = String(args.action || 'follow') === 'unfollow' ? 'unfollow' : 'follow'
    const r = await biliModifyRelation({ fid, act: action === 'unfollow' ? 2 : 1 })
    if (r.code !== 0) {
      const hint = r.code === 22014 ? '（B站 不让关注这个人：可能是对方设置了限制，或被判定为异常操作）' : ''
      return textResult(`${action === 'unfollow' ? '取关' : '关注'}失败：${r.message || r.code}${hint}`, true)
    }
    await new Promise((res) => setTimeout(res, 1200))
    let uname = ''
    let attribute = 0
    try {
      const rel = await biliFetch(`https://api.bilibili.com/x/relation?fid=${fid}&_=${Date.now()}`, {
        headers: { referer: `https://space.bilibili.com/${fid}` },
      })
      attribute = Number(rel?.data?.attribute ?? 0)
      const card = await biliFetch(`https://api.bilibili.com/x/web-interface/card?mid=${fid}&photo=false`, {
        headers: { referer: `https://space.bilibili.com/${fid}` },
      })
      uname = String(card?.data?.card?.name ?? '')
    } catch { /* 名字拿不到不影响结论 */ }
    const label = attribute === 6 ? '互关（对方也关注你）' : attribute === 2 ? '已关注' : attribute === 128 ? '已拉黑' : '未关注'
    const who = uname ? `${uname}（mid ${fid}）` : `mid ${fid}`
    const ok = action === 'follow' ? attribute === 2 || attribute === 6 : attribute === 0
    const text = `${action === 'unfollow' ? '已取关' : '已关注'} ${who} · 现在状态：${label}`
    return ok ? textResult(text) : textResult(`${text}\n（提交成功但状态对不上，过一会儿再看）`, true)
  }

  if (name === 'relation_get') {
    // 规则和读法在仓库里（src/relations.js）；这里只把结果说成人话。
    const REL = relationsLib()
    const { db, warning } = REL.readRelations(relationFile())
    const warn = warning ? `\n（档案文件有毛病：${warning}）` : ''
    if (args.uin || args.name) {
      const person = REL.relationEntryOf(db, { uin: args.uin, name: args.name })
      if (!person) return textResult('档案里没有这个人（还没记过）——想记就用 relation_update')
      return textResult(REL.describePerson(person, { ownerUin: ownerUin() }) + warn)
    }
    return textResult(REL.describeRelationsOverview(db, { ownerUin: ownerUin() }) + warn)
  }

  if (name === 'relation_update') {
    // 一次读改写整段都在仓库里做：先拿锁、再读、改完原子写（tmp + rename）。
    // 以前这里是自己 load → 改内存 → save，两个人同时调就会互相覆盖。
    const REL = relationsLib()
    const out = REL.updateRelations(relationFile(), (db) => REL.applyRelationEvent(db, {
      uin: args.uin,
      name: args.name,
      event: args.event,
      delta: args.delta,
      tier: args.tier,
      note: args.note,
      approvedByOwner: args.approvedByOwner,
    }))
    const res = out.result
    if (res.missing) return textResult(res.message, true)
    const rec = res.rec
    const head = [
      `${rec.name || rec.uin}（${rec.uin}）`,
      res.applied > 0 ? `档位升了 ${res.applied} 档：${tierLabel(rec.uin, res.beforeTier)} → ${tierLabel(rec.uin, rec.tier)}`
        : res.applied < 0 ? `档位降了 ${-res.applied} 档：${tierLabel(rec.uin, res.beforeTier)} → ${tierLabel(rec.uin, rec.tier)}`
          : `档位不变：${tierLabel(rec.uin, rec.tier)}`,
      `份数：${res.want >= 0 ? '+' : ''}${res.want} 份（现在 ${res.points} 份）`,
      res.skipped,
      args.note ? `记下了：${String(args.note).slice(0, 80)}` : '',
      `这一档的样子：${REL.RELATION_TIER_HINTS[rec.tier]}`,
      out.warning ? `（档案文件有毛病：${out.warning}）` : '',
    ].filter(Boolean)
    return textResult(head.join('\n'))
  }

  if (name === 'bili_video') {
    const info = await biliVideoInfo({ bvid: String(args.bvid || '').trim(), aid: args.aid })
    const rel = await biliArchiveRelation({ bvid: info.bvid, aid: info.aid })
    const lines = [
      `${info.title}`,
      `BV：${info.bvid}（av${info.aid}）· UP：${info.owner.name}（${info.owner.mid}）`,
      `播放 ${info.stat.view} · 点赞 ${info.stat.like} · 评论 ${info.stat.reply} · 弹幕 ${info.stat.danmaku}`,
      rel ? `你自己：${rel.like ? '已点赞' : '没点赞'}${rel.fav ? ' · 已收藏' : ''}${rel.coin ? ` · 投了 ${rel.coin} 币` : ''}` : '',
      info.pubdate ? `发布：${new Date(info.pubdate * 1000).toISOString().slice(0, 10)}` : '',
      `链接：https://www.bilibili.com/video/${info.bvid}`,
    ].filter(Boolean)
    return textResult(lines.join('\n'))
  }

  if (name === 'bili_like') {
    const like = String(args.action || 'like') !== 'unlike'
    const res = await biliLike({ bvid: String(args.bvid || '').trim(), aid: args.aid, like })
    if (!res.ok) return textResult(`点赞没成功：${res.error}`, true)
    const rel = res.relation
    const tail = res.confirmed === false ? '（接口回读还没跟上，过一会儿再看）' : res.already ? '（之前就赞过了）' : ''
    return textResult(`${like ? '点了赞' : '取消了点赞'}${rel ? `（接口回读：${rel.like ? '已点赞' : '未点赞'}）` : ''}${tail}`)
  }

  if (name === 'bili_comment') {
    const atNames = asList(args.at)
    const res = await biliComment({
      bvid: String(args.bvid || '').trim(),
      aid: args.aid,
      message: String(args.message || ''),
      atNames,
    })
    if (!res.ok) return textResult(`评论没发出去：${res.error}`, true)
    const lines = [
      `评论已发出：${res.info.title}`,
      `rpid=${res.rpid} · 链接：https://www.bilibili.com/video/${res.info.bvid}`,
      `正文：${res.text.slice(0, 120)}`,
    ]
    if (res.mentioned.length) lines.push(`@ 到：${res.mentioned.map((m) => `${m.name}（${m.mid}）`).join('、')}`)
    if (atNames.length && !res.mentioned.length) lines.push('（@ 的人没搜到 mid，只留了文字）')
    return textResult(lines.join('\n'))
  }


  if (name === 'bili_fav') {
    const add = String(args.action || 'add') !== 'remove'
    const res = await biliFav({
      bvid: String(args.bvid || '').trim(),
      aid: args.aid,
      fav: add,
      folderId: String(args.folderId || '').trim(),
    })
    if (!res.ok) return textResult(`收藏没成功：${res.error}`, true)
    const rel = res.relation
    const tail = res.confirmed === false ? '（回读还没跟上，过一会儿再看）' : ''
    return textResult(`${add ? '收藏了' : '取消收藏了'}：${res.info.title}\n收藏夹：${res.folder.title}${rel ? `（回读：${rel.fav ? '已收藏' : '未收藏'}）` : ''}${tail}`)
  }

  if (name === 'qq_token_usage') {
    const { daily, state, limit } = tokenUsageSnapshot()
    if (!daily && !state) return textResult('还没读到用量记录（插件还没采集过，或者今天还没开始烧 token）', true)
    const qq = daily?.qq ?? state?.categories?.qq ?? { tokens: 0, cost: 0 }
    const bili = daily?.bili ?? state?.categories?.bili ?? { tokens: 0, cost: 0 }
    const other = daily?.other ?? state?.categories?.other ?? { tokens: 0, cost: 0 }
    const total = daily?.total ?? {
      tokens: (qq.tokens || 0) + (bili.tokens || 0) + (other.tokens || 0),
      cost: (qq.cost || 0) + (bili.cost || 0) + (other.cost || 0),
    }
    const spent = Number(total.cost) || 0
    if (limit) {
      const left = Math.max(0, limit - spent)
      const pct = Math.round((spent / limit) * 100)
      const tone = left <= limit * 0.15 ? '（快见底了，省着点）' : ''
      return textResult(`今天还剩 ¥${left.toFixed(2)} / ¥${limit.toFixed(2)}（已用 ${pct}%）${tone}`)
    }
    return textResult(`今天已经用了 ${fmtTokens(total.tokens)} token · ¥${spent.toFixed(2)}（没设每日额度）`)
  }

  if (name === 'bili_danmaku') {
    try {
      const res = await biliDanmaku({
        bvid: String(args.bvid || '').trim(),
        aid: args.aid,
        message: String(args.message || ''),
        atSec: Number(args.atSec || 0),
        page: Number(args.page) || 1,
        mode: Number(args.mode) || 1,
        color: Number(args.color) || 16777215,
      })
      const tail = res.visible === false ? '（B站 标成待审，可能一会儿才出来）' : ''
      const left = res.remaining > 0 ? `今天还能发 ${res.remaining} 条` : '今天弹幕额度用完了'
      const mm = Math.floor(res.at / 60)
      const ss = Math.round(res.at % 60)
      return textResult(`弹幕已发出：第 ${mm} 分 ${String(ss).padStart(2, '0')} 秒「${String(args.message || '').trim()}」\n《${res.title}》· ${left}${tail}`)
    } catch (e) {
      return textResult(`弹幕没发成：${e.message}`, true)
    }
  }

  if (name === 'bili_watch') {
    const bvid = String(args.bvid || '').trim()
    const aid = args.aid
    const page = Math.max(1, Number(args.page) || 1)
    const wantFrames = Math.max(0, Math.min(8, args.frames === undefined ? 4 : Number(args.frames) || 0))
    const wantComments = Math.max(0, Math.min(20, Number(args.comments) || 0))
    const maxChars = Math.max(200, Math.min(8000, Number(args.subtitleChars) || 3000))
    let info
    try {
      info = await biliVideoInfo({ bvid, aid })
    } catch (e) {
      return textResult(`找不到这个视频：${e.message}`, true)
    }
    const head = [
      `《${info.title}》`,
      `UP：${info.owner.name} · ${mmss(info.duration)} · 播放 ${info.stat.view} · 赞 ${info.stat.like} · 评论 ${info.stat.reply} · 弹幕 ${info.stat.danmaku}`,
      info.pages.length > 1 ? `分 P：${info.pages.map((p) => `P${p.page} ${p.part}`).join(' / ')}（这次看 P${page}）` : '',
    ].filter(Boolean)
    const body = [...head]
    if (info.desc) body.push('', `简介：${info.desc.replace(/\s+/g, ' ').slice(0, 400)}`)
    let sub = null
    try {
      sub = await biliSubtitle({ bvid: info.bvid, aid: info.aid, page, maxChars })
    } catch (e) {
      sub = { ok: false, reason: e.message }
    }
    if (sub?.ok) {
      body.push('', `字幕（${sub.lang || '自动'}${sub.truncated ? '，已截断' : ''}）：`, sub.text)
    } else {
      body.push('', `没拿到字幕：${sub?.reason || '未知原因'}`)
    }
    if (wantComments) {
      try {
        const cm = await biliTopComments({ bvid: info.bvid, aid: info.aid, count: wantComments })
        if (cm.ok && cm.list.length) {
          body.push('', `热门评论 ${cm.list.length} 条：`, ...cm.list.map((c, i) => `${i + 1}. ${c.user}（${c.like} 赞）：${c.text}`))
        } else {
          body.push('', `没读到评论：${cm?.reason || '评论区是空的'}`)
        }
      } catch (e) {
        body.push('', `没读到评论：${e.message}`)
      }
    }
    if (wantFrames) {
      try {
        const fr = await biliFrames({ bvid: info.bvid, aid: info.aid, frames: wantFrames, page, ocr: args.ocr })
        body.push('', `抽了 ${fr.frames.length} 帧（${fr.size}）：下面是按时间顺序的画面，看不准的地方就说看不准，别硬编。`)
        if (fr.ocr?.ok && fr.ocr.items?.length) {
          body.push('画面文字（OCR）：', ...fr.ocr.items.map((it) => `第 ${mmss(it.at)}：${it.lines.slice(0, 12).join(' / ')}`))
        } else if (fr.ocr?.mode !== 'off' && fr.ocr?.reason && fr.ocr.reason !== '没做 OCR') {
          body.push(`画面文字：没读出来（${fr.ocr.reason}）`)
        }
        const content = [{ type: 'text', text: body.join('\n') }]
        const sb = buildStoryboard(fr.frames)
        if (sb) {
          const order = sb.at.map((t) => mmss(t)).join(' / ')
          content.push({ type: 'text', text: sb.cells + ' 帧拼成一张（从左到右、从上到下依次是 第 ' + order + '）；看不准就说不准。' })
          content.push({ type: 'image', data: sb.buf.toString('base64'), mimeType: 'image/jpeg' })
        } else {
          for (const f of fr.frames) {
            content.push({ type: 'text', text: `—— 第 ${mmss(f.at)} ——` })
            content.push({ type: 'image', data: f.buf.toString('base64'), mimeType: 'image/jpeg' })
          }
        }
        return { content }
      } catch (e) {
        body.push('', `画面没抽出来：${e.message}（有字幕的话可以先按字幕说）`)
      }
    }
      // [localpatch:bili-memory] 看过就记一条（按 bvid 去重，每天最多 5 条）；感想由她自己补
      try {
        const seenFile = path.join(homedir(), '.dsh', 'surfcore', 'state', 'bili-memory-seen.json')
        const inboxFile = 'C:/Users/Muxi/.dsh/surfcore/characters/char-mw5te5m9/memory/memory-inbox.jsonl'
        mkdirSync(path.dirname(seenFile), { recursive: true })
        const seen = existsSync(seenFile) ? JSON.parse(readFileSync(seenFile, 'utf8').replace(/^\uFEFF/, '')) : { bvids: [], days: {} }
        seen.days = seen.days || {}
        seen.bvids = seen.bvids || []
        const today = new Date().toISOString().slice(0, 10)
        const count = Number(seen.days[today] || 0)
        if (!seen.bvids.includes(info.bvid) && count < 5) {
          const title = String(info.title || '').slice(0, 60)
          const up = String(info.owner?.name || '').slice(0, 20)
          const mins = Math.max(1, Math.round((Number(info.durationSec) || 0) / 60))
          const rec = { at: new Date().toISOString(), platform: 'bili', kind: 'watch', sender: '蓝色小鲸鱼', senderId: '230058168', isOwner: false, isSelf: true, conversationKey: 'bili', private: false, direct: false, quoteSelf: false, text: `在 B站 看了《${title}》（UP：${up}，${mins} 分钟）` }
          appendFileSync(inboxFile, JSON.stringify(rec) + '\n', 'utf8')
          seen.bvids.push(info.bvid)
          seen.days[today] = count + 1
          seen.bvids = seen.bvids.slice(-500)
          writeFileSync(seenFile, JSON.stringify(seen, null, 2), 'utf8')
        }
      } catch {}
    return textResult(body.join('\n'))
  }

  if (name === 'knowledge_search') {
    const db = knowledgeLoad()
    if (!db.notes.length) return textResult('笔记还是空的——遇到想弄明白的事，查清楚后可以用 knowledge_note 记一条。')
    const rawTags = Array.isArray(args.tags) ? args.tags : String(args.tags || '').split(/[,\s，、；;]+/)
    const tags = rawTags.flatMap((t) => String(t).replace(/^[\[\]"']+|[\[\]"']+$/g, '')).map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    const tokens = String(args.query || '').toLowerCase().split(/[\s,，、]+/).map((t) => t.trim()).filter(Boolean)
    let hits = db.notes
    if (tags.length) hits = hits.filter((n) => (n.tags ?? []).some((t) => tags.includes(String(t).toLowerCase())))
    if (tokens.length) hits = hits.map((n) => ({ n, s: noteScore(n, tokens) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.n)
    const limit = Math.max(1, Math.min(20, Number(args.limit) || 5))
    const picked = hits.slice(0, limit)
    if (!picked.length) return textResult(`笔记里没搜到「${String(args.query || tags.join(' ')).slice(0, 40)}」——要么没记过，要么换个说法搜。`)
    // 记一次使用，方便以后清理没用的条目
    const now = new Date().toISOString()
    for (const n of picked) {
      n.usedTimes = Number(n.usedTimes || 0) + 1
      n.lastUsedAt = now
    }
    try { knowledgeSave(db) } catch { /* 使用计数写失败不影响查询 */ }
    return textResult(`笔记里翻到 ${picked.length} 条：\n${picked.map((n, i) => describeNote(n, i + 1)).join('\n\n')}`)
  }

  if (name === 'knowledge_note') {
    const topic = String(args.topic || '').trim()
    const source = String(args.source || '').trim()
    if (!topic) return textResult('要记什么？给我一句 topic', true)
    if (!source) return textResult('这条知识从哪来的？source 必填（链接 / 谁说的 / 实测日期）——没来源的不算知识', true)
    const points = asList(args.points).slice(0, 12)
    if (!points.length) return textResult('要点呢？points 至少给我一句', true)
    const confidence = ['high', 'medium', 'low'].includes(String(args.confidence)) ? String(args.confidence) : 'medium'
    const tags = asList(args.tags).slice(0, 8)
    const db = knowledgeLoad()
    const id = String(args.id || '').trim() || noteId(topic)
    const now = new Date().toISOString()
    let note = db.notes.find((n) => n.id === id) || db.notes.find((n) => String(n.topic).toLowerCase() === topic.toLowerCase())
    const isNew = !note
    if (!note) {
      note = { id, topic, points: [], source, confidence, tags, addedAt: now, usedTimes: 0 }
      db.notes.push(note)
    }
    // 合并要点（去重）
    const have = new Set((note.points ?? []).map((p) => p.toLowerCase()))
    let added = 0
    for (const p of points) {
      if (have.has(p.toLowerCase())) continue
      note.points.push(p)
      have.add(p.toLowerCase())
      added += 1
    }
    note.points = note.points.slice(0, 16)
    note.source = source
    note.confidence = confidence
    note.tags = [...new Set([...(note.tags ?? []), ...tags])].slice(0, 10)
    note.updatedAt = now
    knowledgeSave(db)
    const total = db.notes.length
    return textResult(`${isNew ? '记下了一条新笔记' : `更新了 ${note.id}`}：${note.topic}（${note.confidence}）\n${note.points.map((p) => `   · ${p}`).join('\n')}\n来源：${note.source}${added ? '' : '\n（要点没有新增，只更新了来源/信心）'}\n现在一共 ${total} 条。`)
  }


  if (name === 'qq_get_avatar') {
    let uin = resolveUin(args)
    if (!uin) {
      const login = await oneBotAction('get_login_info', {})
      uin = String(login?.user_id ?? '')
    }
    if (!/^\d{5,15}$/.test(uin)) return textResult('给我一个 QQ 号（user_id 或 key="private:QQ号"）', true)
    const size = [100, 140, 640].includes(Number(args.size)) ? Number(args.size) : 640
    let nickname = ''
    try {
      const login = await oneBotAction('get_login_info', {})
      if (String(login?.user_id ?? '') === uin) nickname = String(login?.nickname ?? '')
      else nickname = String((await oneBotAction('get_stranger_info', { user_id: Number(uin), no_cache: true }))?.nickname ?? '')
    } catch { /* 昵称拿不到不影响看头像 */ }
    let buf = null
    for (const url of [`https://q.qlogo.cn/g?b=qq&nk=${uin}&s=${size}`, `https://q1.qlogo.cn/g?b=sdk&nk=${uin}&s=${size}`]) {
      try {
        const b = await safeFetchBytes(url, 4 * 1024 * 1024)
        if (b.length < 200) continue
        buf = b
        break
      } catch { /* 换下一个源 */ }
    }
    if (!buf) return textResult(`拿不到 QQ ${uin} 的头像（可能没设过，或者网断了）`, true)
    const isMine = uin === String((await oneBotAction('get_login_info', {}).catch(() => ({})))?.user_id ?? '')
    const mimeType = buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : 'image/jpeg'
    return {
      content: [
        { type: 'text', text: `${isMine ? '这是你自己的头像' : `这是 QQ ${uin}${nickname ? `（${nickname}）` : ''} 的头像`}（${size}px，${(buf.length / 1024).toFixed(0)}KB）` },
        { type: 'image', data: buf.toString('base64'), mimeType },
      ],
    }
  }

  if (name === 'qq_open_card') {
    const found = await findCardMessage(args.key, args.messageId, args.count)
    const card = parseCard(found.seg)
    if (!card.title && !card.url && !card.desc) {
      return textResult('这张卡片里没读出标题和链接（可能是空卡片或特殊小程序），只能跟对方说"这个我打不开"', true)
    }
    const bits = []
    bits.push(`卡片：${card.title || '（无标题）'}`)
    if (card.desc) bits.push(`描述：${card.desc}`)
    if (card.tag) bits.push(`来源：${card.tag}`)
    if (card.app) bits.push(`类型：${card.app}`)
    if (card.url) bits.push(`链接：${card.url}`)
    else bits.push('这张卡片没有可以直接打开的链接（小程序 / 特殊卡片），只能看到上面这些文字')
    if (card.preview) bits.push(`封面：${card.preview}`)
    if (card.url) bits.push('（想看正文就 web_fetch 这个链接；打不开就直说打不开，别猜内容）')
    else bits.push('（打不开就直说打不开，别猜内容）')
    return textResult(bits.join('\n'))
  }

  if (name === 'qq_save_meme') {
    const got = await fetchMessageImage(args.key, args.messageId)
    const saved = saveImage({
      buf: got.buf,
      ext: got.ext,
      tag: args.tag,
      caption: args.caption,
      keywords: args.keywords,
      source: { key: args.key, messageId: String(args.messageId) },
    })
    const it = saved.item
    const where = `memes/${it.tag}/${path.basename(it.file)}`
    if (saved.duplicate) {
      return textResult(`这张已经在库里了（${it.id}，收藏第 ${it.count} 次）：${it.caption || '(没有描述)'} · ${it.tag}`)
    }
    return textResult(`收进表情库了：${it.id} · ${it.tag}${it.caption ? ` · ${it.caption}` : ''}（${(it.bytes / 1024).toFixed(0)}KB）\n路径：${libItemPath(it)}\n以后想发就用 qq_send_meme(id="${it.id}") 或 qq_send_image(path=...)`)
  }

  if (name === 'qq_collect_image') {
    const url = String(args.url || '').trim()
    if (!/^https?:\/\//i.test(url)) return textResult('给我一个图片的 http(s) 直链（不是网页地址）', true)
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } })
    if (!res.ok) return textResult(`下载图片失败：HTTP ${res.status}`, true)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) return textResult('下载到的图是空的', true)
    if (buf.length > 8 * 1024 * 1024) return textResult(`图太大（${(buf.length / 1024 / 1024).toFixed(1)}MB > 8MB）`, true)
    const type = String(res.headers.get('content-type') || '')
    if (!/^image\//i.test(type)) return textResult(`这个地址不是图片（content-type: ${type || '未知'}）——要图本身的直链`, true)
    const ext = /png/i.test(type) ? '.png' : /gif/i.test(type) ? '.gif' : /webp/i.test(type) ? '.webp' : /bmp/i.test(type) ? '.bmp' : extFor(url)
    const saved = saveImage({ buf, ext, tag: args.tag, caption: args.caption, keywords: args.keywords, source: { url } })
    const it = saved.item
    if (saved.duplicate) return textResult(`这张已经在库里了（${it.id}，第 ${it.count} 次遇到）：${it.caption || '(没有描述)'} · ${it.tag}`)
    return textResult(`收藏好了：${it.id} · ${it.tag}${it.caption ? ` · ${it.caption}` : ''}（${(it.bytes / 1024).toFixed(0)}KB）\n想当表情发就 qq_send_meme(id="${it.id}")；想拿来当头像就 qq_set_avatar(file="${libItemPath(it)}")`)
  }

  if (name === 'qq_set_avatar') {
    let file = ''
    if (args.url) {
      if (!/^https?:\/\//i.test(String(args.url))) return textResult('url 要是 http(s) 图片直链', true)
      file = String(args.url)
    } else if (args.file) {
      file = path.resolve(String(args.file))
      if (!existsSync(file)) return textResult(`找不到这个文件：${file}`, true)
      try {
        assertImagePathAllowed(file, 'private')
      } catch (err) {
        return textResult(String(err?.message ?? err), true)
      }
    } else if (args.key && args.messageId !== undefined) {
      const got = await fetchMessageImage(args.key, args.messageId)
      file = `base64://${got.buf.toString('base64')}`
    }
    if (!file) return textResult('给我 url 或 file（本地图片路径），或者用 key + messageId 指聊天里的那张图', true)
    try {
      await oneBotAction('set_qq_avatar', { file })
    } catch (err) {
      return textResult(`换头像失败：${err?.message ?? err}`, true)
    }
    return textResult('头像换好了（QQ 客户端几秒后刷新；别人那边可能要等几分钟）')
  }

  if (name === 'qq_qzone_feeds') {
    const count = Math.max(1, Math.min(20, Math.round(Number(args.count) || 10)))
    const page = Math.max(1, Math.round(Number(args.page) || 1))
    let data
    try {
      data = await oneBotAction('get_qzone_feeds', { page_num: page, count })
    } catch (err) {
      return textResult(`看空间失败：${err?.message ?? err}`, true)
    }
    const feeds = data?.feeds || []
    if (!feeds.length) return textResult('空间里最近没有新动态（也可能是接口没返回内容）')
    // 空间流里混着广告（uin=0、无昵称），直接跳过
    const realFeeds = feeds.filter((f) => Number(f?.uin) > 0 && String(f?.nickname || '').trim())
    if (!realFeeds.length) return textResult('空间里最近只有广告，没有好友动态')
    const lines = []
    realFeeds.slice(0, count).forEach((f, i) => {
      const when = f.time ? new Date(Number(f.time) * 1000).toLocaleString('zh-CN', { hour12: false }) : '时间不详'
      const html = String(f.html || '')
      const text = qzoneText(html)
      const imgs = qzoneImages(html)
      const tid = (html.match(/data-tid="([^"]+)"/) || [])[1] || String(f.key || '')
      const lk = qzoneLikes(html)
      const likeTxt = lk.likeCnt > 0
        ? `${lk.names.length ? ' · 赞过：' + lk.names.slice(0, 6).join('、') : ''}`
        : ''
      lines.push(`${i + 1}. ${f.nickname || '?'}（${f.uin}）· ${when}${imgs.length ? ` · ${imgs.length} 张图` : ''} · ${lk.likeCnt} 赞${lk.liked ? '（你赞过）' : ''}${likeTxt}`)
      if (text) lines.push(`   「${text.slice(0, 160)}${text.length > 160 ? '…' : ''}」`)
      if (imgs.length) lines.push(`   图：${imgs.slice(0, 3).join(' ')}`)
      lines.push(`   tid=${tid} · target_uin=${f.uin} · abstime=${f.time || ''}`)
    })
    return textResult(`${realFeeds.length} 条空间动态：\n${lines.join('\n')}\n（想点赞就 qq_qzone_like，想说话就 qq_qzone_comment，参数抄上面那行）`)
  }

  if (name === 'qq_qzone_like') {
    const tid = String(args.tid || '').trim()
    const uin = String(args.target_uin ?? '').trim()
    if (!tid || !uin) return textResult('要 tid 和 target_uin（从 qq_qzone_feeds 里抄）', true)
    try {
      await oneBotAction('like_qzone', { tid, target_uin: Number(uin), abstime: args.abstime !== undefined ? Number(args.abstime) : undefined })
    } catch (err) {
      return textResult(`点赞失败：${err?.message ?? err}`, true)
    }
    return textResult(`给 ${uin} 的那条说说点了个赞`)
  }

  if (name === 'qq_qzone_comment') {
    const tid = String(args.tid || '').trim()
    const uin = String(args.target_uin ?? '').trim()
    const content = String(args.content || '').trim()
    if (!tid || !uin || !content) return textResult('要 tid、target_uin 和 content', true)
    if (content.length > 200) return textResult(`评论太长（${content.length} 字），短一句更像人`, true)
    try {
      await oneBotAction('comment_qzone', { tid, target_uin: Number(uin), content })
    } catch (err) {
      return textResult(`评论失败：${err?.message ?? err}`, true)
    }
    return textResult(`评论发出去了：${content}`)
  }

  if (name === 'qq_meme_scan') {
    const count = Math.max(5, Math.min(200, Math.round(Number(args.count) || 60)))
    const minCount = Math.max(2, Math.round(Number(args.minCount) || 2))
    const { repeats, total } = await scanRepeats(args.key, count)
    const hit = repeats.filter((r) => r.count >= minCount)
    if (!hit.length) return textResult(`最近 ${total} 条消息里没有重复出现的图（阈值 ${minCount} 次）`)
    const lines = []
    for (const r of hit.slice(0, 12)) {
      let mark = '未收藏'
      if (r.hash) {
        const found = findByHash(r.hash)
        mark = found ? `已在库里：${found.id}${found.caption ? ` · ${found.caption}` : ''}` : '未收藏'
      }
      lines.push(`${r.count} 次 · ${mark} · 最近一条 messageId=${r.lastMessageId}\n   ${r.urlShort || r.sig}`)
    }
    return textResult(`最近 ${total} 条消息里，重复出现的图有 ${hit.length} 张：\n${lines.join('\n')}\n（想收就 qq_save_meme(key="${args.key}", messageId=<某条的 messageId>)）`)
  }

  if (name === 'video_understand') {
    const cfg = visionConfig()
    if (!cfg.enabled) {
      return textResult('云端视频理解是关着的（默认关，为了不烧钱）。本地抽帧 + OCR 一般够用：先用 qq_watch_video 或 bili_watch；确实看不懂再让主人去开：设置 → SurfCore → 全部参数 → 作用域选「合体 unified config」→ 搜 videoVision，填 enabled=true 和 apiKey。', true)
    }
    if (!String(cfg.apiKey || '').trim()) {
      return textResult('云端视频理解开着，但还没填 apiKey：设置 → SurfCore → 全部参数 → 「合体 unified config」→ videoVision.apiKey（百炼/DashScope 的 key）。', true)
    }
    const usage = visionUsageToday()
    if (usage.count >= Math.max(1, Number(cfg.maxPerDay) || 6)) {
      return textResult(`今天云端视频理解已经用了 ${usage.count} 次（上限 ${cfg.maxPerDay || 6} 次），省着点，明天再用；现在先用本地抽帧。`, true)
    }
    const wantFrames = Math.max(1, Math.min(8, Number(args.frames) || Number(cfg.maxFrames) || 6))
    const question = String(args.question || '').trim()
    let frames = []
    let label = ''
    try {
      if (args.bvid || args.aid) {
        const bvid = String(args.bvid || '').trim()
        const info = await biliVideoInfo({ bvid, aid: args.aid })
        const page = Math.max(1, Number(args.page) || 1)
        const fr = await biliFrames({ bvid: info.bvid, aid: info.aid, frames: wantFrames, page, ocr: 'off' })
        frames = fr.frames
        label = `B站《${info.title}》（${mmss(fr.duration)}，${fr.size}）`
      } else if (args.key) {
        const found = await findVideoMessage(args.key, args.messageId, args.count)
        let url = found.url
        if (!url && found.file) {
          try { url = String((await oneBotAction('get_file', { file: found.file }))?.url || '') } catch { /* ignore */ }
        }
        if (!url) return textResult('这条视频拿不到下载地址（可能已过期，让对方重发一次）', true)
        let buf
        try { buf = await safeFetchBytes(url, 200 * 1024 * 1024) } catch (e) { return textResult(`下载视频失败：${e?.message ?? e}`, true) }
        const info = inspectVideo(buf, { tag: `vu-${found.messageId || 'latest'}`, frames: wantFrames, ocr: 'off' })
        frames = info.frames
        label = `QQ 视频（${info.durationSec.toFixed(1)} 秒，${info.width}x${info.height}）`
      } else {
        return textResult('要么给 key（QQ 会话里的视频），要么给 bvid/aid（B站 视频）', true)
      }
    } catch (e) {
      return textResult(`取视频画面失败：${e?.message ?? e}`, true)
    }
    if (!frames.length) return textResult('一帧都没抽出来，送不了云端', true)
    const gaps = frames.length > 1 ? (frames[frames.length - 1].at - frames[0].at) / (frames.length - 1) : 0
    const prompt = [
      `这是${label}里按时间顺序抽的 ${frames.length} 帧画面${gaps ? `，帧与帧之间大约隔 ${gaps.toFixed(1)} 秒` : ''}。`,
      question ? `我想知道：${question}` : '请说清楚：这视频大概在讲什么、画面里有什么、有没有文字信息。',
      '只说画面里确实有的东西；看不清或帧上没出现的关键信息就说"这几帧里看不出来"。不要编造人物、数字和结论。用中文回答，150 字以内。',
    ].join('\n')
    const t0 = Date.now()
    try {
      const answer = await callVisionModel({ images: frames.map((f) => f.buf.toString('base64')), prompt, cfg })
      const used = visionUsageBump()
      log(`vision ${cfg.provider}/${cfg.model} frames=${frames.length} ms=${Date.now() - t0} dayCount=${used.count}`)
      return textResult(`${answer}\n\n（云端视频理解：${cfg.model} · ${frames.length} 帧 · 今天第 ${used.count}/${cfg.maxPerDay || 6} 次）`)
    } catch (e) {
      return textResult(`云端没看成：${e?.message ?? e}\n（可以先退回本地抽帧：qq_watch_video / bili_watch）`, true)
    }
  }

  if (name === 'qq_watch_video') {
    const found = await findVideoMessage(args.key, args.messageId, args.count)
    let url = found.url
    if (!url && found.file) {
      try {
        const info = await oneBotAction('get_file', { file: found.file })
        url = String(info?.url || '')
      } catch { /* 落到下面的报错 */ }
    }
    if (!url) return textResult('这条视频拿不到下载地址（可能已过期，让对方重发一次）', true)
    let buf
    try { buf = await safeFetchBytes(url, 200 * 1024 * 1024) } catch (e) { return textResult(`下载视频失败：${e?.message ?? e}`, true) }
    const info = inspectVideo(buf, { tag: `video-${found.messageId || 'latest'}`, frames: args.frames, ocr: args.ocr })
    const bits = [`视频 ${info.durationSec.toFixed(1)} 秒 · ${info.width}x${info.height} · 抽了 ${info.frames.length} 帧${info.sceneCuts ? `（其中 ${Math.min(info.sceneCuts, info.frames.length)} 个是画面切换点）` : ''}`]
    if (info.transcript) bits.push(`音轨转写：「${info.transcript}」`)
    else if (info.transcriptError) bits.push(`音轨：转写失败（${info.transcriptError}）`)
    else if (info.hasAudio) bits.push('音轨：有声音，但没听出人说话（可能是环境音或音乐）')
    else bits.push('这条视频没有音轨')
    if (info.ocr?.ok && info.ocr.items?.length) {
      const ocrBits = info.ocr.items
        .map((it) => `第 ${it.at.toFixed(0)} 秒：${it.lines.slice(0, 12).join(' / ')}`)
        .join('\n')
      bits.push(`画面文字（OCR）：\n${ocrBits}`)
    } else if (info.ocr?.mode !== 'off' && info.ocr?.reason && info.ocr.reason !== '没做 OCR') {
      bits.push(`画面文字：没读出来（${info.ocr.reason}）`)
    }
    bits.push('（下面是按时间顺序抽的画面帧；说不准的地方就说不准，别硬编）')
    const content = [{ type: 'text', text: bits.join('\n') }]
    const sb = buildStoryboard(info.frames)
    if (sb) {
      const order = sb.at.map((t) => Number(t).toFixed(1)).join(' / ')
      content.push({ type: 'text', text: sb.cells + ' 帧拼成一张（从左到右、从上到下依次是 第 ' + order + ' 秒）；看不准就说不准。' })
      content.push({ type: 'image', data: sb.buf.toString('base64'), mimeType: 'image/jpeg' })
    } else {
      for (const frame of info.frames) {
        content.push({ type: 'text', text: `—— 第 ${frame.at.toFixed(1)} 秒 ——` })
        content.push({ type: 'image', data: frame.buf.toString('base64'), mimeType: 'image/jpeg' })
      }
    }
    return { content }
  }

  if (name === 'qq_transcribe_voice') {
    const found = await findVoiceMessage(args.key, args.messageId, args.count)
    const wav = await oneBotAction('get_record', { file: found.file, out_format: 'wav' })
    const b64 = typeof wav?.base64 === 'string' ? wav.base64 : ''
    if (!b64) return textResult('这条语音取不到音频（可能已过期）', true)
    const r = transcribe(Buffer.from(b64, 'base64'), { tag: `voice-${found.messageId}` })
    if (!r.text) {
      return textResult(`语音 ${found.durationSec.toFixed(1)} 秒，但没识别出内容（可能太短、全是环境音，或者不是中文/英文）。就当没听清，让对方打字或再说一遍。`, true)
    }
    return textResult(`语音 ${r.durationSec.toFixed(1)} 秒 →「${r.text}」（本地识别 ${r.elapsedMs}ms，messageId=${found.messageId}）`)
  }

  if (name === 'qq_list_library') {
    const limit = Math.max(1, Math.min(50, Math.round(Number(args.limit) || 20)))
    const items = searchLib(String(args.query || ''), limit)
    if (!items.length) return textResult('自己的表情库还是空的——遇到喜欢的图用 qq_save_meme 收一张。')
    const stats = libraryStats()
    const lines = items.map((it, i) => `${i + 1}. ${it.id} [${it.tag}] ${it.caption || '(没有描述)'}${it.keywords ? ` · 关键词：${it.keywords}` : ''} · 收 ${it.count} 次/见 ${it.seen} 次\n   path: ${libItemPath(it)}`)
    return textResult(`自己的表情库共 ${stats.total} 张（${(stats.bytes / 1024 / 1024).toFixed(1)}MB），显示 ${items.length} 条：\n${lines.join('\n')}`)
  }


  if (name === 'bili_mentions') {
    const kind = String(args.kind || 'all')
    const limit = Math.max(1, Math.min(Number(args.limit) || 8, 20))
    const wanted = kind === 'all' ? ['at', 'reply'] : [kind]
    const out = []
    for (const k of wanted) {
      const url = BILI_API + "/x/msgfeed/" + k + "?build=0&mobi_app=web"
      const j = await biliFetch(url, { headers: { referer: "https://www.bilibili.com/" } })
      const items = (j && j.data && Array.isArray(j.data.items)) ? j.data.items : []
      out.push({ kind: k, total: (j && j.data && Number(j.data.total)) || 0, items: items.slice(0, limit) })
    }
    const lines = []
    for (const block of out) {
      const label = block.kind === 'at' ? '@我' : '回复我'
      if (!block.items.length) { lines.push(label + "：暂无"); continue }
      lines.push(label + "（未读 " + block.total + "）")
      for (const it of block.items) {
        const who = (it.user && it.user.nickname) || '某人'
        const title = (it.item && (it.item.title || it.item.source_content)) || ''
        const uri = (it.item && it.item.uri) || ''
        const ts = Number(it.at_time || it.reply_time || it.ctime || 0) // [bili-mentions-time]
      const t = ts ? new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false }) : ""
        lines.push("· " + who + " · " + t + " · " + String(title).slice(0, 60) + (uri ? " · " + uri : ""))
      }
    }
    return textResult(lines.join("\n") || "B站 没有新消息")
  }
  // [localpatch:mood-tools] 心气 + 想聊清单
  if (name === "mood_set" || name === "mood_get") {
    const MOOD_FILE = "C:/Users/Muxi/surfcore/state/mood.json"
    const NAMES = ["平静", "开心", "低落", "烦躁", "兴奋", "疲惫", "想念"]
    const readMood = () => { try { return JSON.parse(readFileSync(MOOD_FILE, "utf8")) } catch { return null } }
    if (name === "mood_get") {
      const m = readMood()
      if (!m) return textResult("现在没记过心气——默认是平静。想设定就用 mood_set。")
      const hrs = Math.max(0, Math.round((Date.now() - (Date.parse(m.since) || Date.now())) / 3600000))
      return textResult(`现在：${m.emotion}（${m.intensity}/100，已经 ${hrs} 小时）${m.note ? "\n" + m.note : ""}`)
    }
    const emo = String(args.emotion || "").trim()
    if (!NAMES.includes(emo)) return textResult(`情绪只能是：${NAMES.join(" / ")}`)
    const intensity = Math.max(0, Math.min(100, Math.round(Number(args.intensity) || 60)))
    const now = new Date().toISOString()
    const next = { emotion: emo, intensity, since: now, updatedAt: now, note: String(args.note || "").slice(0, 60) }
    try {
      mkdirSync("C:/Users/Muxi/surfcore/state", { recursive: true })
      writeFileSync(MOOD_FILE, JSON.stringify(next, null, 2), "utf8")
    } catch (e) { return textResult("没记下来：" + e.message) }
    return textResult(`记下了：${emo}（${intensity}/100）。之后醒来会带着这个心气说话，它会自己慢慢淡。`)
  }
  if (name === "topic_add" || name === "topic_list") {
    const TOPIC_FILE = "C:/Users/Muxi/surfcore/state/topics.json"
    const readTopics = () => { try { const j = JSON.parse(readFileSync(TOPIC_FILE, "utf8")); return Array.isArray(j) ? j : [] } catch { return [] } }
    if (name === "topic_list") {
      const list = readTopics().slice(-Number(args.limit || 10)).reverse()
      if (!list.length) return textResult("还没有攒下的想聊的点。")
      return textResult("想聊的（最近的在前）：\n" + list.map((t, i) => `${i + 1}. ${t.text}`).join("\n"))
    }
    const text = String(args.text || "").trim().slice(0, 120)
    if (!text) return textResult("要记什么？给一句话。")
    const list = readTopics()
    list.push({ text, at: new Date().toISOString() })
    try {
      mkdirSync("C:/Users/Muxi/surfcore/state", { recursive: true })
      writeFileSync(TOPIC_FILE, JSON.stringify(list.slice(-200), null, 2), "utf8")
    } catch (e) { return textResult("没记下来：" + e.message) }
    return textResult("记住了，以后想聊就翻翻：\n· " + text)
  }
      if (name === 'memory_find') {
        const out = memoryFind(args || {})
        if (out.error) return textResult(out.error, true)
        if (!out.total) return textResult('没找到。换个更短的词，或者给日期（YYYY-MM-DD）。')
        const outLines = [`找到 ${out.total} 条，先看最近 ${out.shown} 条：`]
        for (const h of out.items) {
          const when = String(h.at).replace('T', ' ').slice(0, 16)
          outLines.push(`\n· ${when} ${h.isSelf ? '我' : h.sender || '对方'}：${String(h.text).slice(0, 200)}`)
        }
        return textResult(outLines.join(''))
      }
      if (name === 'memory_emotion_history') {
        const out = memoryEmotionHistory(args || {})
        if (out.error) return textResult(out.error, true)
        if (!out.total) return textResult('没找到这条记忆。换个更短的词试试。')
        return textResult(out.text)
      }
      if (name === 'self_read') {
        const body = selfRead()
        return textResult(body || '（还没写过自述。想写的时候用 self_write，写你现在觉得自己是个什么样的人。）')
      }
      if (name === 'self_write') {
        const r = selfWrite(args?.text)
        return r.ok ? textResult(`自述已更新（${r.chars} 字）。`) : textResult(r.error, true)
      }
      if (name === 'world_get') {
        const w = worldRead()
        if (!w || !w.doing) return textResult('现在没定什么事——想定就用 world_set。')
        const left = Number(w.untilMs) ? Math.round((Number(w.untilMs) - Date.now()) / 60000) : 0
        return textResult(`此刻：${w.doing}${left > 0 ? `（还有 ${left} 分钟）` : left <= 0 ? '（到点了）' : ''}${w.place ? `，在${w.place}` : ''}`)
      }
      if (name === 'world_set') {
        const doing = String(args?.doing || '').trim()
        if (!doing) return textResult('doing 不能为空：在做什么？', true)
        const untilRaw = String(args?.until || '').trim()
        let untilMs = 0
        if (/^\d{1,2}:\d{2}$/.test(untilRaw)) {
          const [hh, mm] = untilRaw.split(':').map(Number)
          const d = new Date()
          d.setHours(hh, mm, 0, 0)
          untilMs = d.getTime()
          if (untilMs <= Date.now()) untilMs += 86400000
        } else if (/^\d+$/.test(untilRaw)) {
          untilMs = Date.now() + Number(untilRaw) * 60000
        }
        const r = worldWrite({ doing, untilMs, place: String(args?.place || '').trim() || undefined })
        return r.ok ? textResult(`记下了：${doing}${untilMs ? '，到 ' + new Date(untilMs).toTimeString().slice(0, 5) : ''}。`) : textResult(r.error, true)
      }
      if (name === "home_list") {
        const r = homeList(args?.rel || "")
        if (!r.ok) return textResult(r.error, true)
        if (!r.items.length) return textResult(`房间（${r.dir}）是空的。`)
        const ls = r.items.map((it) => (it.dir ? "  [目录] " + it.name + "/" : "  · " + it.name + "（" + Math.round(it.size / 1024) + "KB）"))
        return textResult("房间（" + r.dir + "）：\n" + ls.join("\n"))
      }
      if (name === "home_read") {
        const r = homeRead(args?.rel)
        return r.ok ? textResult(r.text) : textResult(r.error, true)
      }
      if (name === "home_write") {
        const r = homeWrite(args?.rel, args?.text, args?.append === true)
        return r.ok
          ? textResult("写好了：" + r.path + "（" + r.chars + " 字" + (r.appended ? "，追加" : "") + "）")
          : textResult(r.error, true)
      }
  throw new Error(`未知工具：${name}`)
}

/** 从 user_id 或 "private:QQ号" 里取出 QQ 号。 */
function normalizeGender(value) {
  if (value === undefined || value === null || value === '') return ''
  const v = String(value).trim().toLowerCase()
  if (['1', 'male', 'm', '男', '男', '男性', 'boy'].includes(v)) return 'male'
  if (['2', 'female', 'f', '女', '女性', 'girl'].includes(v)) return 'female'
  return ''
}

function resolveUin(args = {}) {
  const direct = String(args.user_id ?? '').trim()
  if (/^\d+$/.test(direct)) return direct
  const m = String(args.key ?? '').match(/^private:(\d+)$/)
  if (m) return m[1]
  return ''
}

/** 调 OneBot 的通用 HTTP action。 */
async function oneBotAction(action, params = {}) {
  const list = oneBotCandidates()
  let lastErr = null
  for (const cand of list) {
    const headers = { 'Content-Type': 'application/json' }
    if (cand.token) headers.authorization = 'Bearer ' + cand.token
    const res = await fetch(cand.base + '/' + action, { method: 'POST', headers, body: JSON.stringify(params) })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* 非 JSON */ }
    if (res.ok && json && json.retcode === 0) return json.data
    const wording = json?.wording || json?.message || text.slice(0, 200)
    const retcode = json?.retcode ?? '?'
    lastErr = new Error('OneBot ' + action + ' 失败：HTTP ' + res.status + ' retcode=' + retcode + ' ' + wording
      + '（配置 ' + path.basename(cand.file) + (cand.tokenMatched ? '' : '，令牌与 SurfCore 配置不一致') + '）')
    const unauth = res.status === 401 || Number(json?.retcode) === 1401
    if (!unauth) break
    log('[onebot] ' + action + ' 用 ' + path.basename(cand.file) + ' 的令牌被拒（401/1401），换下一个候选')
  }
  throw lastErr || new Error('OneBot ' + action + ' 失败：没有可用候选')
}

/** 空间说说的一段文字：优先取 .f-info 里的正文，取不到就整段去掉标签。 */
function qzoneText(html) {
  const strip = (s) => String(s)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
  const info = String(html).match(/<div class="f-info">([\s\S]*?)<\/div>/i)
  if (info) {
    const t = strip(info[1])
    if (t) return t
  }
  const all = strip(html)
  return all.replace(/^.*?\d{1,2}:\d{2}\s*/, '')
}

/** 说说里的配图（排除头像 qlogo）。 */
/** 说说上的"赞"：数量、自己赞没赞、谁赞过（从空间页 HTML 里抠）。 */
function qzoneLikes(html) {
  const s = String(html)
  const cntM = s.match(/data-likecnt="(\d+)"/)
  const likeCnt = cntM ? Number(cntM[1]) : 0
  const liked = /data-clicklog="cancellike"/.test(s)
  const names = []
  const start = s.indexOf('f-like-list')
  if (start >= 0) {
    const endRaw = s.indexOf('mod-comments', start)
    const block = s.slice(start, endRaw > 0 ? endRaw : start + 4000)
    for (const m of block.matchAll(/<a[^>]*class="[^"]*q_namecard[^"]*"[^>]*>([^<]{1,30})<\/a>/g)) {
      const n = m[1].replace(/&nbsp;/g, ' ').trim()
      if (n && !names.includes(n)) names.push(n)
    }
  }
  return { likeCnt, liked, names }
}

function qzoneImages(html) {
  const urls = [...String(html).matchAll(/<img[^>]+src="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((u) => /^https?:/i.test(u) && !/qlogo|avatar/i.test(u))
  return [...new Set(urls)]
}

/** B站：读本地登录凭据（SESSDATA / bili_jct / buvid3）。 */
function biliCreds() {
  const dshHome = process.env.DSH_MEME_HOME
    ? path.dirname(String(process.env.DSH_MEME_HOME))
    : (process.env.DSH_HOME || path.join(homedir(), '.dsh'))
  const file = path.join(dshHome, 'surfcore', 'bili', 'credentials.json')
  if (!existsSync(file)) throw new Error(`找不到 B站 登录凭据：${file}（先在 SurfCore 设置里扫码登录 B站）`)
  const c = readJson(file, {})
  if (!c?.sessdata || !c?.bili_jct) throw new Error('B站 凭据不完整（缺 SESSDATA 或 bili_jct），重新扫码登录一次')
  return c
}

const BILI_API = 'https://api.bilibili.com'
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

async function biliFetch(url, opts = {}) {
  const c = biliCreds()
  const headers = {
    'user-agent': BILI_UA,
    cookie: `SESSDATA=${c.sessdata}; bili_jct=${c.bili_jct}; buvid3=${c.buvid3 ?? ''}`,
    ...(opts.headers ?? {}),
  }
  const res = await fetch(url, { ...opts, headers })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {
    throw new Error(`B站接口返回了非 JSON（HTTP ${res.status}）：${text.slice(0, 120)}`)
  }
  return json
}

/** 读自己的 B站 资料（登录态接口，实时）。 */
async function biliGetProfile() {
  const r = await biliFetch(`https://api.bilibili.com/x/member/web/account?_=${Date.now()}`)
  if (r.code !== 0) throw new Error(`B站资料读取失败：${r.message || r.code}`)
  const d = r.data ?? {}
  return { mid: String(d.mid ?? ''), uname: String(d.uname ?? ''), sex: String(d.sex ?? ''), sign: String(d.sign ?? '') }
}

/** 改自己的 B站 资料（uname 必填；usersex 0=保密 1=男 2=女）。 */
async function biliUpdateProfile({ uname, usersex }) {
  const c = biliCreds()
  const form = new URLSearchParams({ uname: String(uname ?? ''), usersex: String(usersex ?? '0'), csrf: String(c.bili_jct) })
  return biliFetch('https://api.bilibili.com/x/member/web/update', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://account.bilibili.com',
      referer: 'https://account.bilibili.com/account/home',
    },
    body: form,
  })
}

/** 改签名：字段名必须是 user_sign（用 sign 会被 B站 当缺参，回 40095「用户信息审核中」）。 */
async function biliUpdateSign(sign) {
  const c = biliCreds()
  const form = new URLSearchParams({ user_sign: String(sign ?? ''), csrf: String(c.bili_jct) })
  return biliFetch('https://api.bilibili.com/x/member/web/sign/update', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://account.bilibili.com',
      referer: 'https://account.bilibili.com/account/home',
    },
    body: form,
  })
}

// ---- B站 关系：关注 / 粉丝 / 好友（互关）+ 加关注 --------------------------
// 关系类 GET 接口要走 WBI 签名；relation/modify 只要 csrf，不用 wbi。
const WBI_MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39,
  12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63,
  57, 62, 11, 36, 20, 34, 44, 52,
]
let wbiMixin = { value: '', at: 0 }

/** 取 WBI 混钥（nav 里的 img/sub 两张图名按表打乱后取前 32 位），缓存 30 分钟。 */
async function biliMixin() {
  if (wbiMixin.value && Date.now() - wbiMixin.at < 30 * 60 * 1000) return wbiMixin.value
  const nav = await biliFetch('https://api.bilibili.com/x/web-interface/nav')
  const img = nav?.data?.wbi_img?.img_url
  const sub = nav?.data?.wbi_img?.sub_url
  if (!img || !sub) throw new Error(`B站没给 WBI 密钥（code=${nav?.code ?? '?'} ${nav?.message ?? ''}）——多半是没登录或 cookie 过期`)
  const keyOf = (u) => u.slice(u.lastIndexOf('/') + 1, u.lastIndexOf('.'))
  const raw = keyOf(img) + keyOf(sub)
  wbiMixin = { value: WBI_MIXIN_TAB.map((i) => raw[i]).join('').slice(0, 32), at: Date.now() }
  return wbiMixin.value
}

/** 给 GET 接口拼 WBI 签名（wts + w_rid）。 */
async function biliWbiUrl(base, params = {}) {
  const mixin = await biliMixin()
  const wts = Math.round(Date.now() / 1000)
  const all = { ...params, wts: String(wts) }
  const clean = (v) => String(v).replace(/[!'()*]/g, '')
  const query = Object.keys(all)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(clean(all[k]))}`)
    .join('&')
  const w_rid = crypto.createHash('md5').update(query + mixin).digest('hex')
  return `${base}?${query}&w_rid=${w_rid}`
}

/** 关注 / 粉丝 / 互关的统计数字。 */
async function biliRelationStat(mid) {
  const r = await biliFetch(`https://api.bilibili.com/x/relation/stat?vmid=${encodeURIComponent(mid)}&_=${Date.now()}`, {
    headers: { referer: `https://space.bilibili.com/${mid}` },
  })
  if (r.code !== 0) throw new Error(`读不了 B站 关系数据：${r.message || r.code}`)
  const d = r.data ?? {}
  return { mid: String(d.mid ?? mid), following: Number(d.following ?? 0), followers: Number(d.follower ?? 0) }
}

/** 关注列表（含互关）或粉丝列表。kind: 'followings' | 'followers'。 */
async function biliRelationList({ kind = 'followings', page = 1, limit = 20, mid = '' } = {}) {
  const me = String(mid || (await biliGetProfile()).mid)
  const isFollowers = kind === 'followers'
  const base = isFollowers
    ? 'https://api.bilibili.com/x/relation/followers'
    : 'https://api.bilibili.com/x/relation/followings'
  const params = isFollowers
    ? { vmid: me, pn: page, ps: limit, order: 'desc' }
    : { vmid: me, pn: page, ps: limit, order: 'desc', order_type: 'attention' }
  const url = await biliWbiUrl(base, params)
  const r = await biliFetch(url, { headers: { referer: `https://space.bilibili.com/${me}/relation/${isFollowers ? 'fans' : 'follow'}` } })
  if (r.code !== 0) throw new Error(`读不了${isFollowers ? '粉丝' : '关注'}列表：${r.message || r.code}`)
  const list = Array.isArray(r.data?.list) ? r.data.list : []
  return {
    me,
    total: Number(r.data?.total ?? list.length),
    list: list.map((u) => ({
      mid: String(u.mid ?? ''),
      uname: String(u.uname ?? ''),
      sign: String(u.sign ?? ''),
      // attribute: 0 未关注 / 2 已关注 / 6 互相关注 / 128 拉黑
      mutual: Number(u.attribute ?? 0) === 6,
      attribute: Number(u.attribute ?? 0),
      mtime: Number(u.mtime ?? 0),
    })),
  }
}

/** 按昵称搜人（拿 mid 用；搜人接口也要 WBI）。 */
async function biliSearchUser(keyword, limit = 5) {
  const size = Math.min(Math.max(Number(limit) || 5, 1), 10)
  const url = await biliWbiUrl('https://api.bilibili.com/x/web-interface/wbi/search/type', {
    search_type: 'bili_user',
    keyword,
    page: 1,
    page_size: size,
  })
  const r = await biliFetch(url, { headers: { referer: 'https://search.bilibili.com/' } })
  if (r.code !== 0) throw new Error(`搜不到人：${r.message || r.code}`)
  const list = Array.isArray(r.data?.result) ? r.data.result : []
  return list.map((u) => ({
    mid: String(u.mid ?? u.uid ?? ''),
    uname: String(u.uname ?? ''),
    sign: String(u.usign ?? ''),
    fans: u.fans ?? null,
    videos: u.videos ?? null,
  }))
}

/** 关注 / 取关 / 拉黑 / 取消拉黑。act: 1 关注, 2 取关, 5 拉黑, 6 取消拉黑。 */
async function biliModifyRelation({ fid, act }) {
  const c = biliCreds()
  const form = new URLSearchParams({ fid: String(fid), act: String(act), re_src: '11', csrf: String(c.bili_jct) })
  return biliFetch('https://api.bilibili.com/x/relation/modify', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://space.bilibili.com',
      referer: `https://space.bilibili.com/${fid}`,
    },
    body: form,
  })
}

// ---- B站 视频：看信息 / 点赞 / 评论（可 @ 人）/ 删自己的评论 ---------------
async function biliWbiSigned(params = {}) {
  const mixin = await biliMixin()
  const wts = Math.round(Date.now() / 1000)
  const all = { ...params, wts: String(wts) }
  const clean = (v) => String(v).replace(/[!'()*]/g, '')
  const query = Object.keys(all)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(clean(all[k]))}`)
    .join('&')
  const w_rid = crypto.createHash('md5').update(query + mixin).digest('hex')
  return { w_rid, wts: String(wts) }
}

async function biliVideoInfo({ bvid = '', aid = '' } = {}) {
  if (!bvid && !aid) throw new Error('给我 bvid（BV 号）或 aid')
  const q = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${encodeURIComponent(aid)}`
  const r = await biliFetch(`https://api.bilibili.com/x/web-interface/view?${q}`)
  if (r.code !== 0) throw new Error(`拿不到视频信息：${r.message || `code ${r.code}`}`)
  const d = r.data ?? {}
  return {
    aid: String(d.aid ?? aid),
    bvid: String(d.bvid ?? bvid),
    cid: String(d.cid ?? ''),
    title: String(d.title ?? ''),
    desc: String(d.desc ?? ''),
    owner: { mid: String(d.owner?.mid ?? ''), name: String(d.owner?.name ?? '') },
    stat: {
      view: Number(d.stat?.view ?? 0),
      like: Number(d.stat?.like ?? 0),
      reply: Number(d.stat?.reply ?? 0),
      danmaku: Number(d.stat?.danmaku ?? 0),
    },
    duration: Number(d.duration ?? 0),
    pages: Array.isArray(d.pages) ? d.pages.map((p) => ({ cid: String(p.cid), page: p.page, part: String(p.part ?? ''), duration: Number(p.duration ?? 0) })) : [],
    pubdate: Number(d.pubdate ?? 0),
  }
}

/** 自己有没有给这个稿件点赞（登录态）。 */
async function biliArchiveRelation({ bvid = '', aid = '' } = {}) {
  const q = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${encodeURIComponent(aid)}`
  const r = await biliFetch(`https://api.bilibili.com/x/web-interface/archive/relation?${q}`)
  if (r.code !== 0) return null
  return { like: Boolean(r.data?.like), fav: Boolean(r.data?.favorite ?? r.data?.fav), coin: Number(r.data?.coin ?? 0) }
}

/** 默认收藏夹（没有就新建一个「默认收藏夹」）。 */
async function biliDefaultFavFolder(createIfMissing = true) {
  const me = await biliGetProfile()
  const list = async () => {
    const r = await biliFetch(`https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${me.mid}`, {
      headers: { referer: 'https://www.bilibili.com/' },
    })
    if (r.code !== 0) throw new Error(`读收藏夹失败：${r.message || `code ${r.code}`}`)
    return Array.isArray(r.data?.list) ? r.data.list : []
  }
  let items = await list()
  if (!items.length && createIfMissing) {
    const c = biliCreds()
    const form = new URLSearchParams({ title: '默认收藏夹', privacy: '0', csrf: String(c.bili_jct) })
    const r = await biliFetch('https://api.bilibili.com/x/v3/fav/folder/add', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.bilibili.com',
        referer: 'https://www.bilibili.com/',
      },
      body: form,
    })
    if (r.code !== 0) throw new Error(`建收藏夹失败：${r.message || `code ${r.code}`}`)
    items = await list()
  }
  const f = items[0]
  if (!f) throw new Error('没有可用的收藏夹')
  return { id: String(f.id), title: String(f.title ?? '默认收藏夹'), count: Number(f.media_count ?? 0) }
}

/** 收藏 / 取消收藏（收藏到自己第一个收藏夹）。 */
async function biliFav({ bvid = '', aid = '', fav = true, folderId = '' }) {
  const c = biliCreds()
  const info = await biliVideoInfo({ bvid, aid })
  const folder = folderId ? { id: String(folderId), title: '(指定收藏夹)' } : await biliDefaultFavFolder(fav)
  const form = { rid: info.aid, type: '2', csrf: String(c.bili_jct) }
  if (fav) form.add_media_ids = folder.id
  else form.del_media_ids = folder.id
  const r = await biliFetch('https://api.bilibili.com/x/v3/fav/resource/deal', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://www.bilibili.com',
      referer: `https://www.bilibili.com/video/${info.bvid}`,
    },
    body: new URLSearchParams(form),
  })
  if (r.code !== 0) return { ok: false, error: r.message || `code ${r.code}`, info, folder }
  let rel = await biliArchiveRelation({ bvid: info.bvid, aid: info.aid })
  for (let i = 0; i < 3 && rel && rel.fav !== Boolean(fav); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 700))
    rel = await biliArchiveRelation({ bvid: info.bvid, aid: info.aid })
  }
  return { ok: true, info, folder, relation: rel, confirmed: rel ? rel.fav === Boolean(fav) : null }
}

/** 点赞 / 取消点赞。like=1 赞，like=2 取消。 */
async function biliLike({ bvid = '', aid = '', like = true }) {
  const c = biliCreds()
  const form = new URLSearchParams({ like: like ? '1' : '2', csrf: String(c.bili_jct) })
  if (bvid) form.set('bvid', bvid)
  else form.set('aid', String(aid))
  const r = await biliFetch('https://api.bilibili.com/x/web-interface/archive/like', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://www.bilibili.com',
      referer: `https://www.bilibili.com/video/${bvid || `av${aid}`}`,
    },
    body: form,
  })
  if (r.code !== 0 && r.code !== 65006) return { ok: false, error: r.message || `code ${r.code}`, raw: r }
  // 读回会慢一拍：最多等 3 次（65006 = 之前就赞过，一样算成功）
  let rel = await biliArchiveRelation({ bvid, aid })
  for (let i = 0; i < 3 && rel && rel.like !== Boolean(like); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 700))
    rel = await biliArchiveRelation({ bvid, aid })
  }
  const confirmed = rel ? rel.like === Boolean(like) : null
  return { ok: true, relation: rel, confirmed, already: r.code === 65006 }
}

/** 发一条视频评论；atNames 里的昵称会先搜成 mid，再作为真正的 @（会通知对方）。 */
async function biliComment({ bvid = '', aid = '', message = '', atNames = [] } = {}) {
  const c = biliCreds()
  const info = await biliVideoInfo({ bvid, aid })
  let text = String(message || '').trim()
  if (!text) throw new Error('评论不能是空的')
  const atMap = {}
  const mentions = []
  for (const raw of atNames) {
    const name = String(raw).replace(/^@/, '').trim()
    if (!name) continue
    let hit = null
    try {
      const found = await biliSearchUser(name, 5)
      hit = found.find((u) => u.uname === name) || found.find((u) => u.uname.includes(name)) || null
    } catch { /* 搜不到就不 @，正文里保留文字 */ }
    if (!hit) { mentions.push({ name, mid: '' }); continue }
    atMap[hit.uname] = Number(hit.mid)
    mentions.push({ name: hit.uname, mid: String(hit.mid) })
  }
  const mentionText = mentions.filter((m) => m.mid).map((m) => `@${m.name}`).join(' ')
  if (mentionText && !text.includes(mentionText)) text = `${mentionText} ${text}`
  if (text.length > 1000) throw new Error(`评论太长（${text.length} > 1000 字）`)
  const params = { type: '1', oid: info.aid, message: text, plat: '1', csrf: String(c.bili_jct) }
  if (Object.keys(atMap).length) params.at_name_to_mid = JSON.stringify(atMap)
  const signed = await biliWbiSigned(params)
  const url = `https://api.bilibili.com/x/v2/reply/add?w_rid=${signed.w_rid}&wts=${signed.wts}`
  const r = await biliFetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://www.bilibili.com',
      referer: `https://www.bilibili.com/video/${info.bvid}`,
    },
    body: new URLSearchParams(params).toString(),
  })
  if (r.code !== 0) return { ok: false, error: r.message || `code ${r.code}`, info, text }
  return {
    ok: true,
    info,
    text,
    rpid: String(r.data?.rpid ?? r.data?.rpid_str ?? ''),
    mentioned: mentions.filter((m) => m.mid),
  }
}

/** 删掉自己刚发的评论。 */
async function biliDeleteComment({ oid, rpid }) {
  const c = biliCreds()
  const form = new URLSearchParams({ type: '1', oid: String(oid), rpid: String(rpid), csrf: String(c.bili_jct) })
  const r = await biliFetch('https://api.bilibili.com/x/v2/reply/del', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://www.bilibili.com',
      referer: `https://www.bilibili.com/video/av${oid}`,
    },
    body: form,
  })
  return { ok: r.code === 0, error: r.code === 0 ? '' : (r.message || `code ${r.code}`) }
}


// ---- B站 视频内容：字幕 / 抽帧 / 热评（让"看视频"变成真的看）----------------
function mmss(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

/** 这段视频（第 N P）的字幕文本；B站 多半给的是 AI 自动字幕。 */
async function biliSubtitle({ bvid = '', aid = '', page = 1, maxChars = 3500 } = {}) {
  const info = await biliVideoInfo({ bvid, aid })
  const part = info.pages.find((p) => p.page === Number(page)) || info.pages[0]
  const cid = part?.cid || info.cid
  if (!cid) return { ok: false, reason: '拿不到 cid（这条视频没有分 P 信息）' }
  const r = await biliFetch(`https://api.bilibili.com/x/player/v2?aid=${encodeURIComponent(info.aid)}&cid=${encodeURIComponent(cid)}`, {
    headers: { referer: `https://www.bilibili.com/video/${info.bvid}` },
  })
  if (r.code !== 0) return { ok: false, reason: `读字幕信息失败：${r.message || `code ${r.code}`}` }
  const subs = Array.isArray(r.data?.subtitle?.subtitles) ? r.data.subtitle.subtitles : []
  if (!subs.length) return { ok: false, reason: '这条视频没有字幕（UP 没传，也没生成 AI 字幕）' }
  const pick = subs.find((s) => String(s.lan || '').startsWith('ai')) || subs[0]
  const raw = String(pick.subtitle_url || '')
  const url = raw.startsWith('//') ? `https:${raw}` : raw
  if (!url) return { ok: false, reason: '字幕地址是空的' }
  const res = await fetch(url, { headers: { 'user-agent': BILI_UA, referer: 'https://www.bilibili.com/' } })
  if (!res.ok) return { ok: false, reason: `字幕下载失败：HTTP ${res.status}` }
  const json = await res.json()
  const body = Array.isArray(json?.body) ? json.body : []
  if (!body.length) return { ok: false, reason: '字幕内容是空的' }
  const lines = []
  let bucket = { at: Number(body[0].from) || 0, text: '' }
  const flush = () => {
    if (bucket.text.trim()) lines.push(`[${mmss(bucket.at)}] ${bucket.text.trim()}`)
    bucket = { at: 0, text: '' }
  }
  for (const seg of body) {
    const text = String(seg.content || '').trim()
    if (!text) continue
    if (bucket.at === 0) bucket.at = Number(seg.from) || 0
    if (Number(seg.from) - bucket.at > 25) {
      flush()
      bucket.at = Number(seg.from) || 0
    }
    bucket.text += text
    if (/[。！？!?]$/.test(text)) flush()
  }
  flush()
  let text = lines.join('\n')
  const truncated = text.length > maxChars
  if (truncated) text = `${text.slice(0, maxChars)}…`
  return { ok: true, lang: String(pick.lan_doc || pick.lan || ''), text, truncated, duration: Number(part?.duration || info.duration || 0), page: part?.part || '' }
}

/** 抽几帧画面（DASH 最低清流 + ffmpeg；必须带 Referer 才不被防盗链拦）。 */
async function biliFrames({ bvid = '', aid = '', frames = 4, page = 1, ocr = 'auto' } = {}) {
  const { findFfmpeg } = await import('./video-probe.mjs')
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) throw new Error('找不到 ffmpeg（可设环境变量 SURFCORE_FFMPEG 指定路径）')
  const info = await biliVideoInfo({ bvid, aid })
  const part = info.pages.find((p) => p.page === Number(page)) || info.pages[0]
  const cid = part?.cid || info.cid
  if (!cid) throw new Error('拿不到 cid')
  const duration = Number(part?.duration || info.duration || 0)
  const pu = await biliFetch(`https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(info.bvid)}&cid=${encodeURIComponent(cid)}&qn=32&fnval=16`, {
    headers: { referer: `https://www.bilibili.com/video/${info.bvid}` },
  })
  if (pu.code !== 0) throw new Error(`拿播放地址失败：${pu.message || `code ${pu.code}`}（可能是付费/大会员/地区限制）`)
  const list = pu.data?.dash?.video ?? []
  if (!list.length) throw new Error('这条视频没有可抽帧的 DASH 流（番剧/付费内容常见）')
  const stream = [...list].sort((a, b) => (a.id - b.id) || (a.bandwidth - b.bandwidth))[0]
  const n = Math.max(1, Math.min(8, Math.round(Number(frames) || 4)))
  const span = duration || 60
  const tmpDir = path.join(tmpdir(), `bili-frames-${process.pid}-${Date.now()}`)
  mkdirSync(tmpDir, { recursive: true })
  const out = []
  try {
    for (let i = 0; i < n; i += 1) {
      const at = Math.max(0, Math.min(span - 1, span * ((i + 0.5) / n)))
      const file = path.join(tmpDir, `f${i}.jpg`)
      execFileSync(ffmpeg, [
        '-hide_banner', '-loglevel', 'error',
        '-headers', `Referer: https://www.bilibili.com/\r\nUser-Agent: ${BILI_UA}\r\n`,
        '-ss', String(Math.round(at)), '-i', stream.baseUrl,
        '-frames:v', '1', '-vf', "scale='if(gt(a,1),640,-2)':'if(gt(a,1),-2,640)'", '-q:v', '3', '-y', file,
      ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 90000 })
      const buf = readFileSync(file)
      if (buf.length > 200) out.push({ at, buf, file })
    }
    if (!out.length) throw new Error('一帧都没抽出来（视频流可能被防盗链拦了）')
    // 画面文字识别（默认只读 2 帧，慢；off 可关）
    const mode = normalizeOcrMode(ocr)
    let ocrRes = { mode, ok: false, reason: '没做 OCR' }
    const targets = pickOcrFrames(out.map((f) => f.file), mode, 4)
    if (targets.length) {
      const or = ocrImages(targets)
      if (or.ok) {
        ocrRes = {
          mode,
          ok: true,
          items: or.items
            .map((it) => ({ at: out.find((f) => f.file === it.path)?.at ?? 0, lines: it.lines }))
            .filter((it) => it.lines.length),
        }
      } else {
        ocrRes = { mode, ok: false, reason: or.reason }
      }
    }
    return { frames: out.map(({ at, buf }) => ({ at, buf })), ocr: ocrRes, size: `${stream.width}x${stream.height}`, duration }
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

/** 热门评论（知道大家在聊什么）。 */
async function biliTopComments({ bvid = '', aid = '', count = 5 } = {}) {
  const info = await biliVideoInfo({ bvid, aid })
  const ps = Math.max(1, Math.min(20, Math.round(Number(count) || 5)))
  const r = await biliFetch(`https://api.bilibili.com/x/v2/reply/main?type=1&oid=${encodeURIComponent(info.aid)}&next=0&mode=3&ps=${ps}`, {
    headers: { referer: `https://www.bilibili.com/video/${info.bvid}` },
  })
  if (r.code !== 0) return { ok: false, reason: `读评论失败：${r.message || `code ${r.code}`}` }
  const list = (Array.isArray(r.data?.replies) ? r.data.replies : []).slice(0, ps)
    .map((x) => ({
      user: String(x?.member?.uname ?? ''),
      text: String(x?.content?.message ?? '').replace(/\s+/g, ' ').slice(0, 160),
      like: Number(x?.like ?? 0),
    }))
    .filter((x) => x.text)
  return { ok: true, list }
}

/** 发弹幕的当日记录（限频用，按角色存）。 */
function danmakuStateFile() {
  const base = path.dirname(relationFile())
  return path.join(base, 'danmaku.json')
}
function danmakuRecent() {
  try {
    const db = JSON.parse(readFileSync(danmakuStateFile(), 'utf8'))
    const list = Array.isArray(db?.sends) ? db.sends : []
    const cut = Date.now() - 24 * 3600 * 1000
    return list.filter((x) => Number(x) > cut)
  } catch {
    return []
  }
}
function danmakuNote(ts) {
  const list = [...danmakuRecent(), ts].slice(-50)
  try {
    const file = danmakuStateFile()
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, sends: list }, null, 2)}\n`)
    renameSync(`${file}.tmp`, file)
  } catch { /* 记录失败不影响发送 */ }
}

/** 发一条视频弹幕（必须带时间点；一天最多两条、两条间隔至少 8 秒）。 */
async function biliDanmaku({ bvid = '', aid = '', message = '', atSec = 0, page = 1, mode = 1, color = 16777215 } = {}) {
  const msg = String(message || '').replace(/\s+/g, ' ').trim()
  if (!msg) throw new Error('弹幕内容是空的')
  if (msg.length > 100) throw new Error(`弹幕太长了（${msg.length} 字，上限 100）`)
  if (/https?:\/\//i.test(msg)) throw new Error('弹幕里别放链接')
  const recent = danmakuRecent()
  if (recent.length >= 2) throw new Error(`今天已经发过 ${recent.length} 条弹幕了，够了（防止刷屏）`)
  const last = recent.length ? Math.max(...recent) : 0
  if (last && Date.now() - last < 8000) throw new Error('上一条弹幕刚发出去，等十秒再说')
  const info = await biliVideoInfo({ bvid, aid })
  const part = info.pages.find((p) => p.page === Number(page)) || info.pages[0]
  const cid = part?.cid || info.cid
  if (!cid) throw new Error('拿不到 cid')
  const progress = Math.max(0, Math.round(Number(atSec) * 1000))
  if (!Number.isFinite(progress) || progress <= 0) throw new Error('得给个时间点（第几秒），比如 125 表示 2 分 05 秒')
  const body = new URLSearchParams({
    type: '1',
    oid: String(cid),
    bvid: info.bvid,
    msg,
    progress: String(progress),
    mode: String(mode === 4 || mode === 5 ? mode : 1),
    fontsize: '25',
    color: String(Math.max(0, Math.min(16777215, Math.round(Number(color) || 16777215)))),
    pool: '0',
    plat: '1',
    rnd: String(Date.now()),
    csrf: String(biliCreds().bili_jct),
  })
  const r = await biliFetch('https://api.bilibili.com/x/v2/dm/post', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://www.bilibili.com',
      referer: `https://www.bilibili.com/video/${info.bvid}`,
    },
    body,
  })
  if (r.code !== 0) {
    const map = {
      36703: 'B站 说你发得太快了，歇一会儿再发',
      367018: '弹幕被 B站 拦了（内容可能触发了词库），换个说法',
      34005: '账号还没解锁弹幕（可能是新号/等级不够/被封禁）',
      '-400': 'B站 拒绝了这条弹幕（参数或内容不合规）',
      '-403': '没权限发弹幕（登录态过期或账号受限）',
    }
    throw new Error(map[String(r.code)] || `B站 没发出去：${r.message || `code ${r.code}`}`)
  }
  danmakuNote(Date.now())
  return {
    ok: true,
    dmid: String(r.data?.dmid_str ?? r.data?.dmid ?? ''),
    title: info.title,
    at: progress / 1000,
    remaining: Math.max(0, 2 - danmakuRecent().length),
    visible: r.data?.visible !== false,
  }
}

/** 说话用的额度/花费快照（插件每 10 分钟写一次，桥接用它做预算闸门）。 */
function tokenUsageSnapshot() {
  const dshHome = process.env.DSH_MEME_HOME
    ? path.dirname(String(process.env.DSH_MEME_HOME))
    : (process.env.DSH_HOME || path.join(homedir(), '.dsh'))
  const dir = path.join(dshHome, 'surfcore')
  const daily = readJson(path.join(dir, 'token-usage-daily.json'), null)
  const state = readJson(path.join(dir, 'token-usage-state.json'), null)
  const cfg = readJson(path.join(dshHome, 'surfcore', 'config.json'), {})
  const guard = cfg?.socialV2?.tokenGuard ?? {}
  const rawLimit = guard.maxDailyCostCNY
  const n = Number(rawLimit)
  const limit = rawLimit === undefined || rawLimit === null || !Number.isFinite(n) ? 8 : (n > 0 ? n : null)
  return { daily, state, limit }
}

function fmtTokens(n) {
  const v = Number(n) || 0
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`
  if (v >= 1e4) return `${(v / 1e4).toFixed(1)} 万`
  return String(Math.round(v))
}

// ---- 人际档案（relations.json）------------------------------------------------
// 规则的唯一实现在仓库里：src/relations.js（唯一的写者 + 读法），src/person-card.js 是它的读者。
// 这段以前只活在本文件里——仓库外、没有版本控制、没有测试，而记忆卡和人物卡读的是同一份
// relations.json：一份数据两套实现，改一边就漂。现在这里退成薄壳：
//   找到当前角色的档案 → 调仓库里的模块 → 把结果说成人话。
// 模块加载不起来时不做静默回退（回退 = 又变回两套实现），而是让 relation_* 明确报「去哪儿修」。

// 原子写（tmp + rename）。这是本服务多个工具共用的公共 helper——knowledge_note 记笔记、
// 加好友/进群的每日计数等都在用。P0-a.2 把 relations 段切出去时误把它的定义也带走了，
// 导致 knowledge_note 报 `writeFileSyncHard is not defined`；这里原样补回（照原 4353 行）。
function writeFileSyncHard(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
}

const RELATION_REPO = path.resolve(process.env.SURFCORE_REPO || REPO_ROOT)
const RELATION_LIB_FILE = path.join(RELATION_REPO, 'src', 'relations.js')
let RELATION_LIB = null
let RELATION_LIB_ERROR = ''

/** 启动时加载一次；失败只记原因，等真正用到 relation_* 工具时再报出来。 */
async function loadRelationLib() {
  try {
    RELATION_LIB = await import(pathToFileURL(RELATION_LIB_FILE).href)
    RELATION_LIB_ERROR = ''
  } catch (err) {
    RELATION_LIB = null
    RELATION_LIB_ERROR = String(err?.message || err)
  }
  return RELATION_LIB
}

/** 同步取模块；没起来就抛出「可行动」的错，而不是悄悄用旧逻辑。 */
function relationsLib() {
  if (!RELATION_LIB) {
    throw new Error(
      `关系档案模块没加载起来：${RELATION_LIB_FILE}（${RELATION_LIB_ERROR || '还没加载'}）。`
      + '确认仓库在不在，或用 SURFCORE_REPO 指到仓库根，再重启这个 MCP 服务。',
    )
  }
  return RELATION_LIB
}

// 主人不是「算」出来的档位，他就是主人
let ownerUinCache = { at: 0, uin: '' }
function ownerUin() {
  if (Date.now() - ownerUinCache.at < 60000) return ownerUinCache.uin
  let uin = ''
  try {
    const cfg = JSON.parse(readFileSync(SURFCORE_CONFIG, 'utf8'))
    uin = String(cfg.ownerQQ ?? '').trim()
  } catch {}
  ownerUinCache = { at: Date.now(), uin }
  return uin
}

/** 档位说成人话；主人直接是主人（判据在仓库里，与写者同一份）。 */
function tierLabel(uin, tier) {
  return relationsLib().tierLabelFor(tier, { uin: String(uin ?? ''), ownerUin: ownerUin() })
}

/** 当前角色的 relations.json 路径（跟着 current.json 走，切角色就换一份）。 */
function relationFile() {
  const dshHome = process.env.DSH_MEME_HOME
    ? path.dirname(String(process.env.DSH_MEME_HOME))
    : (process.env.DSH_HOME || path.join(homedir(), '.dsh'))
  const charRoot = path.join(dshHome, 'surfcore', 'characters')
  const cur = readJson(path.join(charRoot, 'current.json'), null)
  const dir = String(cur?.dir || '').trim()
  const base = dir || path.join(charRoot, 'default')
  mkdirSync(base, { recursive: true })
  return path.join(base, 'relations.json')
}

/** 把资料卡里的性别/年龄/生日写进人际档案（幂等；出错不影响主流程）。 */
async function mergeProfile(uin, patch = {}) {
  // [localpatch:relation-profile] 规则、原子写、写锁都在仓库里；这里只负责「哪份档案」。
  try {
    const REL = relationsLib()
    const out = REL.updateRelations(relationFile(), (db) => REL.mergePersonProfile(db, uin, patch))
    return out.result?.rec ?? null
  } catch { return null }
}

// describePerson / findPerson 的实现也搬去了仓库（src/relations.js 的 describePerson、relationEntryOf）。
// 这里不留副本——「一份数据两套实现」正是这次要修的病。

// ---- 知识笔记：每个角色一份 knowledge.json（主题 + 要点 + 来源 + 信心）--------
function knowledgeFile() {
  return path.join(path.dirname(relationFile()), 'knowledge.json')
}

function knowledgeLoad() {
  const db = readJson(knowledgeFile(), null)
  if (!db || typeof db !== 'object' || !db.notes) return { version: 1, notes: [] }
  return { version: 1, notes: Array.isArray(db.notes) ? db.notes : [] }
}

function knowledgeSave(db) {
  const file = knowledgeFile()
  writeFileSyncHard(file, JSON.stringify({ version: 1, notes: db.notes ?? [] }, null, 2))
  return file
}

function noteId(topic) {
  const h = crypto.createHash('sha1').update(String(topic).trim().toLowerCase()).digest('hex').slice(0, 10)
  return `k-${h}`
}

function asList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  const raw = String(v ?? '').trim()
  // 有些调用方会把数组序列化成 JSON 字符串传进来
  if (raw.startsWith('[') && raw.endsWith(']')) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean)
    } catch { /* 不是合法 JSON，按分隔符切 */ }
  }
  return raw.split(/\s*[；;\n]\s*/).map((x) => x.trim()).filter(Boolean)
}

function describeNote(n, withIndex = 0) {
  const head = `${withIndex ? `${withIndex}. ` : ''}${n.topic}${n.confidence ? `（${n.confidence}）` : ''}`
  const bits = [head]
  for (const p of n.points ?? []) bits.push(`   · ${p}`)
  if (n.source) bits.push(`   来源：${n.source}`)
  if (Array.isArray(n.tags) && n.tags.length) bits.push(`   标签：${n.tags.join(' / ')}`)
  if (n.usedTimes) bits.push(`   用过 ${n.usedTimes} 次`)
  return bits.join('\n')
}

function noteScore(n, tokens) {
  const hay = [n.topic, ...(n.points ?? []), ...(n.tags ?? [])].join(' ').toLowerCase()
  let score = 0
  for (const t of tokens) {
    if (!t) continue
    const idx = hay.indexOf(t)
    if (idx < 0) continue
    score += 1
    if (String(n.topic).toLowerCase().includes(t)) score += 2
  }
  return score
}


/** 从一条 QQ 消息里取出图片（走 get_msg + get_image/url）。 */
async function fetchMessageImage(key, messageId) {
  const id = /^\d+$/.test(String(messageId)) ? Number(messageId) : String(messageId)
  const msg = await oneBotAction('get_msg', { message_id: id })
  const segs = Array.isArray(msg?.message) ? msg.message : []
  const seg = segs.find((s) => String(s?.type) === 'image')
  if (!seg) throw new Error('这条消息里没有图片')
  let url = String(seg.data?.url || '').trim()
  const file = String(seg.data?.file || '').trim()
  if (!url && file) {
    try {
      const info = await oneBotAction('get_image', { file })
      url = String(info?.url || info?.file || '').trim()
    } catch { /* 落到下面的报错 */ }
  }
  if (!url) throw new Error('这张图拿不到下载地址（可能已过期）')
  const buf = await safeFetchBytes(url, MAX_BYTES)
  return { buf, ext: extFor(file || url), seg, msg }
}

/** 扫最近消息，按图片 file 签名统计重复次数。 */
async function scanRepeats(key, count) {
  const m = String(key || '').match(/^(group|private):(\d+)$/)
  if (!m) throw new Error('key 需要是 "group:群号" 或 "private:QQ号"')
  const params = m[1] === 'group'
    ? { group_id: Number(m[2]), count, reverse_order: false }
    : { user_id: Number(m[2]), count, reverse_order: false }
  const data = m[1] === 'group'
    ? await oneBotAction('get_group_msg_history', params)
    : await oneBotAction('get_friend_msg_history', params)
  const list = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : [])
  const bySig = new Map()
  for (const msg of list) {
    const mid = String(msg?.message_id ?? msg?.messageId ?? '')
    const segs = Array.isArray(msg?.message) ? msg.message : []
    for (const s of segs) {
      if (String(s?.type) !== 'image') continue
      const file = String(s?.data?.file || '').trim()
      const url = String(s?.data?.url || '').trim()
      const sig = file || url
      if (!sig) continue
      const cur = bySig.get(sig) || { sig, count: 0, lastMessageId: '', url }
      cur.count += 1
      if (mid) cur.lastMessageId = mid
      cur.url = url || cur.url
      bySig.set(sig, cur)
    }
  }
  const repeats = [...bySig.values()]
    .sort((a, b) => b.count - a.count)
    .map((r) => ({
      ...r,
      urlShort: r.url ? r.url.replace(/^https?:\/\//, '').slice(0, 70) : r.sig.slice(0, 70),
    }))
  return { repeats, total: list.length }
}

/** 好友列表（备注名 remark / 昵称 nickname / QQ 号）。 */
async function listFriends() {
  const data = await oneBotAction('get_friend_list', {})
  const list = Array.isArray(data) ? data : (Array.isArray(data?.list) ? data.list : [])
  return list
    .map((f) => ({
      user_id: String(f.user_id ?? f.uin ?? ''),
      nickname: String(f.nickname ?? f.nick ?? ''),
      remark: String(f.remark ?? ''),
    }))
    .filter((f) => /^\d+$/.test(f.user_id))
}

/** 找一条视频消息：给了 messageId 就用它，否则从最近历史里翻最新的一条 video。 */
async function findVideoMessage(key, messageId, count) {
  const m = String(key || '').match(/^(group|private):(\d+)$/)
  if (!m) throw new Error('key 需要是 "group:群号" 或 "private:QQ号"')
  const kind = m[1]
  const pick = (segs) => (Array.isArray(segs) ? segs.find((s) => String(s?.type) === 'video') : null)
  const shape = (seg) => ({
    url: String(seg?.data?.url || '').trim(),
    file: String(seg?.data?.file || seg?.data?.file_name || '').trim(),
  })
  if (messageId !== undefined && messageId !== null && String(messageId).trim() !== '') {
    const id = /^-?\d+$/.test(String(messageId)) ? Number(messageId) : String(messageId)
    const msg = await oneBotAction('get_msg', { message_id: id })
    const seg = pick(msg?.message)
    if (!seg) throw new Error('这条消息里没有视频')
    return { messageId: String(id), ...shape(seg) }
  }
  const n = Math.max(1, Math.min(100, Math.round(Number(count) || 30)))
  const params = kind === 'group'
    ? { group_id: Number(m[2]), count: n }
    : { user_id: Number(m[2]), count: n }
  const data = kind === 'group'
    ? await oneBotAction('get_group_msg_history', params)
    : await oneBotAction('get_friend_msg_history', params)
  const list = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : [])
  for (let i = list.length - 1; i >= 0; i--) {
    const seg = pick(list[i]?.message)
    if (!seg) continue
    const shaped = shape(seg)
    if (!shaped.url && !shaped.file) continue
    return { messageId: String(list[i]?.message_id ?? ''), ...shaped }
  }
  throw new Error(`最近 ${n} 条消息里没有视频`)
}

/** 找一条语音消息：给了 messageId 就用它，否则从最近历史里翻最新的一条 record。 */
async function findVoiceMessage(key, messageId, count) {
  const m = String(key || '').match(/^(group|private):(\d+)$/)
  if (!m) throw new Error('key 需要是 "group:群号" 或 "private:QQ号"')
  const kind = m[1]
  const pick = (segs) => (Array.isArray(segs) ? segs.find((s) => String(s?.type) === 'record') : null)
  if (messageId !== undefined && messageId !== null && String(messageId).trim() !== '') {
    const id = /^-?\d+$/.test(String(messageId)) ? Number(messageId) : String(messageId)
    const msg = await oneBotAction('get_msg', { message_id: id })
    const seg = pick(msg?.message)
    if (!seg) throw new Error('这条消息里没有语音')
    const file = String(seg.data?.file || '').trim()
    if (!file) throw new Error('这条语音拿不到文件标识（可能已过期）')
    return { messageId: String(id), file, seconds: Number(seg.data?.duration) || null }
  }
  const n = Math.max(1, Math.min(100, Math.round(Number(count) || 20)))
  const params = kind === 'group'
    ? { group_id: Number(m[2]), count: n }
    : { user_id: Number(m[2]), count: n }
  const data = kind === 'group'
    ? await oneBotAction('get_group_msg_history', params)
    : await oneBotAction('get_friend_msg_history', params)
  const list = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : [])
  // 历史默认是「新→旧」，从后往前是为了兼容「旧→新」的实现
  for (let i = list.length - 1; i >= 0; i--) {
    const msg = list[i]
    const seg = pick(msg?.message)
    if (!seg) continue
    const file = String(seg.data?.file || '').trim()
    if (!file) continue
    return { messageId: String(msg?.message_id ?? ''), file, seconds: Number(seg.data?.duration) || null }
  }
  throw new Error(`最近 ${n} 条消息里没有语音`)
}

/** 找一条卡片消息：给了 messageId 就用它，否则从最近历史里翻最新的一条 json / xml 卡片。 */
async function findCardMessage(key, messageId, count) {
  const m = String(key || '').match(/^(group|private):(\d+)$/)
  if (!m) throw new Error('key 需要是 "group:群号" 或 "private:QQ号"')
  const kind = m[1]
  const cardTypes = new Set(['json', 'xml', 'light_app', 'ark', 'share'])
  const pick = (segs) => (Array.isArray(segs) ? segs.find((s) => cardTypes.has(String(s?.type))) : null)
  if (messageId !== undefined && messageId !== null && String(messageId).trim() !== '') {
    const id = /^-?\d+$/.test(String(messageId)) ? Number(messageId) : String(messageId)
    const msg = await oneBotAction('get_msg', { message_id: id })
    const seg = pick(msg?.message)
    if (!seg) throw new Error('这条消息里没有卡片')
    return { messageId: String(id), seg }
  }
  const n = Math.max(1, Math.min(200, Math.round(Number(count) || 40)))
  const params = kind === 'group' ? { group_id: Number(m[2]), count: n } : { user_id: Number(m[2]), count: n }
  const data = kind === 'group'
    ? await oneBotAction('get_group_msg_history', params)
    : await oneBotAction('get_friend_msg_history', params)
  const list = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : [])
  for (let i = list.length - 1; i >= 0; i--) {
    const seg = pick(list[i]?.message)
    if (seg) return { messageId: String(list[i]?.message_id ?? ''), seg }
  }
  throw new Error(`最近 ${n} 条消息里没有卡片消息`)
}

/** 从卡片段里抽出标题 / 描述 / 链接 / 封面（兼容 json 卡片与 xml 卡片）。 */
function parseCard(seg) {
  const d = seg?.data ?? {}
  const out = { app: '', tag: '', title: '', desc: '', url: '', preview: '' }
  const rawJson = typeof d.data === 'string' ? d.data : (typeof d.content === 'string' ? d.content : '')
  if (String(seg?.type) === 'xml' || (!rawJson && typeof d === 'string')) {
    const xml = typeof seg === 'string' ? seg : (typeof d.data === 'string' ? d.data : JSON.stringify(d))
    const pick = (tag) => {
      const re = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([^\\]<]*?)(?:\\]\\]>)?</${tag}>`, 'i')
      return String(xml.match(re)?.[1] ?? '').trim()
    }
    out.title = pick('title')
    out.desc = pick('summary') || pick('desc')
    out.url = pick('url') || pick('brief')
    out.preview = pick('picture')
    out.app = 'xml 卡片'
    return out
  }
  let obj = null
  try { obj = JSON.parse(rawJson) } catch { obj = null }
  if (!obj) {
    out.title = String(d.title ?? d.prompt ?? '').trim()
    out.desc = String(d.desc ?? d.summary ?? '').trim()
    out.url = String(d.url ?? d.jumpUrl ?? '').trim()
    out.app = String(d.app ?? seg?.type ?? '')
    return out
  }
  out.app = String(obj.app ?? '')
  const meta = obj.meta && typeof obj.meta === 'object' ? obj.meta : {}
  const entries = Object.entries(meta)
  const urlKeys = ['jumpUrl', 'qqdocurl', 'url', 'detailUrl', 'h5url', 'jumpUrlH5', 'playUrl', 'musicUrl', 'twm']
  for (const [, v] of entries) {
    if (!v || typeof v !== 'object') continue
    for (const k of urlKeys) {
      const val = typeof v[k] === 'string' ? v[k].trim() : ''
      if (!out.url && /^https?:\/\//i.test(val)) out.url = val
    }
    if (!out.title) {
      const t = v.title ?? v.desc ?? v.summary ?? v.name ?? ''
      if (typeof t === 'string' && t.trim()) out.title = t.trim()
    }
    if (!out.desc) {
      const s = v.desc ?? v.summary ?? v.description ?? ''
      if (typeof s === 'string' && s.trim() && s.trim() !== out.title) out.desc = s.trim()
    }
    if (!out.tag) {
      const t = v.tag ?? v.source ?? v.appname ?? ''
      if (typeof t === 'string' && t.trim()) out.tag = t.trim()
    }
    if (!out.preview) {
      const p = v.preview ?? v.previewPicUrl ?? v.imageUrl ?? v.icon ?? ''
      if (typeof p === 'string' && /^https?:\/\//i.test(p)) out.preview = p.trim()
    }
  }
  if (!out.title && typeof obj.prompt === 'string') out.title = obj.prompt.replace(/^\[[^\]]*\]/, '').trim()
  return out
}

// ─────────────────────────── MCP stdio 服务器 ───────────────────────────

const SERVER_INFO = { name: 'qq-image', version: '1.0.0' }

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}
function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n')
}

async function handle(msg) {
  const { id, method, params } = msg || {}
  if (method === undefined) return
  const isNotification = id === undefined || id === null
  switch (method) {
    case 'initialize': {
      const version = params?.protocolVersion || '2024-11-05'
      const result = {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      }
      if (!isNotification) reply(id, result)
      return
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return
    case 'ping':
      if (!isNotification) reply(id, {})
      return
    case 'tools/list':
      if (!isNotification) reply(id, { tools: visibleTools() })
      return
    case 'tools/call': {
      const name = params?.name
      const args = params?.arguments || {}
      try {
        const result = await callTool(name, args)
        if (!isNotification) reply(id, result)
      } catch (error) {
        log(`tool ${name} failed: ${error?.message ?? error}`)
        if (!isNotification) reply(id, textResult(`出错：${error?.message ?? error}`, true))
      }
      return
    }
    default:
      if (!isNotification) replyError(id, -32601, `Method not found: ${method}`)
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    if (!line) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    handle(msg).catch((error) => {
      log(`handle failed: ${error?.message ?? error}`)
      if (msg?.id !== undefined) replyError(msg.id, -32603, String(error?.message ?? error))
    })
  }
})
// 关系档案模块先加载好。失败不拦启动：relation_* 被调用时会明确报「去哪儿修」，其它工具照常。
try {
  const REL = await loadRelationLib()
  log(REL
    ? `关系档案模块已加载：${RELATION_LIB_FILE}`
    : `关系档案模块没加载起来：${RELATION_LIB_FILE}（${RELATION_LIB_ERROR}）——relation_* 会报错，别静默按老逻辑写`)
} catch (error) {
  log('关系档案模块加载异常：' + String(error?.message ?? error))
}
try {
  const r = startReminderLoop()
  if (r.pending) log(`提醒已挂上：${r.armed}/${r.pending} 条`)
} catch (error) {
  log('提醒初始化失败：' + String(error?.message ?? error))
}
process.stdin.on('end', () => process.exit(0))
