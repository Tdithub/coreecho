// [localpatch:qq-remind] 小鲸鱼的日程/提醒
// 设计：提醒存在 state/reminders.json，MCP 进程自己定时（无新常驻进程）；
// 到点通过桥接的 /api/console/notify-ai 叫醒她，她再用 qq_send_message 去回。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import crypto from 'node:crypto'

const HOME = homedir()
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
const STATE_DIR = path.join(DSH_HOME, 'surfcore', 'state')
const FILE = path.join(STATE_DIR, 'reminders.json')
const CONSOLE_TOKEN = (() => {
  try {
    const cfg = JSON.parse(readFileSync(path.join(HOME, 'surfcore', 'config.json'), 'utf8'))
    return cfg.consoleToken || ''
  } catch {
    return ''
  }
})()
const BRIDGE = 'http://127.0.0.1:3100'
const MAX_PENDING = 30
const MAX_TEXT = 120

function ensureDir() {
  mkdirSync(STATE_DIR, { recursive: true })
}

export function loadReminders() {
  try {
    const raw = JSON.parse(readFileSync(FILE, 'utf8'))
    const items = Array.isArray(raw?.items) ? raw.items : []
    return items.filter((x) => x && typeof x.at === 'string')
  } catch {
    return []
  }
}

function saveReminders(items) {
  ensureDir()
  writeFileSync(FILE, JSON.stringify({ version: 1, items }, null, 2), 'utf8')
}

/** 解析时间：10m / 2h / 1d / HH:MM / ISO。返回 {at: Date} 或抛错。 */
export function parseWhen(when) {
  const s = String(when || '').trim()
  if (!s) throw new Error('要告诉我是多久之后：比如 10m、1h、21:30，或者完整时间 2026-11-11T09:00:00+08:00')
  const rel = s.match(/^(\d{1,4})\s*(m|min|分钟|h|hour|小时|d|day|天)$/i)
  if (rel) {
    const n = Number(rel[1])
    const unit = rel[2].toLowerCase()
    const ms = /^m|分/.test(unit) ? n * 60_000 : /^h|小时/.test(unit) ? n * 3_600_000 : n * 86_400_000
    return { at: new Date(Date.now() + ms), label: s }
  }
  const hm = s.match(/^(\d{1,2}):(\d{2})$/)
  if (hm) {
    const now = new Date()
    const at = new Date(now)
    at.setHours(Number(hm[1]), Number(hm[2]), 0, 0)
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1) // 过了今天这个点就算明天
    return { at, label: s }
  }
  const iso = new Date(s)
  if (!Number.isNaN(iso.getTime())) return { at: iso, label: s }
  throw new Error(`看不懂这个时间：${s}（试试 10m / 1h / 21:30 / 2026-11-11T09:00:00+08:00）`)
}

export function createReminder({ when, text, key, owner = false }) {
  const t = String(text || '').trim()
  if (!t) throw new Error('提醒得说清是什么事')
  const { at } = parseWhen(when)
  const items = loadReminders().filter((x) => !x.fired)
  if (items.length >= MAX_PENDING) throw new Error(`待办的提醒太多了（已 ${items.length} 条），先清一清再设`)
  const item = {
    id: 'r-' + crypto.randomBytes(4).toString('hex'),
    at: at.toISOString(),
    text: t.slice(0, MAX_TEXT),
    key: String(key || '').trim(),
    owner: owner === true,
    createdAt: new Date().toISOString(),
    fired: false,
  }
  items.push(item)
  saveReminders(items)
  arm(item)
  return item
}

export function listReminders({ includeFired = false } = {}) {
  const all = loadReminders()
  const items = includeFired ? all : all.filter((x) => !x.fired)
  return items.sort((a, b) => new Date(a.at) - new Date(b.at))
}

export function cancelReminder(id) {
  const items = loadReminders()
  const it = items.find((x) => x.id === String(id || ''))
  if (!it) return null
  it.fired = true
  it.canceled = true
  saveReminders(items)
  const t = timers.get(it.id)
  if (t) clearTimeout(t)
  timers.delete(it.id)
  return it
}

const timers = new Map()

async function fire(item) {
  const key = item.key || 'private:2021116102'
  const stamp = new Date(item.at).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
  const message = item.owner
    ? `【提醒】到点了：${item.text}（设于 ${stamp}）`
    : `【提醒】你自己设的：${item.text}（时间 ${stamp}）。该去做就去做，不用先问我。`
  let ok = false
  try {
    const res = await fetch(`${BRIDGE}/api/console/notify-ai`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-console-token': CONSOLE_TOKEN },
      body: JSON.stringify({ key, message }),
      signal: AbortSignal.timeout(15_000),
    })
    ok = res.ok
  } catch {
    ok = false
  }
  const items = loadReminders().map((x) => (x.id === item.id ? { ...x, fired: true, firedAt: new Date().toISOString(), delivered: ok } : x))
  saveReminders(items)
  timers.delete(item.id)
}

function arm(item) {
  const delay = new Date(item.at).getTime() - Date.now()
  if (Number.isNaN(delay)) return
  if (delay <= -60_000) return // 太久以前的不补发
  const wait = Math.max(0, Math.min(delay, 2_147_000_000))
  const t = setTimeout(() => {
    if (delay > 2_147_000_000) return arm(item) // 太远，醒来再等一段
    void fire(item)
  }, wait)
  t.unref?.()
  timers.set(item.id, t)
}

/** 进程启动时把未来的提醒重新挂上（过期不久的一次性补发）。 */
export function startReminderLoop() {
  const items = loadReminders().filter((x) => !x.fired)
  let armed = 0
  for (const it of items) {
    const delay = new Date(it.at).getTime() - Date.now()
    if (delay < -5 * 60_000) continue // 超过 5 分钟的过点提醒，不再补发
    arm(it)
    armed++
  }
  return { pending: items.length, armed }
}
