// Internal, synthetic research only. No raw history or model stance leaves this module.
import {strictView, position, compare} from '../person-view/strict.mjs';
import {prepare} from '../volition/pilot.mjs';
import {isDeepStrictEqual as same} from 'node:util';

const labels = {experience:'经历', feeling:'当时感受', statement:'小岚自述'};
export function project(rows, {scope, asOf, oldThrough}) {
  const {decision:d} = strictView(rows, scope).asOf(...asOf);
  const originals = d.facts.flatMap(f => f.sources.filter(r => !r.derivedFrom));
  const records = [];
  function add(row, kind, text) {
    const {operationId, recordedDay, millis, ordinal, speakerKey, rootId} = row;
    records.push({...scope, operationId:operationId+':'+kind, recordedDay, millis, ordinal,
      speakerKey, rootId, kind, text});
  }
  for (const row of originals) add(row, 'experience', row.text);
  for (const [id, text] of d.historicalAffects) {
    const source = originals.find(r => r.operationId === id);
    if (source) add(source, 'feeling', text);
  }
  for (const tuple of d.statements) {
    const matches = d.history.filter(r => r.assertionKind === 'report' &&
      same([r.eventId,r.claimId,r.rootId,r.speakerKey,r.text],tuple));
    if (matches.length !== 1) throw Error('AMBIGUOUS_SPEECH');
    add(matches[0], 'statement', tuple[4]);
  }
  const packet = prepare({scope, asOf, records});
  const pieces = packet.records.map(r => ({id:r.operationId, root:r.rootId,
    later:compare(position(r),oldThrough)>0, feeling:r.kind==='feeling',
    line:`1月${r.recordedDay}日·${labels[r.kind]}：${r.text}`}));
  return {pieces, audit:{accepted:d.supported, pending:d.pending, affects:d.historicalAffects,
    statements:d.statements}};
}

export function select(pieces, layer) {
  return pieces.filter(p => layer.history && (!p.later || layer.later) && (!p.feeling || layer.feelings));
}
