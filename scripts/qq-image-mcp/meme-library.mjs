/**
 * 小鲸鱼自己的表情仓库（不碰 dsh-meme 的 index.db，也不碰 QQ 官方收藏）。
 *
 * 目录：~/.dsh/surfcore/meme-library/
 *   index.json          条目表
 *   memes/<tag>/<sha256>.<ext>
 *
 * 条目：{ id, file, tag, caption, keywords, sha256, bytes, count, seen, addedAt, lastSeenAt, source }
 *   count = 收藏次数（同一张图重复收藏会 +1）
 *   seen  = 在聊天里被观察到出现的次数（qq_meme_scan 累加，用来判断"重复率高的梗图"）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const HOME = homedir()
export const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
export const LIB_DIR = path.join(DSH_HOME, 'surfcore', 'meme-library')
const INDEX = path.join(LIB_DIR, 'index.json')
export const TAGS = ['happy', 'angry', 'sad', 'shy', 'confused', 'daily']

function ensureDir(dir = LIB_DIR) {
  mkdirSync(dir, { recursive: true })
}

export function readLib() {
  try {
    const data = JSON.parse(readFileSync(INDEX, 'utf8'))
    if (data && Array.isArray(data.items)) return data
  } catch { /* 还没建 */ }
  return { version: 1, items: [] }
}

function writeLib(lib) {
  ensureDir()
  writeFileSync(INDEX, `${JSON.stringify(lib, null, 2)}\n`, 'utf8')
}

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function extOf(name = '', fallback = '.jpg') {
  const m = String(name).toLowerCase().match(/\.(jpe?g|png|gif|webp|bmp)$/)
  return m ? `.${m[1] === 'jpeg' ? 'jpg' : m[1]}` : fallback
}

function normalizeTag(tag, fallback = 'daily') {
  const t = String(tag || '').trim().toLowerCase()
  return TAGS.includes(t) ? t : fallback
}

export function itemPath(item) {
  return path.join(LIB_DIR, item.file)
}

/** 存一张图进本库；已存在则 count+1。 */
export function saveImage({ buf, ext = '.jpg', tag = 'daily', caption = '', keywords = '', source = null }) {
  const hash = sha256(buf)
  const lib = readLib()
  const existed = lib.items.find((it) => it.sha256 === hash)
  const now = new Date().toISOString()
  if (existed) {
    existed.count = Number(existed.count || 0) + 1
    existed.lastSeenAt = now
    if (caption && !existed.caption) existed.caption = caption
    if (keywords) existed.keywords = mergeKeywords(existed.keywords, keywords)
    if (source) existed.lastSource = source
    writeLib(lib)
    return { item: existed, duplicate: true }
  }
  const t = normalizeTag(tag)
  const id = `own-${hash.slice(0, 10)}`
  const file = path.join('memes', t, `${id}${ext}`)
  const abs = path.join(LIB_DIR, file)
  ensureDir(path.dirname(abs))
  writeFileSync(abs, buf)
  const item = {
    id,
    file,
    tag: t,
    caption: String(caption || '').slice(0, 120),
    keywords: String(keywords || '').slice(0, 200),
    sha256: hash,
    bytes: buf.length,
    count: 1,
    seen: 0,
    addedAt: now,
    lastSeenAt: now,
    source: source || null,
  }
  lib.items.push(item)
  writeLib(lib)
  return { item, duplicate: false }
}

function mergeKeywords(a = '', b = '') {
  const set = new Set(String(a).split(/[\s,，]+/).filter(Boolean))
  for (const k of String(b).split(/[\s,，]+/).filter(Boolean)) set.add(k)
  return [...set].slice(0, 20).join(' ')
}

/** 记一次"在聊天里又看到这张图"，返回累计次数。 */
export function noteSeen(hash, by = 1) {
  const lib = readLib()
  const item = lib.items.find((it) => it.sha256 === hash)
  if (!item) return 0
  item.seen = Number(item.seen || 0) + by
  item.lastSeenAt = new Date().toISOString()
  writeLib(lib)
  return item.seen
}

export function findByHash(hash) {
  return readLib().items.find((it) => it.sha256 === hash) || null
}

export function searchLib(query = '', limit = 8) {
  const items = readLib().items.filter((it) => existsSync(itemPath(it)))
  const q = String(query || '').trim().toLowerCase()
  if (!q) return items.slice(-limit).reverse()
  const tokens = q.split(/[\s,，]+/).filter(Boolean)
  const scored = []
  for (const it of items) {
    const hay = `${it.tag} ${it.caption} ${it.keywords}`.toLowerCase()
    let score = 0
    for (const t of tokens) if (hay.includes(t)) score += 1
    if (score) scored.push({ it, score })
  }
  scored.sort((a, b) => b.score - a.score || Number(b.it.count || 0) - Number(a.it.count || 0))
  return scored.slice(0, limit).map((x) => x.it)
}

export function libraryStats() {
  const lib = readLib()
  const alive = lib.items.filter((it) => existsSync(itemPath(it)))
  const bytes = alive.reduce((sum, it) => sum + (Number(it.bytes) || 0), 0)
  return { total: alive.length, bytes, items: alive }
}

export function extFor(name) {
  return extOf(name)
}

export function sizeOf(item) {
  try { return statSync(itemPath(item)).size } catch { return Number(item.bytes) || 0 }
}
