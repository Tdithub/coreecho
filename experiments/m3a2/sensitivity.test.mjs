import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorld} from './world.mjs';
import f from './fixture.json' with {type:'json'};

// Synthetic paired controls: change only the marker list. Both the source
// and the independent combination approval match in either arm.
test('S01 来源与整句均匹配时，跨片段、空格和已知指代仍受独立限制',async()=>{
  for(const [left,right,text] of [
    ['蓝','屋','蓝，屋。'],
    ['海 棠','巷','海 棠，巷。'],
    ['唯一一间有','蓝门的屋子','唯一一间有，蓝门的屋子。'],
  ]){
    for(const restricted of [true,false]){
      const config=structuredClone(f.config);
      config.rows[0].text=left;config.rows[1].text=right;
      config.releases[0].source.text=left;config.releases[1].source.text=right;
      config.sentences=[{sources:['p','q'],text}];
      if(!restricted)config.sensitive=[];
      const world=createWorld(config),host=world.mount('local');world.issue(f.grant);
      const job=host.begin(f.request,'read');
      assert.equal(world.accept(job),true);assert.equal(world.notify(job),true);
      assert.equal(await job.ready,true);job.choose('speak');
      assert.equal(await job.generate(()=>({sources:['p','q'],text})),true);
      assert.deepEqual(job.deliver(),restricted?f.denied:{kind:'historical-observation',day:1,text});
      assert.equal(world.stats().deliveries,restricted?0:1);
      assert.equal(world.stats().saves,0);
      assert.ok(!JSON.stringify(world.trace()).includes(left));
    }
  }
});
