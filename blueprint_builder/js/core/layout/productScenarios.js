"use strict";

// Непересекающиеся пары входов. Сначала пробуем наименьшее число линий.
function* inputGroups(inputs,capacity,slots=2) {
  if (!inputs.length) {yield [];return}
  if (inputs.length>slots*2) return;
  const [first,...rest]=inputs;
  if (first.rate<=capacity) for (const [i,other] of rest.entries()) {
    if (other.rate>capacity) continue;
    const mixed=[first,other].sort((a,b)=>a.name<b.name?-1:1);
    const joined={...mixed[0],mixed,rate:first.rate+other.rate};
    for (const tail of inputGroups(rest.filter((_,j)=>i!==j),capacity,slots-1)) yield [joined,...tail];
  }
  for (const tail of inputGroups(rest,capacity,slots-1)) yield [first,...tail];
}

function rowWithStreams(plan,id,streams) {
  const recipes=new Map(plan.recipes);
  recipes.set(id,{...recipes.get(id),streams});
  return {...plan,recipes};
}

function finishProductRow(plan,scene,mode) {
  const bounds=blockBounds(scene.entities);
  scene.productMode=mode;
  scene.width=bounds.width;scene.height=bounds.height;
  scene.errors=validateScene(scene,plan);
  return scene;
}

function appendProductTrack(scene,name,kind,x,y,props) {
  const e={name,kind,x,y,w:1,h:1,...props};
  e.position={x:x+(e.w-1)/2,y:y+(e.h-1)/2};
  scene.entities.push(e);
  return e;
}

// Поворот после выгрузки сохраняет боковую выкладку на дальнюю полосу.
// У каждого продукта свой фильтр и независимый северный выход.
function endOutputs(plan,id,groups,outputs) {
  const belt=plan.equipment("belt")[0],limit=belt.speed*240;
  const inputPlan=rowWithStreams(plan,id,groups);
  let scene=buildOrientedColumn(inputPlan,id,0,1);
  const pairs=groups.filter(s=>s.mixed);
  for (const pair of pairs) {
    scene=attachMixedInputs(scene,plan,1,pair,{},pair!==pairs.at(-1));
    if (!scene) throw new RowGeometryConflict("Нет места для объединения входов.");
  }
  const machine=scene.entities.find(e=>e.kind==="machine");
  const loader=scene.ports[0].loader;
  const add=(...args)=>appendProductTrack(scene,...args);
  const offset=Math.floor((machine.w-(2*outputs.length-1))/2);
  if (offset<0) throw new RowGeometryConflict("Выходы не помещаются на торце.");
  for (const [i,stream] of outputs.entries()) {
    const {name,rate}=stream;
    const arm=plan.equipment("inserter").find(a=>{
      if (outputs.length>1 && !(a.filter_count>0)) return false;
      if (a.pickup_position?.[0]!==0 || a.pickup_position[1]!==-1 ||
          a.insert_position?.[0]!==0 || Math.round(a.insert_position[1])!==1) return false;
      return ["east","west"].every(side=>measuredInserterRate(plan,a,belt,stream,side)?.rate>=rate-flowTolerance);
    });
    if (!arm || rate>limit || rate>plan.entities[loader].speed*240)
      throw new RowGeometryConflict("Торцевая выгрузка не обеспечивает поток "+name);
    const x=machine.x+offset+2*i,y=machine.y-1;
    const hand=add(arm.name,"arm",x,y,{input:false,direction:8,resource:name,rate,
      ...(outputs.length>1?{itemFilter:name}:{}),endOutput:true,pickup:[x,y+1],drop:[x,y-arm.insert_position[1]],
      measured:measuredInserterRate(plan,arm,belt,stream,"west"),
      mirrorMeasured:measuredInserterRate(plan,arm,belt,stream,"east")});
    const start=add(belt.name,"belt",x,y-1,{direction:4,resource:name,laneLimit:limit});
    hand.dropLane=farLane(hand,start);
    const lanes={...emptyLanes(),[hand.dropLane]:rate};
    start.lanes={...lanes};
    add(belt.name,"belt",x+1,y-1,{direction:0,resource:name,laneLimit:limit,lanes});
    const port={x:x+1,y:y-1,input:false,name,loader};
    scene.ports.push(port);
    scene.lines.push({name,input:false,rate,laneLimit:limit,lanes});
    attachTestEndpoints(plan,[port],add);
  }
  scene.ingredientPairs=pairs.map(p=>p.mixed.map(s=>s.name));
  // Все входы уже построены. Продолжения исходного одностороннего ряда неприменимы.
  layoutContinuations.delete(scene);
  setInserterResearchWarning(scene);
  return finishProductRow(plan,scene,"end-output");
}

function sortedOutputs(plan,id,direction,count) {
  const recipe=plan.recipes.get(id),belt=plan.equipment("belt")[0];
  const outputs=recipe.streams.filter(s=>!s.input && !s.fluid);
  const [a,b]=outputs,rate=a.rate+b.rate;
  const splitter=belt.family?.find(n=>plan.entities[n]?.category==="splitter");
  const proto=plan.entities[splitter],limit=belt.speed*240;
  if (proto?.size?.w!==2 || proto.size.h!==1 || !(rate*count<=Math.min(limit,proto.speed*240)+flowTolerance))
    throw new RowGeometryConflict("Не хватает пропускной способности для общей выгрузки.");
  const joined={...a,rate};
  const local=rowWithStreams(plan,id,recipe.streams.filter(s=>s!==b).map(s=>s===a?joined:s));
  const template=buildOrientedColumn(local,id,direction,count);
  for (const original of scenarioVariants([template],8)) {
    const i=original.ports.findIndex(p=>!p.input && p.name===a.name);
    if (i<0 || original.widgetSideBelts || original.laneShift) continue;
    const port=original.ports[i],{x,y}=port;
    const trunk=original.entities.filter(e=>e.kind==="belt" && e.resource===a.name && e.x===x);
    const arms=original.entities.filter(e=>e.kind==="arm" && !e.input && e.resource===a.name);
    if (arms.length!==count || !arms.every(e=>e.measured && Math.floor(e.drop[0]+.5)===x &&
      ["east","west"].every(side=>outputs.every(s=>
        measuredInserterRate(plan,{...plan.entities[e.name],name:e.name},belt,s,side)?.rate>=rate-flowTolerance)))) continue;
    // Продукту с несколькими потребителями оставляем место для следующей
    // развилки. Иначе четыре выхода зеркальных рядов зажимают её с двух сторон.
    const demand=s=>[...plan.recipes.values()].filter(r=>r.streams.some(p=>p.input && p.name===s.name)).length;
    const inward=x<original.entities.find(e=>e.kind==="machine").x?1:-1;
    const preferred=demand(a)>demand(b)?-inward:inward;
    for (const side of [preferred,-preferred]) {
      const scene={...original,ports:original.ports.slice(),lines:original.lines.slice(),
        entities:original.entities.filter(e=>!(!e.input && e.resource===a.name &&
          (e.kind==="sink" || e.kind==="loader" && e.mode==="input"))).map(e=>
          arms.includes(e)?{...e,products:[a.name,b.name],dropRates:[a.rate,b.rate]}:
          trunk.includes(e)?{...e,products:[a.name,b.name]}:e)};
      const add=(...args)=>appendProductTrack(scene,...args);
      const lane=arms[0].dropLane;
      add(splitter,"splitter",Math.min(x,x+side),y-1,{direction:0,w:2,resource:a.name,
        products:[a.name,b.name],itemFilter:a.name,output_priority:side===1?"left":"right"});
      const ports=[],lines=[];
      for (const [j,s] of outputs.entries()) {
        const rate=s.rate*count,lanes={...emptyLanes(),[lane]:rate};
        add(belt.name,"belt",x+side*j,y-2,{direction:0,resource:s.name,lanes,laneLimit:limit});
        ports.push({...port,x:x+side*j,y:y-2,name:s.name});
        lines.push({name:s.name,input:false,lanes,rate,laneLimit:limit});
      }
      scene.ports.splice(i,1,...ports);scene.lines.splice(i,1,...lines);
      attachTestEndpoints(plan,ports,add);
      finishProductRow(plan,scene,"mixed-output");
      if (!scene.errors.length) return scene;
    }
  }
  throw new RowGeometryConflict("Нет места для фильтрующего разделителя на выходе.");
}

function* productRows(plan,id,mode) {
  const r=plan.recipes.get(id),count=Math.ceil(r.machines/r.lanes);
  const belt=plan.equipment("belt")[0],inputs=r.streams.filter(s=>s.input && !s.fluid);
  const outputs=r.streams.filter(s=>!s.input && !s.fluid);
  if (!belt || !scenarioEnabled(plan,mode)) return;
  if (mode==="end-output") {
    if (count!==1 || !inputs.length || !outputs.length || inputs.length+outputs.length<3 ||
        r.streams.some(s=>s.fluid) || outputs.length*2-1>r.machine.size.w) return;
    const capacity=scenarioEnabled(plan,"shared-belt")?belt.speed*240:0;
    for (const groups of inputGroups(inputs,capacity)) {
      try {
        const row=endOutputs(plan,id,groups,outputs);
        if (!row.errors.length) yield row;
      } catch (error) {if (!(error instanceof RowGeometryConflict)) throw error}
    }
  } else if (mode==="mixed-output" && outputs.length===2 &&
      !outputs.some(o=>inputs.some(s=>s.name===o.name))) {
    try {
      for (const row of orientationVariants(plan,id,d=>sortedOutputs(plan,id,d,count)))
        if (!row.errors.length) yield row;
    } catch (error) {if (!(error instanceof RowGeometryConflict)) throw error}
  }
}

// Восстанавливаем стороны по тайлам, включая повороты и зеркальные колонки.
// На общей дорожке два продукта занимают одну полосу последовательно.
function validateProductTracks(scene,plan,{tiles,links,reverse},errors) {
  const sorted=new Set();
  for (const e of scene.entities) {
    if (e.kind==="arm" && !e.input && (e.endOutput || e.itemFilter || e.products)) {
      const machine=e.pickup && tiles.get(tileKey(e.pickup)),recipe=plan.recipes.get(machine?.recipe);
      const products=recipe?.streams.filter(s=>!s.input && !s.fluid) || [];
      if (e.itemFilter && (e.itemFilter!==e.resource || !(plan.entities[e.name]?.filter_count>0)) ||
          e.endOutput && (products.length>1 && !e.itemFilter || !products.some(s=>s.name===e.resource)))
        errors.add("Неверный фильтр торцевой выгрузки.");
      if (!e.products) continue;
      const track=e.drop && tiles.get(tileKey(e.drop));
      if (e.itemFilter || products.length!==2 || e.products.length!==2 ||
          !sameFlowRate(e.rate,e.dropRates?.[0]+e.dropRates?.[1]) ||
          products.some((s,i)=>s.name!==e.products[i] || s.name!==track?.products?.[i] ||
            !sameFlowRate(recipeMachineRate(recipe,s),e.dropRates?.[i])))
        errors.add("Состав общей выгрузки не соответствует рецепту.");
    }
    if (e.kind!=="splitter" || !(e.products || e.itemFilter)) continue;
    const [dx,dy]=routeDirs[e.direction/4] || [];
    const exits=[...links.get(e)],entries=[...reverse.get(e)];
    const valid=e.products?.length===2 && e.products[0]===e.itemFilter &&
      ["left","right"].includes(e.output_priority) && exits.length===2 && entries.length===1;
    if (!valid) {errors.add("Неверный фильтр или подключение разделителя.");continue}
    const totals=[0,0],track=reachableLogistics(entries,reverse,t=>t.kind==="belt" && t.products &&
      t.products.every((s,i)=>s===e.products[i]));
    for (const t of track) {
      sorted.add(t);
      if (links.get(t).size!==1) errors.add("Разрыв общей линии до разделителя.");
    }
    for (const hand of scene.entities) if (hand.kind==="arm" && !hand.input && hand.drop &&
        track.has(tiles.get(tileKey(hand.drop)))) {
      for (const i of [0,1]) totals[i]+=hand.dropRates?.[i] ?? NaN;
    }
    for (const exit of exits) {
      const side=(exit.x-e.x-(e.w-1)/2)*(-dy)+(exit.y-e.y-(e.h-1)/2)*dx<0?"left":"right";
      const i=side===e.output_priority?0:1;
      if (exit.resource!==e.products[i] || !(totals[i]>0) ||
          !sameFlowRate(exit.lanes?.left+exit.lanes?.right,totals[i]))
        errors.add("Выход фильтрующего разделителя не соответствует продукту.");
    }
  }
  for (const e of scene.entities) if (e.kind==="belt" && e.products && !sorted.has(e))
    errors.add("Общая линия не доходит до фильтрующего разделителя.");
}

// В цепочке соседний рецепт может требовать другого способа подключения.
function* complementaryRows(plan,id,limit,mode) {
  try {
    yield* scenarioRows(plan,id,limit);
    return;
  } catch (error) {
    if (!(error.cause instanceof RowGeometryConflict)) throw error;
    const local=scenarioRowPlan(plan,id),r=local.recipes.get(id);
    const alternate=mode==="end-output"?"mixed-output":"end-output";
    const rows=productRows(local,id,alternate),first=rows.next();
    if (!first.done) {yield first.value;yield* rows;return}
    if (scenarioEnabled(plan,"shared-belt")) {
      const mixed=sharedBeltRowVariants(local,id,Math.ceil(r.machines/r.lanes));
      const head=mixed.next();
      if (!head.done) {yield head.value;yield* mixed;return}
    }
    throw error;
  }
}

function productScenario(mode) {
  return {
    parametersFor:rows=>({ingredientPairs:rows.flatMap(r=>r.scene.ingredientPairs||[])}),
    build({plan,limit}) {
      let used=false;
      const rows=[...plan.recipes.keys()].map(id=>{
        const variants=productRows(scenarioRowPlan(plan,id),id,mode),first=variants.next();
        if (first.done) return [id,complementaryRows(plan,id,limit,mode)];
        used=true;
        return [id,(function*(){yield first.value;yield* variants})()];
      });
      return used?recipeScenarioVariants(rows,(_,iterator)=>iterator):[];
    }
  };
}
