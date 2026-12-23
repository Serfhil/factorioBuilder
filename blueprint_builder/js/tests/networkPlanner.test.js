"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ctx = require("../builderTestContext")();

function readPlan(file) {
  const json = fs.readFileSync(path.join(__dirname,"..","..", "Чертежи", file), "utf8");
  return ctx.parsePlan(JSON.parse(json));
}

const fixtures = [
  "Автоматизационный_исследовательский_пакет-build.json",
  "fluid-example-build.json",
  "test-fixtures/ground-science-build.json",
  "test-fixtures/Твёрдое_ракетное_топливо-build.json",
];

for (const file of fixtures) {
  test(`Сетевой план воспроизводим и сохраняет баланс потоков: ${file}`, () => {
    const plan = readPlan(file);
    const {equipment, ...data} = plan;
    const before = structuredClone(data);
    const network = ctx.planFactoryNetwork(plan);
    const saved = structuredClone(network);
    const {equipment: currentEquipment, ...currentData} = plan;
    assert.equal(currentEquipment, equipment);
    assert.deepEqual(structuredClone(currentData), before);
    assert.deepEqual(structuredClone(ctx.planFactoryNetwork(readPlan(file))), saved);

    const recipeIds = [...before.recipes.keys()].sort();
    assert.deepEqual([...saved.order].sort(), recipeIds);
    assert.deepEqual(saved.blocks.map(block => block.id).sort(), recipeIds);

    const flows = new Map();
    for (const {id, machines, rows} of saved.blocks) {
      const recipe = before.recipes.get(id);
      assert.equal(machines, Math.ceil(recipe.machines), id);
      assert.equal(rows, Math.min(recipe.lanes, machines), id);
      for (const stream of recipe.streams) {
        if (!flows.has(stream.name)) {
          flows.set(stream.name, {fluid: stream.fluid, produced: 0, consumed: 0});
        }
        const flow = flows.get(stream.name);
        flow[stream.input ? "consumed" : "produced"] += stream.rate * recipe.machines;
      }
    }

    assert.deepEqual(saved.resources.map(resource => resource.name).sort(), [...flows.keys()].sort());
    const beltCapacity = plan.equipment("belt")[0]?.speed * 480;
    for (const resource of saved.resources) {
      const {name, fluid} = resource;
      const expected = flows.get(name);
      const input = Math.max(0, expected.consumed - expected.produced);
      const output = Math.max(0, expected.produced - expected.consumed);
      assert.equal(fluid, expected.fluid, name);
      for (const [field, value] of Object.entries({
        produced: expected.produced, consumed: expected.consumed,
        externalInput: input, externalOutput: output,
      })) {
        assert(Math.abs(resource[field] - value) < 1e-8, `${name}: ${field}`);
      }
      assert.equal(resource.inputBelts, fluid ? 0 : Math.max(0, Math.ceil(input / beltCapacity - 1e-10)), name);
      assert.equal(resource.outputBelts, fluid ? 0 : Math.max(0, Math.ceil(output / beltCapacity - 1e-10)), name);
    }
  });
}

test("Число поворотов сравнивается после первых четырёх метрик", () => {
  const base = {manipulators: 8, area: 170, splitters: 2, beltLength: 40, turns: 10};
  const moreTurns = {...base, turns: 11};
  assert(ctx.compareScenarioMetrics(base, moreTurns) < 0);
  assert(ctx.compareScenarioMetrics(moreTurns, base) > 0);
  for (const key of ["manipulators", "area", "splitters", "beltLength"]) {
    assert(ctx.compareScenarioMetrics(base, {...base, [key]: base[key] + 1, turns: 0}) < 0, key);
  }
});

test("Маяки учитываются, пока прототип машины явно их не запрещает", () => {
  const machine = {name: "test-machine"};
  const prototype = {effect_receiver: {uses_beacon_effects: false}};
  assert.equal(ctx.beaconResponsive({entities: {[machine.name]: prototype}}, machine), false);
  assert.equal(ctx.beaconResponsive({entities: {}}, machine), true);
  assert.equal(ctx.beaconResponsive({entities: {[machine.name]: {}}}, machine), true);
});

test("Планировщик ограничивает попытки компоновки до построения сцен", () => {
  const parents = Array.from({length: 1000}, (_, id) => ({id}));
  const strategies = ["direct", "network", "base", "rotate", "corridor"].map(id => ({id}));
  for (const limit of [1, 8, 16]) {
    const jobs = [...ctx.networkPlacements(parents, strategies, limit, 2)];
    assert(jobs.length);
    assert(jobs.reduce((n, job) => n + job.variants, 0) <= Math.max(4, 2 * limit));
    if (limit>=8) assert(jobs.some(job=>job.scenario.id==="rotate" && job.parent===parents[0]));
  }
});

test("Общий ввод питает четыре ветви, повреждение разделителя обнаруживается", () => {
  const p = readPlan(fixtures[2]);
  const result = ctx.createScenarioSearch(p).run({
    minStep: 3, selection: {1:"shared-belt", 2:"base", 3:"base"}, limit:1, perScenario:1
  });
  const layout = result.accepted[0].scene;
  const planned = {...layout, packingOptions: {placement:ctx.planFactoryNetwork(p).placement}};
  const scene = [...ctx.flexibleFactoryRoutes(p, planned)].find(s => s.shareBelts === "network");
  assert(scene);
  assert.equal(ctx.validateScene(scene,p).length,0);
  const coal = scene.routes.filter(e => !e.from && e.name === "coal");
  assert.equal(coal.length,4);
  assert.equal(new Set(coal.map(e => JSON.stringify(e.startAnchor))).size,1);
  assert.equal(scene.entities.filter(e=>e.kind==="source").length,3);
  const fork = scene.entities.find(e => e.resource === "coal" && e.kind === "splitter");
  assert(fork);
  assert(ctx.validateScene({...scene,entities:scene.entities.filter(e=>e!==fork)},p).length);
});

test("Общий погрузчик не объединяет перегруженную полосу даже при свободной второй", () => {
  const p = readPlan(fixtures[2]), belt = p.equipment("belt")[0];
  const loader = belt.family.find(name=>p.entities[name]?.category==="loader-1x1");
  const limit = Math.min(p.entities[loader].speed,belt.speed)*240;
  const edges = [0,1,2].map(x=>({name:"coal",to:{loader,edges:[{}]},finish:{x,y:0},
    lanes:{left:limit*.4,right:0}}));
  const groups = ctx.networkBeltInputs(p,edges);
  assert.equal(groups.length,1);
  assert.equal(groups[0].length,2);
});

test("Изолированная труба уходит под землю начиная с четырёх прямых клеток", () => {
  const p = readPlan(fixtures[1]), under = p.equipment("underground_pipe")[0];
  for (const n of [3,4]) {
    const line = Array.from({length:n+2},(_,x)=>({kind:"pipe",x,y:0,w:1,h:1,resource:"water"}));
    const result = ctx.tunnelStraightPipes(line,under);
    assert.equal(result.filter(e=>e.kind==="underground").length,n===3?0:2);
  }
});

test("Физический поворот считается один раз, тройник поворотом не считается", () => {
  const pipes = [[0,0],[1,0],[1,1],[2,0]].map(([x,y])=>({kind:"pipe",x,y,w:1,h:1}));
  assert.equal(ctx.countLogisticTurns(pipes.slice(0,3)),1);
  assert.equal(ctx.countLogisticTurns(pipes),0);
  const belts = [4,0].map((direction,x)=>({kind:"belt",x,y:0,w:1,h:1,direction}));
  assert.equal(ctx.countLogisticTurns(belts),1);
});

test("Недействующий маяк нельзя использовать в расчёте выпуска", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname,"..","..","Чертежи",fixtures[2]),"utf8"));
  const machine = raw.recipes.find(r=>r.equipment.beacon?.count).equipment.machine;
  raw.meta.entities[machine].usesBeacons = false;
  assert.throws(()=>ctx.parsePlan(raw),/не воспринимает/);
});

test("Зеркальность чётных машин сохраняется при отражении соседней колонки", () => {
  const p = readPlan(fixtures[1]), r = [...p.recipes.values()][0];
  r.lanes=2;
  r.machines=4;
  const row=ctx.buildOrientedColumn({...p,alternateFluid:true},r.recipe,4);
  const block=ctx.buildOrientedBlock(p,r.recipe,4,0,row);
  assert.equal(block.errors.length,0);
  const machines=block.entities.filter(e=>e.kind==="machine");
  assert.deepEqual(Array.from(machines,e=>e.mirror),[false,true,true,false]);
});
