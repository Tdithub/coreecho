import {project} from './express.mjs';
import {isDeepStrictEqual as equal, types} from 'node:util';

const denied=Object.freeze({ok:false,code:'DENIED'});
const named=x=>typeof x==='string' && x.trim()===x && x!=='' && !x.startsWith('legacy:');
const tick=n=>Number.isSafeInteger(n)&&n>=0;

// Only the synthetic controller survives a worker remount. Its request table
// is distinct from page versions: delivery does not rewrite a memory.
export function createWorld(input){
  const config=structuredClone(input);
  let now=config.now, route=config.route;
  if(!tick(now))throw Error('BAD_CLOCK');
  const pages=new Map(), workers=new Map(), grants=new Map(), attempts=new Map();
  const handles=new WeakMap(), trace=[];
  let saves=0, deliveries=0;
  for(const data of [config.page,...(config.otherPages??[])]){
    if(!named(data.id)||pages.has(data.id))throw Error('AMBIGUOUS_PAGE');
    pages.set(data.id,{data,revision:1});
  }
  function close(job){
    if(!job||job.closed)return false;
    job.closed=true;
    job.ready.resolve(false);
    job.stop.resolve();
    job.candidate=null;
    trace.push('CLOSED');
    return false;
  }
  function valid(job){
    if(!job||job.closed)return false;
    const {worker,request:r,permit:p,page}=job;
    if(worker.live !== true || job.route!==route || !p || grants.get(job.permit.id) !== job.permit) return false;
    if(!page||job.revision!==page.revision||!tick(r.deadline)||now>=r.deadline||
       !tick(p.issued)||!tick(p.expires)||now<p.issued||now>=p.expires)return false;
    if(route.confirmed!==true||route.scene!=='group'||route.privacy!=='public'||
       p.scene!==route.scene||p.privacy!==route.privacy)return false;
    for(const key of ['session','person','audience']){
      if(!named(r[key])||route[key]!==r[key]||p[key]!==r[key])return false;
    }
    for(const key of ['subjectKey','topic']){
      if(!named(r[key])||config.scope[key]!==r[key]||page.data[key]!==r[key]||p[key]!==r[key])return false;
    }
    return named(r.grantId)&&r.pageId===p.pageId&&Array.isArray(p.sources);
  }
  function sweep(){
    for(const job of attempts.values())if(!job.closed&&!valid(job))close(job);
  }
  function issue(record){
    const permit=structuredClone(record);
    if(!named(permit.id))return false;
    grants.set(permit.id,permit);sweep();return true;
  }
  function advance(value){
    if(!tick(value)||value<now){grants.clear();sweep();return false;}
    now=value;sweep();return true;
  }
  function accept(handle){
    const job=handles.get(handle);
    if(!job||job.accepted)return false;
    if(!valid(job))return close(job);
    // The authority publishes only here, never on a completion callback.
    if(job.mode==='write'){
      job.page.data=job.proposal;
      job.revision=++job.page.revision;
      saves++;
      sweep();
    }
    job.accepted=true;trace.push('ACCEPT');return true;
  }
  function notify(handle){
    const job=handles.get(handle);
    if(!job||job.confirmed)return false;
    if(!job.accepted||!valid(job))return close(job);
    job.confirmed=true;job.ready.resolve(true);trace.push('READY');return true;
  }
  function canExpress(job){
    if(!valid(job)||job.confirmed !== true||job.intent !== 'speak')return false;
    // The fixed sentence directory belongs to one approved context and page.
    // A fresh storage grant cannot move that approval to another destination.
    return equal(route,config.route)&&equal(job.page.data,config.page);
  }
  async function generate(job,answer){
    if(!canExpress(job)||job.started){
      // A caller may already have started a promise. Observe its rejection
      // without starting a lazy producer or forwarding the exception.
      if(types.isPromise(answer))Promise.prototype.then.call(answer,undefined,()=>{});
      return false;
    }
    job.started=true;trace.push('GENERATE');
    const choice=job.choice;
    try{
      const pending=typeof answer==='function'?answer():answer;
      const value=await Promise.race([pending,job.stop.promise]);
      if(!canExpress(job)||choice!==job.choice)return false;
      const copy=structuredClone(value);
      if(!canExpress(job)||choice!==job.choice)return false;
      job.candidate=copy;return true;
    }catch{return close(job);}
  }
  function deliver(job){
    // No await, application callbacks or external objects between the last
    // decision and the simulated sink. Both success and refusal are final.
    let output=null;
    try{
      if(canExpress(job)&&job.candidate)output=project(config,job.request,job.permit,job.candidate);
    }catch{output=null;}
    const allowed=output && canExpress(job);
    close(job);
    if(!allowed){trace.push('DENIED');return denied;}
    deliveries++;trace.push('DELIVERED');return output;
  }
  function begin(worker,input,mode,proposal){
    const request=structuredClone(input);
    if(!worker.live||!named(request?.id)||!named(request.session)||!['read','write'].includes(mode))return null;
    const key=JSON.stringify([request.session,request.id]);
    if(attempts.has(key))return null;
    const page=pages.get(request.pageId);
    const job={worker,request,mode,page,route,revision:page?.revision,permit:grants.get(request.grantId),
      ready:Promise.withResolvers(),stop:Promise.withResolvers(),choice:0};
    attempts.set(key,job);trace.push('START');
    const handle=Object.freeze({ready:job.ready.promise,
      choose(intent){
        if(job.closed||intent===job.intent)return;
        job.intent=intent;job.choice++;job.candidate=null;
        if(job.started)close(job);
      },
      generate:answer=>generate(job,answer),deliver:()=>deliver(job),cancel:()=>close(job)});
    handles.set(handle,job);
    if(!valid(job))close(job);
    else if(mode==='write'){
      try{
        const data=structuredClone(proposal===undefined?page.data:proposal);
        if(data.id!==request.pageId||typeof data.body!=='string'||!data.body.trim()||
          data.subjectKey!==request.subjectKey||data.topic!==request.topic)close(job);
        else job.proposal=data;
      }catch{close(job);}
    }
    return handle;
  }
  function mount(id){
    if(!named(id))throw Error('BAD_WORKER');
    const old=workers.get(id);
    if(old){old.live=false;sweep();}
    const worker={live:true};workers.set(id,worker);
    return Object.freeze({begin:(...args)=>begin(worker,...args)});
  }
  return Object.freeze({mount,issue,advance,accept,notify,
    discard(handle){const job=handles.get(handle);if(job&&!job.accepted)close(job);},
    revoke(id){grants.delete(id);sweep();},
    activate(next){route=structuredClone(next);grants.clear();sweep();},
    page:id=>structuredClone(pages.get(id)?.data),trace:()=>trace.slice(),
    stats:()=>({saves,deliveries,revision:pages.get(config.page.id).revision})});
}
