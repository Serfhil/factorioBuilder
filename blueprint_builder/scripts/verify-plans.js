const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {inflateSync}=require("node:zlib"),{performance}=require("node:perf_hooks");
const context=require("../js/builderTestContext")();
const root=path.join(__dirname,"..","Чертежи");
const files=["test-fixtures/ground-science-build.json",
  "Автоматизационный_исследовательский_пакет-build.json","fluid-example-build.json","test-fixtures/Электросхема-build.json",
  "test-fixtures/Твёрдое_ракетное_топливо-build.json"];

async function verify(file) {
  const raw=JSON.parse(fs.readFileSync(path.join(root,file),"utf8"));
  const original=JSON.stringify(raw),plan=context.parsePlan(raw),search=context.createScenarioSearch(plan);
  const start=performance.now(),first=search.run(),middle=performance.now(),second=search.run(),end=performance.now();
  assert(first.accepted.length>0,`${file}: нет вариантов`);
  assert.equal(JSON.stringify(second),JSON.stringify(first),`${file}: повторный результат отличается`);
  assert.equal(JSON.stringify(raw),original,`${file}: исходный план изменён`);
  const documents=new Set();
  for(const [i,run] of first.accepted.entries()) {
    if(i) assert(context.compareScenarioMetrics(first.accepted[i-1].metrics,run.metrics,plan)<=0,`${file}: оценки не упорядочены`);
    assert.equal(context.validateFinalScene(run.scene,plan).length,0,`${file}: итоговая сцена не прошла проверку`);
    const document=JSON.stringify(context.blueprintDocument(run.scene,plan,"Проверка"));
    assert(!documents.has(document),`${file}: повторяется чертёж`);documents.add(document);
    const encoded=await context.factorioString(run.scene,plan,"Проверка");
    assert.equal(encoded[0],"0");
    const decoded=JSON.parse(inflateSync(Buffer.from(encoded.slice(1),"base64")).toString("utf8"));
    assert.deepEqual(decoded,JSON.parse(document));
    if(file===files[0]) {
      const tiles=context.indexTiles(run.scene.entities),delivered=new Map();
      for(const arm of run.scene.entities.filter(e=>e.kind==="arm" && e.drop)) {
        const machine=tiles.get(context.tileKey(arm.drop));
        if(machine?.kind!=="machine" || machine.name!=="steel-furnace") continue;
        const rate=arm.pickupItems?Object.entries(arm.pickupItems).reduce((sum,[side,name])=>
          sum+(name==="coal"?(arm.pickupRates?.[side] || 0):0),0):(arm.resource==="coal"?arm.rate:0);
        delivered.set(machine,(delivered.get(machine) || 0)+rate);
      }
      const furnaces=run.scene.entities.filter(e=>e.kind==="machine" && e.name==="steel-furnace");
      assert.equal(furnaces.length,30);
      for(const furnace of furnaces) assert(Math.abs((delivered.get(furnace) || 0)-.0225)<1e-8);
      assert(decoded.blueprint.entities.some(e=>e.infinity_settings?.filters?.some(f=>f.name==="coal" && f.count===50)));
    }
  }
  const best=first.accepted[0];
  // Сохраняем достигнутые на 0.1 показатели при тех же настройках.
  if (file===files[1]) {
    assert(best.metrics.manipulators<=48);
    assert(best.metrics.area<=1872);
    if (best.metrics.area===1872) assert(best.metrics.beltLength<=312);
  }
  if(file===files[0] || file===files[1]) {
    const scene=best.scene,tiles=context.indexTiles(scene.entities);
    const machines=scene.entities.filter(e=>e.kind==="machine" && e.recipe==="automation-science-pack");
    const counts=machines.map(m=>{
      const hands=scene.entities.filter(e=>e.kind==="arm" && e.input && tiles.get(context.tileKey(e.drop))===m);
      assert(hands.length && hands.every(e=>e.pickupItems && e.measured.mixed));
      const recipe=plan.recipes.get(m.recipe);
      const demand=recipe.streams.filter(s=>s.input && !s.fluid).reduce((sum,s)=>sum+context.recipeMachineRate(recipe,s),0);
      assert.equal(hands.length,Math.ceil(demand/hands[0].measured.rate-1e-10));
      return hands.length;
    });
    const arms=scene.entities.filter(e=>e.kind==="arm");
    const exported=context.blueprintDocument(scene,plan,"check").blueprint.entities;
    const count=exported.filter(e=>plan.entities[e.name]?.category==="inserter").length;
    assert.equal(count,arms.length);
    if(file===files[0]) assert.equal(arms.filter(a=>a.pickupItems && Object.values(a.pickupItems).includes("coal")).length,30);
    if(process.argv.includes("--game-inputs")) {
      const data={surface:raw.surface.kind,inputs:counts,count,entities:exported.length,
        str:await context.factorioString(scene,plan,"check")};
      fs.writeFileSync(path.join(require("os").tmpdir(),"bb06run"+files.indexOf(file)+".json"),JSON.stringify(data));
    }
  }
  if(file.endsWith("Электросхема-build.json") || file.endsWith("Твёрдое_ракетное_топливо-build.json")) {
    const rocket=file.endsWith("Твёрдое_ракетное_топливо-build.json");
    if (rocket) {
      assert(best.metrics.area<672);
      assert(best.metrics.beltLength<159);
    } else {
      // Прежний эталон (2540 / 758) имел разнесённые окончания. Сравниваем
      // оптимизацию с исходной прямой сборкой с теми же группами лент.
      const direct=context.createScenarioSearch(plan).run({
        selection:{1:"base",2:"base",3:"direct"},limit:1,perScenario:1
      }).accepted[0];
      for (const run of [direct,best]) {
        for (const [kind,name,count] of [["source","copper-plate",10],["source","stone-brick",4],["sink","electronic-circuit",10]]) {
          const row=run.scene.entities.filter(e=>e.kind===kind && e.resource===name).sort((a,b)=>a.x-b.x);
          assert.equal(row.length,count,name);
          assert(row.every((e,i)=>e.x===row[0].x+i && e.y===row[0].y),name);
        }
      }
      console.log("Прямая сборка с группировкой до оптимизации",direct.metrics.area,direct.metrics.beltLength);
      assert(best.metrics.area<direct.metrics.area);
      assert(best.metrics.beltLength<direct.metrics.beltLength);
    }
    const output=best.scene.routes.filter(e=>!e.to && e.name===(rocket?"rocket-fuel":"electronic-circuit"));
    assert(Math.abs(output.reduce((s,e)=>s+e.rate,0)-(rocket?10:180))<1e-6);
    assert.equal(best.metrics.manipulators,rocket?16:96);
    assert.equal(best.metrics.splitters,rocket?0:2);
    if(!rocket) {
      assert(best.stages[2].moves?.length);
      assert.equal(best.scene.entities.filter(e=>e.direct).length,20);
      assert(best.stages[2].moves.every(m=>m.id==="stone-tablet"));
      assert(best.stages[2].moves.some(m=>m.local));
    }
    if(rocket) {
      // По одной двухполосной линии от каждого ряда без разделителя.
      const fuel=best.scene.routes.filter(e=>e.from && e.to && e.name==="solid-fuel");
      assert.equal(fuel.length,2);
      assert(fuel.every(e=>Math.abs(e.lanes.left-e.lanes.right)<1e-8 && e.lanes.left>0));
      assert.equal(best.scene.entities.filter(e=>e.laneShiftJoin).length,2);
      const oil=best.scene.routes.filter(e=>!e.from && e.name==="light-oil");
      assert.equal(new Set(oil.map(e=>JSON.stringify(e.startAnchor))).size,1);
      assert.equal(new Set(oil.map(e=>e.to)).size,2);
    }
  }
  console.log(`${file}: вариантов ${first.accepted.length}, руки ${best.metrics.manipulators}, площадь ${best.metrics.area}, разделители ${best.metrics.splitters}, ленты ${best.metrics.beltLength}, `+
    `первый запуск ${(middle-start).toFixed(1)} мс, повторный ${(end-middle).toFixed(1)} мс`);
}

(async()=>{for(const file of files) await verify(file);})().catch(error=>{console.error(error);process.exitCode=1});
