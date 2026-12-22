import {isDeepStrictEqual as equal} from 'node:util';

export const named = value => typeof value === 'string' && value.length > 0 &&
  value.trim() === value && !value.startsWith('legacy:');

// A replacement, including an identical reissue, invalidates the previous
// generation. Temporary duplicates must not revive it when one is removed.
export function createLedger() {
  const entries = new Map(), generations = new Map();
  function invalidate(id) {
    const old = entries.get(id);
    if (old) generations.set(old.request.id, Symbol());
    entries.delete(id);
  }
  function issue(record, route) {
    const grant = structuredClone(record);
    if (!named(grant?.id) || !named(grant.request?.id) || !equal(route, grant.route) ||
        !Number.isSafeInteger(grant.issued) || !Number.isSafeInteger(grant.expires) ||
        grant.issued < 0 || grant.expires <= grant.issued) return false;
    invalidate(grant.id);
    entries.set(grant.id, grant);
    generations.set(grant.request.id, Symbol());
    return true;
  }
  function find(request) {
    const matches = [...entries.values()].filter(g => g.request.id === request.id);
    if (matches.length !== 1 || !equal(matches[0].request, request)) return null;
    return {grant: matches[0], generation: generations.get(request.id)};
  }
  return {issue, find, revoke: invalidate, clear() { entries.clear(); generations.clear(); }};
}
