const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const context=require("../builderTestContext")();
function sciencePlan() {
  return context.parsePlan(JSON.parse(fs.readFileSync(path.join(__dirname,"..","..","Чертежи","Автоматизационный_исследовательский_пакет-build.json"),"utf8")));
}
test("Научный пакет: плотная укладка по уровням и общий маяк",()=>{
  const p=sciencePlan(),s=context.buildFactoryLayout(p);
  assert.equal(s.errors.length,0);
  assert.equal(s.count,9);
  const machines=s.entities.filter(e=>e.kind==="machine");
  assert(machines.every(m=>m.beaconCount===1));
  assert(s.entities.some(b=>b.kind==="beacon" && new Set(machines.filter(m=>context.beaconCovers(b,m)).map(m=>m.recipe)).size>1));
  const [iron,copper,gear]=s.blocks;
  assert(gear.y+gear.h>iron.y && gear.y+gear.h===copper.y);
  const beacon=s.entities.find(e=>e.kind==="beacon");
  const duplicate={...s,entities:[...s.entities,{...beacon}]};
  assert(context.validateScene(duplicate,p).some(message=>message.includes("Покрытие маяками")));
});
test("Для машины без запроса счётчик равен нулю",()=>{
  const p=sciencePlan();delete p.recipes.get("iron-gear-wheel").equipment.beacon;
  const s=context.buildFactoryLayout(p);
  assert.equal(s.errors.length,0);
  for(const m of s.entities.filter(e=>e.kind==="machine"))
    assert.equal(m.beaconCount,m.recipe==="iron-gear-wheel"?0:1);
});

test("Шаг 4 замыкает пять межблочных связей и сохраняет загрузку полос",()=>{
  const plan=sciencePlan(),packed=context.buildFactoryLayout(plan);
  const before=JSON.stringify(packed);
  const scene=context.routeFactory(plan,packed);
  assert.equal(JSON.stringify(packed),before);
  assert.deepEqual(Array.from(scene.errors),[]);
  assert.equal(scene.routes.filter(r=>r.from && r.to).length,5);
  const gears=scene.routes.filter(r=>r.name==="iron-gear-wheel");
  assert.equal(gears.length,2);
  assert(gears.every(r=>r.rate===5 && r.lanes.left===5 && r.lanes.right===0));
  assert.equal(scene.entities.filter(e=>e.kind==="splitter").length,2);
  const bounds=context.blockBounds(scene.entities);
  for (const e of scene.entities.filter(e=>e.kind==="source" || e.kind==="sink")) {
    assert.equal(e.y,e.kind==="source"?bounds.bottom:bounds.top);
    assert(["copper-ore","iron-ore","automation-science-pack"].includes(e.resource));
  }
  for (const name of ["iron-ore","copper-ore"]) {
    const sources=scene.entities.filter(e=>e.kind==="source" && e.resource===name);
    assert.equal(sources.length,2);
    assert.equal(Math.abs(sources[0].x-sources[1].x),1);
  }
  const power=scene.entities.find(e=>e.name==="creative-mod_energy-source");
  assert.equal(power.y,bounds.top);
  assert.equal(power.w,2);
  const mouth=scene.entities.find(e=>e.kind==="beltTunnel");
  const damaged={...scene,entities:scene.entities.filter(e=>e!==mouth)};
  assert(context.validateScene(damaged,plan).some(msg=>msg.includes("Разрыв трассы")));
});

test("При частичном внутреннем потоке на периметр выходит только разница",()=>{
  for (const rate of [8,12]) {
    const p=sciencePlan();
    p.recipes.get("iron-gear-wheel").streams.find(s=>!s.input).rate=rate;
    const scene=context.routeFactory(p,context.buildFactoryLayout(p));
    assert.deepEqual(Array.from(scene.errors),[]);
    const outer=scene.routes.filter(r=>r.name==="iron-gear-wheel" && (!r.from || !r.to));
    assert.equal(outer.length,1);
    assert.equal(outer[0].rate,2);
    assert.equal(!outer[0].from,rate===8);
  }
});

test("Между жидкостными блоками пар проходит без локальных infinity-pipe",()=>{
  const raw=JSON.parse(fs.readFileSync(path.join(__dirname,"..","..","Чертежи","fluid-example-build.json"),"utf8"));
  raw.recipes.push({...raw.recipes[0],recipe:"condense",flows:{steam:-40,coolant:40}});
  raw.meta.recipes.condense={ingredients:[{name:"steam",type:"fluid"}],results:[{name:"coolant",type:"fluid"}]};
  const p=context.parsePlan(raw),scene=context.routeFactory(p,context.buildFactoryLayout(p));
  assert.deepEqual(Array.from(scene.errors),[]);
  assert.equal(scene.routes.filter(r=>r.from && r.to && r.name==="steam").length,1);
  const ends=scene.entities.filter(e=>e.name==="infinity-pipe");
  assert.equal(ends.length,2);
  assert(ends.every(e=>e.resource!=="steam" && e.infinity_settings.name===e.resource));
});

test("Шаг 5 питает научный пакет одной подстанцией, сохраняя сцену шага 4",()=>{
  const p=sciencePlan(),r=context.routeFactory(p,context.buildFactoryLayout(p));
  const before=JSON.stringify(r),s=context.placeFactoryPower(p,r);
  assert.deepEqual(Array.from(s.errors),[]);
  assert.equal(JSON.stringify(r),before);
  assert.equal(s.entities.filter(e=>e.kind==="pole").length,1);
  assert.equal(s.entities.find(e=>e.kind==="pole").name,p.equipment("pole")[0].name);
  assert(s.lamps>=s.blocks.length);
  assert.equal(s.routes.length,r.routes.length);
});

test("Подземные обходы сохраняют путь, обе полосы и изоляцию трубы",()=>{
  const p=sciencePlan(),fixture={x:0,y:2,w:1,h:2};
  for (const fluid of [false,true]) {
    const proto=p.equipment(fluid?"pipe":"belt")[0];
    const entities=Array.from({length:9},(_,i)=>i-1).map(y=>({kind:fluid?"pipe":"belt",name:proto.name,w:1,h:1,
      x:0,y,position:{x:0,y},direction:0,resource:fluid?"water":"iron-ore",
      ...(fluid?{}:{routed:true,lanes:{left:5,right:0},laneLimit:proto.speed*240})}));
    const route={name:entities[0].resource,fluid,start:{x:0,y:6},finish:{x:0,y:0},
      path:Array.from({length:7},(_,i)=>[0,6-i])};
    const layout={ports:[],routes:[route]};
    const cuts=context.electricalWorkspace(entities,layout,p).cutsFor(fixture);
    assert.equal(cuts.length,1);
    const converted=context.applyElectricalCuts(entities,layout.routes,cuts);
    const mouths=converted.entities.filter(e=>e.pair);
    assert.equal(mouths.length,2);
    assert(!converted.entities.some(e=>e.y===2 || e.y===3));
    if (!fluid) assert(mouths.every(e=>e.lanes.left===5 && e.lanes.right===0));
    const errors=new Set(),tiles=new Map(converted.entities.map(e=>[[e.x,e.y].join(),e]));
    context.validateFactoryRoutes(converted,p,tiles,errors);assert.equal(errors.size,0);
    if (fluid) assert.equal(context.pipeNetworkError(converted.entities,6,[{fluid:true,x:0,y:0,name:"water"}]),null);
    const arm={kind:"arm",x:1,y:2,w:1,h:1,pickup:[0,2],drop:[2,2]};
    assert.equal(context.electricalWorkspace([...entities,arm],layout,p).cutsFor(fixture),null);
    const side={...entities[3],x:1,direction:12};
    assert.equal(context.electricalWorkspace([...entities,side],layout,p).cutsFor(fixture),null);
  }
});

test("Сеть из нескольких опор учитывает длину провода и обнаруживает обрыв",()=>{
  const p=sciencePlan(),proto={...p.equipment("pole")[0],size:{w:1,h:1},supply_distance:2,wire_reach:4};
  p.entities[proto.name]=proto;
  const targets=[0,12].map((x,i)=>({kind:i?"lamp":"power",name:i?"small-lamp":"creative-mod_energy-source",
    x,y:0,w:1,h:1,position:{x,y:0}}));
  const layout={ports:[],routes:[]},bounds={left:0,right:12,top:0,bottom:1};
  const chosen=context.choosePowerGrid(proto,targets,bounds,context.electricalWorkspace(targets,layout,p));
  const poles=chosen.map(c=>c.p),wires=context.wireNetwork(poles,4).wires;
  assert.equal(poles.length,3);
  const errors=new Set(),scene={entities:[...targets,...poles],wires};
  context.validatePowerNetwork(scene,p,errors);assert.equal(errors.size,0);
  context.validatePowerNetwork({...scene,wires:wires.slice(1)},p,errors);
  assert([...errors].some(s=>s.includes("без провода")));
});

test("Ответвление нефти оставляет место для соседнего входа воды",()=>{
  const plan=sciencePlan(),pipe=plan.equipment("pipe")[0].name;
  const ports=[
    {block:"iron-plate",name:"light-oil",input:false,x:0,y:0},
    {block:"iron-plate",name:"water",input:true,x:-2,y:-2},
    {block:"iron-gear-wheel",name:"light-oil",input:true,x:-3,y:-7},
    {block:"iron-gear-wheel",name:"light-oil",input:true,x:3,y:-7}
  ].map(p=>({...p,fluid:true}));
  const layout={ports,blocks:[],warnings:[],lines:ports.map(p=>({...p,rate:p.input?1:2})),
    entities:ports.map(p=>({block:p.block,name:pipe,kind:"pipe",resource:p.name,
      x:p.x,y:p.y,w:1,h:1,position:{x:p.x,y:p.y}}))};
  const scene=context.routePackedFactory(plan,layout);
  assert.deepEqual(Array.from(scene.errors),[]);
  assert.equal(scene.routes.filter(r=>r.from && r.to && r.name==="light-oil").length,2);
});

test("Производители и потребитель делят сеть с одним поглотителем избытка",()=>{
  const plan=sciencePlan(),pipe=plan.equipment("pipe")[0].name;
  const ports=[
    {block:"iron-plate",input:false,x:-4,y:0},
    {block:"copper-plate",input:false,x:4,y:0},
    {block:"iron-gear-wheel",input:true,x:0,y:-5}
  ].map(p=>({...p,name:"water",fluid:true}));
  const layout={ports,blocks:[],warnings:[],lines:ports.map(p=>({...p,rate:p.input?1:2})),
    entities:ports.map(p=>({block:p.block,name:pipe,kind:"pipe",resource:p.name,
      x:p.x,y:p.y,w:1,h:1,position:{x:p.x,y:p.y}}))};
  const scene=context.routePackedFactory(plan,layout);
  assert.deepEqual(Array.from(scene.errors),[]);
  assert.equal(scene.entities.filter(e=>e.kind==="sink").length,1);
  assert.equal(scene.entities.filter(e=>e.kind==="source").length,0);
  const surplus=scene.routes.filter(e=>!e.to);
  assert.equal(surplus.length,2);
  assert.equal(surplus.reduce((v,e)=>v+e.rate,0),3);
  const internal=scene.routes.find(e=>e.to);
  assert(internal.path.some(p=>surplus.some(e=>e.path.some(q=>q.join()===p.join()))));
});

test("Четыре колонки выводят 100 предметов/с при лимите 22,5 на полосу",()=>{
  const p=sciencePlan(),recipe="iron-gear-wheel",r=p.recipes.get(recipe);
  r.lanes=4;r.machines=48;
  for (const s of r.streams) s.rate=(s.input?133.333333333333:100)/48;
  const block=context.buildRecipeBlock(p,recipe),outputs=block.lines.filter(l=>!l.input);
  assert.equal(block.count,48);
  assert.equal(block.columns,4);
  assert.deepEqual(Array.from(block.errors),[]);
  assert(Math.abs(outputs.reduce((total,l)=>total+l.rate,0)-100)<1e-8);
  assert(outputs.every(l=>Math.max(l.lanes.left,l.lanes.right)<=22.5+1e-8));
});

test("Разводка через отдельные каналы сохраняет трассы и снабжает все блоки",()=>{
  const p=sciencePlan(),base=context.buildFactoryLayout(p),before=JSON.stringify(base);
  const r=context.routeThroughChannels(p,base),s=context.placeFactoryPower(p,r);
  assert.equal(JSON.stringify(base),before);
  assert.equal(s.count,base.count);
  assert.deepEqual(Array.from(r.errors),[]);
  assert.deepEqual(Array.from(s.errors),[]);
  assert(s.entities.some(e=>e.kind==="beltTunnel"));
});

test("Предметный рецепт предлагает разные допустимые магистрали для ряда и блока",()=>{
  const plan=sciencePlan(),recipe="automation-science-pack";
  for (const build of [context.singleColumnVariants,context.recipeBlockVariants]) {
    const first=build(plan,recipe)[0];
    const tracks=s=>JSON.stringify(s.ports.map(p=>[p.name,p.x]));
    const iterator=vm.runInContext("layoutContinuations",context).get(first);
    let found=false;
    for (const variant of iterator) {
      if (variant.errors.length || tracks(variant)===tracks(first)) continue;
      assert.notEqual(context.layoutKey(first),context.layoutKey(variant));
      assert.equal(first.count,variant.count);
      found=true;break;
    }
    assert(found);
  }
});

test("Дальняя рука не может отодвинуть ленту через пустую колонку",()=>{
  const p=sciencePlan(),id="iron-plate",recipe=p.recipes.get(id);
  const long="long-handed-inserter",short="bulk-inserter",equipment=p.equipment;
  recipe.machine={...recipe.machine,size:{w:2,h:1}};
  for (const stream of recipe.streams) stream.rate=.2;
  p.equipment=key=>key==="inserter"?[{...p.entities[long],name:long,rotation_speed:.08},
    {...p.entities[short],name:short}]:equipment(key);
  const row=context.buildSingleColumn(p,id,1);
  assert.equal(row.errors.length,0);
  assert(row.entities.filter(e=>e.kind==="arm").every(e=>e.name===short));
  const both=p.equipment;
  p.equipment=key=>key==="inserter"?both(key).slice(0,1):both(key);
  assert.throws(()=>context.buildSingleColumn(p,id,1),/Пустая колонка x=/);
});

test("Лента поворачивает к последней входной руке и освобождает следующий тайл",()=>{
  const p=sciencePlan(),id="iron-plate",row=context.buildSingleColumn(p,id,2);
  const arms=row.entities.filter(e=>e.kind==="arm" && e.input);
  const beltAt=(scene,arm)=>scene.entities.find(e=>e.kind==="belt" &&
    e.x===Math.floor(arm.pickup[0]+.5) && e.y===Math.floor(arm.pickup[1]+.5));
  const [terminal,upstream]=[...arms].sort((a,b)=>a.y-b.y);
  const belt=beltAt(row,terminal);
  assert.equal(belt.endFeedDirection,0);
  assert.equal(belt.direction,terminal.x>belt.x?4:12);
  assert.equal(beltAt(row,upstream).direction,0);

  const sameTile={...belt,direction:4,resource:"other",y:belt.y-1};
  const links=context.surfaceConnections([...row.entities,sameTile]);
  assert(!links.get(belt).has(sameTile));
  const straight={...row,entities:row.entities.map(e=>e===belt?{...e,direction:0}:e)};
  assert(context.validateScene(straight,p).some(e=>e.includes("Конец ленты должен поворачивать")));

  const block=context.buildRecipeBlock(p,id),rotated=context.rotateRecipeBlock(block,p,90);
  for (const shape of [block,rotated]) {
    const ends=shape.entities.filter(e=>e.endFeedDirection!==undefined);
    assert(ends.length>0);
    assert(ends.every(e=>e.endFeedDirection===(shape===block?0:4)));
    assert.equal(context.validateScene(shape,p).length,0);
    const {blueprint}=context.blueprintDocument(shape,p,id);
    for (const e of ends) {
      const exported=blueprint.entities[shape.entities.indexOf(e)];
      assert.equal(exported.direction ?? 0,e.direction);
    }
  }
});

test("Плиты входят снизу, а шестерни выходят сверху по той же колонке без длинных рук",()=>{
  const p=sciencePlan(),id="iron-gear-wheel",recipe=p.recipes.get(id),name="assembling-machine-3";
  p.recipes=new Map([[id,recipe]]);
  p.factorioVersion="2.0";
  recipe.level=0;recipe.machines=recipe.lanes=1;
  recipe.machine=p.entities[name]={size:{w:3,h:3}};
  recipe.equipment={machine:name,modules:[]};
  for (const s of recipe.streams) s.rate=s.input?10.204081632653057:7.14285714285714;
  const result=context.createScenarioSearch(p).run({selection:{1:"aligned-ports",2:"base",3:"base",4:"base",5:"base"},
    limit:1,perScenario:1});
  assert(result.accepted.length,JSON.stringify(result.rejected.map(r=>r.errors)));
  const run=result.accepted[0],block=run.stages[1][0].scene;
  const input=block.ports.find(p=>p.input),output=block.ports.find(p=>!p.input);
  assert.equal(input.x,output.x);
  assert(input.y>output.y);
  const arms=block.entities.filter(e=>e.kind==="arm");
  assert.equal(arms.filter(e=>e.input).length,2);
  assert.equal(arms.filter(e=>!e.input).length,1);
  assert(arms.every(e=>e.name==="bulk-inserter"));
  const bend=block.entities.find(e=>e.endFeedDirection===0);
  const firstOutput=block.entities.find(e=>e.kind==="belt" && e.resource===output.name && e.y===bend.y-1);
  assert(firstOutput);
  assert(!context.surfaceConnections(block.entities).get(bend).has(firstOutput));
  assert.equal(context.validateFinalScene(run.scene,p).length,0);
  const equipment=p.equipment;
  p.equipment=key=>key==="inserter"?equipment(key).filter(a=>a.name==="long-handed-inserter"):equipment(key);
  assert.equal(context.alignedPortColumnVariants(p,id).length,0);
});

test("Валидатор находит зазор у дальней руки и после поворота блока",()=>{
  const p=sciencePlan(),id="iron-plate",armName="long-handed-inserter",belt=p.equipment("belt")[0];
  const fixture=(kind,x,y,props={})=>({kind,x,y,w:1,h:1,position:{x,y},block:id,column:0,...props});
  const proto=p.entities[armName];
  const arm=fixture("arm",2,0,{name:armName,direction:4,input:true,resource:"iron-ore",rate:.5,
    pickup:[2-proto.pickup_position[1],proto.pickup_position[0]],
    drop:[2-proto.insert_position[1],proto.insert_position[0]],pickupRates:{left:.25,right:.25}});
  const scene={ports:[],lines:[],errors:[],entities:[
    fixture("machine",0,0,{w:2,position:{x:.5,y:0},recipe:id}),
    arm,fixture("belt",4,0,{name:belt.name,direction:0,resource:"iron-ore",lanes:{left:.25,right:.25}})
  ]};
  assert(context.validateScene(scene,p).some(e=>e.includes("Пустая колонка x=3")));
  assert.throws(()=>context.blueprintDocument(scene,p,id),/Пустая колонка x=3/);
  const rotated=context.rotateRecipeBlock(scene,p,90);
  assert(context.validateScene(rotated,p).some(e=>e.includes("Пустая строка y=3")));
  const foreign=fixture("belt",3,3,{column:1});
  assert.equal(context.inserterBeltGaps([...scene.entities,foreign]).length,1);
  assert.equal(context.inserterBeltGaps([...scene.entities,{...foreign,column:0}]).length,0);
});

test("Строки Factorio для ряда, блока и сборки декодируются без потери настроек",async()=>{
  const plan=sciencePlan(),id="automation-science-pack";
  const factory=context.buildFactoryLayout(plan),routed=context.routeFactory(plan,factory);
  const final=context.placeFactoryPower(plan,routed);
  for (const s of [context.buildSingleColumn(plan,id),context.buildRecipeBlock(plan,id),factory,routed,final]) {
    const exchange=await context.factorioString(s,plan,"Тест");
    assert.equal(exchange[0],"0");
    const raw=require("node:zlib").inflateSync(Buffer.from(exchange.slice(1),"base64"));
    const {blueprint:b}=JSON.parse(raw);
    assert.equal(b.label,"Тест");
    assert.equal(b.version,2**49+2**32);
    assert.equal(b.entities.length,s.entities.length);
    assert.equal(b.wires?.length ?? 0,s.wires?.length ?? 0);
    for (const [i,e] of s.entities.entries()) {
      const v=b.entities[i];
      assert.equal(v.entity_number,i+1);
      assert.equal(v.name,e.name);
      assert.deepEqual(v.position,{x:e.x+e.w/2,y:e.y+e.h/2});
      if (e.infinity_settings) assert.equal(JSON.stringify(v.infinity_settings),JSON.stringify(e.infinity_settings));
      if (e.kind==="loader") assert.equal(v.type,e.mode);
      if (e.kind==="beltTunnel") assert.equal(v.type,e.type);
      if (e.kind==="machine") {
        assert.equal(v.recipe,e.recipe);
        assert.equal(!!v.mirror,!!e.mirror);
        assert.equal(v.items.flatMap(g=>g.items.in_inventory).length,plan.recipes.get(e.recipe).equipment.modules.length);
      }
    }
  }
  const missing={...final,entities:final.entities.filter(e=>e.kind!=="pole")};
  assert.throws(()=>context.blueprintDocument(missing,plan,id),/сети|электропитания/);
});

function mixedSciencePlan() {
  const plan=sciencePlan(),id="automation-science-pack",recipe=plan.recipes.get(id);
  const machine={size:{w:3,h:3}};
  plan.entities["assembling-machine-3"]=machine;
  recipe.machine=machine;
  recipe.equipment={machine:"assembling-machine-3",modules:[]};
  recipe.streams.find(s=>s.name==="copper-plate").rate=.75;
  for (const s of recipe.streams.filter(s=>s.name!=="copper-plate")) s.rate=1;
  recipe.level=0;
  plan.recipes=new Map([[id,recipe]]);
  return plan;
}

test("Загруженные строки виджетов участвуют в построении ряда короткими руками",async()=>{
  const folder=path.join(__dirname,"..","..","Виджеты");
  const names=["Два белта в одну машину без длинных.txt","Два твердых ресурса на один белт.txt"];
  const {catalog,errors}=await context.readWidgetCatalog(names.map(name=>({name,
    text:()=>fs.promises.readFile(path.join(folder,name),"utf8")})));
  assert.equal(errors.length,0);
  assert.equal(catalog.sideBelts.name,names[0].slice(0,-4));
  assert.equal(catalog.sharedBelt.branches.length,2);
  const p=mixedSciencePlan(),id="automation-science-pack",equipment=p.equipment;
  p.widgets=catalog;
  p.equipment=key=>equipment(key).filter(e=>key!=="inserter" || e.name==="bulk-inserter");
  const [automatic]=context.singleColumnVariants(p,id);
  assert.equal(automatic.widgetSideBelts.name,catalog.sideBelts.name);
  assert.equal(automatic.errors.length,0);
  const [row]=context.widgetSideColumnVariants(p,id);
  assert.equal(row.errors.length,0);
  assert(row.entities.some(e=>e.kind==="beltTunnel" && e.widgetBelt));
  assert(row.entities.filter(e=>e.kind==="arm").every(e=>e.name==="bulk-inserter"));
  const {accepted,rejected}=context.createScenarioSearch(p).run({
    selection:{1:"side-belts-widget",2:"base",3:"base",4:"base",5:"base"},limit:1,perScenario:1
  });
  assert(accepted.length,JSON.stringify(rejected.map(r=>r.errors)));
  assert.equal(context.validateFinalScene(accepted[0].scene,p).length,0);
});

test("Общая лента доставляет два ингредиента; зеркало переставляет предметы вместе с расходами",()=>{
  const plan=mixedSciencePlan(),id="automation-science-pack";
  const row=context.buildSharedBeltColumn(plan,id,0,1);
  const block=context.buildOrientedBlock(plan,id,0,0,row);
  assert.equal(block.ports.filter(p=>p.input).length,4);
  const arms=block.entities.filter(e=>e.pickupItems);
  assert.equal(arms.length,2);
  for (const [side,other] of [["left","right"],["right","left"]]) {
    assert.equal(arms[0].pickupItems[side],arms[1].pickupItems[other]);
    assert.equal(arms[0].pickupRates[side],arms[1].pickupRates[other]);
  }
  const run=context.createScenarioSearch(plan).run({selection:{1:"shared-belt",2:"base",3:"base",4:"base",5:"base"},
    limit:1,perScenario:1});
  assert(run.baseline);
  const final=run.accepted[0].scene;
  assert.equal(final.stage,5);
  assert.equal(context.validateFinalScene(final,plan).length,0);
  const inlet=final.entities.find(e=>e.sideLoad);
  const broken={...final,entities:final.entities.filter(e=>e!==inlet)};
  assert.throws(()=>context.blueprintDocument(broken,plan,id),/Разрыв подачи|входного порта/);
  const stream=plan.recipes.get(id).streams.find(s=>s.name==="copper-plate");
  stream.rate=1.4;
  const shared=context.buildSharedBeltColumn(plan,id,0,1);
  assert.equal(shared.entities.filter(e=>e.pickupItems).length,1);
  stream.rate=22.51;
  assert.throws(()=>context.buildSharedBeltColumn(plan,id,0,1),/ёмкость полосы/);
});

test("Для трёх входов проверяются все пары, третий ресурс идёт отдельно",()=>{
  const plan=mixedSciencePlan(),id="automation-science-pack",recipe=plan.recipes.get(id);
  recipe.streams.unshift({name:"copper-cable",input:true,fluid:false,rate:.5});
  const pairs=Array.from(context.sharedBeltPairs(plan,id),pair=>Array.from(pair,s=>s.name));
  assert.deepEqual(pairs,[["copper-cable","copper-plate"],["copper-cable","iron-gear-wheel"],
    ["copper-plate","iron-gear-wheel"]]);
  const {accepted,baseline}=context.createScenarioSearch(plan).run({
    selection:{2:"base",3:"base",4:"base",5:"base"},limit:1,perScenario:1
  });
  assert(baseline);
  const run=accepted.find(r=>r.choices[0].id==="shared-belt");
  assert(run,"При лимите в одну ветвь общий конвейер должен дойти до итоговой проверки первым.");
  const row=run.stages[0][0].scene;
  const variants=Array.from(context.sharedBeltRowVariants(plan,id,1));
  assert.equal(new Set(variants.map(s=>s.sharedBelt.ingredients.join())).size,3);
  const separate=recipe.streams.find(s=>s.input && !row.sharedBelt.ingredients.includes(s.name));
  assert(row.ports.some(p=>p.name===separate.name && p.input));
  assert(row.entities.some(e=>e.kind==="arm" && e.input && e.resource===separate.name));
  assert(row.entities.filter(e=>e.sideLoad).every(e=>row.ports.some(p=>p.x===e.x && p.y===e.y)));
  assert.equal(context.validateFinalScene(run.scene,plan).length,0);
  recipe.streams.push({name:"water",input:true,fluid:true,rate:1});
  assert.equal(context.sharedBeltPairs(plan,id).length,3);
});

test("На скоростной ленте ряд научных пакетов собирается с пакетными руками",()=>{
  const plan=mixedSciencePlan(),id="automation-science-pack",recipe=plan.recipes.get(id);
  recipe.machines=8;
  for (const stream of recipe.streams) stream.rate=stream.input?7.142857142857142/8:1.25;
  const equipment=plan.equipment,belt={...equipment("belt")[0],name:"express-transport-belt"};
  plan.entities[belt.name]=belt;
  plan.equipment=key=>key==="belt"?[belt]:equipment(key).filter(e=>
    key!=="inserter" || e.name==="bulk-inserter");
  const [row]=[...context.sharedBeltRowVariants(plan,id,4)];
  assert(row);
  assert.equal(row.count,4);
  assert.equal(row.errors.length,0);
  const inputArms=row.entities.filter(e=>e.kind==="arm" && e.input);
  assert.equal(inputArms.length,4);
  assert(inputArms.every(e=>e.name==="bulk-inserter" && e.measured?.mixed && e.measured.researchRates.length>0));
});

test("Замеры грузоподъёмности меняют число рук на скоростной ленте",()=>{
  const p=sciencePlan(),id="iron-gear-wheel",recipe=p.recipes.get(id),equipment=p.equipment;
  const belt={...equipment("belt")[0],name:"express-transport-belt"};
  p.entities[belt.name]=belt;
  p.equipment=key=>key==="belt"?[belt]:equipment(key).filter(e=>key!=="inserter" || e.name==="bulk-inserter");
  recipe.machine=p.entities["assembling-machine-3"]={size:{w:3,h:3}};
  recipe.equipment={machine:"assembling-machine-3",modules:[]};
  recipe.machines=recipe.lanes=1;
  for (const stream of recipe.streams) stream.rate=5.5;
  const count=scene=>scene.entities.filter(e=>e.kind==="arm").length;
  p.inserterResearchLevel=0;
  const base=context.buildRecipeBlock(p,id);
  assert.equal(base.errors.length,0);
  assert.equal(count(base),6);
  p.inserterResearchLevel=7;
  const researched=context.buildRecipeBlock(p,id);
  assert.equal(researched.errors.length,0);
  assert.equal(count(researched),2);
  p.inserterResearchLevel=undefined;
  const automatic=context.buildRecipeBlock(p,id);
  assert.equal(count(automatic),2);
  assert(automatic.warnings.some(text=>text.includes("уровень грузоподъёмности")));
  p.inserterResearchLevel=5;
  const plates=recipe.streams.find(s=>s.input);
  plates.rate=10.8;
  const turn=context.buildRecipeBlock(p,id);
  const input=turn.entities.filter(e=>e.kind==="arm" && e.input);
  assert.equal(input.length,2);
  assert(input.every(e=>e.measured.rate===10.745 && e.measured.terminal));
});

test("Четыре свободных тайла между рядами и сравнение после проверки питания",()=>{
  const plan=sciencePlan(),search=context.createScenarioSearch(plan);
  const options={selection:{1:"base",2:"beacon-gap",3:"base",4:"base",5:"base"},limit:1,perScenario:1};
  const {baseline,accepted}=search.run(options);
  const run=accepted[0],id="automation-science-pack";
  const block=run.stages[1].find(e=>e.id===id).scene;
  const bounds=[0,1].map(i=>context.blockBounds(block.entities.filter(e=>e.column===i)));
  assert.equal(bounds[0].left-bounds[1].right-1,4);
  assert.equal(run.scene.stage,5);
  assert.equal(run.errors.length,0);
  assert(baseline.metrics.area<run.metrics.area);
});

test("Поворот блока сохраняет жидкостные порты и трассируется до периметра",()=>{
  const raw=JSON.parse(fs.readFileSync(path.join(__dirname,"..","..","Чертежи","fluid-example-build.json"),"utf8"));
  const p=context.parsePlan(raw);
  const {accepted}=context.createScenarioSearch(p).run({
    selection:{1:"base",2:"base",3:"rotate",4:"base"},limit:1,perScenario:1});
  const final=accepted[0].scene;
  assert.equal(final.stage,4);
  assert(final.ports.every(port=>port.outward===4 || port.outward===12));
  assert(final.entities.some(e=>e.fluidPorts?.length));
  assert.equal(context.validateFinalScene(final,p).length,0);
});

test("Трассировщик оставляет проход, а сценарий питания использует его для опоры",()=>{
  const p=mixedSciencePlan();
  const {accepted}=context.createScenarioSearch(p).run({
    selection:{1:"base",2:"base",3:"corridor",4:"base",5:"corridor-power"},limit:1,perScenario:1});
  const run=accepted[0],reservation=run.stages[2].reservations[0];
  const overlaps=e=>context.overlapsReservation(e,[reservation]);
  assert.equal(reservation.w,2);
  assert(!run.stages[3].entities.some(e=>e.kind!=="power" && overlaps(e)));
  assert(run.stages[4].entities.some(e=>e.kind==="pole" && overlaps(e)));
  assert.equal(context.validateFinalScene(run.scene,p).length,0);
});

test("Центральная магистраль проводит межблочные потоки до финальной проверки",()=>{
  const p=sciencePlan(),{accepted}=context.createScenarioSearch(p).run({
    selection:{1:"base",2:"base",3:"bus",4:"base",5:"base"},limit:1,perScenario:1});
  const run=accepted[0],{backbone,routes}=run.stages[3];
  assert(routes.some(r=>r.from && r.to && r.path.some(([x])=>x>=backbone.x && x<backbone.x+backbone.w)));
  assert.equal(run.scene.stage,5);
  assert.equal(context.validateFinalScene(run.scene,p).length,0);
});

test("Предел площади пропускает ровно 20 площадей машин",()=>{
  const scene=width=>({entities:[{kind:"machine",x:0,y:0,w:9,h:1},{kind:"lamp",x:width-1,y:0,w:1,h:1}]});
  assert.equal(context.validateAreaLimit(scene(180)),null);
  assert.match(context.validateAreaLimit(scene(181)),/181.*9.*20\.1111.*20/);
});

test("Компактность находит пустые оси и сокращаемую прямую, сохраняя исходную сцену",()=>{
  const p=sciencePlan(),entity=(kind,x,y,props={})=>({kind,x,y,w:1,h:1,position:{x,y},...props});
  const empty={entities:[entity("machine",0,0),entity("machine",2,2)]};
  const coords=s=>Array.from(context.findRemovableStrips(s,p),strip=>strip.axis+"="+strip.coordinate);
  assert.deepEqual(coords(empty),["x=1","y=1"]);
  const belt=p.equipment("belt")[0],segment=x=>entity("belt",x,1,{name:belt.name,resource:"iron-ore",
    direction:4,lanes:{left:2,right:0}});
  const transit={entities:[entity("machine",0,0),...[1,2,3,4].map(segment)]};
  const before=JSON.stringify(transit);
  assert.deepEqual(coords(transit),["x=2","x=3"]);
  assert.equal(JSON.stringify(transit),before);
  transit.entities[3].lanes.left=1;
  assert.deepEqual(coords(transit),[]);
  transit.entities[3].direction=0;
  assert.deepEqual(coords(transit),[]);
  const protectedScene={stage:3,entities:[entity("beacon",0,0,{radius:1}),entity("machine",2,0,{recipe:"unbeaconed"})]};
  assert.equal(context.validateScene(protectedScene,p).length,0);
  assert.deepEqual(coords(protectedScene),[]);
  const spanning={entities:[entity("machine",0,0,{w:3}),entity("machine",3,2)]};
  assert(!coords(spanning).includes("x=1"));
  const pole=p.equipment("pole")[0].name;
  const powered={stage:5,entities:[entity("power",0,0),entity("pole",1,0,{name:pole}),
    entity("machine",3,0,{recipe:"unbeaconed"})],wires:[]};
  assert.equal(context.validateScene(powered,p).length,0);
  assert.deepEqual(coords(powered),["x=2"]);
});

test("Поиск пересчитывает только зависимые шаги, изолирует сбой и не оценивает невалидные сцены",()=>{
  const p=sciencePlan();
  p.recipes.clear();
  const name=p.equipment("pole")[0].name;
  const entity=(kind,x,y,props={})=>({kind,x,y,w:1,h:1,position:{x,y},...props});
  const calls=[0,0,0,0,0,0];
  const stages={};
  for (let step=1;step<=5;step++) {
    stages[step]=[{id:"base",title:"Базовый",build:()=>{
      calls[step]++;
      const scene={entities:[entity("machine",0,0)],ports:[],lines:[]};
      if (step<3) return [[{id:"recipe",scene}]];
      if (step>=4) scene.entities.push(entity("power",1,0));
      if (step===5) scene.entities.push(entity("pole",0,1,{name}));
      return [{...scene,stage:step,routes:[],wires:[]}];
    }}];
  }
  stages[2].push({id:"gap",title:"Зазор",defaults:{gap:4},build:({previous,parameters})=>{
    calls[2]++;
    previous[0].scene.gap=parameters.gap;
    return [previous];
  }},{id:"failure",title:"Ошибка",build:({plan,previous})=>{
    plan.recipes.set("bad",{});previous[0].scene.entities.length=0;
    throw Error("Независимый сбой");
  }});
  stages[5].push({id:"network",title:"Сеть",build:({previous})=>{
    calls[5]++;
    return [{...previous,stage:5,wires:[],entities:[...previous.entities,entity("pole",0,1,{name})]}];
  }},{id:"bad-power",title:"Без опор",build:({previous})=>[{...previous,stage:5,wires:[]}]});
  const search=context.createScenarioSearch(p,stages);
  const first=search.run({limit:4,perScenario:1});
  assert(first.rejected.some(r=>r.errors.includes("Независимый сбой")));
  assert(first.rejected.some(r=>r.choices.at(-1).id==="bad-power" && r.score===undefined));
  assert(first.accepted.every(r=>r.scene.stage===5));
  assert(!p.recipes.has("bad"));
  const before=[...calls];
  const gap={selection:{2:"gap",5:"base"},parameters:{2:{gap:{gap:5}}},limit:1,perScenario:1};
  const next=search.run(gap);
  assert.equal(next.accepted[0].stages[1][0].scene.gap,5);
  assert.equal(calls[1],before[1]);
  for (let step=2;step<=5;step++) assert(calls[step]>before[step]);
  const after=[...calls];
  search.run({...gap,selection:{2:"gap",5:"network"}});
  assert.deepEqual(calls.slice(1,5),after.slice(1,5));
  assert(calls[5]>after[5]);
});

function rawSciencePlan() {
  return JSON.parse(fs.readFileSync(path.join(__dirname,"..","..","Чертежи","Автоматизационный_исследовательский_пакет-build.json"),"utf8"));
}

test("Итоговая сцена отвергает повреждения снабжения и метаданных",async t=>{
  const p=sciencePlan(),scene=context.placeFactoryPower(p,context.routeFactory(p,context.buildFactoryLayout(p)));
  assert.deepEqual(Array.from(context.validateFinalScene(scene,p)),[]);
  assert.doesNotThrow(()=>context.blueprintDocument(scene,p,"Проверка"));
  const corruptions={
    "нет входного сундука":s=>{const e=s.entities.find(e=>e.kind==="source");assert(e);s.entities.splice(s.entities.indexOf(e),1)},
    "нет выходного сундука":s=>{const e=s.entities.find(e=>e.kind==="sink");assert(e);s.entities.splice(s.entities.indexOf(e),1)},
    "неверный фильтр":s=>{const e=s.entities.find(e=>e.kind==="source");assert(e);e.infinity_settings.filters[0].name="wrong-item"},
    "пустой фильтр":s=>{const e=s.entities.find(e=>e.kind==="source");assert(e);e.infinity_settings.filters=[null]},
    "неверный прототип машины":s=>{const e=s.entities.find(e=>e.kind==="machine");assert(e);e.name="wrong-machine"},
    "неверный режим загрузчика":s=>{const e=s.entities.find(e=>e.kind==="loader" && e.mode==="output");assert(e);e.mode="input"},
    "нет портов":s=>{s.ports=[]},
    "нет линий":s=>{s.lines=[]},
    "пустой порт":s=>{s.ports[0]=null},
    "пустая линия":s=>{s.lines[0]=null},
    "нет трасс":s=>{s.routes=[]},
    "финальная сцена с этапом 3 без проводов и трасс":s=>{s.scenarioFinal=true;s.stage=3;s.wires=[];s.routes=[]},
    "финальная сцена без этапа, проводов и трасс":s=>{s.scenarioFinal=true;delete s.stage;s.wires=[];s.routes=[]},
    "пустая проходная лента":s=>{
      const port=s.ports.find(p=>p.input && !p.fluid);
      const e=s.entities.find(e=>e.kind==="belt" && e.block===port.block && e.resource===port.name &&
        e.x===port.x && e.y!==port.y && e.lanes && !s.entities.some(a=>a.kind==="arm" && a.pickup &&
          Math.floor(a.pickup[0]+.5)===e.x && Math.floor(a.pickup[1]+.5)===e.y));
      assert(e,"Нужна проходная лента без руки");e.lanes.left=0;e.lanes.right=0;
    }
  };
  for (const [name,damage] of Object.entries(corruptions)) await t.test(name,()=>{
    const damaged=context.copyScenarioData(scene);damage(damaged);
    assert.doesNotThrow(()=>context.validateFinalScene(damaged,p));
    assert(context.validateFinalScene(damaged,p).length>0,"Валидатор должен обнаружить повреждение");
    assert.throws(()=>context.blueprintDocument(damaged,p,"Проверка"));
  });
});

test("Итоговая сцена проверяет настройки жидкостного источника",()=>{
  const raw=JSON.parse(fs.readFileSync(path.join(__dirname,"..","..","Чертежи","fluid-example-build.json"),"utf8"));
  const p=context.parsePlan(raw),r=context.routeFactory(p,context.buildFactoryLayout(p));
  const initial=p.equipment("pole").length?context.placeFactoryPower(p,r):r;
  const scene=context.compactFactoryScene(initial,p).scene;
  assert.deepEqual(Array.from(context.validateFinalScene(scene,p)),[]);
  assert.doesNotThrow(()=>context.blueprintDocument(scene,p,"Жидкость"));
  const broken=context.copyScenarioData(scene),pipe=broken.entities.find(e=>e.name==="infinity-pipe");
  assert(pipe?.infinity_settings);pipe.infinity_settings.name="wrong-fluid";
  assert(context.validateFinalScene(broken,p).length>0);
  assert.throws(()=>context.blueprintDocument(broken,p,"Жидкость"));
});

test("Лимит сценариев учитывает базу и приоритет общей ленты",()=>{
  const p=mixedSciencePlan(),result=context.createScenarioSearch(p).run({limit:1,perScenario:1});
  assert(result.baseline);
  assert(result.accepted.length<=2);
  assert(result.accepted.some(run=>run.choices[0].id==="shared-belt"));
  assert(result.accepted.every(run=>context.validateFinalScene(run.scene,p).length===0));
});

test("Выбор питания коридора подбирает совместимый сценарий и соблюдает явный конфликт",()=>{
  const p=mixedSciencePlan(),search=context.createScenarioSearch(p);
  const result=search.run({selection:{5:"corridor-power"}});
  assert(result.baseline);
  assert(result.accepted.some(run=>run.choices.some(c=>c.step===3 && c.id==="corridor") &&
    run.choices.some(c=>c.step===5 && c.id==="corridor-power") && !context.validateFinalScene(run.scene,p).length));
  const conflict=search.run({selection:{3:"base",5:"corridor-power"}});
  assert.equal(conflict.accepted.length,0);
  assert(conflict.rejected.length>0);
});

test("Поиск сохраняет разнообразие шагов и детерминирован при повторном запуске",()=>{
  const p=mixedSciencePlan(),search=context.createScenarioSearch(p),options={minStep:3,limit:8,perScenario:1};
  const first=search.run(options),second=search.run(options);
  assert(first.baseline);
  const choices=new Set(first.accepted.map(run=>run.choices.find(c=>c.step===3)?.id));
  for(const id of ["base","rotate","corridor"]) assert(choices.has(id),id);
  assert.equal(JSON.stringify(second),JSON.stringify(first));
  assert.equal(JSON.stringify(context.createScenarioSearch(p).run(options)),JSON.stringify(first));
});

test("Поиск устраняет дубли, сохраняет порядок и защищает кеш от изменений выдачи",()=>{
  const p=mixedSciencePlan(),search=context.createScenarioSearch(p),options={limit:8,perScenario:1};
  const first=search.run(options);
  assert(first.accepted.length>1);
  const blueprints=first.accepted.map(run=>JSON.stringify(context.blueprintDocument(run.scene,p,"Одна метка").blueprint));
  assert.equal(new Set(blueprints).size,blueprints.length);
  const repeated=search.run(options);
  for(let i=1;i<repeated.accepted.length;i++)
    assert(context.compareScenarioMetrics(repeated.accepted[i-1].metrics,repeated.accepted[i].metrics)<=0);
  const expected=JSON.stringify(repeated);
  repeated.accepted[0].scene.entities[0].name="повреждение результата";
  repeated.accepted[0].metrics.area=-1;
  assert.equal(JSON.stringify(search.run(options)),expected);
});

test("Парсер пересчитывает явно заданные уровни",()=>{
  const raw=rawSciencePlan();raw.recipes.forEach(r=>r.level=0);
  const p=context.parsePlan(raw);
  assert.equal(p.recipes.get("iron-plate").level,0);
  assert.equal(p.recipes.get("iron-gear-wheel").level,1);
  assert.equal(p.recipes.get("automation-science-pack").level,2);
});

test("Готовые уровни не скрывают дефицит цели при возврате",()=>{
  const cycle=rawSciencePlan();cycle.recipes.forEach(r=>r.level=0);
  const iron=cycle.recipes.find(r=>r.recipe==="iron-plate");
  iron.flows["automation-science-pack"]=-1;
  cycle.meta.recipes["iron-plate"].ingredients.push({name:"automation-science-pack",type:"item"});
  assert.throws(()=>context.parsePlan(cycle),/выпуск/i);
});

test("Парсер отвергает неполные потоки, неверную цель и избыток модулей",async t=>{
  assert.doesNotThrow(()=>context.parsePlan(rawSciencePlan()));
  const cases={
    "отсутствует ингредиент":raw=>{delete raw.recipes.find(r=>r.recipe==="automation-science-pack").flows["copper-plate"]},
    "цель превышает производство":raw=>{raw.targets[0].rate=30},
    "модулей больше слотов":raw=>{const r=raw.recipes.find(r=>r.recipe==="automation-science-pack");
      const slots=raw.meta.entities[r.equipment.machine].module_slots;
      r.equipment.modules=Array(slots+1).fill(r.equipment.modules[0])}
  };
  for(const [name,damage] of Object.entries(cases)) await t.test(name,()=>{
    const raw=rawSciencePlan();damage(raw);
    assert.throws(()=>context.parsePlan(raw),error=>typeof error.message==="string" && error.message.length>5);
  });
});

test("Парсер проверяет количество, прототип и модули маяка",async t=>{
  const cases={
    "два маяка":b=>{b.count=2},
    "неизвестный маяк":b=>{b.name="unknown-beacon"},
    "модули строкой":b=>{b.modules="speed-module-4"},
    "пустое имя модуля":b=>{b.modules=[""]}
  };
  for(const [name,damage] of Object.entries(cases)) await t.test(name,()=>{
    const raw=rawSciencePlan();damage(raw.recipes[0].equipment.beacon);
    assert.throws(()=>context.parsePlan(raw),error=>typeof error.message==="string" && error.message.length>5);
  });
  const raw=rawSciencePlan();raw.recipes[0].equipment.beacon.count=0;
  assert.doesNotThrow(()=>context.parsePlan(raw));
});

test("Пустые слоты машины и маяка пропускаются при экспорте с сохранением номеров слотов",()=>{
  const raw=rawSciencePlan(),row=raw.recipes.find(r=>r.recipe==="iron-gear-wheel");
  const {equipment}=row;
  equipment.modules=[null,equipment.modules[0]];
  equipment.beacon.modules=[null,null,equipment.beacon.modules[0]];
  const plan=context.parsePlan(raw),scene=context.buildFactoryLayout(plan);
  const {blueprint}=context.blueprintDocument(scene,plan,"Проверка слотов");
  const machine=blueprint.entities.find(e=>e.recipe===row.recipe);
  const beacon=blueprint.entities.find(e=>e.name===equipment.beacon.name && e.items?.[0]?.items.in_inventory.length===1);
  for (const [entity,slot] of [[machine,1],[beacon,2]]) {
    assert.equal(entity.items.length,1);
    assert.equal(entity.items[0].id.name,"speed-module-4");
    assert.equal(entity.items[0].items.in_inventory.length,1);
    assert.equal(entity.items[0].items.in_inventory[0].stack,slot);
  }
});

test("Дробное число машин сохраняет потоки во всех построителях",async t=>{
  const id="iron-gear-wheel",direct=sciencePlan(),recipe=direct.recipes.get(id);
  recipe.machines=1.5;recipe.lanes=1;
  for(const s of recipe.streams) s.rate=(s.input?20:10)/recipe.machines;
  const raw=rawSciencePlan(),row=raw.recipes.find(r=>r.recipe===id);
  row.machines=1.5;row.lanes=1;
  const parsed=context.parsePlan(raw);
  for(const [source,p] of [["готовый план",direct],["исходный JSON",parsed]]) {
    const builds={singleColumnVariants:()=>context.singleColumnVariants(p,id)[0],
      buildSingleColumn:()=>context.buildSingleColumn(p,id),
      recipeBlockVariants:()=>context.recipeBlockVariants(p,id)[0],
      scenarioRows:()=>context.scenarioRows(p,id,1).next().value};
    for(const [name,build] of Object.entries(builds)) await t.test(`${source}: ${name}`,()=>{
      const scene=build();assert(scene);assert.equal(scene.count,2);assert.equal(scene.errors.length,0);
      for(const [input,total] of [[true,20],[false,10]]) {
        const actual=scene.lines.filter(l=>l.input===input).reduce((sum,l)=>sum+l.rate,0);
        assert(Math.abs(actual-total)<1e-8,`Ожидалось ${total}, получено ${actual}`);
      }
    });
  }
});

function rawGroundSciencePlan() {
  return JSON.parse(fs.readFileSync(path.join(__dirname,"..","..","Чертежи","test-fixtures","ground-science-build.json"),"utf8"));
}

test("Парсер добавляет топливо печей и проверяет явно заданный расход",()=>{
  const raw=rawGroundSciencePlan(),original=JSON.stringify(raw);
  const automatic=context.parsePlan(raw);
  const furnaces=[...automatic.recipes.values()].filter(r=>r.equipment.machine==="steel-furnace");
  assert.equal(furnaces.reduce((sum,r)=>sum+r.machines,0),30);
  assert([...automatic.recipes.values()].filter(r=>!furnaces.includes(r)).every(r=>!r.streams.some(s=>s.fuel)));
  assert.equal(automatic.items.coal.stack,50);
  for(const r of furnaces) {
    const coal=r.streams.filter(s=>s.name==="coal" && s.input);
    assert.equal(coal.length,1);assert(Math.abs(coal[0].rate-.0225)<1e-9);
  }
  assert.equal(JSON.stringify(raw),original);
  const row=raw.recipes.find(r=>r.equipment.machine==="steel-furnace");
  row.equipment.fuel={name:"coal",rate:.3};
  const explicit=context.parsePlan(raw).recipes.get(row.recipe);
  const coal=explicit.streams.filter(s=>s.name==="coal" && s.input);
  assert.equal(coal.length,1);assert(Math.abs(coal[0].rate*explicit.machines-.3)<1e-9);
  row.equipment.fuel.rate=-.3;
  assert.throws(()=>context.parsePlan(raw));
  row.equipment.fuel.rate=.3;row.flows.coal=-.3;
  assert.throws(()=>context.parsePlan(raw));
});

test("Наземный план подаёт уголь печам и требует источник при экспорте",()=>{
  const p=context.parsePlan(rawGroundSciencePlan());
  const result=context.createScenarioSearch(p).run();
  assert(result.accepted.length,JSON.stringify(result.rejected.map(r=>r.errors)));
  const scene=result.accepted[0].scene;
  assert.equal(context.validateFinalScene(scene,p).length,0);
  const routes=scene.routes.filter(r=>r.name==="coal" && !r.from);
  assert(Math.abs(routes.reduce((sum,r)=>sum+r.rate,0)-.675)<1e-8);
  assert(scene.entities.some(e=>e.kind==="arm" && (e.resource==="coal" || Object.values(e.pickupItems || {}).includes("coal"))));
  assert.doesNotThrow(()=>context.blueprintDocument(scene,p,"Уголь"));
  const damaged=context.copyScenarioData(scene),source=damaged.entities.find(e=>e.kind==="source" && e.resource==="coal");
  assert(source);damaged.entities.splice(damaged.entities.indexOf(source),1);
  assert.throws(()=>context.blueprintDocument(damaged,p,"Уголь"));
});

test("План калькулятора для наземной науки сохраняется до экспорта",()=>{
  const raw=rawGroundSciencePlan();
  assert.equal(raw.targets[0].rate,10);
  assert.equal(raw.targets[0].unit,"items/s");
  assert.equal(raw.recipes.find(r=>r.recipe==="automation-science-pack").flows["automation-science-pack"],9.999999999999998);
  const p=context.parsePlan(raw),result=context.createScenarioSearch(p).run({
    selection:{1:"shared-belt",2:"base",3:"base",4:"base",5:"base"},limit:1,perScenario:1});
  assert(result.accepted.length,JSON.stringify(result.rejected.map(r=>r.errors)));
  const scene=result.accepted[0].scene;
  assert.equal(context.validateFinalScene(scene,p).length,0);
  const machines=scene.entities.filter(e=>e.kind==="machine");
  assert.equal(machines.length,39);
  for(const [recipe,expected] of Object.entries({"automation-science-pack":[4,4],"iron-gear-wheel":[1],
    "copper-plate":[6,6],"iron-plate":[9,9]})) {
    const group=machines.filter(e=>e.recipe===recipe),columns=new Map();
    for(const e of group) columns.set(e.column,(columns.get(e.column)||0)+1);
    assert.deepEqual([...columns.values()].sort((a,b)=>a-b),expected);
  }
  const furnaces=machines.filter(e=>e.name==="steel-furnace"),assemblers=machines.filter(e=>e.name==="assembling-machine-3");
  assert.equal(furnaces.length,30);assert(furnaces.every(e=>e.beaconCount===0));
  assert.equal(assemblers.length,9);assert(assemblers.every(e=>e.beaconCount===1));
  const external=scene.routes.filter(r=>!r.from || !r.to),inputs=external.filter(r=>!r.from),outputs=external.filter(r=>!r.to);
  assert.deepEqual([...new Set(inputs.map(r=>r.name))].sort(),["coal","copper-ore","iron-ore"]);
  assert.deepEqual([...new Set(outputs.map(r=>r.name))],["automation-science-pack"]);
  assert(Math.abs(outputs.reduce((sum,r)=>sum+r.rate,0)-10)<1e-8);
  assert(inputs.some(r=>r.name==="coal"));
  const {blueprint}=context.blueprintDocument(scene,p,"Наземная наука");
  const exported=blueprint.entities.filter(e=>e.recipe);
  assert.equal(exported.length,machines.length);
  for(const e of exported) {
    const original=p.recipes.get(e.recipe);
    assert.equal(e.name,original.equipment.machine);
    const modules=Array.from((e.items || []).flatMap(group=>group.items.in_inventory.map(()=>group.id.name))).sort();
    assert.deepEqual(modules,[...original.equipment.modules].sort());
  }
});

test("Цель в предметах в минуту переводится в предметы в секунду",()=>{
  const raw=rawGroundSciencePlan();raw.targets[0].unit="items/min";raw.targets[0].rate=600;
  assert.doesNotThrow(()=>context.parsePlan(raw));
  raw.targets[0].rate=660;
  assert.throws(()=>context.parsePlan(raw),error=>typeof error.message==="string" && error.message.length>5);
});

test("Единицы плана и суммарные цели учитываются при проверке выпуска",()=>{
  const raw=rawGroundSciencePlan();delete raw.targets[0].unit;raw.rateUnit="items/min";raw.targets[0].rate=600;
  assert.doesNotThrow(()=>context.parsePlan(raw));
  raw.targets[0].rate=660;
  assert.throws(()=>context.parsePlan(raw),error=>typeof error.message==="string" && error.message.length>5);
  raw.targets[0].rate=360;raw.targets.push({...raw.targets[0]});
  assert.throws(()=>context.parsePlan(raw),error=>typeof error.message==="string" && error.message.length>5);
});

test("Промежуточные шаги соблюдают лимит ветвей и сохраняют базовый прогон",()=>{
  const p=context.parsePlan(rawGroundSciencePlan()),search=context.createScenarioSearch(p);
  for(const minStep of [1,2,3]) {
    const result=search.run({minStep,limit:1,perScenario:1});
    assert(result.baseline,`Нет базы на шаге ${minStep}`);
    assert(result.accepted.length<=2,`Превышен лимит на шаге ${minStep}`);
    assert(result.accepted.some(r=>r.choices.every(c=>c.id==="base" && c.variant===0)));
    assert(result.accepted.some(r=>r.choices[0].id==="shared-belt"));
    assert(result.accepted.every(r=>r.choices.length===minStep));
  }
});

test("Общая лента сохраняет стороны при обратном порядке ингредиентов плана",()=>{
  const plan=mixedSciencePlan(),id="automation-science-pack";
  const streams=plan.recipes.get(id).streams;
  streams.reverse();
  const before=JSON.stringify(streams);
  const pair=["copper-plate","iron-gear-wheel"];
  for (const ingredients of [undefined,pair,pair.slice().reverse()]) {
    const row=context.sharedBeltRowVariants(plan,id,1,{ingredients}).next().value;
    assert(row);
    assert.deepEqual(Array.from(row.sharedBelt.ingredients),pair);
    const arm=row.entities.find(e=>e.pickupItems);
    assert.equal(arm.pickupItems.left,pair[0]);
    assert.equal(arm.pickupItems.right,pair[1]);
    assert.equal(context.validateScene(row,plan).length,0);
  }
  assert.equal(JSON.stringify(streams),before);
});

test("Сумма потоков на границе скорости требует одну руку, превышение требует ровно две",()=>{
  const plan=mixedSciencePlan(),id="automation-science-pack";
  const recipe=plan.recipes.get(id),inputs=recipe.streams.filter(s=>s.input);
  const build=()=>context.buildSharedBeltColumn(plan,id,0,1);
  const hands=scene=>scene.entities.filter(e=>e.pickupItems);
  const single=build();
  const missing={...single,entities:single.entities.filter(e=>!e.pickupItems)};
  assert(context.validateScene(missing,plan).some(e=>e.includes("нет манипулятора общей ленты")));
  const speed=hands(single)[0].measured.rate;
  inputs[0].rate=speed-.25;
  inputs[1].rate=.25;
  assert.equal(hands(build()).length,1);
  inputs[0].rate+=.001;
  const row=build();
  assert.equal(hands(row).length,2);
  assert.equal(row.errors.length,0);
  const block=context.buildOrientedBlock(plan,id,0,0,row);
  assert.equal(hands(block).length,4);
  assert.equal(block.errors.length,0);
  for (const arm of hands(block)) {
    assert(arm.rate<=speed);
    for(const side of ["left","right"]) {
      const stream=inputs.find(s=>s.name===arm.pickupItems[side]);
      assert(Math.abs(arm.pickupRates[side]*2-stream.rate)<1e-8);
    }
  }
  inputs[0].rate-=.001;
  assert(context.validateScene(row,plan).some(e=>e.includes("Лишний манипулятор")));
});

test("Профиль исследования уменьшает число рук общей ленты без привязки к рецепту",()=>{
  const plan=sciencePlan(),id="automation-science-pack";
  const build=()=>context.buildSharedBeltColumn(plan,id,0,1);
  plan.inserterResearchLevel=0;
  const base=build();
  assert.equal(base.entities.filter(e=>e.pickupItems).length,4);
  plan.inserterResearchLevel=7;
  const fast=build();
  const hands=fast.entities.filter(e=>e.pickupItems);
  assert.equal(hands.length,Math.ceil(10/hands[0].measured.rate));
  assert(hands.length<4);
});

test("Ссылки подцелей ведут к существующей цели с заданным выпуском",()=>{
  const raw=rawGroundSciencePlan();
  raw.targets.push({product:"iron-gear-wheel",parent:1},{product:"iron-plate",parent:2});
  assert.doesNotThrow(()=>context.parsePlan(raw));
  for (const parent of [0,2,3,4,1.5]) {
    raw.targets[1].parent=parent;
    assert.throws(()=>context.parsePlan(raw),/связь подцели/);
  }
  delete raw.targets[1].parent;
  assert.throws(()=>context.parsePlan(raw),/Некорректная цель/);
});
