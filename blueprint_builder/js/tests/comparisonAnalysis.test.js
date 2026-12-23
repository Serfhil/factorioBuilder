"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeBlueprintPair } = require("../ui/comparisonAnalysis");
const { readComparison } = require("../../scripts/read-comparison");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");

function item(entity_number, name, x, y, settings = {}) {
  return {entity_number, name, position:{x,y}, ...settings};
}
function side(entities, wires = [], tiles = []) {
  const tally = keys => Object.fromEntries([...new Set(keys)].map(k => [k, keys.filter(x => x === k).length]));
  return { document: {blueprint: {entities, wires, tiles}}, summary: {
    entitiesByName: tally(entities.map(e => e.name)),
    machinesByRecipe: tally(entities.map(e => e.recipe).filter(Boolean)),
  }};
}
function pair() {
  const a = side([item(1,"pole",1,2),item(2,"machine",4.5,5,{recipe:"gear"}),item(3,"belt",3,3)],[[1,5,2,5]]);
  const b = side([item(23,"belt",23,-7),item(51,"pole",21,-8,{direction:0}),item(8,"machine",24.5,-5,{recipe:"gear"})],[[8,5,51,5]]);
  return [a,b];
}
test("Сдвиг, порядок объектов, номера, порядок концов провода и явный север", () => {
  const [a,b] = pair(), before = JSON.stringify([a,b]);
  const result = analyzeBlueprintPair(a,b);
  assert.deepEqual(result.summary.alignment.addToUser,[-20,10]);
  assert.equal(result.lines,"");
  assert.equal(result.summary.counts.wires.unchanged,1);
  assert.equal(JSON.stringify([a,b]),before);
});
test("Поворот, смена рецепта, добавление на краю, тайл и удаление провода", () => {
  const [a,b] = pair();
  const bp = b.document.blueprint;
  bp.entities[0].direction = 4;
  bp.entities[2].recipe = "other";
  bp.entities.push(item(99,"lamp",10,-19));
  const user = side(bp.entities,[],[{name:"floor",position:{x:20,y:-10}}]);
  const {summary,lines} = analyzeBlueprintPair(a,user);
  assert.deepEqual(summary.deltaByName,{lamp:1});
  assert.deepEqual(summary.deltaByRecipe,{gear:-1,other:1});
  assert.deepEqual(summary.counts.entities,{added:1,changed:2,removed:0,unchanged:1});
  const rows = lines.trim().split("\n").map(JSON.parse);
  assert.equal(rows.length,5);
  assert.deepEqual(rows[1].at,[3,3]);
  assert.deepEqual(rows[1].fields,["direction"]);
  assert.equal(rows[1].user.index,0);
  assert.deepEqual(rows[2].fields,["recipe"]);
  assert.equal(rows[3].kind,"tiles");
  assert.equal(rows[4].action,"removed");
});
test("Локальная правка среди тысяч лент и одинаковые координаты нескольких объектов", () => {
  const entities = Array.from({length:2000}, (_,i)=>item(i+1,"belt",i,0));
  entities.push(item(2001,"marker",1,0));
  const a = side(entities);
  const b = side(entities.map(e=>({...e,position:{x:e.position.x+1,y:0}})).reverse());
  b.document.blueprint.entities[1].direction = 8;
  const {summary,lines} = analyzeBlueprintPair(a,b);
  assert.equal(summary.lines,1);
  assert.equal(summary.counts.entities.unchanged,2000);
  assert.deepEqual(JSON.parse(lines).at,[1999,0]);
});
test("Нет надёжной привязки — есть предупреждение", () => {
  const result = analyzeBlueprintPair(side([item(1,"belt",0,0)]),side([item(1,"pipe",10,10)]));
  assert.ok(result.summary.warnings.length);
  assert.deepEqual(result.summary.alignment.addToUser,[0,0]);
});
test("Чтение по участкам, фильтрация, страницы и совместимость с архивом v1", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"bb-comparison-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const [a,b] = pair();
  b.document.blueprint.entities[0].direction = 8;
  const manifest = {format:"factorio-comparison",version:1,builder:a.summary,user:b.summary};
  const write = (file,data) => fs.writeFileSync(path.join(dir,file), JSON.stringify(data));
  write("builder.json",a.document);
  write("user.json",b.document);
  write("comparison.json",manifest);
  const old = readComparison(dir,["--changes"]);
  assert.equal(old.total,1);
  const {summary,lines} = analyzeBlueprintPair(a,b);
  write("comparison.json",{...manifest,version:2,diff:summary});
  fs.writeFileSync(path.join(dir,"changes.jsonl"),lines);
  assert.deepEqual(readComparison(dir,["--changes"]), old);
  const first = readComparison(dir,["--near","3","3","0","--limit","1"]);
  assert.equal(first.total,2);
  assert.equal(first.nextSkip,1);
  const second = readComparison(dir,["--name","belt","--skip","1"]);
  assert.equal(second.records[0].side,"user");
  assert.deepEqual(second.records[0].at,[3,3]);
  assert.equal(second.records[0].original.direction,8);
  assert.equal(readComparison(dir,["--changes","--name","machine"]).total,0);
  assert.throws(()=>readComparison(dir,["--limit","-1"]));
});
