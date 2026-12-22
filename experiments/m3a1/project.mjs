import {isDeepStrictEqual as equal} from 'node:util';
import {normalizeReviewPage} from '../../core/review-anchor.js';
import {createLab, receiptOf} from '../m3a/legacy.mjs';
import {observe} from '../m3a/shadow.mjs';
import {createLedger, named} from './ledger.mjs';

const denied = Object.freeze({ok:false, code:'DENIED'});
function validRoute(r) {
  return r?.confirmed === true && [r.session,r.visitor,r.person,r.audience].every(named) &&
    r.visitor === r.person && ((r.scene === 'group' && r.privacy === 'public') ||
      (r.scene === 'direct' && r.privacy === 'private' && r.person === r.audience));
}

function version({openCount, lastOpenedAt, ...page}) { return page; }
function unique(list, predicate) {
  const matches = list.filter(predicate);
  return matches.length === 1 ? matches[0] : null;
}

// All controls here are trusted synthetic inputs. No caller-supplied old
// operation, result, diagnostic object or candidate is a publication permit.
export function createGate({bindings}) {
  const directory = structuredClone(bindings);
  const lab = createLab(), ledger = createLedger();
  const tickets = new WeakMap(), used = new Set(), log = [];
  const pageGenerations = new Map();
  let active = null, enabled = false, epoch = Symbol(), now = null;

  function activate(route) {
    active = null;
    epoch = Symbol();
    ledger.clear();
    const next = structuredClone(route);
    if (validRoute(next)) active = next;
  }
  function enable(value) {
    if (enabled !== (value === true)) epoch = Symbol();
    enabled = value === true;
  }
  function advance(value) {
    if (!Number.isSafeInteger(value) || value < 0 || (now !== null && value < now)) {
      activate(null);
      return false;
    }
    now = value;
    return true;
  }
  function eligible(request) {
    if (!enabled || !active || now === null || ![request.subject,request.topic,request.pageId].every(named)) return null;
    const match = ledger.find(request);
    if (!match) return null;
    const {grant} = match;
    if (!(grant.issued <= now && now < grant.expires) || !equal(grant.route,active) ||
        grant.page?.id !== request.pageId) return null;
    return match;
  }
  function candidate(operation, request, grant) {
    const receipt = receiptOf(operation);
    if (!receipt?.committed || !receipt.page || receipt.id !== request.pageId ||
        !equal(version(receipt.page),grant.page)) return null;
    const page = unique(lab.snapshot().pages,p => normalizeReviewPage(p).page?.id === request.pageId);
    if (!page || !equal(version(page),grant.page)) return null;
    const binding = unique(directory,b => equal(b.page,grant.page));
    if (!binding || binding.scope.subjectKey !== request.subject || binding.scope.topic !== request.topic) return null;
    const {release} = grant;
    const source = release?.source;
    if (!source || source.subjectKey !== request.subject || source.topic !== request.topic ||
        release.scene !== active.scene || release.audience !== active.audience) return null;
    const row = unique(binding.rows,r => r.operationId === source.operationId);
    const approved = unique(binding.releases,r => r.scene === active.scene &&
      r.audience === active.audience && r.source?.operationId === source.operationId);
    if (!equal(row,source) || !equal(approved,release)) return null;
    // Restrict before express loses source identities, never join by rendered text.
    const context = {...active,cutoff:request.cutoff};
    const result = observe(operation,{enabled:true,context,bindings:[{...binding,releases:[approved]}]});
    const items = result.personView;
    if (items?.length !== 1) return null;
    const item = items[0];
    if (item.kind !== 'historical-observation' || item.day !== source.occurredDay ||
        item.text !== source.text || typeof item.text !== 'string') return null;
    return item;
  }

  async function begin(input, name, args, options) {
    const request = structuredClone(input);
    const data = structuredClone(args);
    const controls = {now:options?.now, failSave:options?.failSave === true,
      throwStore:options?.throwStore === true};
    if (!active || !named(request?.id)) return null;
    const key = JSON.stringify([active.session,request.id]);
    if (used.has(key)) return null;
    used.add(key);
    const entry = eligible(request), startEpoch = epoch;
    const ticket = Object.freeze({});
    // This lab publishes synchronously before its promise resolves. A write
    // invalidates prior tickets even if its entire saved content is identical.
    const saves = lab.snapshot().saves;
    const pending = lab.call(name,data,controls);
    if (name === 'review_write') {
      try {
        const after = lab.snapshot();
        if (after.saves !== saves) {
          const id = data?.id;
          const match = unique(after.pages,p => normalizeReviewPage(p).page?.id === id);
          if (after.saves === saves + 1 && named(id) && match?.id === id) {
            pageGenerations.set(id,Symbol());
          } else epoch = Symbol();
        }
      } catch { epoch = Symbol(); }
    }
    const pageGeneration = pageGenerations.get(request.pageId);
    const operation = await pending;
    try {
      if (entry && startEpoch === epoch && pageGeneration === pageGenerations.get(request.pageId) &&
          candidate(operation,request,entry.grant)) {
        tickets.set(ticket,{epoch,request,operation,generation:entry.generation,pageGeneration});
      }
    } catch { /* A bad synthetic projection must not repeat a legacy operation. */ }
    return {legacy:operation.legacy,ticket};
  }

  function currentGrant(state, destination, request, scene) {
    if (epoch !== state.epoch || !active || !equal(destination,active) || active.scene !== scene ||
        !equal(state.request,request) || pageGenerations.get(request.pageId) !== state.pageGeneration) return null;
    const current = eligible(request);
    return current && current.generation === state.generation ? current.grant : null;
  }

  function reject() { log.push('DENIED'); return denied; }
  function project(ticket, route, input, scene) {
    const state = tickets.get(ticket);
    tickets.delete(ticket);
    if (!state) return reject();
    try {
      const destination = structuredClone(route), request = structuredClone(input);
      const current = currentGrant(state,destination,request,scene);
      if (!current) return reject();
      const item = candidate(state.operation,request,current);
      // Recheck after touching the caller-visible legacy result, before release.
      if (!item || currentGrant(state,destination,request,scene) !== current) return reject();
      log.push('ALLOWED');
      return Object.freeze({kind:item.kind,day:item.day,text: item.text});
    } catch { return reject(); }
  }

  return Object.freeze({activate,enable,advance,begin,
    issue: grant => active !== null && ledger.issue(grant,active), revoke:ledger.revoke,
    public:(ticket,route,request)=>project(ticket,route,request,'group'),
    direct:(ticket,route,request)=>project(ticket,route,request,'direct'),
    snapshot:lab.snapshot, logs:()=>log.slice()});
}
