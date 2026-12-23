"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {inflateSync}=require("node:zlib");
const {diagnoseRoutes}=require("../../scripts/diagnose-routes");
const createContext=require("../builderTestContext");

test("Диагностическая книга сохраняет реальные возвраты, кроме двух разрывов, и не меняет поиск",()=>{
  const raw=require("../../Чертежи/test-fixtures/kovarex-many-build.json");
  const before=JSON.stringify(raw),core=createContext(),plan=core.parsePlan(raw,{eda:true});
  const layout=core.buildFactoryLayout(plan);
  const attempt=()=>core.routePackedOnce(plan,layout,false);
  assert.throws(attempt,/Не найдена трасса uranium-238/);
  const result=diagnoseRoutes(raw);
  assert.deepEqual(result,diagnoseRoutes(raw));
  assert.equal(JSON.stringify(raw),before);
  assert.throws(attempt,e=>e.message===result.report.missing[0].reason);
  assert.equal(result.report.connected,6);
  assert.equal(result.report.missing.length,2);
  const json=JSON.parse(inflateSync(Buffer.from(result.book.slice(1),"base64")));
  assert(!json.blueprint);
  const book=json.blueprint_book;
  assert.equal(book.blueprints.length,1);
  const {blueprint}=book.blueprints[0];
  for (const page of [book,blueprint]) assert.match(page.label,/ДИАГНОСТИКА.*НЕ ЗАВЕРШЕНО/);
  const panels=blueprint.entities.filter(e=>e.name==="display-panel");
  assert.equal(panels.length,4);
  assert.equal(new Set(panels.map(e=>JSON.stringify(e.position))).size,4);
  for (const [i,m] of result.report.missing.entries()) {
    assert.equal(m.resource,"uranium-238");
    assert.equal(m.from,"kovarex-enrichment-process");
    assert.equal(m.to,m.from);
    for (const [j,p] of [m.start,m.finish].entries()) {
      const panel=panels[2*i+j];
      assert.equal(panel.icon.name,m.resource);
      assert(panel.text.includes("("+p.x+", "+p.y+")"));
    }
  }
  const machines=blueprint.entities.filter(e=>e.recipe);
  assert.equal(machines.length,layout.entities.filter(e=>e.kind==="machine").length);
  const belt=plan.equipment("belt")[0],names=new Set([belt.name,...belt.family.filter(n=>
    plan.entities[n]?.category==="underground-belt")]);
  assert(blueprint.entities.filter(e=>names.has(e.name)).length>layout.entities.filter(e=>names.has(e.name)).length);
});

test("Без отказов лент и при третьем разрыве диагностическая книга не выпускается",()=>{
  assert.equal(diagnoseRoutes(require("../../Чертежи/test-fixtures/oil-basic-build.json")),null);
  assert.throws(()=>diagnoseRoutes(require("../../Чертежи/test-fixtures/direct-circuit-30-build.json")),
    /Более двух непроложенных лент/);
});
