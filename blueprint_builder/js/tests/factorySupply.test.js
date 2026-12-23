"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),c=require("../builderTestContext")();
function example(name,first="base") {
  const file=path.join(__dirname,"..","..","Чертежи","test-fixtures",name+"-build.json");
  const plan=c.parsePlan(JSON.parse(fs.readFileSync(file,"utf8")));
  const search=c.createScenarioSearch(plan);
  const result=search.run({minStep:3,selection:{1:first,2:"base",3:"base"},limit:1,perScenario:1});
  return [plan,result.accepted[0].stages[2]];
}
const anchors=routes=>new Set(routes.map(e=>JSON.stringify(e.startAnchor))).size;
const rocket="Твёрдое_ракетное_топливо";

test("Обрезка и разворот рабочей ленты сохраняют исходный блок и пересчитывают полосы",()=>{
  const [plan,layout]=example(rocket),before=JSON.stringify(layout);
  const w=c.workingLayout(layout,plan);
  const count=s=>s.entities.filter(e=>e.kind==="belt").length;
  assert(count(w)<count(layout));
  assert(!w.entities.some(e=>["source","sink","loader"].includes(e.kind)));
  const i=w.ports.findIndex(p=>!p.input && !p.fluid),old=w.lines[i].lanes;
  assert(c.reverseWorkingBelt(w,i));
  assert.equal(w.lines[i].lanes.right,old.left);
  assert.equal(w.lines[i].lanes.left,old.right);
  assert.equal(c.validateScene(w,plan).length,0);
  assert.equal(JSON.stringify(layout),before);
});

test("Один ввод жидкости питает четыре порта двух блоков, обрыв виден валидатору",()=>{
  const [plan,layout]=example(rocket),before=JSON.stringify(layout);
  const s=c.flexibleFactoryRoutes(plan,layout).next().value;
  const oil=s.routes.filter(e=>!e.from && e.name==="light-oil");
  assert.equal(oil.length,4);
  assert.equal(anchors(oil),1);
  assert.equal(new Set(oil.map(e=>e.to)).size,2);
  assert.equal(c.validateScene(s,plan).length,0);
  const limited={...plan,equipment:key=>key==="pump"?[{pumping_speed:1}]:plan.equipment(key)};
  assert.equal(c.validateScene(s,limited).length,0);
  const pipe=s.entities.find(e=>e.routed && e.kind==="pipe");
  assert(pipe);
  assert(c.validateScene({...s,entities:s.entities.filter(e=>e!==pipe)},plan).length);
  assert.equal(JSON.stringify(layout),before);
});

test("Базовая и канальная разводки используют один источник на четыре порта",()=>{
  const [plan,layout]=example(rocket);
  for (const build of [c.routeFactory,c.routeThroughChannels]) {
    const scene=build(plan,layout);
    assert.deepEqual(Array.from(scene.errors),[]);
    const oil=scene.routes.filter(e=>!e.from && e.name==="light-oil");
    assert.equal(oil.length,4);
    assert.equal(anchors(oil),1);
    const sources=scene.entities.filter(e=>e.kind==="source" && e.resource==="light-oil");
    assert.equal(sources.length,1);
    assert.equal(sources[0].y,c.blockBounds(scene.entities).bottom);
  }
});

test("Два общих ввода угля питают четыре линии, снятый разделитель разрывает подачу",()=>{
  const [plan,layout]=example("ground-science","shared-belt");
  const scenes=[...c.flexibleFactoryRoutes(plan,layout)];
  const coal=s=>s.routes.filter(e=>!e.from && e.name==="coal");
  const s=scenes.find(s=>anchors(coal(s))===2);
  assert(s);
  assert.equal(coal(s).length,4);
  const sources=s.entities.filter(e=>e.kind==="source" && e.resource==="coal");
  assert.equal(sources.length,2);
  assert.equal(Math.abs(sources[0].x-sources[1].x),1);
  assert.equal(c.validateScene(s,plan).length,0);
  const splitter=s.entities.find(e=>e.kind==="splitter" && e.resource==="coal");
  assert(splitter);
  assert(c.validateScene({...s,entities:s.entities.filter(e=>e!==splitter)},plan).length);
});

test("Перегрузка любой полосы исключает общий ввод даже при свободной второй полосе",()=>{
  const plan={equipment:()=>[{speed:1}],entities:{loader:{speed:0.1}}};
  const edge=(block,left,right)=>({to:{edges:[{}],block,loader:"loader"},name:"coal",lanes:{left,right},finish:{x:0,y:0}});
  assert.equal(c.pairedBeltInputs(plan,[edge("a",12,0),edge("b",13,0)]).length,0);
  assert.equal(c.pairedBeltInputs(plan,[edge("a",12,0),edge("b",12,24)]).length,1);
});

test("Поиск показывает фактическую расстановку рабочих блоков перед соединением",()=>{
  const [plan]=example(rocket);
  const result=c.createScenarioSearch(plan).run({minStep:4,selection:{1:"base",2:"base",3:"base",4:"flexible"},
    limit:1,perScenario:1}).accepted[0];
  const [,blocks,layout,routed]=result.stages;
  assert(blocks.some(b=>b.scene.entities.some(e=>e.kind==="source")));
  assert(layout.workingPorts);
  assert.deepEqual(layout.blocks,routed.blocks);
  assert.equal(c.validateScene(layout,plan).length,0);
});

test("Смена полосы на выходе работает со встроенным и загруженным виджетом",async()=>{
  const name="Смена полосы на выходе.txt";
  const {catalog,errors}=await c.readWidgetCatalog([{name,
    text:()=>fs.promises.readFile(path.join(__dirname,"..","..","Виджеты",name),"utf8")}]);
  assert.deepEqual(Array.from(errors),[]);
  assert.equal(catalog.laneShift.name,name.slice(0,-4));
  const [plan]=example(rocket),id="solid-fuel-from-light-oil";
  const output=plan.recipes.get(id).streams.find(s=>!s.input);
  output.rate=8;
  for (const widgets of [undefined,catalog]) {
    const p={...plan,widgets};
    const row=c.buildSingleColumn(p,id,4);
    assert.equal(row.errors.length,0);
    assert.equal(row.entities.filter(e=>e.widgetBelt).length,6);
    const outputs=row.lines.filter(l=>!l.input);
    assert.equal(outputs.length,1);
    assert.equal(outputs[0].lanes.left,16);
    assert.equal(outputs[0].lanes.right,16);
    const damaged={...row,entities:row.entities.filter(e=>!e.laneShiftStub)};
    assert(c.validateScene(damaged,p).some(e=>e.includes("смена полосы")));
    const block=c.buildRecipeBlock(p,id);
    assert.equal(block.errors.length,0);
    assert.equal(block.entities.filter(e=>e.laneShiftJoin).length,2);
  }
});

test("Проверяются обе половины ряда, включая нечётное число машин",()=>{
  const [plan]=example(rocket),id="solid-fuel-from-light-oil";
  const output=plan.recipes.get(id).streams.find(s=>!s.input);
  output.rate=7.5;
  assert(!c.buildSingleColumn(plan,id,3).laneShift);
  const row=c.buildSingleColumn(plan,id,5);
  assert(row.laneShift);
  const lanes=row.lines.find(l=>!l.input).lanes;
  assert.deepEqual(Object.values(lanes).sort((a,b)=>a-b),[15,22.5]);
  output.rate=8;
  const overloaded=c.buildSingleColumn(plan,id,5);
  assert(!overloaded.laneShift);
  assert.equal(overloaded.lines.filter(l=>!l.input).length,2);
  assert.equal(overloaded.errors.length,0);
});
