"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const fs=require("node:fs"),path=require("node:path");
const {inflateSync}=require("node:zlib");
const core=require("../builderTestContext")();
function read(id) {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname,"../../../output/2026-12-16-builder-audit/problems",id,"plan-build.json"),"utf8"));
}
function run(plan,options={}) {
  return core.createScenarioSearch(plan).run(options,()=>{},()=>{});
}
test("Профиль SE по умолчанию, пользовательские правила и обязательное ядро",()=>{
  const raw=read("beacon-double");
  assert.throws(()=>core.parsePlan(raw),/0 или 1/);
  assert.throws(()=>core.parsePlan(raw,{profile:"se",multipleBeacons:true}),/0 или 1/);
  assert.throws(()=>core.parsePlan(raw,{profile:"typo"}),/профиль/);
  for (const id of ["base","manual","validateScene","missing"])
    assert.throws(()=>core.scenarioPolicy({disabled:[id]}),/дополнительные/);
  const orbit=read("space-astroscience");
  assert.throws(()=>core.parsePlan(orbit,{profile:"vanilla"}),/космическую/);
  assert(core.parsePlan(orbit,{profile:"custom",space:true}));
  assert(core.parsePlan(raw,{profile:"custom",multipleBeacons:true}));
  assert.throws(()=>core.parsePlan(raw,{profile:"custom",multipleBeacons:"true"}));
  assert.throws(()=>core.parsePlan(raw,{profile:"custom"}),/0 или 1/);
});

test("Несколько маяков требуют точного числа, типа и модулей для каждой машины",()=>{
  const raw=read("beacon-double"),plan=core.parsePlan(raw,{profile:"vanilla"});
  const {scene}=run(plan).accepted[0];
  const poles=scene.entities.filter(e=>e.kind==="beacon");
  assert(poles.length>=2);
  for (const m of scene.entities.filter(e=>e.kind==="machine"))
    assert.equal(poles.filter(b=>core.beaconCovers(b,m)).length,2);
  for (const broken of [scene.entities.filter(e=>e!==poles[0]),scene.entities.map(e=>e===poles[0]?{...e,modules:[]}:e)])
    assert(core.validateScene({...scene,entities:broken},plan).some(s=>s.includes("Покрытие")));
  assert.throws(()=>core.blueprintDocument({...scene,entities:scene.entities.concat(poles[0])},plan,""),/Пересечение/);
});

test("Отключённая стратегия недоступна при явном выборе и в зависимостях",()=>{
  const plan=core.parsePlan(read("rocket-control-single"),{disabled:["corridor","shared-belt","end-output"]});
  assert.equal(core.scenarioEnabled(plan,"corridor-power"),false);
  for (const [step,id] of [[1,"end-output"],[1,"shared-belt"],[3,"corridor"],[5,"corridor-power"]])
    assert.throws(()=>run(plan,{selection:{[step]:id}}),/отключён/);
  assert.equal(run(plan).accepted.length,0);
  assert.equal(core.planFactoryNetwork(plan).blocks[0].sharedPairs.length,0);
  const noMix=core.parsePlan(read("rocket-control-single"),{disabled:["shared-belt"]});
  assert.equal(run(noMix).accepted.length,0);
});

test("Две независимые пары входов, один торцевой выход и повторяемый поиск",()=>{
  const raw=read("rocket-control-single"),plan=core.parsePlan(raw);
  const a=run(plan),b=run(core.parsePlan(raw));
  assert(a.accepted.length);
  assert.equal(JSON.stringify(a),JSON.stringify(b));
  const {scene,choices}=a.accepted[0];
  assert.equal(choices[0].id,"end-output");
  assert.equal(scene.entities.filter(e=>e.pickupItems).length,2);
  assert.equal(scene.entities.filter(e=>e.kind==="arm").length,3);
  const arm=scene.entities.find(e=>e.pickupItems);
  assert(core.validateFinalScene({...scene,entities:scene.entities.filter(e=>e!==arm)},plan).length);
});

for (const [id,mode] of [["recycle-radar","end-output"],["beryllium-sulfate","mixed-output"]])
  test("Фильтры сохраняются после отражения, маршрутизации и экспорта "+id,async()=>{
    const plan=core.parsePlan(read(id)),a=run(plan);
    assert(a.accepted.length);
    for (const {choices,scene} of a.accepted) {
      assert.equal(choices[0].id,mode);
      assert.equal(core.validateFinalScene(scene,plan).length,0);
      const bp=JSON.parse(inflateSync(Buffer.from((await core.factorioString(scene,plan,id)).slice(1),"base64"))).blueprint;
      const filters=scene.entities.filter(e=>e.itemFilter);
      assert(filters.length>0);
      for (const e of filters) {
        const exported=bp.entities[scene.entities.indexOf(e)];
        if (e.kind==="arm") {
          assert(exported.use_filters);
          assert.equal(exported.filters[0].name,e.resource);
        } else {
          assert.equal(exported.filter.name,e.itemFilter);
          assert.equal(exported.output_priority,e.output_priority);
        }
      }
      const broken=structuredClone(scene);
      delete broken.entities.find(e=>e.itemFilter).itemFilter;
      assert.throws(()=>core.blueprintDocument(broken,plan,id),/фильтр/);
    }
    const off=core.parsePlan(read(id),{disabled:[mode]});
    assert.equal(run(off).accepted.length,0);
  });

test("Обратная подача мазута соединяется при сборке, внешний ввод после запуска не нужен",()=>{
  const plan=core.parsePlan(read("oil-coal-loop"));
  const {scene}=run(plan).accepted[0];
  assert(plan.startupHints.length);
  assert.equal(scene.entities.filter(e=>e.resource==="heavy-oil" && e.kind==="source").length,0);
  assert(scene.routes.some(r=>r.name==="heavy-oil" && r.from && r.to));
  assert.equal(core.validateFinalScene(scene,plan).length,0);
});

test("Адаптивные опоры дают воспроизводимую связную сеть, снятая опора обнаруживается",()=>{
  const plan=core.parsePlan(read("cable-fast"));
  const first=run(plan),second=run(plan);
  assert.equal(JSON.stringify(first.accepted),JSON.stringify(second.accepted));
  const {scene,choices}=first.accepted[0];
  assert.equal(choices.at(-1).id,"adaptive-grid");
  assert.equal(core.validateFinalScene(scene,plan).length,0);
  const pole=scene.entities.find(e=>e.kind==="pole");
  assert(core.validateFinalScene({...scene,entities:scene.entities.filter(e=>e!==pole)},plan).length);
});
