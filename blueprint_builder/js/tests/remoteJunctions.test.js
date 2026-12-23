"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const context=require("../builderTestContext");
const {inflateSync}=require("node:zlib");

test("Три способа разводки можно выбирать и независимо отключать только во второй версии",()=>{
  const c=context(),raw=require("../../Чертежи/test-fixtures/kovarex-many-build.json");
  const ids=["port-access","remote-junctions","grid-junctions"];
  const original=c.parsePlan(raw);
  for (const disabled of ids) {
    const plan=c.parsePlan(raw,{eda:true,disabled:[disabled]});
    for (const id of ids) {
      assert.equal(c.scenarioEnabled(original,id),false);
      assert.equal(c.scenarioEnabled(plan,id),id!==disabled);
    }
    assert.throws(()=>c.createScenarioSearch(plan).run({selection:{4:disabled}}),/отключён/);
  }
});

test("Большая сеть опор сохраняет порядок кандидатов при обходе по отрезкам",()=>{
  const c=context(),bounds={left:-25,right:25,top:-12,bottom:12};
  const pole={name:"pole",size:{w:1,h:1},wire_reach:6.5,supply_distance:2.5};
  const workspace={cutsFor:({x,y})=>(x*3+y*7)%13===0?null:[]};
  const targets=Array.from({length:6},(_,i)=>({kind:i?"machine":"power",w:1,h:1,
    position:{x:bounds.left+i*10,y:i%2?bounds.top:bounds.bottom}}));
  const baseline=c.adaptivePowerGrid(pole,targets,bounds,workspace);
  assert.ok(baseline.length>targets.length);
  assert.deepEqual(c.adaptivePowerGrid(pole,targets,{...bounds,width:51,height:25},workspace),baseline);
});

test("Кэш блока не разделяет изменяемые данные между ветвями",()=>{
  const c=context(),plan=c.parsePlan(require("../../Чертежи/test-fixtures/rocket-control-build.json"),{eda:true});
  const network=c.planFactoryNetwork(plan),cache=new Map();
  const rows=c.edaCellCombinations(plan,network,2).next().value;
  const build=()=>rows.map(({id,scene})=>c.buildOrientedBlock({...plan,blockCache:cache},id,scene.direction,0,scene));
  const first=build(),json=JSON.stringify(first),size=cache.size;
  assert.ok(size>0);
  first[0].warnings.push("Только для первой ветви");
  assert.equal(JSON.stringify(build()),json);
  assert.equal(cache.size,size);
});

test("Орбитальные биопакеты — ряд, блок, проходы, питание и обратное чтение экспорта",async()=>{
  const c=context();
  const raw=require("../../../output/2026-12-16-eda-build/orbit/se-biological-science-pack-2-3-build.json");
  const plan=c.parsePlan(raw,{eda:true}),network=c.planFactoryNetwork(plan);
  Object.assign(plan,{assignmentBudget:10000,fluidSearchBudget:100000,beaconSearchBudget:50000,gapBudget:8});
  const rows=c.edaCellCombinations(plan,network,2).next().value;
  const blocks=new Map(rows.map(({id,scene})=>[id,c.buildOrientedBlock(plan,id,scene.direction,0,scene)]));
  const previous=c.buildFactoryLayout(plan,blocks);
  const before=JSON.stringify(previous);
  const routed=c.gridRoutes({plan,network,previous,limit:2}).next().value;
  assert.equal(JSON.stringify(previous),before);
  assert.ok(routed.routes.length);
  assert.equal(c.validateScene(routed,plan).length,0);
  const powered=c.placeFactoryPower({...plan,gridBudget:2000},c.consolidateEdaTerminals(plan,routed),
    {selectGrid:c.adaptivePowerGrid});
  const scene=c.compactFactoryScene(powered,plan).scene;
  assert.deepEqual(Array.from(c.validateFinalScene(scene,plan)),[]);
  assert.equal(c.validateAreaLimit(scene),null);
  const encoded=await c.factorioString(scene,plan,"Проверка");
  const doc=JSON.parse(inflateSync(Buffer.from(encoded.slice(1),"base64")));
  assert.deepEqual(Array.from(c.verifyExportDocument(doc,plan,scene)),[]);
});
