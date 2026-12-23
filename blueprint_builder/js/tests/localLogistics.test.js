"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const c=require("../builderTestContext")();
const file=path.join(__dirname,"..","..","Чертежи","test-fixtures","chemical-science.json");
const plan=c.parsePlan(JSON.parse(fs.readFileSync(file,"utf8")));

test("Химпакеты, сера 270° — локальный проход исправляет сталь и упрощает трубы",()=>{
  const id="chemical-science-pack";
  const sulfur=c.recipeBlockVariants(plan,"sulfur").find(s=>s.direction===12);
  const row=c.buildOrientedColumn(c.scenarioRowPlan(plan,id),id,0,10);
  const second=c.pairedBeaconBlock(plan,id,row,4);
  const next=vm.runInContext("layoutContinuations",c).get(second);
  const third=next.next().value;
  const options={selection:{1:"base",2:"manual",3:"bus",4:"base",5:"base"},limit:1,perScenario:1,
    parameters:{2:{manual:{blocks:[[id,third],["sulfur",sulfur]]}}}};
  const search=c.createScenarioSearch(plan);
  const result=search.run(options).accepted[0],{scene,beforeLogistics:before}=result;
  assert(before);
  const input=JSON.stringify(before);
  const problems=c.analyzeLogistics(before);
  assert(problems.some(i=>i.name==="steel-plate" && i.kind==="cross"));
  assert(!problems.some(i=>i.name==="water" && i.kind==="supply"));
  for (const s of [before,scene])
    assert.equal(s.entities.filter(e=>e.kind==="source" && e.resource==="water").length,1);
  assert(problems.some(i=>i.name===id && i.kind==="width" && i.overhang===4));
  assert(!c.analyzeLogistics(scene).some(i=>i.kind==="cross"));
  assert(scene.logistics.turns>0 && scene.logistics.pipes>=4 && scene.logistics.belts>=4);
  const fixed=s=>s.entities.filter(e=>!e.routed || ["splitter","power"].includes(e.kind));
  assert.deepEqual(fixed(scene),fixed(before));
  assert.deepEqual(scene.blocks,before.blocks);
  const rates=s=>s.routes.map(r=>[r.from,r.to,r.name,r.rate,r.lanes]);
  assert.deepEqual(rates(scene),rates(before));
  assert.equal(c.validateFinalScene(scene,plan).length,0);
  assert.equal(c.validateFinalScene(before,plan).length,0);
  assert.equal(c.blueprintDocument(scene,plan,"Тест").blueprint.entities.length,scene.entities.length);
  assert.equal(JSON.stringify(search.run(options).accepted[0]),JSON.stringify(result));
  assert.equal(JSON.stringify(before),input);
});

test("Прямой тоннель не считается обходом, повороты считаются у портов",()=>{
  const r={startAnchor:{x:0,y:0},finishAnchor:{x:0,y:9},path:[[0,1],[0,8]]};
  const shape=c.routeShape(r);
  assert.equal(shape.length,9);
  assert.equal(shape.turns,0);
  assert.equal(c.analyzeLogistics({routes:[r],entities:[]}).length,0);
  r.path=[[0,1],[1,1],[1,8],[0,8]];
  assert.equal(c.routeShape(r).turns,4);
  assert.equal(c.routeShape(r).excess,2);
});

test("Разделитель с приоритетом и общие трубы не переносятся как независимые ветви",()=>{
  const entities=[{name:"splitter",kind:"splitter",x:0,y:0,w:2,h:1,output_priority:"left"}];
  const routes=[0,1].map(x=>({startAnchor:{x,y:0},finishAnchor:{x:1-x,y:-2},
    path:[[x,-1],[1-x,-1]],name:"iron-plate",from:"a",to:"b"}));
  assert(!c.analyzeLogistics({entities,routes}).some(i=>i.kind==="cross"));
  entities.push({kind:"pipe",x:0,y:-1,w:1,h:1,resource:"water",routed:true});
  const shared=routes.map(r=>({...r,fluid:true,name:"water",path:[[0,-1]]}));
  assert.equal(c.retryLocalRoutes({entities,routes:shared},plan,{indices:[0]},false),undefined);
});
