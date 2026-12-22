import {mkdtempSync,readFileSync,writeFileSync,cpSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const base=fileURLToPath(new URL('.',import.meta.url));
const cases=[
  ['空事实','unified','const decision=model.at(asOf);','const decision=model.at(asOf);decision.facts=[];','M2-E01','actual facts'],
  ['好感污染采信','unified','const examined=counterPairs','if(signals.likingNet>0)decision.acceptance=[];const examined=counterPairs','M2-E05','signal drift'],
  ['重复贡献','cognition','activeNegative:active.activeNegative,','activeNegative:active.activeNegative+history.derivedCount,','M2-E02','counts'],
  ['过度撤销','precise','for(const target of r.targets) revoked.add(target);','for(const old of facts)revoked.add(old.claim);','M2-E03','counts'],
  ['未来信息','unified','const decision=model.at(asOf);','const decision=model.at(31);','M2-E08','counts'],
  ['派生泄露','unified','visible.at(asOf).facts.map(f=>({text:f.sources[0].text}))','visible.at(asOf).facts.map(f=>({text:f.sources[0].text})).concat(model.at(asOf).interpretationHistory)','M2-E10','因家事才改变看法'],
  ['重启使用旧结果','restart','model.at(d).decision','model.at(cutoff).decision','E08 重启前已有 201 页','deep-equal'],
  ['末态过滤历史','cognition','if(historical.has(r.operationId)&&r.derivedFrom==null){','if(accepted.has(r.operationId)){','H01','historical affect identity'],
  ['无条件收录历史','cognition','if(historical.has(r.operationId)&&r.derivedFrom==null){','if(true){','H05','historical affect identity'],
];
for(const [name,unit,match,replace,pattern,signature] of cases){
  const tmp=mkdtempSync(join(tmpdir(),'ce-mutant-'));
  for(const dir of ['offline-m2','offline-m1-151'])cpSync(join(base,dir),join(tmp,dir),{recursive:true});
  const file=join(tmp,'offline-m2',unit+'.mjs');
  const src=readFileSync(file,'utf8');assert.equal(src.split(match).length,2);
  writeFileSync(file,src.replace(match,replace));
  const history=pattern.startsWith('H');
  if(history)for(const name of ['history-eligibility.test.mjs','extra.json','strict.mjs','incremental.mjs','mixed.mjs','viewpoint.mjs']){
    cpSync(join(base,name),join(tmp,name));
  }
  const suite=history?'history-eligibility.test.mjs':`offline-m2/${unit==='restart'?'replay':'unified'}.test.mjs`;
  const r=spawnSync(process.execPath,['--test','--test-reporter=spec',`--test-name-pattern=${pattern}`,suite],{cwd:tmp,encoding:'utf8',timeout:20000});
  assert.equal(r.status,1,name);
  assert.ok(r.stdout.includes('ERR_ASSERTION')&&r.stdout.includes(signature)&&r.stdout.includes('fail 1'),r.stdout);
  console.log(`DETECTED ${name} | ${pattern} | ${signature}`);
}
