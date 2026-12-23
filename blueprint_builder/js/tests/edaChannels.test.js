"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const context=require("../builderTestContext");
const controls=require("../../Чертежи/test-fixtures/rocket-control-build.json");
const chemistry=require("../../Чертежи/test-fixtures/chemical-science.json");
const oil=require("../../Чертежи/test-fixtures/oil-basic-build.json");
const ground=require("../../Чертежи/test-fixtures/ground-science-build.json");

test("До размещения учитываются обе пары и исходная нагрузка каждой полосы",()=>{
  const c=context(),p=c.parsePlan(controls,{eda:true}),raw=JSON.stringify(controls);
  const {blocks:[b]}=c.planFactoryNetwork(p),ch=b.channels;
  assert.equal(ch.pairs.length,2);
  assert.equal(new Set(ch.pairs.flatMap(e=>e.names)).size,4);
  assert.equal(ch.tracks,3);
  assert.equal(ch.savedHands,b.machines*2);
  assert.equal(ch.lengths.reduce((a,b)=>a+b),b.machines);
  const half=p.equipment("belt")[0].speed*240;
  for (const pair of ch.pairs) for (const name of pair.names)
    assert.ok(b.ports.find(port=>port.name===name).perRow<=half);
  const row=c.synthesizeCellRows(p,b.id,2,ch.pairs).next().value;
  assert.equal(row.ingredientPairs.length,2);
  assert.equal(row.errors.length,0);
  const off=c.parsePlan(controls,{eda:true,disabled:["shared-belt"]});
  assert.equal(c.planFactoryNetwork(off).blocks[0].channels.pairs.length,0);
  assert.equal(c.planFactoryNetwork(c.parsePlan(controls)).blocks[0].channels,undefined);
  assert.equal(JSON.stringify(controls),raw);
});

test("Выбор пар сравнивает суммарное число рук до числа лент",()=>{
  const c=context();
  const pair=(a,b,saved)=>({names:[a,b],saved,access:0});
  const edges=[pair("a","b",3),pair("a","c",2),pair("b","d",2)];
  assert.equal(c.matchInputChannels(edges).saved,4);
  edges[0].saved=5;
  assert.equal(c.matchInputChannels(edges).pairs.length,1);
  assert.equal(c.matchInputChannels(edges,true).pairs.length,2);
  edges[0].saved=4;
  assert.equal(c.matchInputChannels(edges).pairs.length,2);
});

test("Резерв под прямую руку, совместная подача топлива и баланс сети",()=>{
  const c=context(),n=c.planFactoryNetwork(c.parsePlan(chemistry,{eda:true}));
  const b=n.blocks.find(b=>b.channels.directInputs.length);
  assert.ok(b.channels.directPairs.length);
  for(const pair of b.channels.directPairs)
    assert.ok(pair.names.every(name=>!b.channels.directInputs.includes(name)));
  for(const g of n.resources) {
    assert.equal(g.internal,Math.min(g.produced,g.consumed));
    assert.ok(Math.abs(g.internal+g.externalInput-g.consumed)<1e-7);
    assert.ok(Math.abs(g.internal+g.externalOutput-g.produced)<1e-7);
  }
  const off=c.parsePlan(chemistry,{eda:true,disabled:["direct"]});
  assert.ok(c.planFactoryNetwork(off).blocks.every(b=>!b.channels.directInputs.length));
  const fuel=c.planFactoryNetwork(c.parsePlan(ground,{eda:true}));
  assert.ok(fuel.blocks.some(b=>b.channels.pairs.some(e=>e.names.includes("coal"))));
});

test("Короткие пары сохраняются у боковой трубы и под препятствием",()=>{
  const c=context(),pair=[
    {kind:"underground",x:0,y:0,w:1,h:1,pair:[2,0],direction:12,resource:"water"},
    {kind:"underground",x:2,y:0,w:1,h:1,pair:[0,0],direction:4,resource:"water"}
  ];
  const restore=entities=>c.surfaceShortPipes(entities,{name:"pipe"});
  assert.equal(restore(pair).filter(e=>e.kind==="pipe").length,3);
  for(const obstacle of [{kind:"pipe",x:1,y:1,resource:"oil"},{kind:"pole",x:1,y:0}]) {
    const blocked=[...pair,{w:1,h:1,...obstacle}];
    assert.equal(restore(blocked),blocked);
  }
  assert.ok(pair.every(e=>e.kind==="underground"));
});

test("Альтернативный стык и завершение труб дают повторяемые проверенные варианты",()=>{
  function run() {
    const c=context(),p=c.parsePlan(oil,{eda:true});
    const {accepted}=c.createScenarioSearch(p).run();
    assert.ok(accepted.some(r=>r.choices[1].id==="shared-columns" &&
      r.stages[1].some(b=>b.scene.lines.some(l=>l.columns.length>1))));
    assert.ok(accepted.some(r=>r.choices[1].id==="base"));
    assert.ok(accepted.some(r=>r.scene.logistics?.pipes>0));
    for(const {scene,beforeLogistics,metrics} of accepted) {
      assert.equal(c.validateFinalScene(scene,p).length,0);
      assert.equal(c.verifyExportScene(scene,p).length,0);
      if(beforeLogistics) assert.ok(c.compareScenarioMetrics(metrics,c.scenarioMetrics(beforeLogistics,p))<=0);
    }
    return JSON.stringify(accepted.map(r=>[r.choices,r.metrics,c.scenarioPhysicalKey(r.scene)]));
  }
  assert.equal(run(),run());
});
