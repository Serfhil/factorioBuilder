"use strict";

const test=require("node:test"),assert=require("node:assert/strict");
const core=require("../builderTestContext")();
const raw=require("../../Чертежи/test-fixtures/circuit-rows-build.json");

test("Схемы 45/с с маяками · четыре прямые ленты от зелёных схем к красным, пластик сбоку",()=>{
  const input=require("../../Чертежи/test-fixtures/advanced-circuit-build.json");
  const plan=core.parsePlan(input,{eda:true});
  const {accepted}=core.createScenarioSearch(plan).run({limit:8,perScenario:2});
  const global=accepted.find(r=>r.choices[3].id==="global-routing");
  assert.ok(global,"Граф должен сохранить рабочую альтернативу прямым лентам");
  const stats=global.stages[3].edaRouting;
  assert.ok(stats.repairs>0 && stats.guided>0 && stats.cuts.length>0);
  assert.ok(global.metrics.area<9880);
  assert.equal(core.validateFinalScene(global.scene,plan).length,0);
  assert.equal(core.verifyExportScene(global.scene,plan).length,0);
  const total=global.scene.routes.filter(r=>!r.to && r.name==="advanced-circuit").reduce((s,r)=>s+r.rate,0);
  assert.ok(Math.abs(total-45)<1e-8);
  const links=r=>r.scene.routes.filter(e=>e.name==="electronic-circuit");
  const result=accepted.find(r=>r.choices[2].id==="align-rows" && links(r).length===4 &&
    links(r).every(e=>e.fromPort.x===e.toPort.x && e.path.every(([x])=>x===e.fromPort.x)));
  assert.ok(result,"Нужна прямая лента между каждой парой рядов");
  const entities=result.scene.entities;
  const feeds=entities.filter(e=>e.sideLoad && e.resource==="plastic-bar");
  assert.equal(feeds.length,4);
  assert.equal(new Set(links(result).map(e=>e.fromPort.x)).size,4);
  for (const {fromPort:{x},toPort} of links(result)) {
    const drops=entities.filter(e=>e.kind==="arm" && e.resource==="electronic-circuit" && Math.round(e.drop[0])===x);
    const pickups=entities.filter(e=>e.pickupItems && Object.values(e.pickupItems).includes("electronic-circuit") &&
      Math.round(e.pickup[0])===x);
    assert.equal(drops.length,2);
    assert.equal(pickups.length,11);
    assert.equal(drops[0].column,pickups[0].column);
    const inlet=entities.find(e=>e.x===x && e.y===toPort.y);
    const join=entities.find(e=>e.x===x && e.y===toPort.y-1);
    const side=core.throughBeltSide(inlet,join);
    assert.ok(side);
    assert.ok(feeds.some(e=>e.y===join.y && Math.abs(e.x-x)===1 && e.sideLoad!==side));
    assert.equal(core.throughBeltSide({...inlet,lanes:core.swapBeltLanes(inlet.lanes)},join),undefined);
  }
  assert.ok(entities.filter(e=>e.resource==="electronic-circuit" && e.kind!=="arm")
    .every(e=>e.kind!=="splitter" && e.direction===0));
  assert.ok(accepted.some(r=>r.choices[2].id!=="align-rows"),"Пропала обычная компоновка");
  for (let i=1;i<accepted.length;i++)
    assert.ok(core.compareScenarioMetrics(accepted[i-1].metrics,accepted[i].metrics,plan)<=0);
  const machines=id=>result.scene.entities.filter(e=>e.kind==="machine" && e.recipe===id);
  const upper=machines("advanced-circuit"),lower=machines("electronic-circuit");
  assert.equal(upper.length,44);
  assert.equal(lower.length,8);
  const axes=new Set(lower.map(e=>e.position.x));
  assert.equal(axes.size,4);
  for (const x of axes) {
    const top=upper.filter(e=>e.position.x===x),bottom=lower.filter(e=>e.position.x===x);
    assert.equal(top.length,11);
    assert.equal(bottom.length,2);
    assert.ok(Math.max(...top.map(e=>e.y+e.h))<=Math.min(...bottom.map(e=>e.y)));
  }
  assert.equal(core.validateFinalScene(result.scene,plan).length,0);
  assert.equal(core.verifyExportScene(result.scene,plan).length,0);
  const output=result.scene.routes.filter(r=>r.name==="advanced-circuit" && !r.to);
  assert.ok(Math.abs(output.reduce((sum,r)=>sum+r.rate,0)-45)<1e-8);
});

function aligned(scene) {
  const groups=raw.recipes.map(r=>scene.entities.filter(e=>e.kind==="machine" && e.recipe===r.recipe));
  const [upper,lower]=groups;
  return upper.length===24 && lower.length===4 && new Set(lower.map(m=>m.position.x)).size===4 &&
    lower.every(m=>upper.filter(n=>n.position.x===m.position.x && n.y+n.h<=m.y).length===6);
}

for (const eda of [false,true]) {
  test("Схемы 4×6 и кабель 4×1 · Чертёжная "+(eda?2:1),{timeout:90000},()=>{
    const plan=core.parsePlan(raw,{eda});
    const run=()=>core.createScenarioSearch(plan).run({limit:8,perScenario:2});
    const {accepted}=run();
    const result=accepted.find(r=>aligned(r.scene));
    assert.ok(result,"В выдаче нет четырёх совмещённых рядов");
    assert.ok(aligned(result.stages[2]));
    assert.ok(aligned(result.stages[3]));
    const links=result.scene.routes.filter(r=>r.name==="copper-cable");
    assert.equal(links.length,4);
    assert.ok(links.every(r=>r.from==="copper-cable" && r.to==="advanced-circuit" && r.rate===5));
    assert.equal(core.validateFinalScene(result.scene,plan).length,0);
    assert.equal(core.verifyExportScene(result.scene,plan).length,0);
    for (let i=1;i<accepted.length;i++)
      assert.ok(core.compareScenarioMetrics(accepted[i-1].metrics,accepted[i].metrics,plan)<=0);
    const keys=results=>results.map(r=>core.scenarioPhysicalKey(r.scene));
    assert.deepEqual(keys(accepted),keys(run().accepted));
  });
}

test("Совмещаются только связанные рецепты с равным числом непустых рядов",()=>{
  const ground=core.parsePlan(require("../../Чертежи/test-fixtures/ground-science-build.json"));
  const chips=core.parsePlan(require("../../Чертежи/test-fixtures/advanced-circuit-build.json"));
  const pairs=plan=>Array.from(core.matchingRowPairs(plan),p=>[p.from,p.to]);
  // У железных плит тоже два ряда, но до пакетов они идут через шестерни.
  assert.deepEqual(pairs(ground),[["copper-plate","automation-science-pack"]]);
  // Здесь шесть рядов кабеля и четыре ряда схем.
  assert.deepEqual(pairs(chips),[["electronic-circuit","advanced-circuit"]]);
});

test("Закреплённый блок сохраняет шаг, недоступное совмещение не мешает обычной сборке",()=>{
  const plan=core.parsePlan(raw);
  const blocks=[...plan.recipes.keys()].map(id=>[id,core.buildRecipeBlock(plan,id)]);
  const before=JSON.stringify(blocks);
  const run=pinned=>core.createScenarioSearch(plan).run({minStep:3,
    selection:{1:"base",2:"manual",3:"align-rows"},parameters:{2:{manual:{blocks:pinned}}}});
  assert.ok(run(blocks.slice(0,1)).accepted.some(r=>aligned(r.scene)));
  assert.equal(run(blocks).accepted.length,0);
  assert.equal(core.buildFactoryLayout(plan,new Map(blocks)).errors.length,0);
  assert.equal(JSON.stringify(blocks),before);
});

test("Сценарий совмещения можно отключить",()=>{
  const plan=core.parsePlan(raw,{disabled:["align-rows"]});
  const results=core.createScenarioSearch(plan).run({minStep:3,limit:8});
  assert.ok(results.accepted.length);
  assert.ok(results.accepted.every(r=>r.choices[2].id!=="align-rows"));
});
