"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const context=require("../builderTestContext");

// Целые планы «Для сборки» из прогона планировщика. Входы, потоки,
// поверхности и оборудование берём из исходного JSON без подмены.
const root="../../../output/2026-12-16-eda-build/";
const fixtures=[
  ["orbit/se-astronomic-science-pack-3-5","se-pyroflux-steam"],
  ["orbit/se-biological-science-pack-3-4","se-vitamelange-spice"],
  ["orbit/se-deep-space-science-pack-2-3","se-timespace-anomaly-data"],
  ["orbit/se-deep-space-science-pack-3-3","se-naquium-tessaract"],
  ["orbit/se-deep-space-science-pack-3-3","se-arcosphere-fracture"],
  ["orbit/se-deep-space-science-pack-4-3","se-wormhole-data"],
  ["inputs/kovarex-many","kovarex-enrichment-process"]
];

for(const [file,id] of fixtures) test("Синтез и отражение ряда с раздельными выходами — "+id,()=>{
  const raw=require(root+file+"-build.json"),before=JSON.stringify(raw);
  const c=context(),plan=c.parsePlan(raw,{eda:true}),recipe=plan.recipes.get(id);
  assert.equal(plan.policy.compactBlocks,true);
  const count=Math.ceil(recipe.machines/recipe.lanes);
  const pairs=Math.floor(c.requiredBeltInputs(plan,recipe,count).length/2);
  const rows=[...c.synthesizeCellRows(plan,id)];
  assert.ok(rows.length,id);
  assert.equal(JSON.stringify([...c.synthesizeCellRows(plan,id)]),JSON.stringify(rows));
  for (const row of rows) {
    assert.equal(c.validateScene(row,plan).length,0);
    assert.equal(row.ingredientPairs.length,pairs);
    assert.equal(new Set(row.ingredientPairs.flat()).size,2*pairs);
    const arms=row.entities.filter(e=>e.kind==="arm");
    assert.ok(arms.every(a=>a.rate<=Math.min(a.measured.rate,a.mirrorMeasured.rate)+1e-8));
    const products=recipe.streams.filter(s=>!s.input && !s.fluid);
    for (const {name} of products) {
      assert.equal(arms.filter(a=>!a.input && a.itemFilter===name).length,count);
      assert.ok(row.ports.some(p=>!p.input && p.name===name));
    }
    if (id==="se-vitamelange-spice") assert.ok(arms.filter(a=>a.pickupItems).length>1);
    for (const reverse of [false,true]) {
      const block=c.buildOrientedBlock(plan,id,row.direction,0,row,reverse);
      assert.equal(block.errors.length,0,block.errors.join("\n"));
      assert.equal(c.validateScene(block,plan).length,0);
      assert.equal(c.verifyExportScene(block,plan).length,0);
    }
  }
  const disabled=c.parsePlan(raw,{eda:true,disabled:[count>1?"side-belts-widget":"end-output"]});
  assert.ok(c.synthesizeCellRows(disabled,id).next().done);
  assert.equal(JSON.stringify(raw),before);
});
