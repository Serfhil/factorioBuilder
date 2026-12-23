"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const context=require("../builderTestContext");
const raw=require("../../Чертежи/test-fixtures/chemical-science.json");

test("Дополнительный маршрут не вытесняет выгодный сдвиг блока с общей линией",()=>{
  const c=context(),input=require("../../Чертежи/test-fixtures/dense/advanced-circuit-d2-space-build.json");
  const plan=c.parsePlan(input,{eda:true});
  const {accepted}=c.createScenarioSearch(plan).run({},()=>{},()=>{});
  const target={manipulators:18,externalPorts:5,area:1650,splitters:8,beltLength:364,turns:52};
  const best=accepted.find(r=>c.compareScenarioMetrics(r.metrics,target)<=0);
  assert.ok(best,"Потерян вариант с общей линией между рядами");
  assert.equal(c.validateFinalScene(best.scene,plan).length,0);
  assert.equal(c.verifyExportScene(best.scene,plan).length,0);
});

test("У незадействованного выхода разделителя допустима труба без боковой загрузки",()=>{
  const c=context(),input=require("../../Чертежи/test-fixtures/dense/rocket-fuel-d2-ground-build.json");
  const plan=c.parsePlan(input,{eda:true});
  const {accepted}=c.createScenarioSearch(plan).run({},()=>{},()=>{});
  const target={manipulators:28,externalPorts:5,area:1026,splitters:6,beltLength:251,turns:53};
  assert.ok(accepted.some(r=>c.compareScenarioMetrics(r.metrics,target)<=0));
  assert.ok(accepted.some(({scene})=>{
    const network=c.buildConnectivity(scene.entities,{prototypes:plan.entities});
    return scene.ports.some(p=>{
      if (p.fluid || p.input) return false;
      const end=network.tiles.get(c.tileKey([p.x,p.y]));
      if (end?.kind!=="splitter" || !end.blockJunction) return false;
      const [dx,dy]=[[0,-1],[1,0],[0,1],[-1,0]][c.portOutward(p)/4];
      const other=network.tiles.get(c.tileKey([2*end.x+end.w-1-p.x+dx,2*end.y+end.h-1-p.y+dy]));
      return ["pipe","underground"].includes(other?.kind) && network.links.get(end).size===1;
    });
  }));
});

test("Общий выпуск двух рядов сохраняет один выход разделителя после межблочного поворота",()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true});
  const rows=c.edaCellCombinations(plan,c.planFactoryNetwork(plan),2).next().value;
  const blocks=rows.map(({id,scene})=>[id,c.pairedBeaconBlock(plan,id,scene,4)]);
  const layout=c.buildFactoryLayout(plan,new Map(blocks));
  const scene=c.flexibleFactoryRoutes(plan,layout).next().value;
  assert.equal(c.validateScene(scene,plan).length,0);
  const network=c.buildConnectivity(scene.entities,{prototypes:plan.entities});
  const outputs=scene.ports.filter(p=>!p.fluid && !p.input)
    .map(p=>network.tiles.get(c.tileKey([p.x,p.y])))
    .filter(e=>e.kind==="splitter" && e.blockJunction);
  assert.ok(outputs.some(e=>e.resource==="advanced-circuit"));
  for (const e of outputs) assert.equal(network.links.get(e).size,1,e.resource);
});

test("Забор оборотного ресурса не обнуляет соседний выход с тем же именем",()=>{
  const c=context();
  const input=require("../../Чертежи/test-fixtures/dense/se-vulcanite-block-d2-ground-build.json");
  const plan=c.parsePlan(input,{eda:true}),network=c.planFactoryNetwork(plan);
  const rows=c.edaCellCombinations(plan,network,2).next().value;
  const blocks=rows.map(({id,scene})=>[id,c.buildOrientedBlock(plan,id,scene.direction,0,scene)]);
  const previous=c.buildFactoryLayout(plan,new Map(blocks));
  const scene=c.recoveryRoutes({plan,previous,limit:2,network},false).next().value;
  assert.equal(c.validateScene(scene,plan).length,0);
  const tiles=c.indexTiles(scene.entities);
  const outlets=scene.ports.filter(p=>!p.input && !p.fluid && scene.ports.some(q=>
    q.input && q.block===p.block && q.name===p.name && q.x===p.x && q.y===p.y+1));
  assert.ok(outlets.length);
  for (const p of outlets) {
    const belt=tiles.get(c.tileKey([p.x,p.y]));
    assert.ok(belt.lanes.left+belt.lanes.right>0);
    assert.deepEqual(belt.lanes,scene.lines[scene.ports.indexOf(p)].lanes);
  }
});

test("Широкий блок уточняет ввод разделителей только у лучшей трассировки",()=>{
  const c=context(),input=require("../../Чертежи/test-fixtures/Электросхема-build.json");
  const plan=c.parsePlan(input,{eda:true});
  const rows=c.edaCellCombinations(plan,c.planFactoryNetwork(plan),2).next().value;
  const {id,scene}=rows.find(row=>row.id==="stone-tablet");
  const route=c.routePackedFactory;
  let passes=0;
  c.routePackedFactory=(...args)=>{passes++;return route(...args)};
  const block=c.buildOrientedBlock(plan,id,scene.direction,0,scene);
  assert.equal(passes,1);
  assert.equal(c.validateScene(block,plan).length,0);
  const baseline={manipulators:16,externalPorts:13,area:972,splitters:3,beltLength:367,turns:52};
  assert.ok(c.compareScenarioMetrics(c.scenarioMetrics(block,plan),baseline)<=0);
});
