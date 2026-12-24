/** Shared read-time rules for corrected memory records. */
export function isCorrectionRecord(record) {
  return String(record?.source ?? '') === 'correction'
    && Boolean(String(record?.corrects ?? '').trim());
}

/** Build the IDs of originals that have a later correction child. */
export function supersededMemoryIds(records = []) {
  const ids = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    const ownId = String(record?.id ?? '').trim();
    if (ownId && (Number(record?.correctedAt) > 0 || (Array.isArray(record?.corrections) && record.corrections.length > 0))) {
      ids.add(ownId);
    }
    const id = String(record?.corrects ?? '').trim();
    if (isCorrectionRecord(record) && id) ids.add(id);
  }
  return ids;
}

/** A record is superseded only when a distinct correction record points to it. */
export function isSupersededMemory(record, records = []) {
  const id = String(record?.id ?? '').trim();
  if (id && supersededMemoryIds(records).has(id)) return true;
  return Number(record?.correctedAt) > 0
    || (Array.isArray(record?.corrections) && record.corrections.length > 0);
}

/** Current evidence/recall pipelines omit superseded originals but retain correction history. */
export function currentMemoryRecords(records = []) {
  const list = Array.isArray(records) ? records : [];
  const ids = supersededMemoryIds(list);
  return list.filter((record) => {
    const id = String(record?.id ?? '').trim();
    return !(id && ids.has(id))
      && !(Number(record?.correctedAt) > 0)
      && !(Array.isArray(record?.corrections) && record.corrections.length > 0);
  });
}
