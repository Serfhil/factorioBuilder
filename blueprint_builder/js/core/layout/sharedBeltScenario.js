"use strict";

// Расход берём для фактической длины ряда, в том числе укороченного.
// Поток ровно в половину ленты можно объединять, но это не обязательно.
function requiredBeltInputs(plan,recipe,count) {
  if (!plan.eda || !plan.policy?.compactBlocks || !scenarioEnabled(plan,"shared-belt") ||
      !recipe || recipe.streams.some(s=>s.mixed)) return [];
  const inputs=recipe.streams.filter(s=>s.input && !s.fluid && s.rate>0);
  if (inputs.length<2) return [];
  const half=plan.equipment("belt")[0]?.speed*240;
  return inputs.filter(s=>recipeMachineRate(recipe,s)*count<half).map(s=>s.name);
}

function buildRequiredBeltRow(plan,id,direction,count,names) {
  // Обычный стык оставляет остальные линии и жидкостные подключения
  // на своих местах. Для нескольких пар нужен синтез всей ячейки.
  if (names.length<4) for (const [i,left] of names.entries()) for (const right of names.slice(i+1)) {
    try {
      return buildSharedBeltColumn(plan,id,direction,count,{ingredients:[left,right]});
    } catch (error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
    }
  }
  for (const row of synthesizeCellRows(plan,id,4,[],count))
    if (row.direction===direction) return row;
  const recipe=plan.recipes.get(id);
  if (count===Math.ceil(recipe.machines/recipe.lanes) && recipe.streams.some(s=>
      !s.input && names.includes(s.name))) {
    for (const row of edaCycleRows(plan,id))
      if (row.direction===direction) return row;
  }
  throw new RowGeometryConflict("Не удалось объединить входы в пары на общей ленте: "+id+
    " ("+count+" маш. в ряду, пар: "+Math.floor(names.length/2)+").");
}

// Считаем фактические пары у каждой машины. Несколько рук одной ленты
// не увеличивают число пар. Прямая передача не занимает полосу.
function validateRequiredBeltPairs(scene,plan,transfers,errors) {
  if (!plan.eda || !plan.policy?.compactBlocks || !scenarioEnabled(plan,"shared-belt")) return;
  const rows=new Map(),hands=new Map();
  for (const e of scene.entities) if (e.kind==="machine") {
    const key=JSON.stringify([e.block,e.recipe,e.column]);
    if (!rows.has(key)) rows.set(key,[]);
    rows.get(key).push(e);
    hands.set(e,[]);
  }
  for (const {machine,arm} of transfers) if (arm.input || arm.direct) hands.get(machine)?.push(arm);
  for (const row of rows.values()) {
    const id=row[0].recipe,names=requiredBeltInputs(plan,plan.recipes.get(id),row.length);
    if (names.length<2) continue;
    for (const machine of row) {
      const inputs=hands.get(machine),eligible=new Set(names);
      for (const arm of inputs) if (arm.direct) eligible.delete(arm.resource);
      const required=Math.floor(eligible.size/2);
      for (const {pickupItems:p} of inputs) if (p && p.left!==p.right &&
          eligible.has(p.left) && eligible.has(p.right)) {
        eligible.delete(p.left);
        eligible.delete(p.right);
      }
      if (eligible.size>=2) errors.add("Нужно объединить входы на общей ленте: "+id+
        " ("+row.length+" маш. в ряду, пар: "+required+").");
    }
  }
}

function sharedBeltPairs(plan,id) {
  if (!scenarioEnabled(plan,"shared-belt")) return [];
  const inputs=plan.recipes.get(id).streams.filter(s=>s.input && !s.fluid);
  return inputs.flatMap((left,i)=>inputs.slice(i+1).map(right=>[left,right]));
}

function sameIngredients(names,other) {
  return names?.length===other.length && other.every((name,i)=>name===names[i]);
}

// Порядок в плане произвольный. Физические стороны храним вместе с парой.
function matchesBeltPair(names,ingredients) {
  return sameIngredients(names,ingredients) || sameIngredients(names,[ingredients[1],ingredients[0]]);
}

function* sharedBeltRowVariants(plan,id,count,options={}) {
  // Этот генератор строит только одну пару. Несколько пар подбирает синтез.
  const required=requiredBeltInputs(plan,plan.recipes.get(id),count);
  if (required.length>=4) return;
  const variants=[];
  for (const pair of sharedBeltPairs(plan,id)) {
    const ingredients=pair.map(s=>s.name);
    if (required.length>=2 && !ingredients.every(name=>required.includes(name))) continue;
    if (options.ingredients && !matchesBeltPair(options.ingredients,ingredients)) continue;
    try {
      for (const row of orientationVariants(plan,id,d=>buildSharedBeltColumn(plan,id,d,count,{...options,ingredients})))
        if (!row.errors.length) variants.push({row,metrics:scenarioMetrics(row,plan)});
    } catch(error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
    }
  }
  variants.sort((a,b)=>compareScenarioMetrics(a.metrics,b.metrics,plan));
  for (const {row} of variants) yield row;
}

// Для обоих предметов действует одна скорость забора. Ограничения
// размера пачки и концевого поворота проверяются для каждого предмета.
function mixedPickupRate(plan,arm,belt,streams,side) {
  const profiles=streams.map(s=>measuredInserterRate(plan,arm,belt,s,side));
  if (profiles.some(p=>!p)) return null;
  const slowest=profiles.reduce((a,b)=>a.rate<=b.rate?a:b);
  const result={...slowest,mixed:true};
  if (profiles.every(p=>p.researchRates)) {
    result.researchRates=profiles[0].researchRates.flatMap(sample=>{
      const matching=profiles.map(p=>p.researchRates.find(s=>s.level===sample.level));
      if (matching.some(s=>!s)) return [];
      return [{...sample,rate:Math.min(...matching.map(s=>s.rate))}];
    });
    if (!result.researchRates.length) return null;
    result.rate=Math.max(...result.researchRates.map(s=>s.rate));
    if (plan.inserterResearchLevel!==undefined)
      result.rate=result.researchRates.find(s=>s.level===plan.inserterResearchLevel)?.rate;
    if (!result.rate) return null;
  }
  return result;
}

function buildSharedBeltColumn(plan,id,direction,count,options={}) {
  const recipe=plan.recipes.get(id),pairInputs=sharedBeltPairs(plan,id).find(pair=>
    !options.ingredients || matchesBeltPair(options.ingredients,pair.map(s=>s.name)));
  const belt=plan.equipment("belt")[0];
  if (!pairInputs || !belt || pairInputs.some(s=>s.rate*count>belt.speed*240+1e-8))
    throw new RowGeometryConflict("Поток ингредиента превышает ёмкость полосы или рецепт не подходит.");
  const [left,right]=pairInputs.slice().sort((a,b)=>a.name<b.name?-1:1);
  const combined={...left,rate:left.rate+right.rate,mixed:[left,right]};
  const planning={...plan,recipes:new Map(plan.recipes)};
  planning.recipes.set(id,{...recipe,streams:recipe.streams.filter(s=>s!==right).map(s=>s===left?combined:s)});
  const template=buildOrientedColumn(planning,id,direction,count);
  return selectMixedTemplate(template,plan,id,count,scene=>attachMixedInputs(scene,plan,count,combined,options));
}

function attachMixedInputs(scene,plan,count,combined,options={},partial=false) {
    const [left,right]=combined.mixed,key=left.name,belt=plan.equipment("belt")[0];
    const i=scene.ports.findIndex(p=>p.input && p.name===key);
    if (i<0) return null;
    const port=scene.ports[i],{x,y}=port;
    if (scene.ports.some((p,j)=>j!==i && p.input && Math.abs(p.x-x)===1)) return null;
    const laneItems={left:left.name,right:right.name};
    const share=left.rate/combined.rate;
    // При возврате у входа и выхода одинаковое имя. Меняем только
    // подводку, достижимую от выбранного входного порта.
    const entities=scene.entities.filter(e=>!((e.kind==="loader" && e.mode==="output" || e.kind==="source") &&
      e.resource===key && e.x===x));
    const track=e=>(e.kind==="belt" || plan.eda && e.kind==="beltTunnel" && e.widgetBelt) && e.resource===key;
    let trunk;
    if (scene.ports.some(p=>!p.input && p.name===key)) {
      const {tiles,links}=buildConnectivity(entities,{prototypes:plan.entities});
      trunk=[...reachableLogistics([tiles.get(routeKey(x,y))],links,track)];
      if (trunk.some(e=>e.x!==x)) return null;
    } else trunk=entities.filter(e=>track(e) && e.x===x);
    trunk.sort((a,b)=>b.y-a.y);
    const arms=entities.filter(e=>e.kind==="arm" && e.input && e.resource===key);
    const load={left:left.rate*count,right:right.rate*count};
    const put=(name,kind,x,y,props)=>entities.push({name,kind,x,y,w:1,h:1,position:{x,y},...props});
    const central=segment=>({...segment,laneItems,resource:undefined});
    const edited=new Map();
    for (const segment of trunk) {
      edited.set(segment,{...central(segment),lanes:{...load}});
      for (const arm of arms.filter(a=>Math.floor(a.pickup[1]+.5)===segment.y)) {
        const rates={left:arm.rate*share,right:arm.rate*(1-share)};
        edited.set(arm,{...arm,resource:undefined,pickupItems:laneItems,pickupRates:rates});
        load.left=Math.max(0,load.left-rates.left);
        load.right=Math.max(0,load.right-rates.right);
      }
    }
    // Виджет «Два твердых ресурса на один белт»: два боковых входа
    // подают на противоположные полосы центрального тайла.
    put(belt.name,"belt",x,y+1,{direction:0,...central({lanes:{left:left.rate*count,right:right.rate*count},laneLimit:belt.speed*240})});
    const ports=[],lines=[];
    const branches=plan.widgets?.sharedBelt?.branches ||
      [{side:"left",dx:-1,direction:4},{side:"right",dx:1,direction:12}];
    for (const {side,dx,direction} of branches) {
      const stream=side==="left"?left:right;
      const rate=stream.rate*count,line={name:stream.name,input:true,rate,laneLimit:belt.speed*240,
        lanes:{left:rate/2,right:rate/2}};
      put(belt.name,"belt",x+dx,y+1,{direction,resource:stream.name,lanes:line.lanes,laneLimit:line.laneLimit,sideLoad:side});
      ports.push({...port,x:x+dx,y:y+1,name:stream.name});lines.push(line);
    }
    attachTestEndpoints(plan,ports,put);
    const result={...scene,entities:entities.map(e=>edited.get(e) || e),
      ports:scene.ports.flatMap((p,j)=>j===i?ports:[p]),
      lines:scene.lines.flatMap((l,j)=>j===i?lines:[l]),
      sharedBelt:{...options,ingredients:[left.name,right.name]}};
    result.errors=validateScene(result,plan,{partialInputs:partial});
    const bounds=blockBounds(result.entities);
    result.width=bounds.width;result.height=bounds.height;
    return result;
  }
function selectMixedTemplate(template,plan,id,count,mix) {
  const recipe=plan.recipes.get(id);
  // Одна рука на поток и машину — нижняя граница, два входа считаются одним.
  const minimum=count*(recipe.streams.filter(s=>!s.fluid).length-1);
  let best;
  for (const candidate of scenarioVariants([template],16)) {
    const scene=mix(candidate);
    if (!scene || scene.errors.length) continue;
    const metrics=scenarioMetrics(scene,plan);
    if (!best || compareScenarioMetrics(metrics,best.metrics,plan)<0) best={scene,metrics};
    if (metrics.manipulators===minimum && !customPriorities(plan)) break;
  }
  if (best) return best.scene;
  throw new RowGeometryConflict("В ряду нет места для стыка двух входов общей ленты.");
}

const sharedBeltScenario={
  applies:({plan})=>[...plan.recipes.keys()].some(id=>sharedBeltPairs(plan,id).length),
  parametersFor:rows=>({ingredientPairs:rows.flatMap(({scene})=>scene.ingredientPairs ||
    (scene.sharedBelt?[scene.sharedBelt.ingredients]:[]))}),
  *build({plan,parameters,limit}) {
    let supported=false;
    const sources=[...plan.recipes.values()].map(r=>{
      const count=Math.ceil(Math.ceil(r.machines)/r.lanes);
      const rows=sharedBeltRowVariants(scenarioRowPlan(plan,r.recipe),r.recipe,count,parameters);
      const first=rows.next();
      if (first.done) {
        if (requiredBeltInputs(plan,r,count).length>=2) supported=true;
        return [r.recipe,scenarioRows(plan,r.recipe,limit)];
      }
      supported=true;
      return [r.recipe,(function*(){yield first.value;yield* rows})()];
    });
    if (!supported) throw new RowGeometryConflict("Нет ряда с подходящим потоком, геометрией и профилем манипулятора.");
    yield* recipeScenarioVariants(sources,(_,rows)=>rows);
  }
};

