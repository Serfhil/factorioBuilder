"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const context=require("../builderTestContext");

// Малый потребитель расположен первым в очереди. При жадном распределении
// он разрезает полную магистраль, хотя есть готовая линия его размера.
function ports() {
  return [12,45,12,45].map((rate,i)=>({
    name:"item",input:i>=2,x:i,y:0,level:Number(i>=2),remaining:rate,edges:[],
    line:{name:"item",rate,lanes:{left:rate/2,right:rate/2}}
  }));
}

test("Плотные порты сохраняют полные ленты и обходятся без лишних разделителей",()=>{
  const c=context();
  assert.equal(c.allocateRoutes(ports(),true).length,3);
  for(let attempt=0;attempt<2;attempt++){
    const p=ports(),routes=c.allocateRoutes(p,true,false,true);
    assert.equal(routes.length,2);
    assert.deepEqual(Array.from(routes,r=>[p.indexOf(r.from),p.indexOf(r.to),r.rate]),[[0,2,12],[1,3,45]]);
    assert.ok(p.every(x=>x.remaining===0 && x.edges.length===1));
  }
});

test("При неравной загрузке полос и возврате сохраняется обычное распределение",()=>{
  const c=context();
  for(const kind of ["cycle","asymmetric"]){
    function distribute(access){
      const p=ports();
      if(kind==="cycle")p[1].level=p[2].level;
      else p[0].line.lanes={left:12,right:0};
      return Array.from(c.allocateRoutes(p,true,false,access),r=>
        [p.indexOf(r.from),p.indexOf(r.to),r.rate,r.lanes.left,r.lanes.right]);
    }
    assert.deepEqual(distribute(true),distribute(false));
  }
});

test("Несколько рядов обогащения замыкают оба возврата и проходят проверку экспорта",async()=>{
  const raw=require("../../Чертежи/test-fixtures/kovarex-many-build.json");
  const c=context(),plan=c.parsePlan(raw,{eda:true}),original=JSON.stringify(raw);
  const solve=()=>c.createScenarioSearch(plan).run({selection:{4:"remote-junctions"}});
  const first=solve();
  assert.ok(first.accepted.length,first.rejected.flatMap(x=>x.errors).join("\n"));
  const fingerprints=result=>Array.from(result.accepted,r=>
    JSON.stringify(c.blueprintDocument(r.scene,plan,"Проверка")));
  assert.deepEqual(fingerprints(first),fingerprints(solve()));
  for(const {scene,choices} of first.accepted){
    assert.equal(choices[3].id,"remote-junctions");
    assert.equal(c.validateFinalScene(scene,plan).length,0);
    const str=await c.factorioString(scene,plan,"Проверка");
    const document=JSON.parse(require("node:zlib").inflateSync(Buffer.from(str.slice(1),"base64")));
    assert.equal(c.verifyExportDocument(document,plan,scene).length,0);
  }
  assert.equal(JSON.stringify(raw),original);
});

test("Маяки сохраняют порядок равных мест, покрытие и границу бюджета поиска",()=>{
  const c=context();
  const machine={name:"machine",kind:"machine",recipe:"product",x:0,y:0,w:2,h:2,position:{x:.5,y:.5}};
  const plan={entities:{beacon:{size:{w:1,h:1},supply_distance:1}},
    recipes:new Map([["product",{equipment:{beacon:{name:"beacon"}}}]])};
  const place=(beaconSearchBudget,reserved)=>c.placeBeacons({...plan,beaconSearchBudget},[machine],reserved);
  assert.equal(place(1),null);
  assert.equal(machine.beaconCount,undefined);
  const [first]=place(2);
  assert.deepEqual([first.x,first.y,machine.beaconCount],[0,-1,1]);
  const [next]=place(2,[first]);
  assert.deepEqual([next.x,next.y,machine.beaconCount],[1,-1,1]);
  plan.recipes.clear();
  assert.equal(place(0).length,0);
  assert.equal(machine.beaconCount,0);
});

test("Компактные вводы под маяками сохраняют место для полного выпуска продвинутых схем",()=>{
  const raw=require("../../Чертежи/test-fixtures/advanced-circuit-build.json");
  const c=context(),plan=c.parsePlan(raw,{eda:true}),network=c.planFactoryNetwork(plan);
  const rows=c.edaCellCombinations(plan,network,2).next().value;
  const blocks=rows.map(({id,scene})=>[id,c.pairedBeaconBlock(plan,id,scene,4)]);
  assert.equal(plan.preserveBeaconAccess,undefined);
  const previous=c.buildFactoryLayout(plan,new Map(blocks),
    {placement:network.placement,alignPorts:true,commonInputs:true});
  const routed=c.recoveryRoutes({plan,previous,limit:2,network},false).next().value;
  assert.ok(routed && !routed.errors.length);
  const powered=c.placeFactoryPower({...plan,gridBudget:2000},routed,{selectGrid:c.adaptivePowerGrid});
  const final={...c.compactFactoryScene(powered,plan).scene,scenarioFinal:true};
  assert.equal(c.validateFinalScene(final,plan).length,0);
  assert.equal(c.verifyExportScene(final,plan).length,0);
  assert.ok(!JSON.stringify(c.blueprintDocument(final,plan,"Проверка")).includes("preserveBeaconAccess"));
});
