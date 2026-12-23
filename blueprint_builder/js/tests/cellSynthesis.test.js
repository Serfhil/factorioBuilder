"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {inflateSync}=require("node:zlib");
const context=require("../builderTestContext");
const short=require("../../Чертежи/test-fixtures/space-astroscience-single-build.json");
const repeated=require("../../Чертежи/test-fixtures/rocket-control-build.json");

function cells(core,raw,disabled=[]) {
  const plan=core.parsePlan(raw,{eda:true,disabled}),id=raw.recipes[0].recipe;
  return {plan,id,rows:[...core.synthesizeCellRows(plan,id,2)]};
}

test("Ячейка с жидкостями применяет фильтры на выходах и объединяет разные пары входов",()=>{
  const c=context(),{plan,id,rows}=cells(c,short);
  assert(rows.length);
  const row=rows[0];
  assert.equal(row.ingredientPairs.length,2);
  assert.equal(new Set(row.ingredientPairs.flat()).size,4);
  assert.equal(row.ports.filter(p=>p.fluid).length,2);
  assert.equal(row.entities.filter(e=>e.kind==="arm" && !e.input && e.itemFilter===e.resource).length,2);
  assert(row.entities.some(e=>e.cellAxial && !e.pickupItems));
  const block=c.buildOrientedBlock(plan,id,row.direction,0,row);
  assert.equal(block.errors.length,0);
  assert.equal(cells(c,short,["end-output"]).rows.length,0);
  const separate=cells(c,short,["shared-belt"]).rows;
  assert(separate.length && separate.every(r=>r.entities.every(e=>!e.laneItems && !e.pickupItems)));
});

test("У подземной общей ленты проверяются обе полосы после физического перехода",()=>{
  const c=context(),{plan,id,rows}=cells(c,repeated);
  assert(rows.length);
  const row=rows[0],block=c.buildOrientedBlock(plan,id,row.direction,0,row);
  assert.equal(block.errors.length,0);
  assert.equal(block.count,repeated.recipes[0].machines);
  assert.equal(block.columns,repeated.recipes[0].lanes);
  const output=block.entities.find(e=>e.kind==="beltTunnel" && e.type==="output" && e.laneItems);
  assert(output);
  const broken={...block,entities:block.entities.map(e=>e===output?
    {...e,lanes:{...e.lanes,left:e.lanes.left+0.01}}:e)};
  assert(c.validateScene(broken,plan).some(e=>e.includes("Разрыв подачи")));
  assert.equal(cells(c,repeated,["shared-belt"]).rows.length,0);
  assert.equal(cells(c,repeated,["side-belts-widget"]).rows.length,0);
});

for (const raw of [short,repeated]) test("Синтез, повторный поиск с пустым кешем и экспорт — "+raw.recipes[0].recipe,async()=>{
  const before=JSON.stringify(raw);
  async function run() {
    const c=context(),plan=c.parsePlan(raw,{eda:true});
    const result=c.createScenarioSearch(plan).run();
    assert(result.accepted.some(r=>r.choices[0].id==="synthesis"));
    const documents=[];
    for (const {scene} of result.accepted) {
      assert.equal(c.validateFinalScene(scene,plan).length,0);
      const str=await c.factorioString(scene,plan,"Проверка");
      const doc=JSON.parse(inflateSync(Buffer.from(str.slice(1),"base64")).toString("utf8"));
      assert.equal(c.verifyExportDocument(doc,plan,scene).length,0);
      documents.push(doc);
    }
    return documents;
  }
  assert.deepEqual(await run(),await run());
  assert.equal(JSON.stringify(raw),before);
});
