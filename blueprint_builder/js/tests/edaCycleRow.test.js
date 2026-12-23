"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const {inflateSync}=require("node:zlib");
const context=require("../builderTestContext");
const read=id=>require("../../Чертежи/test-fixtures/dense/"+id+"-build.json");
const cases=["vitamelange","vulcanite-enriched","vulcanite-chain","vulcanite-chain-long"];

for (const file of cases) test("Возвратные линии остаются связными после снятия стенда — "+file,()=>{
  const c=context(),raw=read(file),saved=JSON.stringify(raw),plan=c.parsePlan(raw,{eda:true});
  const network=c.planFactoryNetwork(plan);
  const cyclic=network.blocks.find(b=>b.ports.some(p=>p.input && !p.fluid &&
    b.ports.some(q=>!q.input && q.name===p.name)));
  const {id,machines}=cyclic;
  const generate=()=>[...c.edaCycleRows(plan,id,2)];
  const variants=generate();
  assert.ok(variants.length);
  assert.equal(JSON.stringify(variants),JSON.stringify(generate()));
  for (const row of variants) {
    assert.equal(c.validateScene(row,plan).length,0);
    const block=c.buildOrientedBlock(plan,id,row.direction,0,row);
    assert.equal(block.errors.length,0,block.errors.join("\n"));
    assert.equal(block.count,machines);
    for (const p of cyclic.ports) {
      const total=block.lines.filter(l=>l.name===p.name && l.input===p.input)
        .reduce((sum,l)=>sum+l.rate,0);
      assert.ok(Math.abs(total-p.rate)<1e-8,p.name);
    }
  }
  const rows=c.edaCellCombinations(plan,network,2).next().value;
  const blocks=new Map(rows.map(({id,scene})=>[id,c.buildOrientedBlock(plan,id,scene.direction,0,scene)]));
  const layout=c.workingLayout(c.buildFactoryLayout(plan,blocks),plan);
  const graph=c.buildConnectivity(layout.entities,{prototypes:plan.entities});
  const hands=layout.entities.filter(e=>e.kind==="arm" && !e.input && e.block===id);
  assert.equal(hands.length,machines*cyclic.ports.filter(p=>!p.input && !p.fluid).length);
  for (const hand of hands) {
    assert.equal(hand.itemFilter,hand.resource);
    const start=graph.tiles.get(c.tileKey(hand.drop));
    const reachable=c.reachableLogistics([start],graph.links,e=>e.resource===hand.resource);
    assert.ok(layout.ports.some(p=>p.block===id && !p.input && p.name===hand.resource &&
      reachable.has(graph.tiles.get([p.x,p.y].join()))),hand.resource);
  }
  assert.equal(JSON.stringify(raw),saved);
});

test("Ограничения профиля распространяются на поперечные и боковые линии",()=>{
  const c=context(),raw=read("vulcanite-enriched");
  for (const disabled of ["side-belts-widget","end-output","shared-belt"]) {
    const p=c.parsePlan(raw,{eda:true,disabled:[disabled]});
    assert.ok(c.edaCycleRows(p,[...p.recipes.keys()][0]).next().done,disabled);
  }
  const first=c.parsePlan(raw);
  assert.ok(c.edaCycleRows(first,[...first.recipes.keys()][0]).next().done);
});

for (const file of cases.slice(0,2)) test("Автоматическая сборка блока с возвратом и проверка экспорта — "+file,async()=>{
  const c=context(),plan=c.parsePlan(read(file),{eda:true});
  const result=c.createScenarioSearch(plan).run();
  assert.ok(result.accepted.length);
  for (const {scene} of result.accepted) {
    const errors=c.validateFinalScene(scene,plan);
    assert.equal(errors.length,0,errors.join("\n"));
    const str=await c.factorioString(scene,plan,"Проверка");
    const doc=JSON.parse(inflateSync(Buffer.from(str.slice(1),"base64")));
    assert.equal(c.verifyExportDocument(doc,plan,scene).length,0);
  }
});
