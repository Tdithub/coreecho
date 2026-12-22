import { posix as path } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as core from '../../core/review-anchor.js';
import { runTool } from '../../src/agent-toolbox.js';
import { createReviewStore, REVIEW_STORE_FILE } from '../../src/bridge/review-store.js';

const memoryDir = '/m3a';
const file = path.join(memoryDir, REVIEW_STORE_FILE);
const completed = new WeakMap();

// A receipt is meaningful only with the original in-process operation.
// Keep an independent comparison copy; do not freeze the caller's legacy result.
export function receiptOf(operation) {
  const saved = completed.get(operation);
  return saved && isDeepStrictEqual(operation.legacy, saved.legacy) ? saved.receipt : null;
}

function immutable(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) immutable(item);
    Object.freeze(value);
  }
  return value;
}

export function createLab() {
  let document = null;
  let opens = 0;
  let writes = 0;
  let saves = 0;

  function snapshot() {
    const pages = document === null ? [] : JSON.parse(document).pages;
    return { pages, opens, writes, saves };
  }

  async function call(name, args, {
    now = 1767225600000, failSave = false, throwStore = false, venueHint,
  } = {}) {
    if (name !== 'review_write' && name !== 'review_open') {
      throw new TypeError('Only review_write and review_open are allowed in the offline lab');
    }

    // Only the published JSON is shared. A later call, even inside venueHint,
    // must not replace the evidence for this synchronous store operation.
    let pending = null;
    let published = null;
    let receipt = null;
    const fs = {
      existsSync(key) { return key === memoryDir || (key === file && document !== null); },
      readFileSync(key) {
        if (key !== file || document === null) throw new Error('Missing in-memory file');
        return document;
      },
      writeFileSync(key, body) {
        if (failSave) throw new Error('Injected save failure');
        pending = { key, body };
      },
      renameSync(from, to) {
        if (!pending || pending.key !== from || to !== file) throw new Error('Invalid in-memory rename');
        document = pending.body;
        pending = null;
        published = document;
        saves++;
      },
    };
    const store = createReviewStore({ fs, path, core, memoryDir });

    function invoke(method, input, options) {
      if (method === 'open') opens++;
      else writes++;
      if (throwStore) throw new Error('Injected store failure');
      const out = store[method](input, options);
      if (out.ok) {
        // open returns ok even if save failed. The tool also omits open's ID.
        const committed = published !== null;
        let page = null;
        if (committed) {
          const pages = JSON.parse(published).pages;
          // The reader normalizes the stored ID again, while the counter
          // uses raw equality. Both must identify the same unique page.
          const matches = pages.filter(p => core.normalizeReviewPage(p).page?.id === out.id);
          if (matches.length === 1 && matches[0].id === out.id) page = matches[0];
        }
        receipt = { name: `review_${method}`, id: out.id, committed, page };
      }
      return out;
    }

    const legacy = await runTool(name, args, {
      workspaceRoot: memoryDir, now, reviewVenueHint: venueHint,
      reviewStore: {
        open: (input, options) => invoke('open', input, options),
        write: (input, options) => invoke('write', input, options),
      },
    });
    const operation = Object.freeze({ legacy, receipt: immutable(receipt) });
    if (receipt) completed.set(operation, { legacy: structuredClone(legacy), receipt });
    return operation;
  }

  return { call, snapshot };
}
