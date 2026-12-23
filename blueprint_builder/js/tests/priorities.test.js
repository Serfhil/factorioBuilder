"use strict";

const test=require("node:test"),assert=require("node:assert/strict");
const core=require("../builderTestContext")();
const raw=require("../../Чертежи/test-fixtures/ground-science-build.json");

for (const eda of [false,true]) {
  const label="Чертёжная "+(eda?2:1);
  const order=["manipulators",...(eda?["externalPorts"]:[]),"area","splitters","beltLength","turns"];
  test(label+" · старый проект, проверка перестановки, независимость настроек",()=>{
    const legacy=core.scenarioPolicy({eda});
    assert.deepEqual([...legacy.priorities],order);
    const priorities=[...order].reverse();
    const policy=core.scenarioPolicy({eda,priorities});
    priorities.pop();
    assert.deepEqual([...policy.priorities],[...order].reverse());
    for (const broken of [null,[],priorities,[...priorities,"x"],[...priorities,priorities[0]],order.join(",")])
      assert.throws(()=>core.scenarioPolicy({eda,priorities:broken}),/приоритеты/);
    assert.deepEqual([...core.scenarioPolicy({eda,...JSON.parse(JSON.stringify(policy))}).priorities],
      [...policy.priorities]);
  });

  test(label+" · приоритет меняет отбор ветви до трассировки",()=>{
    const other=core.parsePlan(raw,{eda,priorities:["area",...order.filter(k=>k!=="area")]});
    const base=core.parsePlan(raw,{eda});
    function best(plan) {
      const entries=[{area:100,manipulators:3},{area:90,manipulators:4}].map(metrics=>({
        info:{metrics},choices:[{id:"base"}]
      }));
      return core.chooseScenarioBranches(entries,1,1,plan)[0].info.metrics.area;
    }
    assert.equal(best(base),100);
    assert.equal(best(other),90);
    assert.equal(best(base),100);
  });

  test(label+" · повторяемый поиск с приоритетом поворотов и неизменным допуском",{timeout:90000},()=>{
    const priorities=[...order].reverse();
    const run=()=>{
      const plan=core.parsePlan(raw,{eda,priorities});
      const {accepted}=core.createScenarioSearch(plan).run({limit:4,perScenario:2});
      assert.ok(accepted.length>1);
      for (const [i,result] of accepted.entries()) {
        assert.equal(result.errors.length,0);
        assert.ok(result.metrics.area<=20*result.metrics.machineArea);
        if (i) {
          const previous=accepted[i-1].metrics;
          const key=priorities.find(k=>previous[k]!==result.metrics[k]);
          if (key) assert.ok(previous[key]<result.metrics[key],key);
        }
      }
      return accepted.map(r=>core.scenarioPhysicalKey(r.scene));
    };
    assert.deepEqual(run(),run());
  });
}
