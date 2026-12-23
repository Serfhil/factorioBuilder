"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const context=require("../builderTestContext");
const raw=require("../../Чертежи/test-fixtures/ground-science-build.json");
const id="automation-science-pack";

test("Уголь обходит газовую трубу без возврата к разделителю после поворота блока",()=>{
  const c=context(),raw=require("../../Чертежи/test-fixtures/advanced-circuit-build.json");
  const plan=c.parsePlan(raw,{eda:true});
  const build=()=>c.buildOrientedBlock(plan,"plastic-bar",12);
  const block=build();
  assert.equal(JSON.stringify(build()),JSON.stringify(block));
  for (const turn of [0,90,180,270]) {
    const t=turn?c.rotateRecipeBlock(block,plan,turn):block;
    const coal=t.entities.filter(e=>e.resource==="coal");
    const fork=coal.find(e=>e.kind==="splitter");
    assert.ok(fork);
    assert.equal(coal.filter(e=>e.kind==="source").length,1);
    const net=c.buildConnectivity(t.entities,{prototypes:plan.entities});
    assert.equal(net.links.get(fork).size,2);
    const branches=c.reachableLogistics([fork],net.links,e=>e.resource==="coal");
    for (const e of branches) if (["belt","beltTunnel"].includes(e.kind))
      assert.notEqual(e.direction,(fork.direction+8)%16,"Ветвь вернулась навстречу разделителю");
    assert.equal(coal.filter(e=>e.kind==="beltTunnel" && e.type==="input").length,1);
    assert.equal(c.validateScene(t,plan).length,0);
    assert.equal(c.verifyExportScene(t,plan).length,0);
  }
});

function science(c,plan) {
  const row=c.sharedBeltRowVariants(c.scenarioRowPlan(plan,id),id,4).next().value;
  return c.buildOrientedBlock(plan,id,row.direction,0,row);
}

test("Обязательная пара проверяется для каждого ряда, граница в пол-ленты строгая",()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true});
  const r=plan.recipes.get(id),half=plan.equipment("belt")[0].speed*240;
  const rowLoads=(rate,machines=7)=>{
    const recipe={...r,machines,streams:r.streams.map((s,i)=>i?s:{...s,rate})};
    const p={...plan,recipes:new Map(plan.recipes).set(id,recipe)};
    const block=c.buildRecipeBlock(p,id);
    assert.equal(c.validateScene(block,p).length,0);
    return [0,1].map(i=>block.entities.filter(e=>e.column===i && e.pickupItems).length);
  };
  // В длинном ряду четыре машины, в коротком три.
  assert.deepEqual(rowLoads((half-.01)/4),[4,3]);
  assert.deepEqual(rowLoads(half/4),[0,3]);
  assert.deepEqual(rowLoads((half+.01)/4),[0,3]);
  assert.deepEqual(rowLoads(half/3),[0,0]);
  assert.deepEqual(rowLoads(half/4,6.5),[4,3]);
});

test("Раздельный ввод двух малых потоков не проходит при включённом правиле",()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true});
  for (const settings of [{eda:true,compactBlocks:false},{eda:true,disabled:["shared-belt"]},{}]) {
    const off=c.parsePlan(raw,settings),block=c.buildRecipeBlock(off,id);
    assert.ok(!block.entities.some(e=>e.pickupItems));
    assert.equal(c.validateScene(block,off).length,0);
    assert.throws(()=>c.blueprintDocument(block,plan,id),/объединить входы/);
  }
  assert.ok(c.buildRecipeBlock(plan,id).doubleMix);
});

test("Пары не пересекаются, лишний и перегруженный ингредиенты идут отдельно",()=>{
  const c=context();
  for (const [file,key,pairs,rest] of [
    ["chemical-science","chemical-science-pack",1,1],
    ["advanced-circuit-build","advanced-circuit",1,1],
    ["rocket-control-build","rocket-control-unit",2,0],
    ["space-astroscience-single-build","se-astronomic-science-pack-4",2,1]
  ]) {
    const p=c.parsePlan(require("../../Чертежи/test-fixtures/"+file+".json"),{eda:true});
    const row=c.buildSingleColumn(p,key);
    const hands=row.entities.filter(e=>e.kind==="arm" && e.input);
    const mixed=new Set(hands.flatMap(e=>Object.values(e.pickupItems || {})));
    const separate=new Set(hands.filter(e=>!e.pickupItems).map(e=>e.resource));
    assert.equal(mixed.size,pairs*2);
    assert.equal(separate.size,rest);
    assert.ok([...separate].every(n=>!mixed.has(n)));
    if (key==="advanced-circuit") assert.ok(separate.has("copper-cable"));
    assert.equal(c.validateScene(row,p).length,0);
    assert.equal(JSON.stringify(row),JSON.stringify(c.buildSingleColumn(p,key)));
  }
});

test("Минимум сундуков включён по умолчанию только во второй чертёжной, отключение сохраняется",()=>{
  const c=context(),off=c.parsePlan(raw,{eda:true,compactBlocks:false});
  const original=science(c,off),saved=JSON.stringify(original);
  assert.equal(original.ports.length,5);
  assert.equal(off.policy.compactBlocks,false);
  assert.equal(c.parsePlan(raw,{eda:true,...JSON.parse(JSON.stringify(off.policy))}).policy.compactBlocks,false);
  assert.equal(c.parsePlan(raw).policy.compactBlocks,undefined);
  assert.equal(c.compactRecipeBlock(off,id,original),original);
  assert.equal(c.compactRecipeBlock(c.parsePlan(raw,{compactBlocks:true}),id,original),original);
  assert.throws(()=>c.scenarioPolicy({compactBlocks:"yes"}),/сундуков/);
  const plan=c.parsePlan(raw,{eda:true});
  assert.equal(plan.policy.compactBlocks,true);
  const block=c.compactRecipeBlock(plan,id,original);
  assert.equal(JSON.stringify(original),saved);
  assert.equal(JSON.stringify(block),JSON.stringify(science(c,plan)));
  assert.equal(c.compactRecipeBlock(plan,id,block),block);
  assert.equal(c.scenarioMetrics(block,plan).externalPorts,3);
  assert.ok(block.height<original.height);
  // Если для виджета не хватает дальности, остаются два обычных стыка.
  const under=plan.equipment("belt")[0].related_underground_belt;
  const short={...plan,entities:{...plan.entities,[under]:{...plan.entities[under],max_distance:3}}};
  const fallback=c.compactRecipeBlock(short,id,original);
  assert.equal(fallback.doubleMix,undefined);
  assert.equal(fallback.ports.length,3);
  assert.equal(c.validateScene(fallback,short).length,0);
  for (const e of fallback.entities.filter(e=>e.laneItems)) {
    const last=Math.max(...fallback.entities.filter(a=>a.pickupItems && a.pickup[0]===e.x).map(a=>a.pickup[1]));
    assert.ok(e.y<=last+1,"Под нижней рукой должна остаться только боковая загрузка");
  }
  for (const angle of [0,90,180,270]) {
    const t=angle?c.rotateRecipeBlock(block,plan,angle):block;
    assert.equal(c.validateScene(t,plan).length,0);
    const entities=c.blueprintDocument(t,plan,id).blueprint.entities;
    const chests=entities.filter(e=>e.name==="infinity-chest");
    assert.equal(chests.length,3);
    assert.equal(chests.filter(e=>e.infinity_settings.remove_unfiltered_items).length,1);
    assert.deepEqual(Array.from(chests,e=>e.infinity_settings.filters?.[0].name).filter(Boolean).sort(),
      ["copper-plate","iron-gear-wheel"]);
  }
});

test("Виджет двух смешанных лент совпадает с чертежом игрока и сохраняет стороны при поворотах",async()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true});
  const name="Две ленты в две смешанные.txt";
  const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","..","Виджеты",name),"utf8").trim();
  const {catalog,errors}=await c.readWidgetCatalog([{name:"Двойная подача.txt",text:()=>source}]);
  assert.equal(errors.length,0);
  assert.equal(catalog.doubleMix.name,"Двойная подача");
  plan.widgets=catalog;
  const block=science(c,plan);
  assert.equal(block.doubleMix,catalog.doubleMix.name);
  const original=JSON.parse(require("node:zlib").inflateSync(Buffer.from(source.slice(1),"base64"))).blueprint.entities;
  const actual=c.blueprintDocument(block,plan,id).blueprint.entities.filter((e,i)=>block.entities[i].doubleMix);
  function normalized(entities) {
    const {x,y}=entities.find(e=>e.type==="input").position;
    return Array.from(entities,e=>[e.name,e.position.x-x,e.position.y-y,e.direction ?? 0,e.type]).sort();
  }
  assert.deepEqual(normalized(actual),normalized(original));
  original.find(e=>e.name.endsWith("splitter")).direction=4;
  assert.equal(c.classifyWidget(original),null);
  for (const angle of [0,90,180,270]) {
    const t=angle?c.rotateRecipeBlock(block,plan,angle):block;
    const net=c.buildConnectivity(t.entities,{prototypes:plan.entities});
    const forks=t.entities.filter(e=>e.kind==="splitter" && e.doubleMix);
    assert.equal(forks.length,2);
    for (const fork of forks) {
      const outputs=[...net.links.get(fork)];
      assert.equal(outputs.length,2);
      assert.ok(outputs.every(e=>e.laneItems[c.mixedSplitterSide(fork,e)]===fork.resource));
      assert.equal(outputs[0].laneItems.left,outputs[1].laneItems.right);
      assert.equal(outputs[0].laneItems.right,outputs[1].laneItems.left);
    }
    assert.equal(c.validateScene(t,plan).length,0);
    assert.equal(c.verifyExportScene(t,plan).length,0);
  }
  const wrong=c.copyScenarioData(block);
  const exit=wrong.entities.find(e=>e.doubleMix && e.laneItems);
  exit.laneItems={left:exit.laneItems.right,right:exit.laneItems.left};
  assert.throws(()=>c.blueprintDocument(wrong,plan,id),/Разрыв подачи/);
  const broken=c.copyScenarioData(block);
  const fork=broken.entities.find(e=>e.kind==="splitter");
  fork.direction=(fork.direction+8)%16;
  assert.throws(()=>c.blueprintDocument(broken,plan,id),/Разрыв/);
  const wrongRate=c.copyScenarioData(block);
  const output=wrongRate.entities.find(e=>e.doubleMix && e.laneItems);
  output.lanes={...output.lanes,left:output.lanes.left/2};
  assert.ok(c.validateScene(wrongRate,plan).some(e=>e.includes("Разрыв потока полос ленты")));
});

test("Оба направления объединяются, недопустимая нагрузка и обрыв ветви отклоняются",()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true,compactBlocks:true});
  const plain=c.buildRecipeBlock(plan,id);
  assert.equal(plain.ports.filter(p=>!p.input).length,1);
  assert.equal(plain.ports.filter(p=>p.input).length,2);
  const block=science(c,plan),port=block.ports.find(p=>p.input);
  const broken={...block,entities:block.entities.filter(e=>e.kind!=="beltTunnel")};
  assert.ok(broken.entities.length<block.entities.length);
  assert.throws(()=>c.blueprintDocument(broken,plan,id),/Разрыв|связи/);
  const limited={...plan,entities:{...plan.entities,[port.loader]:{...plan.entities[port.loader],speed:2/240}}};
  assert.ok(c.validateScene(block,limited).some(e=>e.includes("подключение блока")));
});

test("Если в ряду одна машина, у каждой руки достаточно одного рабочего тайла",()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true,compactBlocks:true});
  const block=c.buildRecipeBlock(plan,"iron-gear-wheel");
  const tracks=block.entities.filter(e=>e.kind==="belt");
  assert.equal(tracks.length,2);
  assert.ok(tracks.every(e=>block.ports.some(p=>p.x===e.x && p.y===e.y)));
  assert.equal(c.validateScene(block,plan).length,0);
});

test("Односторонний ввод через разделитель сохраняет доли торцевых захватов",()=>{
  const c=context(),input=require("../../Чертежи/test-fixtures/dense/advanced-circuit-d2-space-build.json");
  const plan=c.parsePlan(input,{eda:true}),recipe="advanced-circuit";
  const row=c.synthesizeCellRows(plan,recipe,2).next().value;
  const block=c.buildOrientedBlock(plan,recipe,row.direction,0,row);
  const index=block.ports.findIndex(p=>p.input && p.name==="copper-cable");
  const port=block.ports[index],line=block.lines[index];
  assert.ok(line.lanes.left>0 && line.lanes.right>0);
  for (const side of ["left","right"]) {
    const entities=c.copyScenarioData(block.entities),tiles=c.indexTiles(entities);
    const fork=tiles.get(c.tileKey([port.x,port.y]));
    assert.ok(fork.kind==="splitter" && fork.blockJunction);
    const lanes={left:0,right:0,[side]:line.rate};
    c.distributeBlockInput({...port,line:{...line,lanes}},entities,plan);
    const arms=entities.filter(e=>e.cellAxial && e.input && e.resource===port.name);
    assert.equal(arms.length,2);
    for (const arm of arms) {
      const track=tiles.get(c.tileKey(arm.pickup));
      assert.ok(Math.abs(arm.pickupRates[side]-arm.rate)<1e-8);
      assert.equal(arm.pickupRates[side==="left"?"right":"left"],0);
      assert.deepEqual(arm.pickupRates,track.lanes);
      // Сумма обеих ветвей вместо доли одной руки должна дать отказ.
      assert.throws(()=>c.assignInputPickup(plan,arm,track,{...lanes}),/Поток торцевого забора не совпадает/);
    }
  }
});

test("Общая сборка сохраняет объединённые порты, включая одностороннюю подачу шестерён",()=>{
  const c=context(),plan=c.parsePlan(raw,{eda:true});
  const results=c.createScenarioSearch(plan).run({limit:1,perScenario:1},undefined,()=>{});
  assert.ok(results.accepted.length);
  assert.ok(results.accepted.every(a=>a.stages[1].find(b=>b.id===id).scene.doubleMix));
  for (const {stages,scene} of results.accepted) {
    const block=stages[1].find(b=>b.id===id).scene;
    assert.equal(block.ports.length,3);
    for (const s of [stages[2],stages[3],scene]) {
      assert.equal(s.ports.filter(p=>p.block===id).length,3);
      assert.equal(s.entities.filter(e=>e.block===id && e.blockJunction).length,2);
      assert.equal(s.entities.filter(e=>e.block===id && e.doubleMix).length,10);
    }
    const incoming=scene.routes.filter(r=>r.to===id);
    assert.equal(incoming.length,2);
    const gears=incoming.find(r=>r.name==="iron-gear-wheel");
    assert.ok(gears.lanes.left===0 || gears.lanes.right===0);
    assert.ok(Math.abs(gears.rate-50/7)<1e-8);
    assert.equal(c.validateFinalScene(scene,plan).length,0);
    assert.equal(c.verifyExportScene(scene,plan).length,0);
  }
});
