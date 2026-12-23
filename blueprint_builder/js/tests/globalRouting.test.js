"use strict";

const {test}=require("node:test"),assert=require("node:assert/strict");
const core=require("../builderTestContext")();
const science=require("../../Чертежи/test-fixtures/ground-science-build.json");

// Между двумя препятствиями остаются три клетки. Одна нужна для манёвра.
for (const axis of ["y","x"]) {
  test("Граф каналов · дефицит ширины и расширение по "+axis,()=>{
    const point=(a,b)=>axis==="y"?{x:a,y:b}:{x:b,y:a};
    const bounds=axis==="y"?{left:-7,right:7,top:-5,bottom:5}:{left:-5,right:5,top:-7,bottom:7};
    const size=axis==="y"?{w:7,h:4}:{w:4,h:7};
    const blocks=[{id:"A",...point(-3,-5),...size},{id:"B",...point(-3,2),...size}];
    const requests=[{start:point(-6,-1),finish:point(6,-1),width:2},
      {start:point(6,1),finish:point(-6,1),width:1}];
    const before=JSON.stringify({blocks,requests,bounds});
    const run=()=>core.globalChannelPlan(blocks,requests,bounds,4);
    const result=run();
    assert.equal(result.unrouted,0);
    assert.ok(result.overflow>0);
    assert.ok(result.iterations<=4);
    assert.equal(result.cut.axis,axis);
    assert.ok(result.cut.at>=-1 && result.cut.at<=2);
    assert.equal(result.cut.delta,3);
    assert.deepEqual(run(),result);
    assert.equal(JSON.stringify({blocks,requests,bounds}),before);
    const moved=blocks.map(b=>b[axis]<result.cut.at?b:{...b,[axis]:b[axis]+result.cut.delta});
    const edge=axis==="y"?"bottom":"right";
    const expanded=core.globalChannelPlan(moved,requests,{...bounds,[edge]:bounds[edge]+result.cut.delta});
    assert.equal(expanded.overflow,0);
    assert.equal(expanded.unrouted,0);
    assert.equal(expanded.cut,null);
    assert.equal(expanded.paths.length,requests.length);
    for (const path of expanded.paths) assert.ok(path.length);
  });
}

test("История перегрузки переводит одиночную ленту в длинный обход, освобождая путь двойной",()=>{
  const blocks=[{id:"central",x:4,y:3,w:7,h:30}];
  const bounds={left:0,right:14,top:0,bottom:34};
  const requests=[1,2].map(width=>({start:{x:width,y:width},finish:{x:14-width,y:width},width}));
  const first=core.globalChannelPlan(blocks,requests,bounds,1);
  assert.ok(first.overflow>0 && first.paths.every(path=>path.every(r=>r.bottom<3)));
  const result=core.globalChannelPlan(blocks,requests,bounds);
  assert.ok(result.iterations>1);
  assert.equal(result.overflow,0);
  assert.equal(result.unrouted,0);
  assert.equal(result.cut,null);
  assert.ok(result.paths[0].some(r=>r.left<=7 && r.right>=7 && r.top>32));
  assert.ok(result.paths[1].every(r=>r.bottom<3));
});

test("Встречные ленты внутри одного прохода расходуют общую ширину",()=>{
  const blocks=[{x:0,y:0,w:10,h:2},{x:0,y:4,w:10,h:2}];
  const requests=[{start:{x:1,y:2},finish:{x:8,y:2}},{start:{x:7,y:3},finish:{x:2,y:3}}];
  const result=core.globalChannelPlan(blocks,requests,{left:0,right:9,top:0,bottom:5});
  assert.equal(result.overflow,1);
  assert.equal(result.cut.delta,3);
  assert.equal(result.cut.axis,"y");
});

test("Сплошная преграда не даёт ложного успеха при нулевой перегрузке",()=>{
  const result=core.globalChannelPlan([{id:"wall",x:3,y:0,w:1,h:5}],
    [{start:{x:1,y:2},finish:{x:5,y:2},width:1}],{left:0,right:6,top:0,bottom:4});
  assert.equal(result.unrouted,1);
  assert.equal(result.cut,null);
});

function scienceLayout() {
  const plan=core.parsePlan(science,{eda:true});
  const scene=core.workingLayout(core.buildFactoryLayout(plan),plan);
  const upper=scene.blocks.find(b=>b.id==="automation-science-pack");
  return {plan,scene,cut:{axis:"y",at:upper.y+upper.h,delta:3}};
}

test("Расширение сохраняет порты, точки работы рук, потоки и покрытие маяками",()=>{
  const {plan,scene,cut}=scienceLayout();
  const before=JSON.stringify(scene);
  const expanded=core.elasticLayout(plan,scene,cut);
  assert.ok(expanded);
  assert.equal(JSON.stringify(scene),before);
  assert.equal(core.validateScene(expanded,plan).length,0);
  assert.equal(core.validateAreaLimit(expanded),null);
  assert.ok(expanded.beacons>0);
  assert.deepEqual(expanded.lines,scene.lines);
  const shifted=new Set(scene.blocks.filter(b=>b.y>=cut.at).map(b=>b.id));
  assert.ok(shifted.size>0 && shifted.size<scene.blocks.length);
  const moved=e=>({...e,y:e.y+(shifted.has(e.block)?cut.delta:0)});
  assert.deepEqual(Array.from(expanded.ports,p=>({...p})),Array.from(scene.ports,moved));
  for (const arm of scene.entities.filter(e=>e.kind==="arm")) {
    const {x,y}=moved(arm);
    const match=expanded.entities.find(e=>e.kind==="arm" && e.x===x && e.y===y && e.block===arm.block);
    assert.ok(match);
    for (const k of ["pickup","drop"])
      assert.deepEqual(Array.from(match[k]),[arm[k][0],arm[k][1]+(y-arm.y)]);
  }
});

test("Разрез отклоняется внутри блока, при превышении площади и для фиксированных проходов",()=>{
  const {plan,scene,cut}=scienceLayout();
  const before=JSON.stringify(scene);
  assert.equal(core.elasticLayout(plan,scene,{...cut,at:cut.at-1}),undefined);
  assert.equal(core.elasticLayout(plan,scene,{...cut,delta:10000}),undefined);
  for (const constraints of [{packingOptions:{direct:true}},{backbone:{x:0,y:0,w:4,h:8}},
    {reservations:[{x:0,y:0,w:2,h:8,kind:"power"}]}])
    assert.equal(core.elasticLayout(plan,{...scene,...constraints},cut),undefined);
  assert.equal(JSON.stringify(scene),before);
});

test("Наземная наука · граф и поиск за границами коридоров дают повторяемые проверенные фабрики",()=>{
  const plan=core.parsePlan(science,{eda:true});
  const run=()=>core.createScenarioSearch(plan).run({selection:{4:"global-routing"},limit:2,perScenario:1}).accepted;
  const results=run();
  assert.ok(results.length);
  assert.ok(results.some(r=>r.stages[3].edaRouting.guided>0 && r.stages[3].edaRouting.unrestricted>0));
  for (const {choices,scene} of results) {
    assert.equal(choices[3].id,"global-routing");
    assert.equal(core.validateFinalScene(scene,plan).length,0);
    assert.equal(core.verifyExportScene(scene,plan).length,0);
    const outputs=scene.routes.filter(r=>!r.to && r.name==="automation-science-pack");
    assert.ok(Math.abs(outputs.reduce((sum,r)=>sum+r.rate,0)-10)<1e-8);
  }
  const keys=items=>items.map(r=>[core.scenarioPhysicalKey(r.scene),r.stages[3].edaRouting]);
  assert.deepEqual(keys(run()),keys(results));
});

test("Граф каналов можно отключить, в первой чертёжной он недоступен",()=>{
  for (const options of [{eda:false},{eda:true,disabled:["global-routing"]}]) {
    const plan=core.parsePlan(science,options);
    assert.throws(()=>core.createScenarioSearch(plan).run({selection:{4:"global-routing"}}),
      /Сценарий отключён в профиле: global-routing/);
  }
});
