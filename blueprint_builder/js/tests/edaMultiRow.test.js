"use strict";

const assert=require("node:assert/strict");
const {test}=require("node:test");
const context=require("../builderTestContext");

function input(key) {
  return require("../../Чертежи/test-fixtures/dense/"+key+"-build.json");
}

for (const key of ["core-omni-low","core-omni-low-long","core-omni-wide","scrap-recycling"]) {
  test("Боковые дорожки снабжают каждую машину после отражения — "+key,()=>{
    const c=context(),raw=input(key),before=JSON.stringify(raw);
    const plan=c.parsePlan(raw,{eda:true}),[id,r]=[...plan.recipes][0];
    const rows=[...c.edaMultiRows(plan,id)];
    assert.ok(rows.length);
    assert.equal(JSON.stringify([...c.edaMultiRows(plan,id)]),JSON.stringify(rows));
    assert.equal(JSON.stringify(raw),before);
    const disabled=c.parsePlan(raw,{eda:true,disabled:["side-belts-widget"]});
    assert.ok(c.edaMultiRows(disabled,id).next().done);
    for(const row of rows) for (const reverse of [false,true]) {
      const block=c.buildOrientedBlock(plan,id,row.direction,0,row,reverse);
      assert.equal(block.errors.length,0);
      const network=c.buildConnectivity(block.entities,{prototypes:plan.entities});
      assert.equal(network.brokenPairs.size,0);
      const reached=new Set();
      for (const p of block.ports.filter(p=>!p.fluid)) {
        const end=network.tiles.get([p.x,p.y].join());
        const path=c.reachableLogistics([end],p.input?network.links:network.reverse,e=>e.resource===p.name);
        for (const hand of block.entities.filter(e=>e.kind==="arm" && e.resource===p.name && e.input===p.input)) {
          const point=(hand.input?hand.pickup:hand.drop).map(n=>Math.floor(n+.5)).join();
          if (!path.has(network.tiles.get(point))) continue;
          assert.ok(hand.measured.rate+1e-8>=hand.rate);
          if (!hand.input) assert.equal(hand.itemFilter,p.name);
          reached.add(hand);
        }
      }
      assert.equal(reached.size,Math.ceil(r.machines)*r.streams.filter(s=>!s.fluid).length);
    }
  });
}

test("Одноимённые выходы группируются, декодированный экспорт сохраняет связи",async()=>{
  const c=context(),plan=c.parsePlan(input("core-omni-wide"),{eda:true});
  const id=[...plan.recipes.keys()][0],row=c.edaMultiRows(plan,id).next().value;
  const block=c.buildOrientedBlock(plan,id,row.direction,0,row);
  const layout=c.buildFactoryLayout(plan,new Map([[id,block]]));
  const working=c.workingLayout(layout,plan);
  const result=c.edaOutputChannels(plan,working).next().value;
  assert.ok(result);
  assert.equal(result.errors.length,0);
  const powered=c.placeFactoryPower({...plan,gridBudget:2000},result,{selectGrid:c.adaptivePowerGrid});
  const scene={...powered,scenarioFinal:true};
  assert.equal(c.validateFinalScene(scene,plan).length,0);
  const encoded=await c.factorioString(scene,plan,"Проверка выходов");
  const decoded=JSON.parse(require("node:zlib").inflateSync(Buffer.from(encoded.slice(1),"base64")));
  assert.equal(c.verifyExportDocument(decoded,plan,scene).length,0);
});
