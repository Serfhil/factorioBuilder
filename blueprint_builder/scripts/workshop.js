"use strict";

// Учебная сцена показывает границу задачи. Она не участвует в выдаче готовых фабрик.
const {Worker,isMainThread,parentPort,workerData}=require("node:worker_threads");
const {deflateSync,inflateSync}=require("node:zlib");
const assert=require("node:assert/strict");
const createCore=require("../js/builderTestContext");

// Снимаем первый действительный вход этапа питания, включая стендовые окончания.
// Изолированный поиск заканчивается до комбинаторного перебора опор.
if (!isMainThread && workerData?.workshop) {
  const core=createCore(),plan=core.parsePlan(workerData.raw);
  core.placeFactoryPower=(_,scene)=>{
    parentPort.postMessage(scene);
    process.exit(0);
  };
  core.createScenarioSearch(plan).run({},()=>{},()=>{});
  throw Error("Поиск не дошёл до размещения опор");
}

function beforePower(raw) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(__filename,{workerData:{workshop:true,raw}});
    worker.once("message",resolve);
    worker.once("error",reject);
    worker.once("exit",code=>reject(Error("Нет сцены перед питанием, код "+code)));
  });
}

// Для ошибки загрузки допускается только иллюстрация исходной строки.
// Не запускаем поиск и не исправляем отклонённые настройки.
function inspectRejectedRow(core,raw) {
  assert.throws(()=>core.parsePlan(raw));
  assert.equal(raw.recipes.length,1);
  const row=raw.recipes[0],{entities,items,model}=raw.meta;
  const recipe=raw.meta.recipes[row.recipe];
  const flows=Object.entries(row.flows).filter(([,v])=>v).map(([name,v])=>({
    name,input:v<0,fluid:items[name].type==="fluid",rate:Math.abs(v)/row.machines
  }));
  const streams=core.restoreReturnStreams(row,recipe.ingredients,recipe.results,flows,items);
  return {entities,items,factorioVersion:model.factorio,
    equipment:key=>(raw.settings.build_defaults[key]||[]).map(name=>({...entities[name],name})),
    recipes:new Map([[row.recipe,{...row,machine:entities[row.equipment.machine],streams}]])};
}

function bench(core,plan,id,count) {
  const row=plan.recipes.get(id),{w,h}=row.machine.size;
  assert(count>0 && count<=Math.ceil(row.machines));
  const entities=[],ports=[];
  const add=(name,kind,x,y,props)=>entities.push({name,kind,x,y,w:1,h:1,...props});
  const belt=plan.equipment("belt")[0];
  const loader=belt?.family?.find(key=>plan.entities[key]?.category==="loader-1x1");
  const height=count*(h+2)-2;
  for (let i=0;i<count;i++)
    add(row.equipment.machine,"machine",-Math.floor(w/2),i*(h+2),{w,h,recipe:id,direction:0});
  const banks=[];
  for (const input of [false,true]) {
    const bank=row.streams.filter(s=>s.input===input).flatMap(s=>{
      const rate=core.recipeMachineRate(row,s)*count;
      const n=s.fluid?1:Math.max(1,Math.ceil(rate/(belt.speed*480)-1e-9));
      return Array.from({length:n},()=>({...s,rate:rate/n}));
    });
    banks.push(bank);
    bank.forEach(({name,fluid,rate},i)=>{
      const x=2*i-bank.length+1,y=input?height+3:-4;
      ports.push({x,y,input,name,fluid,loader:fluid?undefined:loader});
      if (fluid) add(plan.equipment("pipe")[0].name,"pipe",x,y,{resource:name});
      else {
        assert(loader,"Отсутствует погрузчик");
        add(belt.name,"belt",x,y,{resource:name,direction:0,lanes:{left:rate/2,right:rate/2}});
      }
    });
  }
  core.attachTestEndpoints(plan,ports,add);
  // Маяки как образцы оборудования лежат вне зоны действия.
  const beacon=row.equipment.beacon;
  if (beacon?.count) {
    const proto=plan.entities[beacon.name],size=proto.size;
    for (let k=0;k<beacon.count;k++)
      add(beacon.name,"beacon",-Math.ceil(w/2)-size.w-Math.ceil(proto.supply_distance||0)-2,
        k*(size.h+1),{...size,modules:beacon.modules});
  }
  return {stage:0,entities,errors:[],ports,banks};
}

function beforeRoute(core,plan,resource,options={}) {
  const result=core.createScenarioSearch(plan).run(options,()=>{},()=>{});
  const failure=result.rejected.find(r=>r.choices.at(-1).step===4 &&
    r.errors.some(e=>e.includes(resource)) && r.stages[2]?.stage===3);
  assert(failure,"Не воспроизведён отказ трассы "+resource);
  return failure.stages[2];
}

function panel(number,x,y,text,always_show) {
  return {entity_number:number,name:"display-panel",position:{x:x+.5,y:y+.5},text,always_show};
}

function page(core,plan,scene,index,label,lines,details) {
  const {blueprint:bp}=core.blueprintDocument(scene,plan,label);
  const bounds=core.blockBounds(scene.entities);
  const x=Math.floor((bounds.left+bounds.right)/2);
  const y=bounds.top-Math.max(4,bounds.width+5-bounds.height);
  const text=[label,...lines].join("\n");
  const comment="№ "+(index+1)+" · Мой способ";
  const entities=[...bp.entities,panel(bp.entities.length+1,x,y,text,true),
    panel(bp.entities.length+2,bounds.right+3,bounds.top+1,comment,false)];
  for (const bank of scene.banks||[]) bank.forEach(({input,name,fluid,rate},i)=>{
    const value=Number(rate.toPrecision(5)).toString().replace(".",",");
    const line=(input?"Вход · ":"Выход · ")+(plan.items[name]?.name?.ru||name)+" · "+value+"/с";
    entities.push({...panel(entities.length+1,2*i-bank.length+1,input?bounds.bottom+1:bounds.top-1,line,false),
      icon:{type:fluid?"fluid":"item",name}});
  });
  assert(scene.entities.some(e=>e.kind==="machine"));
  for (const kind of ["source","sink"]) assert(scene.entities.some(e=>e.kind===kind),kind);
  assert.equal(core.indexTiles(scene.entities).size,scene.entities.reduce((n,e)=>n+e.w*e.h,0));
  return {index,blueprint:{...bp,entities,description:[text,details].join("\n")}};
}

function encodeBook(pages,label) {
  const version=pages[0].blueprint.version;
  const doc={blueprint_book:{item:"blueprint-book",label,active_index:0,version,blueprints:pages,
    description:"Каждый чертёж — отдельная задача. Справа оставьте свой вариант и отредактируйте второй дисплей. Орбитальные стенды ставьте в космосе."}};
  const json=JSON.stringify(doc);
  const result="0"+deflateSync(Buffer.from(json),{level:9}).toString("base64");
  assert.equal(inflateSync(Buffer.from(result.slice(1),"base64")).toString(),json);
  return result;
}

module.exports={beforePower,inspectRejectedRow,bench,beforeRoute,page,encodeBook};
