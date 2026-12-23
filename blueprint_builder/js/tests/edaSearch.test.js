"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const context=require("../builderTestContext");
const multi=require("../../Чертежи/test-fixtures/Твёрдое_ракетное_топливо-build.json");
const dense=require("../../Чертежи/test-fixtures/rocket-control-build.json");

test("Исчерпание бюджета ветви прерывает трассировку без выдачи частичного пути",()=>{
  const c=context(),plan=c.parsePlan(dense,{eda:true});
  const network=c.planFactoryNetwork(plan);
  const previous=c.edaCellCombinations(plan,network,2).next().value.map(({id,scene})=>
    [id,c.buildOrientedBlock(plan,id,scene.direction,0,scene)]);
  const layout=c.buildFactoryLayout(plan,new Map(previous));
  const before=JSON.stringify(layout);
  const run=p=>c.negotiatedRoutes({plan:p,previous:layout,limit:2}).next();
  assert.throws(()=>run({...plan,routingBudget:{remaining:0}}),/бюджет трассировки/);
  assert.ok(run(plan).value?.routes.length);
  assert.equal(JSON.stringify(layout),before);
});

test("Вторая чертежная оценивает загрузку проходов на фактических блоках",()=>{
  const c=context(),plan=c.parsePlan(multi,{eda:true});
  const network=c.planFactoryNetwork(plan);
  const rows=c.edaCellCombinations(plan,network,2).next().value;
  const previous=rows.map(({id,scene})=>({id,scene:c.buildOrientedBlock(plan,id,scene.direction,0,scene)}));
  const before=JSON.stringify(previous);
  const trials=[...c.edaPlacements({plan,network,previous,limit:2})];
  assert.ok(trials.length>1);
  const scores=trials.map(t=>c.edaCongestion(c.workingLayout(t,plan)));
  assert.ok(scores.every(({score,wire,penalty},i)=>Number.isFinite(score) && wire>0 && penalty>=0 &&
    (!i || scores[i-1].score<=score)));
  assert.equal(JSON.stringify(previous),before);
  const fixed=c.parsePlan(multi,{eda:true,disabled:["rotate"]});
  assert.equal([...c.edaPlacements({plan:fixed,network,previous,limit:2})].length,1);
});

test("Один вход запускает два раздельных поиска. Предпросмотр второй версии проходит контроль экспорта",()=>{
  const c=context(),plan1=c.parsePlan(dense),plan2=c.parsePlan(dense,{eda:true});
  const normal=c.createScenarioSearch(plan1).run();
  assert.ok(normal.rejected.every(r=>r.choices.every(s=>s.id!=="synthesis")));
  const previews=[];
  const output=c.createScenarioSearch(plan2).run({},undefined,r=>previews.push(r));
  assert.ok(output.accepted.length);
  assert.equal(output.accepted.length,previews.length);
  // После объединения входов этот план проходит с первой трассировки.
  // С раздельными входами он по-прежнему требует перепрокладки.
  assert.ok(previews.some(r=>r.stages[1].some(b=>b.scene.doubleMix &&
    b.scene.entities.filter(e=>e.doubleMix && e.kind==="splitter").length===4)));
  const separate=c.parsePlan(dense,{eda:true,compactBlocks:false}),retried=[];
  c.createScenarioSearch(separate).run({},undefined,r=>retried.push(r));
  assert.ok(retried.some(r=>r.choices.some(s=>s.id==="negotiate")));
  for (const r of retried) {
    assert.equal(c.verifyExportScene(r.scene,separate).length,0);
    assert.equal(c.validateFinalScene(r.scene,separate).length,0);
  }
  for(const run of previews){
    assert.equal(c.verifyExportScene(run.scene,plan2).length,0);
    assert.equal(c.validateFinalScene(run.scene,plan2).length,0);
  }
  const check=c.verifyExportScene;
  c.verifyExportScene=()=>["Ошибка независимой проверки"];
  const rejected=c.createScenarioSearch(plan2).run({},undefined,()=>assert.fail("Показан отклонённый вариант"));
  assert.equal(rejected.accepted.length,0);
  assert.ok(rejected.rejected.some(r=>r.errors.includes("Ошибка независимой проверки")));
  c.verifyExportScene=check;
});
