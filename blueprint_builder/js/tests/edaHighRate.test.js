"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const {inflateSync}=require("node:zlib");
const context=require("../builderTestContext");
const raw=require("../../Чертежи/test-fixtures/dense/beacon-single-build.json");

test("Несколько рук на дорожке виджета подают суммарную нагрузку каждой машине",()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true}),[id]=plan.recipes.keys();
  const r=plan.recipes.get(id),row=c.edaHighRateRows(plan,id).next().value;
  assert.ok(row?.highRate);
  assert.equal(row.lines.filter(p=>p.input).length,2);
  for (const scene of [row,c.buildShortHighRateRow(plan,id,1)]) {
    assert.equal(c.validateScene(scene,plan).length,0);
    const tiles=c.indexTiles(scene.entities);
    for (const machine of scene.entities.filter(e=>e.kind==="machine")) {
      const arms=scene.entities.filter(a=>a.kind==="arm" && tiles.get(c.tileKey(a.input?a.drop:a.pickup))===machine);
      for (const s of r.streams) {
        const hands=arms.filter(a=>a.resource===s.name && a.input===s.input);
        assert.equal(hands.length,s.input?4:2);
        assert.ok(hands.every(a=>a.rate<=a.measured.rate && a.rate<=a.mirrorMeasured.rate));
        assert.ok(Math.abs(hands.reduce((n,a)=>n+a.rate,0)-c.recipeMachineRate(r,s))<1e-8);
      }
    }
  }
  assert.ok(c.edaHighRateRows(c.parsePlan(raw),id).next().done);
  assert.ok(c.edaHighRateRows(c.parsePlan(raw,{eda:true,disabled:["side-belts-widget"]}),id).next().done);
  assert.ok(c.edaHighRateRows({...plan,inserterResearchLevel:0},id).next().done);
});

test("Полная фабрика с высокой нагрузкой сохраняет одиночное покрытие и повторяемый экспорт",async()=>{
  const original=JSON.stringify(raw);
  async function run() {
    const c=context(),plan=c.parsePlan(raw,{eda:true});
    const {accepted}=c.createScenarioSearch(plan).run(),documents=[];
    assert.ok(accepted.length);
    const ends=accepted[0].scene.entities.filter(e=>e.kind==="source" || e.kind==="sink");
    assert.equal(ends.filter(e=>e.kind==="sink" && e.resource==="iron-gear-wheel").length,1);
    assert.equal(ends.filter(e=>e.kind==="source" && e.resource==="iron-plate").length,2);
    for (const {scene,metrics} of accepted) {
      assert.equal(metrics.manipulators,24);
      const beacons=scene.entities.filter(e=>e.kind==="beacon");
      for(const machine of scene.entities.filter(e=>e.kind==="machine"))
        assert.equal(beacons.filter(e=>c.beaconCovers(e,machine)).length,1);
      assert.equal(c.validateFinalScene(scene,plan).length,0);
      const encoded=await c.factorioString(scene,plan,"Проверка");
      const doc=JSON.parse(inflateSync(Buffer.from(encoded.slice(1),"base64")));
      assert.equal(c.verifyExportDocument(doc,plan,scene).length,0);
      documents.push(doc);
    }
    return documents;
  }
  assert.deepEqual(await run(),await run());
  assert.equal(JSON.stringify(raw),original);
});
