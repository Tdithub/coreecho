/**
 * 只读版表情包索引（从 dsh-meme 的 memes.js 抽出来的最小实现）。
 *
 * 为什么不用 import dsh-meme/memes.js：那个文件第一行 `import { defineTool } from
 * '@deepseek-ai/dsh-tools'`，而 @deepseek-ai/dsh-tools 是 DSH 运行时内部包，
 * 在插件自己的 node_modules 里解析不到 → 独立进程 import 会直接抛
 * `Cannot find package '@deepseek-ai/dsh-tools'`。
 *
 * 这里按 dsh-meme/memes.js 的同一套语义复刻（2026-11 版本，dsh-meme 0.1.78）：
 * 图库扫描 / 情绪桶 / 关键词命中排序 / 缩图路径解析，都与插件里的行为一致。
 * 只读：不写库、不常驻连接（开关库一次读完）。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const { join, resolve, sep, basename } = path
const isAbsolute = path.isAbsolute

/** dsh 的 home 目录（与 dsh-meme 一致，可被 DSH_MEME_HOME 覆盖）。 */
export function dshHome() {
  return process.env.DSH_MEME_HOME || homedir()
}

/** 插件包内自带图库目录：<dsh-meme>/memes。 */
export function bundledPacksDir(memePkg) {
  return join(memePkg, 'memes')
}

export function defaultPacksDir() {
  return join(dshHome(), '.dsh', 'meme-packs')
}

export function defaultMemeRoot(memePkg) {
  return join(bundledPacksDir(memePkg), 'dafeiyu-001')
}

export function isPackDir(dir) {
  try {
    return !!dir && existsSync(dir) && existsSync(join(dir, 'index.db'))
  } catch {
    return false
  }
}

function readPackMeta(dir, id, source) {
  let name = id
  let version = null
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    name = manifest.name || manifest.title || id
    version = manifest.version ?? null
  } catch { /* 没有 manifest 也能用 */ }
  return { id, path: dir, source, name, version }
}

/** 扫图库：内置包 + 用户扫描目录（含历史遗留的嵌套包形态）。同 id 先到先得。 */
export function scanPacks(memePkg, packsDir = defaultPacksDir()) {
  const byId = new Map()
  const addPack = (dir, id, source) => {
    if (!id || byId.has(id)) return
    byId.set(id, readPackMeta(dir, id, source))
  }
  const addFrom = (parent, source) => {
    if (!parent || !existsSync(parent)) return
    if (isPackDir(parent)) addPack(parent, basename(parent), source)
    let names
    try { names = readdirSync(parent) } catch { return }
    for (const name of names) {
      const dir = join(parent, name)
      if (!isPackDir(dir)) continue
      addPack(dir, name, source)
      let subs
      try { subs = readdirSync(dir) } catch { continue }
      for (const sub of subs) {
        const subdir = join(dir, sub)
        if (isPackDir(subdir)) addPack(subdir, sub, source)
      }
    }
  }
  addFrom(bundledPacksDir(memePkg), 'bundled')
  addFrom(packsDir, 'user')
  return [...byId.values()]
}

/** 设置 packId > memeRoot > 内置默认。 */
export function resolveActiveRoot(memePkg, settings = {}) {
  const packs = scanPacks(memePkg, settings.packsDir || defaultPacksDir())
  const packId = String(settings.packId || '').trim()
  if (packId && packId !== '_custom') {
    const hit = packs.find((p) => p.id === packId)
    if (hit) return hit.path
  }
  if (settings.memeRoot && isPackDir(settings.memeRoot)) return settings.memeRoot
  return defaultMemeRoot(memePkg)
}

// ─────────────────────────── 情绪桶 ───────────────────────────

const MOODS = {
  happy: ['happy', 'like', 'meow', 'givemoney', 'color'],
  angry: ['angry', 'fool', 'baka'],
  sad: ['sad', 'sigh'],
  shy: ['shy'],
  confused: ['confused', 'surprised', 'see'],
  daily: ['daily', 'sleep', 'morning', 'work', 'cpu', 'reply'],
}

const MOOD_WORDS = {
  happy: '开心 高兴 兴奋 喜欢 卖萌 可爱 比心 哈哈 欢迎 得意 好耶 满意',
  angry: '生气 愤怒 暴躁 笨蛋 傻瓜 嫌弃 逮',
  sad: '难过 哭 委屈 叹气 无语 求饶 怂 晕',
  shy: '害羞 腼腆 脸红 花痴',
  confused: '困惑 疑惑 惊讶 问号 懵 惊吓 震惊',
  daily: '困 睡觉 早上好 打招呼 你好 上班 下班 摸鱼 工作 熬夜 吃饭 干饭 饿 日常',
}

export function moodNames() {
  return Object.keys(MOODS)
}

function fineTagsFor(tag) {
  const t = String(tag || '').trim().toLowerCase()
  if (!t) return null
  if (MOODS[t]) return MOODS[t]
  for (const fine of Object.values(MOODS)) {
    if (fine.includes(t)) return [t]
  }
  return [t]
}

function moodsFromQuery(text) {
  const hit = []
  for (const [mood, words] of Object.entries(MOOD_WORDS)) {
    if (words.split(/\s+/).some((w) => w && text.includes(w))) hit.push(mood)
  }
  return hit
}

export function resolveMood(tag, query) {
  const t = String(tag || '').trim().toLowerCase()
  if (t) {
    if (MOODS[t]) return t
    for (const [mood, fine] of Object.entries(MOODS)) {
      if (fine.includes(t)) return mood
    }
  }
  const q = String(query || '').trim().toLowerCase()
  if (!q) return null
  if (MOODS[q]) return q
  return moodsFromQuery(q)[0] || null
}

// ─────────────────────────── 检索 ───────────────────────────

function keywordTokens(query) {
  const raw = String(query || '').trim().toLowerCase()
  if (!raw) return []
  return [...new Set(raw.split(/[\s,，、;；/|]+/).filter(Boolean))]
}

function biGrams(tokens) {
  const out = []
  for (const t of tokens) {
    if (t.length < 3 || !/[\u4e00-\u9fff]/.test(t)) continue
    for (let i = 0; i + 2 <= t.length; i++) out.push(t.slice(i, i + 2))
  }
  return [...new Set(out)]
}

function pickRandom(rows, n) {
  const copy = rows.slice()
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy.slice(0, n)
}

const rowHay = (row) => (
  (row.tag || '') + ' ' + (row.caption || '') + ' ' + (row.keywords || '') + ' ' + (row.file_name || '')
).toLowerCase()

function searchRows(rows, query, limit = 8) {
  const tokens = keywordTokens(query)
  if (tokens.length === 0) return { query: '', tokens: [], memes: [] }
  const scan = (words) => {
    const hits = []
    for (const row of rows) {
      const hay = rowHay(row)
      let score = 0
      for (const w of words) if (hay.includes(w)) score++
      if (score > 0) hits.push({ row, score })
    }
    return hits
  }
  let hits = scan(tokens)
  if (hits.length === 0) {
    const grams = biGrams(tokens)
    if (grams.length) hits = scan(grams)
  }
  if (hits.length === 0) return { query: tokens.join(' '), tokens, memes: [] }
  const best = Math.max(...hits.map((h) => h.score))
  return {
    query: tokens.join(' '),
    tokens,
    memes: pickRandom(hits.filter((h) => h.score === best).map((h) => h.row), limit),
  }
}

const SELECT_ROWS = "SELECT path, tag, file_name, caption, COALESCE(keywords, '') AS keywords FROM memes"

export class MemesStore {
  constructor(root) {
    this.root = resolve(root)
    const indexPath = join(this.root, 'index.db')
    if (!existsSync(indexPath)) throw new Error('缺少表情包索引: ' + indexPath)
    this.rows = this.readRows()
  }

  readRows() {
    const db = new DatabaseSync(join(this.root, 'index.db'), { readOnly: true })
    try {
      return db.prepare(SELECT_ROWS).all()
    } finally {
      try { db.close() } catch { /* 已关闭 */ }
    }
  }

  list(tag, query, exact = false) {
    const rows = this.rows
    let memes = rows
    if (exact && tag) {
      memes = memes.filter((m) => m.tag === String(tag).trim().toLowerCase())
    } else {
      const fine = fineTagsFor(tag)
      if (fine) memes = memes.filter((m) => fine.includes(m.tag))
    }
    const q = query && String(query).trim().toLowerCase()
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean)
      memes = memes.filter((m) => {
        const hay = (m.tag + ' ' + (m.caption ?? '') + ' ' + (m.keywords ?? '')).toLowerCase()
        return tokens.some((t) => hay.includes(t))
      })
    }
    return { memes, tags: moodNames() }
  }

  search(query, n = 8, tag = null) {
    const fine = fineTagsFor(tag)
    const scoped = fine ? this.rows.filter((m) => fine.includes(m.tag)) : this.rows
    return { ...searchRows(scoped, query, n), tags: moodNames() }
  }

  sampleMood(tag, query, n = 5) {
    const mood = resolveMood(tag, query)
    if (!mood) return { mood: null, memes: [], tags: moodNames() }
    const { memes } = this.list(mood)
    return { mood, memes: pickRandom(memes, n), tags: moodNames() }
  }

  /** 把索引内相对路径或绝对路径解析为绝对路径（不允许逃出图库根）。 */
  resolveStored(stored) {
    const raw = String(stored || '')
    const target = isAbsolute(raw) ? resolve(raw) : resolve(this.root, raw)
    if (target !== this.root && !target.startsWith(this.root + sep)) {
      throw new Error('路径超出表情包目录')
    }
    if (!existsSync(target)) throw new Error('文件不存在: ' + stored)
    return target
  }

  close() {}
}
