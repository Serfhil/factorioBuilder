"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const context=require("../builderTestContext");

test("Внешние вводы парных рядов остаются смежными и укладываются в допустимую площадь",()=>{
  const raw=require("../../Чертежи/test-fixtures/dense/satellite-build.json");
  const before=JSON.stringify(raw),c=context(),plan=c.parsePlan(raw,{eda:true});
  const runs=c.createScenarioSearch(plan).run().accepted;
  assert.ok(runs.length);
  const {scene,metrics}=runs[0];
  for (const {scene:row} of runs[0].stages[0]) {
    assert.equal(row.ingredientPairs.length,3);
    assert.equal(new Set(row.ingredientPairs.flat()).size,6);
  }
  assert.ok(metrics.area<=metrics.machineArea*20);
  assert.equal(c.validateFinalScene(scene,plan).length,0);
  assert.equal(c.verifyExportScene(scene,plan).length,0);
  const groups=new Map();
  for (const e of scene.entities.filter(e=>e.kind==="source")) {
    if (!groups.has(e.resource)) groups.set(e.resource,[]);
    groups.get(e.resource).push(e.x);
  }
  const inputs=[...plan.recipes.values()][0].streams.filter(s=>s.input);
  assert.equal(groups.size,inputs.length);
  assert.equal(metrics.externalPorts,inputs.length+1);
  assert.equal(scene.entities.filter(e=>e.kind==="sink").length,1);
  for (const xs of groups.values()) assert.equal(Math.max(...xs)-Math.min(...xs)+1,xs.length);
  assert.equal(JSON.stringify(raw),before);
});

test("Обратный поток каждого ряда распределяется до внешней подпитки и передачи в следующие блоки",()=>{
  const c=context(),raw=require("../../Чертежи/test-fixtures/dense/vulcanite-chain-build.json");
  const plan=c.parsePlan(raw,{eda:true});
  const network=c.planFactoryNetwork(plan);
  const branch={...plan,assignmentBudget:10000,fluidSearchBudget:100000};
  const rows=c.edaCellCombinations(branch,network,2).next().value;
  const blocks=new Map(rows.map(({id,scene})=>[id,c.buildOrientedBlock(branch,id,scene.direction,0,scene)]));
  const previous=c.buildFactoryLayout(branch,blocks);
  const before=JSON.stringify(previous);
  const routed=c.negotiatedRoutes({plan:branch,previous,limit:2}).next().value;
  assert.ok(routed);
  const same=routed.routes.filter(e=>e.from && e.from===e.to);
  assert.ok(same.length>1);
  for (const edge of same) {
    const match=(xy,input)=>routed.ports.find(p=>p.block===edge.from && p.name===edge.name &&
      p.input===input && p.x===xy.x && p.y===xy.y);
    const output=match(edge.fromPort,false),input=match(edge.toPort,true);
    assert.ok(output.columns.some(n=>input.columns.includes(n)));
    const rate=p=>routed.lines[routed.ports.indexOf(p)].rate;
    assert.ok(Math.abs(edge.rate-Math.min(rate(output),rate(input)))<1e-8);
  }
  assert.equal(c.validateScene(routed,plan).length,0);
  assert.equal(JSON.stringify(previous),before);
});
