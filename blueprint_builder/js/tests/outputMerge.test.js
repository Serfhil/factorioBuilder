"use strict";

const test=require("node:test"),assert=require("node:assert/strict");
const core=require("../builderTestContext")();
const raw=require("../../Чертежи/test-fixtures/advanced-circuit-build.json");
const id="copper-cable";

function cableBlock(plan) {
  const row=[...core.edaHighRateRows(plan,id,2)].find(r=>r.ports.some(p=>p.input && p.x<0));
  return core.buildOrientedBlock(plan,id,row.direction,0,row);
}

function joins(block,plan) {
  const net=core.buildConnectivity(block.entities,{prototypes:plan.entities});
  return block.entities.filter(e=>{
    if (e.kind!=="belt" || e.resource!==id) return false;
    const feeds=[...net.reverse.get(e)];
    return feeds.length===2 && feeds.every(f=>f.kind==="belt" && f.direction%8!==e.direction%8);
  });
}

test("Встречные выходы кабеля сходятся на две полосы у рядов до общей трассы",()=>{
  const plan=core.parsePlan(raw,{eda:true});
  const block=cableBlock(plan),merged=joins(block,plan);
  assert.equal(merged.length,3);
  const rate=raw.recipes.find(r=>r.recipe===id).flows[id];
  for (const e of merged) for (const side of ["left","right"])
    assert.ok(Math.abs(e.lanes[side]-rate/12)<1e-8);
  const outputs=block.lines.filter(l=>!l.input && l.name===id);
  assert.equal(outputs.length,6);
  assert.ok(Math.abs(outputs.reduce((n,l)=>n+l.rate,0)-rate)<1e-8);
  assert.equal(JSON.stringify(cableBlock(plan)),JSON.stringify(block));
  for (const angle of [0,90,180,270]) {
    const scene=angle?core.rotateRecipeBlock(block,plan,angle):block;
    assert.equal(joins(scene,plan).length,3);
    assert.equal(core.validateScene(scene,plan).length,0);
    assert.equal(core.verifyExportScene(scene,plan).length,0);
  }
});

test("Стык сохраняет исходный блок и учитывает скорость загрузчика и настройки",()=>{
  const off=core.parsePlan(raw,{eda:true,compactBlocks:false});
  const original=cableBlock(off),before=JSON.stringify(original);
  assert.equal(joins(original,off).length,0);
  const plan=core.parsePlan(raw,{eda:true});
  const trimmed=core.trimBlockBelts(plan,original,new Set());
  const saved=JSON.stringify(trimmed);
  const {loader}=trimmed.ports.find(p=>!p.input);
  const rate=raw.recipes.find(r=>r.recipe===id).flows[id]/12;
  const limited=capacity=>({...plan,entities:{...plan.entities,
    [loader]:{...plan.entities[loader],speed:capacity/240}}});
  assert.equal(core.joinFacingOutputs(limited(rate-.01),trimmed),undefined);
  const atLimit=limited(rate),merged=core.joinFacingOutputs(atLimit,trimmed);
  assert.equal(joins(merged,atLimit).length,3);
  assert.equal(core.validateScene(merged,atLimit).length,0);
  assert.equal(merged.ports.length,trimmed.ports.length-3);
  assert.equal(JSON.stringify(trimmed),saved);
  const disabled=core.parsePlan(raw,{eda:true,disabled:["lane-shift"]});
  assert.equal(core.joinFacingOutputs(disabled,trimmed),undefined);
  assert.equal(JSON.stringify(original),before);
});
