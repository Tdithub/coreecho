/**
 * plugins/coreecho-plus/lib/prompt-scenes.js —— 「这个会话是哪个场景」的登记本
 *
 * 为什么需要它：DSH 的 `systemPrompt.section` 是**全局**的，每个会话装配提示词时
 * 都会问它要一段文本（docs/cases/2026-12-09-review-anchor.md §七 的收编）。
 * 但全局段本身拿不到「我在群里 / 我在主人私聊 / 我在她自己的房间」——
 * `AssembleContext` 只有 `{ agent: { id }, scope, signal, modelSelection, toolSet }`，
 * scope 就是个不透明对象（`dsh-scope` 的 `ScopeKey = object`）。所以场景要**登记**：
 *
 *   · 桥接建会话时登记 qq-group / qq-owner / qq-private（ensureSession）
 *   · coreecho_dispatch 起子 agent 时登记 dispatch（activation.childId）
 *   · 没登记的 = DSH 本地会话（她自己的房间）
 *
 * 存储：`<repo>/state/prompt-scenes.json`，`{ "<sessionId>": { scene, key, at } }`。
 * 只保留 TTL 内的条目，写之前先剔除过期项，文件不会膨胀。
 * 写失败只影响「降级成本地场景」，绝不能让它把提示词装配搞挂。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 仓库根：plugins/coreecho-plus/lib → 上三级 */
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
export const SCENE_FILE = path.join(REPO_ROOT, 'state', 'prompt-scenes.json');
/** 会话场景 12 小时后自动失效：老会话不该永远带着「我是群聊」的标签。 */
export const SCENE_TTL_MS = 12 * 60 * 60 * 1000;

export const SCENES = Object.freeze({
  QQ_GROUP: 'qq-group',
  QQ_OWNER: 'qq-owner',
  QQ_PRIVATE: 'qq-private',
  DSH: 'dsh',
  DISPATCH: 'dispatch',
});

/** QQ 会话键 → 场景（owner 由调用方判定后覆盖成 qq-owner）。 */
export function sceneOfQqKey(key) {
  const k = String(key ?? '');
  if (/^group:/.test(k)) return SCENES.QQ_GROUP;
  if (/^private:/.test(k)) return SCENES.QQ_PRIVATE;
  return SCENES.DSH;
}

function readRaw(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function prune(map, now, ttlMs) {
  const out = {};
  for (const [id, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue;
    const at = Number(entry.at) || 0;
    if (now - at > ttlMs) continue;
    out[id] = entry;
  }
  return out;
}

/** 登记一个会话的场景。失败静默（返回 false），绝不抛。 */
export function recordPromptScene(sessionId, scene, { key = '', now = Date.now(), file = SCENE_FILE, ttlMs = SCENE_TTL_MS } = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id || !scene) return false;
  try {
    const map = prune(readRaw(file), now, ttlMs);
    map[id] = { scene: String(scene), key: String(key ?? '').slice(0, 120), at: now };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

const cache = new Map(); // file → { mtimeMs, map }

/** 取一个会话的场景；没登记过 → 'dsh'（她自己的房间）。 */
export function readPromptScene(sessionId, { now = Date.now(), file = SCENE_FILE, ttlMs = SCENE_TTL_MS } = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id) return SCENES.DSH;
  let map;
  try {
    const st = fs.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) map = hit.map;
    else {
      map = readRaw(file);
      cache.set(file, { mtimeMs: st.mtimeMs, map });
    }
  } catch {
    return SCENES.DSH;
  }
  const entry = map[id];
  if (!entry || now - (Number(entry.at) || 0) > ttlMs) return SCENES.DSH;
  const scene = String(entry.scene ?? '');
  return scene || SCENES.DSH;
}

export function __clearSceneCache() {
  cache.clear();
}
