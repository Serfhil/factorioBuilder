"use strict";

const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),c=require("../builderTestContext")();
const file=path.join(__dirname,"..","..","Чертежи","test-fixtures","Твёрдое_ракетное_топливо-build.json");
const plan=c.parsePlan(JSON.parse(fs.readFileSync(file,"utf8")));
const options={selection:{1:"base",2:"base",3:"rotate",4:"flexible"},
  parameters:{3:{rotate:{turn:90,recipe:"solid-fuel-from-light-oil"}}},perScenario:2,limit:4};
const original=c.createScenarioSearch(plan).run(options).accepted[0];

test("Ручной поворот сохраняется, свободный поиск проверяет разные стороны и зазоры",()=>{
  const layout=original.stages[2];
  assert.equal(layout.moves,undefined);
  assert.equal(layout.packingOptions.turn,90);
  const moves=c.placementMoves(plan,layout,original.stages[3]).filter(m=>m.moving.id==="rocket-fuel");
  assert.equal(new Set(moves.map(m=>m.turn)).size,4);
  const fixed=layout.blocks.find(b=>b.id!=="rocket-fuel");
  assert(moves.some(m=>m.x>=fixed.x+fixed.w));
  assert(moves.some(m=>m.x+m.moving.bounds.width<=fixed.x));
  const above=moves.filter(m=>m.y+m.moving.bounds.height<=fixed.y);
  assert(new Set(above.map(m=>fixed.y-m.y-m.moving.bounds.height)).size>=3);
});

test("Повторная трассировка улучшает готовую фабрику без изменения исходного варианта",()=>{
  const before=JSON.stringify(original);
  const improved=c.optimizePlacement(plan,original,8);
  assert(improved);
  assert.equal(JSON.stringify(original),before);
  assert.equal(improved.metrics.manipulators,original.metrics.manipulators);
  assert(improved.metrics.area<original.metrics.area);
  assert(improved.metrics.beltLength<original.metrics.beltLength);
  assert.equal(c.validateFinalScene(improved.scene,plan).length,0);
  for(const stage of improved.stages.slice(2)) {
    assert.deepEqual(stage.blocks,improved.stages[2].blocks);
    assert.equal(c.validateScene(stage,plan).length,0);
  }
  assert(improved.choices[2].parameters.moves.some(m=>m.turn));
});

test("При сдвиге блока на занятое место исходная фабрика остаётся рабочей",()=>{
  const layout=original.stages[2],routed=original.stages[3];
  const move=c.placementMoves(plan,layout,routed,true)[0];
  assert(move.local && !move.turn);
  const other=layout.blocks.find(b=>b.id!==move.moving.id);
  const trial=c.applyPlacement(plan,layout,{...move,x:other.x,y:other.y});
  assert.equal(c.reroutePlacement(plan,trial,original),undefined);
  assert.equal(c.validateFinalScene(original.scene,plan).length,0);
});
