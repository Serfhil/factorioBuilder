"use strict";

const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),test=require("node:test");
const read=file=>fs.readFileSync(path.join(__dirname,"..","..",file),"utf8");
const ground=()=>JSON.parse(read("Чертежи/test-fixtures/ground-science-build.json"));
function loop(n) {
 const raw=ground(),r=raw.recipes[1],id=r.recipe,d=raw.meta.recipes[id];
 raw.recipes=[r];raw.targets=[];r.machines=r.lanes=1;r.equipment.modules=[];r.equipment.beacon=null;
 r.flows={"iron-plate":-0.2,[id]:0.1,"copper-plate":(n-5)*0.1};
 d.ingredients.push({name:"copper-plate",amount:5});d.results.push({name:"copper-plate",amount:n});return raw;
}
const c=require("../builderTestContext")();

function pair(){
 const raw=ground(),[a,b]=raw.recipes;raw.recipes=[a,b];raw.targets=[];
 for(const r of raw.recipes){r.machines=r.lanes=1;r.equipment.modules=[];r.equipment.beacon=null}
 a.flows={"automation-science-pack":.1,"iron-gear-wheel":-.1,"copper-plate":-.1};b.flows={"iron-gear-wheel":.1,"iron-plate":-.2};
 return raw;
}


function checked(raw,options) {
  const plan=c.parsePlan(raw),result=c.createScenarioSearch(plan).run(options);
  assert(result.accepted.length,JSON.stringify(result.rejected.slice(0,4).map(x=>x.errors)));
  const scene=result.accepted[0].scene;
  assert.equal(c.validateFinalScene(scene,plan).length,0);
  return {plan,scene,blueprint:c.blueprintDocument(scene,plan,"Проверка").blueprint};
}

test("Четыре критерия применяются строго по очереди",()=>{
  const metrics=([manipulators,area,splitters,beltLength])=>({manipulators,area,splitters,beltLength});
  const first=metrics([8,170,2,40]);
  for (const row of [[9,150,1,30],[8,175,1,30],[8,170,3,30],[8,170,2,41]]) {
    assert(c.compareScenarioMetrics(first,metrics(row))<0);
    assert(c.compareScenarioMetrics(metrics(row),first)>0);
  }
  assert.equal(c.compareScenarioMetrics(first,{...first,routeLength:9000}),0);
  const entities=["beltTunnel","pipe","beltTunnel","belt"].map((kind,x)=>({kind,x,y:0,w:1,h:1,
    pair:kind==="beltTunnel"?[2-x,0]:undefined}));
  assert.equal(c.scenarioMetrics({entities},{}).beltLength,4);
});

test("Уголь для произвольной твердотопливной машины с КПД 50%",()=>{
  const raw=pair(),r=raw.recipes[0],name="example-furnace";
  raw.meta.entities[name]={...raw.meta.entities["steel-furnace"],energy_source:{type:"burner",effectivity:.5}};
  r.equipment.machine=name;
  assert.equal(c.parsePlan(raw).recipes.get(r.recipe).equipment.fuel.rate,.045);
  r.equipment.fuel={name:"iron-plate",rate:.3};
  assert.equal(c.parsePlan(raw).recipes.get(r.recipe).equipment.fuel.rate,.3);
  delete r.equipment.fuel;delete raw.meta.entities[name].energy_usage;
  assert.throws(()=>c.parsePlan(raw),/мощность/);
});

for (const returned of [3,5,6]) test("Расход 5, возврат "+returned+" — запуск, приоритет и повторные операции",()=>{
  const raw=loop(returned),{scene,plan,blueprint}=checked(raw);
  const routes=scene.routes.filter(e=>e.name==="copper-plate");
  const units=filter=>routes.filter(filter).reduce((s,e)=>s+e.rate*10,0);
  assert.equal(plan.startupHints.length,returned<5?0:1);
  if (returned>=5) assert.match(plan.startupHints[0],/× 5/);
  const recycle=units(e=>e.from && e.to),external=units(e=>!e.from),excess=units(e=>!e.to);
  assert(Math.abs(recycle-Math.min(returned,5))<1e-8);
  assert(Math.abs(external-Math.max(0,5-returned))<1e-8);
  assert(Math.abs(excess-Math.max(0,returned-5))<1e-8);
  let stock=plan.startupHints.length?5:0;
  for(let op=0;op<20;op++){
    if (external>0) stock+=5-stock;
    assert(Math.abs(stock-5)<1e-8);
    stock=returned-excess;
  }
  if (returned!==5) {
    const field=returned<5?"input_priority":"output_priority";
    const splitter=scene.entities.find(e=>e.kind==="splitter" && e.resource==="copper-plate");
    assert(splitter[field] && blueprint.entities.some(e=>e[field]===splitter[field]));
    delete splitter[field];
    assert.throws(()=>c.blueprintDocument(scene,plan,"Без приоритета"),/приоритет/);
  }
});

test("Подпитка с другой линии полностью заменяет внешний ввод",()=>{
  const raw=loop(3),r=ground().recipes[2];
  r.equipment={machine:"assembling-machine-3",modules:[]};
  r.flows={"copper-ore":-.2,"copper-plate":.2};r.machines=r.lanes=1;raw.recipes.push(r);
  const {plan,scene}=checked(raw),routes=scene.routes.filter(e=>e.name==="copper-plate");
  assert.equal(plan.startupHints.length,0);
  assert(routes.every(e=>e.from && e.to));
  assert(routes.some(e=>e.from!==e.to && Math.abs(e.rate-.2)<1e-8));
  assert(routes.some(e=>e.from===e.to && Math.abs(e.rate-.3)<1e-8));
});

test("Два рецепта возвращают продукт без ложного отказа по уровням",()=>{
  const raw=pair(),[a,b]=raw.recipes,name=a.recipe;
  raw.meta.recipes[b.recipe].ingredients.push({name,amount:2});b.flows[name]=-.2;
  const {plan,scene}=checked(raw);
  assert.equal(plan.startupHints.length,0);
  const rows=c.createScenarioSearch(plan).run({minStep:3,selection:{1:"base",2:"base",3:"base"}});
  const crowded=rows.accepted.find(x=>x.choices[0].variant===1).stages[2];
  assert.throws(()=>c.routePackedFactory(plan,crowded),/Не найдена трасса/);
  const rerouted=c.routeFactory(plan,crowded);
  assert.deepEqual(Array.from(rerouted.errors),[]);
  assert.deepEqual(rerouted.blocks,crowded.blocks);
  for(const [from,to] of [[a,b],[b,a]])assert(scene.routes.some(r=>r.from===from.recipe && r.to===to.recipe));
});

test("Прямая передача 1 к 1 сохраняет баланс и требует действительной пары машин",()=>{
  const {scene,plan}=checked(pair(),{selection:{3:"direct"}});
  const arm=scene.entities.find(e=>e.direct);
  assert(arm && arm.measured.rate>=arm.rate);
  assert(!scene.routes.some(e=>e.name===arm.resource));
  arm.drop=[100,100];
  assert.throws(()=>c.blueprintDocument(scene,plan,"Обрыв"),/манипулятора|прямая передача/);
  const raw=pair();raw.recipes[1].machines=2;
  assert(c.directPairs(c.parsePlan(raw)).next().done);
  const overloaded=pair();
  overloaded.recipes[1].flows["iron-gear-wheel"]=100;
  overloaded.recipes[0].flows["iron-gear-wheel"]=-100;
  assert(c.directPairs(c.parsePlan(overloaded)).next().done);
});

test("Семь машин занимают три ряда длиной 3, 2, 2",()=>{
  const raw=pair(),r=raw.recipes[1];r.machines=7;r.lanes=3;
  const scene=c.buildRecipeBlock(c.parsePlan(raw),r.recipe);
  assert.equal(scene.errors.length,0);
  const columns=[0,0,0];
  for (const e of scene.entities) if (e.kind==="machine") columns[e.column]++;
  assert.deepEqual(columns.sort(),[2,2,3]);
});

test("Вода и нефть не объединяются ни сбоку, ни через подземную пару",()=>{
  const names=["water","crude-oil"];
  const surface=names.map((resource,x)=>({kind:"pipe",name:"pipe",resource,x,y:0,w:1,h:1}));
  assert.match(c.pipeNetworkError(surface,6),/Смешение/);
  const pair=names.map((resource,i)=>({kind:"underground",name:"pipe-to-ground",resource,x:i*4,y:0,w:1,h:1,
    direction:i?4:12,pair:[(1-i)*4,0]}));
  assert.match(c.pipeNetworkError(pair,6),/подземной пары|Смешение/);
});

test("Чистый ноль не заменяет отсутствующий состав возвратного рецепта",()=>{
  const raw=loop(5);
  delete raw.meta.recipes[raw.recipes[0].recipe].ingredients[1].amount;
  assert.throws(()=>c.parsePlan(raw),/валовые потоки возврата/);
});

test("Прямая передача отражает каждый второй ряд и сводит выходы соседей к общей границе",()=>{
  const raw=JSON.parse(read("Чертежи/test-fixtures/Электросхема-build.json"));
  const plan=c.parsePlan(raw),previous=raw.recipes.map(({recipe:id})=>({id}));
  const layout=c.directLayouts(plan,previous).next().value;
  assert.deepEqual(Array.from(layout.errors),[]);
  const outputs=layout.ports.filter(p=>!p.input && p.name==="electronic-circuit");
  assert.equal(outputs.length,raw.recipes.find(r=>r.recipe==="electronic-circuit").lanes);
  const tiles=c.indexTiles(layout.entities);
  for (const [i,p] of outputs.entries()) {
    const hands=layout.entities.filter(e=>e.direct && e.column===p.columns[0]);
    assert.equal(hands.length,2);
    for (const hand of hands) {
      assert.equal(hand.direction,i%2?12:4);
      assert.equal(tiles.get(c.tileKey(hand.pickup)).recipe,"copper-cable");
      assert.equal(tiles.get(c.tileKey(hand.drop)).recipe,"electronic-circuit");
    }
    if (i%2) {
      assert.equal(outputs[i-1].x-p.x,1);
      assert.equal(outputs[i-1].y,p.y);
    }
  }
});

test("У одиночного и непарного последнего ряда сохраняется исходное направление передачи",()=>{
  for (const lanes of [1,3]) {
    const raw=pair();
    for (const recipe of raw.recipes) {
      recipe.lanes=lanes;
      recipe.machines=lanes*2;
    }
    const plan=c.parsePlan(raw),previous=raw.recipes.map(({recipe:id})=>({id}));
    const layout=c.directLayouts(plan,previous).next().value;
    assert.deepEqual(Array.from(layout.errors),[]);
    const arms=layout.entities.filter(e=>e.direct);
    assert.equal(arms.length,lanes*2);
    for (const arm of arms) assert.equal(arm.direction,arm.column%2?12:4);
  }
});

test("Электросхема 30/с — отражённые ряды выводят обе ленты к одному погрузчику",()=>{
  const raw=JSON.parse(read("Чертежи/test-fixtures/direct-circuit-30-build.json"));
  const plan=c.parsePlan(raw,{eda:true,compactBlocks:true});
  const {accepted}=c.createScenarioSearch(plan).run({limit:8,perScenario:2});
  const {scene,metrics}=accepted[0];
  assert.ok(scene.packingOptions.pairedLines);
  assert.deepEqual(Array.from(c.validateFinalScene(scene,plan)),[]);
  assert.deepEqual(Array.from(c.verifyExportScene(scene,plan)),[]);
  const outputs=scene.ports.filter(p=>!p.input && p.name==="electronic-circuit");
  assert.equal(outputs.length,2);
  assert.equal(Math.abs(outputs[0].x-outputs[1].x),1);
  const sinks=scene.entities.filter(e=>e.kind==="sink");
  assert.equal(sinks.length,1);
  assert.equal(sinks[0].y,scene.perimeter.top);
  assert.ok(outputs.some(p=>p.x===sinks[0].x));
  assert.ok(metrics.area<=24*18);
});

test("Электросхема 180/с — сборка без загрузки виджетов, двадцать пар 1 к 1 и экспорт",()=>{
  const raw=JSON.parse(read("Чертежи/test-fixtures/Электросхема-build.json"));
  const {scene,plan,blueprint}=checked(raw,{selection:{1:"base",2:"base",3:"direct"},limit:1,perScenario:1});
  const sinks=scene.entities.filter(e=>e.kind==="sink" && e.resource==="electronic-circuit").sort((a,b)=>a.x-b.x);
  assert.equal(sinks.length,10);
  assert(sinks.every((e,i)=>e.x===sinks[0].x+i && e.y===scene.perimeter.top));
  const tiles=c.indexTiles(scene.entities),sources=new Set(),targets=new Set();
  for (const r of raw.recipes) {
    const machines=scene.entities.filter(e=>e.recipe===r.recipe && e.kind==="machine");
    assert.equal(machines.length,r.machines);
    assert.equal(new Set(machines.map(m=>m.column)).size,r.lanes);
    assert.equal(blueprint.entities.filter(e=>e.recipe===r.recipe).length,r.machines);
    assert.equal(c.buildRecipeBlock(plan,r.recipe).errors.length,0);
  }
  for (const arm of scene.entities.filter(e=>e.kind==="arm")) {
    assert(arm.measured && arm.measured.rate>=arm.rate-1e-8);
    if (!arm.direct) continue;
    const source=tiles.get(c.tileKey(arm.pickup)),target=tiles.get(c.tileKey(arm.drop));
    assert.equal(source.recipe,"copper-cable");
    assert.equal(target.recipe,"electronic-circuit");
    sources.add(source);targets.add(target);
  }
  assert.equal(sources.size,20);assert.equal(targets.size,20);
  assert(!scene.routes.some(r=>r.name==="copper-cable"));
  const output=scene.routes.filter(r=>!r.to);
  assert(output.every(r=>r.name==="electronic-circuit"));
  assert.equal(output.reduce((sum,r)=>sum+r.rate,0),180);
  assert.equal(scene.warnings.filter(w=>w.includes("грузоподъёмности")).length,1);
});
