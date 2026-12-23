"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const context=require("../builderTestContext");

test("Подключения учитываются только во второй версии, после рук и до площади",()=>{
  const c=context();
  const scene={stage:4,entities:["source","sink","loader","splitter"].map((kind,x)=>({kind,x,y:0,w:1,h:1}))};
  const m=c.scenarioMetrics(scene,{eda:true});
  assert.equal(m.externalPorts,2);
  assert.equal(c.scenarioMetrics(scene,{eda:false}).externalPorts,undefined);
  assert.equal(c.scenarioMetrics({...scene,stage:3},{eda:true}).externalPorts,undefined);
  assert.ok(c.compareScenarioMetrics(m,{...m,manipulators:1,externalPorts:1})<0);
  assert.ok(c.compareScenarioMetrics(m,{...m,area:1,externalPorts:3})<0);
  assert.ok(c.compareScenarioMetrics(m,{...m,area:1})>0);
});

test("Общий ввод и вывод при загрузке 0,9, на границе ленты и при делении ветви",()=>{
  const c=context();
  for (const input of [true,false]) for (const [rates,expected] of [
    [[0.4,0.5],1],[[0.5,0.5],1],[[0.501,0.5],2],[[2/3,2/3,2/3],2],[[0.9,0.75,0.8],3]
  ]) {
    const columns=rates.map((r,x)=>({x,depth:0,parts:[{id:x,lanes:{left:r,right:r},path:[]}]}));
    c.packEdaBelts(columns,1,!input);
    assert.equal(columns.filter(col=>col.parts.length).length,expected);
    for (const side of ["left","right"]) {
      for (const {parts} of columns) assert.ok(parts.reduce((sum,p)=>sum+p.lanes[side],0)<=1+1e-8);
      for (const [id,rate] of rates.entries()) {
        const parts=columns.flatMap(col=>col.parts).filter(p=>p.id===id);
        assert.ok(Math.abs(parts.reduce((sum,p)=>sum+p.lanes[side],0)-rate)<1e-8);
      }
    }
  }
});

test("Две выкладки на одну полосу требуют боковой загрузки для одного выхода",()=>{
  const c=context();
  for (const side of ["left","right"]) for (const allow of [true,false]) {
    const columns=[0,1].map(x=>({x,depth:0,parts:[{path:[],lanes:{left:0,right:0,[side]:0.9}}]}));
    const rows=c.packEdaBelts(columns,1,allow);
    assert.equal(columns.filter(col=>col.parts.length).length,allow?1:2);
    if (allow) {
      assert.ok(rows[0].some(part=>part.turn));
      for (const lane of ["left","right"])
        assert.equal(columns.flatMap(col=>col.parts).reduce((sum,p)=>sum+p.lanes[lane],0),0.9);
    }
  }
});

test("На весь расход и выпуск жидкости приходится по одной трубе на ресурс",()=>{
  const c=context(),raw=require("../../Чертежи/test-fixtures/oil-basic-build.json");
  const plan=c.parsePlan(raw,{eda:true});
  const {accepted,network}=c.createScenarioSearch(plan).run();
  assert.ok(accepted.length);
  for (const {scene,metrics} of accepted) {
    const ends=scene.entities.filter(e=>e.name==="infinity-pipe");
    assert.equal(metrics.externalPorts,ends.length);
    for (const g of network.resources) for (const input of [true,false]) {
      const rate=input?g.externalInput:g.externalOutput;
      assert.equal(ends.filter(e=>e.kind===(input?"source":"sink") && e.resource===g.name).length,Number(rate>0));
    }
  }
});
