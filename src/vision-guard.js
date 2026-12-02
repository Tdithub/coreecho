// [localpatch:vision-guard] 看图前的两道闸：先看这张图本身能不能送，再看这家服务还能不能叫。
//
// 背景（2026-11-24）：黑话/图片日志里反复出现「看图失败(dashscope) HTTP 400」+ 两家兜底 403。
// 实测结论：
//   1) dashscope 的 400 是上游拒收这张图本身（例如 1×1 的占位图 / 缩略图，
//      上游原话：`The image length and width do not meet the model restrictions.
//      [height:1 or width:1 must be larger than 10]`）——图不行，换哪家都一样，
//      继续往另外两家打只会白等三轮超时，还把日志刷满。
//   2) 另外两家的 key 余额为 0（上游 403 `INSUFFICIENT_BALANCE`），
//      属于「账号死了」而不是「这次失败」，不该每张图都再试一遍。
//
// 所以这里只放两个纯函数，不碰网络、不读配置，好测：
//   parseImageDimensions(buffer)  读出 PNG/JPEG/GIF/WebP 的宽高（读不出返回 null）
//   createProviderCooldown()      记「这家多久内别再叫」，到期自动恢复

const MIN_SIDE = 10; // 上游硬限制：任一边 <= 10 直接拒收
const MAX_SIDE = 8000; // 保守上限，超了先跳过（不同模型上限不同，宁可少送不要白送）
const MAX_PIXELS = 40 * 1000 * 1000; // 4000 万像素，超过上游多会报 size 类错误

function readUInt24BE(buf, at) {
  return (buf[at] << 16) | (buf[at + 1] << 8) | buf[at + 2];
}

/** 解析图片宽高。支持 PNG / JPEG / GIF / WebP，其它格式（含坏数据）返回 null。 */
export function parseImageDimensions(buffer) {
  try {
    if (!buffer || !buffer.length || buffer.length < 12) return null;
    const b = buffer;

    // PNG: 89 50 4E 47 0D 0A 1A 0A，随后 IHDR，宽高在偏移 16..23（大端）
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      if (b.length < 24) return null;
      const width = b.readUInt32BE(16);
      const height = b.readUInt32BE(20);
      if (!width || !height) return null;
      return { format: 'png', width, height };
    }

    // GIF: 47 49 46 38，宽高在偏移 6..9（小端）
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
      if (b.length < 10) return null;
      const width = b.readUInt16LE(6);
      const height = b.readUInt16LE(8);
      if (!width || !height) return null;
      return { format: 'gif', width, height };
    }

    // WebP: RIFF....WEBP，再按 VP8 / VP8L / VP8X 三种码流读
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
      const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
      if (kind === 'VP8X' && b.length >= 30) {
        const width = readUInt24BE(b, 24) + 1;
        const height = readUInt24BE(b, 27) + 1;
        return { format: 'webp', width, height };
      }
      if (kind === 'VP8 ' && b.length >= 30) {
        const width = (b[26] | (b[27] << 8)) & 0x3fff;
        const height = (b[28] | (b[29] << 8)) & 0x3fff;
        if (!width || !height) return null;
        return { format: 'webp', width, height };
      }
      if (kind === 'VP8L' && b.length >= 25) {
        const bits = b.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return { format: 'webp', width, height };
      }
      return null;
    }

    // JPEG: FF D8，逐段找 SOFn（C0..CF，跳过 C4/C8/CC），宽高在段内偏移 5..8
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i += 1; continue; }
        const marker = b[i + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue; }
        if (marker === 0xda) return null; // 进图像数据了还没有尺寸，放弃
        const len = b.readUInt16BE(i + 2);
        if (len < 2) return null;
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof && i + 9 <= b.length) {
          const height = b.readUInt16BE(i + 5);
          const width = b.readUInt16BE(i + 7);
          if (!width || !height) return null;
          return { format: 'jpeg', width, height };
        }
        i += 2 + len;
      }
      return null;
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * 这张图还能不能送上游。返回 {ok:true} 或 {ok:false, reason, detail}。
 * 读不出尺寸时不拦（宁可让上游自己拒，别把能用的图也拦掉）。
 */
export function checkImageSendable(dims, { minSide = MIN_SIDE, maxSide = MAX_SIDE, maxPixels = MAX_PIXELS } = {}) {
  if (!dims || !dims.width || !dims.height) return { ok: true, dims: null };
  const { width, height } = dims;
  const side = Math.min(width, height);
  if (side <= minSide) {
    return { ok: false, reason: 'too-small', dims, detail: `${width}x${height}（${side} <= ${minSide}）` };
  }
  if (Math.max(width, height) > maxSide) {
    return { ok: false, reason: 'too-large', dims, detail: `${width}x${height}（>${maxSide}）` };
  }
  if (width * height > maxPixels) {
    return { ok: false, reason: 'too-many-pixels', dims, detail: `${width}x${height}（${width * height} 像素）` };
  }
  return { ok: true, dims };
}

/**
 * 「这家多久内别再叫」。纯内存、纯时间函数，now 可注入便于测试。
 * mark(name, {until}) 之后的冷却期内 isCooling(name) 为 true。
 */
export function createProviderCooldown({ defaultMs = 30 * 60 * 1000, now = () => Date.now() } = {}) {
  const until = new Map();
  return {
    mark(name, { ms = defaultMs } = {}) {
      const key = String(name || '');
      if (!key) return;
      until.set(key, now() + Math.max(0, Number(ms) || 0));
    },
    isCooling(name) {
      const key = String(name || '');
      const at = until.get(key);
      if (!at) return false;
      if (now() >= at) { until.delete(key); return false; }
      return true;
    },
    remainingMs(name) {
      const at = until.get(String(name || ''));
      if (!at) return 0;
      return Math.max(0, at - now());
    },
    clear(name) {
      if (name === undefined) until.clear();
      else until.delete(String(name));
    },
  };
}

export const VISION_GUARD = Object.freeze({ MIN_SIDE, MAX_SIDE, MAX_PIXELS });