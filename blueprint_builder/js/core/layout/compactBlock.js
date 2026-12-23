"use strict";

// Пометка для моделей. Эксперимент, кандидат на постоянную часть алгоритма.
// Блок получает настоящие порты до компоновки. Снятие сундуков на шаге 4
// должно сохранить всю разводку за этими портами.
function trimBlockBelts(plan,scene,returns) {
  const movable=p=>!p.fluid && !returns.has(p.name);
  const solid=scene.ports.filter(movable);
  const {ports:short,entities}=workingLayout({...scene,ports:solid,blocks:[]},plan);
  let index=0;
  const ports=scene.ports.map(p=>movable(p)?short[index++]:p);
  const tiles=indexTiles(entities),protectedTiles=new Set();
  for (const e of entities) for (const point of [e.pickup,e.drop])
    if (point) protectedTiles.add(tileKey(point));
  const removed=new Set();
  // При единственной точке забора загрузчик может подавать прямо на
  // повёрнутый к руке конец ленты. За рабочим тайлом запас не нужен.
  for (const p of short) if (p.input) {
    const key=routeKey(p.x,p.y),e=tiles.get(key),next=tiles.get(routeKey(p.x,p.y-1));
    if (e?.kind==="belt" && e.direction===0 && e.resource===p.name && !protectedTiles.has(key) &&
        next?.kind==="belt" && next.resource===p.name && next.endFeedDirection===0) {
      removed.add(e);
      p.y--;
    }
  }
  // У общей ленты два порта перемещаются одновременно с местом слияния.
  // Останавливаемся перед первой рукой, препятствием или сменой нагрузки.
  for (const join of entities.filter(e=>e.laneItems && e.kind==="belt" && e.direction===0)) {
    const pair=short.filter(p=>p.input && p.y===join.y && Math.abs(p.x-join.x)===1 &&
      tiles.get(routeKey(p.x,p.y))?.sideLoad);
    if (pair.length!==2) continue;
    const sides=pair.map(p=>tiles.get(routeKey(p.x,p.y)));
    for (let y=join.y;;y--) {
      const key=routeKey(join.x,y),next=tiles.get(routeKey(join.x,y-1));
      if (protectedTiles.has(key) || next?.kind!=="belt" || next.direction!==0 ||
          !beltSides.every(s=>next.laneItems?.[s]===join.laneItems[s] && sameFlowRate(next.lanes[s],join.lanes[s])) ||
          pair.some(p=>tiles.has(routeKey(p.x,y-1)))) break;
      removed.add(tiles.get(key));
      for (const [i,p] of pair.entries()) {
        tiles.delete(routeKey(p.x,p.y));
        p.y--;
        sides[i].y=p.y;
        sides[i].position={x:p.x,y:p.y};
        tiles.set(routeKey(p.x,p.y),sides[i]);
      }
    }
  }
  const tracks=entities.filter(e=>!removed.has(e));
  attachTestEndpoints(plan,ports,(name,kind,x,y,props)=>
    tracks.push({name,kind,x,y,w:1,h:1,position:{x,y},...props}));
  return {...scene,ports,entities:tracks};
}

function validateBlockBelts(scene,plan,network,transfers,errors) {
  const flows=new Map();
  for (const [i,p] of scene.ports.entries()) {
    if (p.fluid) continue;
    const end=network.tiles.get(routeKey(p.x,p.y)),line=scene.lines[i];
    const [dx,dy]=routeDirs[portOutward(p)/4];
    const loader=network.tiles.get(routeKey(p.x+dx,p.y+dy));
    const limit=240*Math.min(plan.equipment("belt")[0].speed,plan.entities[p.loader]?.speed);
    if (loader?.kind!=="loader" || line?.name!==p.name || end?.resource!==p.name ||
        !beltSides.every(s=>line.lanes?.[s]<=limit+flowTolerance && sameFlowRate(line.lanes[s],end.lanes?.[s])))
      errors.add("Неверное подключение блока: "+p.name);
    else flows.set(loader,line.lanes);
  }
  validateBeltFlows(scene,network,transfers,flows,errors);
}

// Одна и та же проверка нужна на прямом вводе и после разделителя.
// У торцевого забора нет дальней стороны. Единственная рука в конце
// ленты забирает весь остаток, в том числе с неравномерно загруженных полос.
function assignInputPickup(plan,arm,belt,lanes) {
  if (plan.eda && arm.cellAxial) {
    if (!sameFlowRate(arm.rate,lanes.left+lanes.right))
      throw new FactoryRouteConflict("Поток торцевого забора не совпадает с линией: "+arm.resource,[arm.block]);
    arm.pickupRates={...lanes};
    lanes.left=lanes.right=0;
    return;
  }
  const far=farLane(arm,belt),near=far==="left"?"right":"left";
  const take=Math.min(lanes[near],arm.rate);
  arm.pickupRates={[near]:take,[far]:arm.rate-take};
  lanes[near]-=take;
  lanes[far]=Math.max(0,lanes[far]-arm.rate+take);
}

// Реальный поставщик может нагружать только одну полосу. До боковой
// загрузки разделители сохраняют стороны, после неё состав общей ленты
// определяется местом стыка и от долей поставщика уже не зависит.
function distributeBlockInput(p,entities,plan) {
  const {tiles,links}=buildConnectivity(entities,{prototypes:plan.entities});
  const first=tiles.get(routeKey(p.x,p.y)),queue=[[first,p.line.lanes]],seen=new Set();
  if (beltSides.every(s=>sameFlowRate(first.lanes[s],p.line.lanes[s]))) return;
  const pickups=new Map();
  for (const arm of entities) if (arm.kind==="arm" && arm.input && arm.resource===p.name && arm.block===p.block) {
    const track=tiles.get(tileKey(arm.pickup));
    if (!pickups.has(track)) pickups.set(track,[]);
    pickups.get(track).push(arm);
  }
  for (const [e,flow] of queue) {
    if (seen.has(e)) continue;
    seen.add(e);
    const lanes={...flow};
    e.lanes={...lanes};
    for (const arm of pickups.get(e) || []) assignInputPickup(plan,arm,e,lanes);
    const next=[...links.get(e)].filter(n=>n.block===p.block && n.resource===p.name && isConveyor(n));
    if (e.kind!=="splitter") {
      for (const n of next) queue.push([n,lanes]);
      continue;
    }
    const total=lanes.left+lanes.right;
    for (const n of next) {
      if (!n.lanes || !total) throw new FactoryRouteConflict("Не определена нагрузка ветви: "+p.name,[p.block]);
      const rate=n.lanes.left+n.lanes.right;
      queue.push([n,{left:lanes.left*rate/total,right:lanes.right*rate/total}]);
    }
  }
}

// После проверки отдельных трасс их ленты и разделители становятся частью
// блока. Один физический загрузчик задаёт один порт с суммой потоков ветвей.
function blockFromRoutes(plan,original,routed) {
  const entities=routed.entities.map(({block,routed,...e})=>e);
  const tiles=indexTiles(entities),ports=[],lines=[];
  // В каскаде одна трасса может пройти через обе клетки разделителя.
  for (const r of routed.routes) {
    if (r.fluid) continue;
    const path=new Set(r.path.map(pt=>tiles.get(tileKey(pt))));
    for (const part of path) if (part?.kind==="splitter") {
      part.lanes??=emptyLanes();
      for (const side of beltSides) part.lanes[side]+=r.lanes[side];
    }
  }
  for (const loader of entities.filter(e=>e.kind==="loader" || isTerminal(e) && e.fluid)) {
    const input=loader.fluid?loader.kind==="source":loader.mode==="output",name=loader.resource;
    const x=loader.x,y=loader.y+(input?-1:1),end=tiles.get(routeKey(x,y));
    if (!end || end.resource!==name) return;
    const lanes=emptyLanes(),columns=new Set();
    let rate=0;
    for (const r of routed.routes) {
      const anchor=input?r.startAnchor:r.finishAnchor;
      if (anchor.x!==loader.x || anchor.y!==loader.y) continue;
      const point=input?r.toPort:r.fromPort;
      const p=routed.ports.find(p=>p.x===point.x && p.y===point.y);
      for (const c of p.columns || []) columns.add(c);
      rate+=r.rate;
      if (!r.fluid) for (const s of beltSides) lanes[s]+=r.lanes[s];
    }
    if (!rate) return;
    const group={input,name,columns:[...columns].sort((a,b)=>a-b)};
    if (loader.fluid) {
      ports.push({...group,x,y,fluid:true});
      lines.push({...group,rate,fluid:true});
      continue;
    }
    const laneLimit=240*Math.min(plan.equipment("belt")[0].speed,plan.entities[loader.name].speed);
    if (end.kind==="splitter") end.lanes=lanes;
    if (end.kind==="splitter" || input && original.doubleMix) end.blockJunction=true;
    ports.push({...group,x,y,loader:loader.name});
    lines.push({...group,rate,lanes,laneLimit});
  }
  return {...original,entities,ports,lines};
}

function compactRecipeBlock(plan,id,scene) {
  if (!plan.eda || !plan.policy?.compactBlocks || scene.compactBlock || scene.errors.length ||
      !scene.ports.some(p=>!p.fluid) || scene.ports.some(p=>p.outward!==undefined || p.connected)) return scene;
  // Кэш ограничен одним поиском. Сохраняем только данные, без итератора
  // продолжений конкретной ветви и без общих изменяемых ссылок.
  if (!plan.blockCache) return searchCompactBlock(plan,id,scene);
  const key=JSON.stringify([id,plan.assignmentBudget,plan.beaconSearchBudget,!!plan.preserveRowSpacing,plan.throughResource,scene]);
  if (plan.blockCache.has(key)) return copyScenarioData(plan.blockCache.get(key));
  const result=searchCompactBlock(plan,id,scene);
  plan.blockCache.set(key,copyScenarioData(result));
  return result;
}

// У двух соседних поворотов можно продолжить одну ветвь прямо до другой.
// Встречные боковые входы загружают каждый свою полосу, независимо от
// того, какая полоса была занята до поворота. Стыкуем до трассировки.
function joinFacingOutputs(plan,scene) {
  if (!scenarioEnabled(plan,"lane-shift")) return;
  const outputs=new Map();
  for (const [i,p] of scene.ports.entries()) if (!p.input && !p.fluid)
    outputs.set(routeKey(p.x,p.y),i);
  const pairs=[];
  for (const i of outputs.values()) {
    const a=scene.ports[i],j=outputs.get(routeKey(a.x+1,a.y)),b=scene.ports[j];
    if (b && a.name===b.name && a.loader===b.loader) pairs.push([i,j]);
  }
  if (!pairs.length) return;
  const {tiles,reverse}=buildConnectivity(scene.entities,{prototypes:plan.entities});
  const ends=new Map(),removed=new Set(),ports=scene.ports.slice(),lines=scene.lines.slice();
  function turn(p,direction) {
    const end=tiles.get(routeKey(p.x,p.y));
    if (end?.kind!=="belt" || end.direction!==0 || end.laneItems || end.resource!==p.name) return;
    const feeds=reverse.get(end);
    if (feeds.size!==1) return;
    const [feed]=feeds;
    if (feed.kind==="belt" && feed.direction===direction && feed.resource===p.name) return end;
  }
  for (const [i,j] of pairs) {
    const a=ports[i],b=ports[j],left=turn(a,4),right=turn(b,12);
    if (!left || !right) continue;
    const laneLimit=Math.min(lines[i].laneLimit,lines[j].laneLimit,
      plan.equipment("belt")[0].speed*240,plan.entities[b.loader].speed*240);
    const lanes={left:lines[i].rate,right:lines[j].rate};
    if (Math.max(lanes.left,lanes.right)>laneLimit+flowTolerance) continue;
    const columns=[...new Set([...(a.columns || []),...(b.columns || [])])].sort((x,y)=>x-y);
    ends.set(left,{...left,direction:4});
    ends.set(right,{...right,lanes});
    removed.add(i);
    ports[j]={...b,columns};
    lines[j]={...lines[j],columns,lanes,laneLimit,rate:lanes.left+lanes.right};
  }
  if (!removed.size) return;
  const keep=(_,i)=>!removed.has(i);
  const entities=scene.entities.filter(e=>!isTerminal(e) && e.kind!=="loader").map(e=>ends.get(e) || e);
  const remaining=ports.filter(keep);
  attachTestEndpoints(plan,remaining,(name,kind,x,y,props)=>
    entities.push({name,kind,x,y,w:1,h:1,position:{x,y},...props}));
  return {...scene,entities,ports:remaining,lines:lines.filter(keep),compactBlock:true};
}

function searchCompactBlock(plan,id,scene) {
  let best=scene,score=scenarioMetrics(scene,plan);
  score.externalPorts=scene.ports.length;
  function consider(candidate) {
    if (!candidate) return;
    candidate.compactBlock=true;
    const metrics=scenarioMetrics(candidate,plan);
    if (compareScenarioMetrics(metrics,score,plan)>=0 || validateScene(candidate,plan).length) return;
    best={...candidate,width:metrics.width,height:metrics.height};
    score=metrics;
  }
  // При возврате в несколько рядов распределение между собственными
  // входами и соседними потребителями выполняет общий трассировщик.
  // До размещения сохраняем подходы к таким портам под разделители.
  const returns=new Set();
  if (scene.columns>1) for (const r of plan.recipes.values()) {
    if (r.lanes<=1) continue;
    const outputs=new Set(r.streams.filter(s=>!s.input && !s.fluid).map(s=>s.name));
    for (const s of r.streams) if (s.input && !s.fluid && outputs.has(s.name)) returns.add(s.name);
  }
  const trimmed=trimBlockBelts(plan,scene,returns);
  consider(trimmed);
  const groups=new Set(scene.ports.map(p=>JSON.stringify([p.input,p.name])));
  if (groups.size===scene.ports.length || scene.ports.some(p=>returns.has(p.name) ||
      scene.ports.some(q=>q.name===p.name && q.input!==p.input)))
    return best;
  // Встречная боковая загрузка сразу даёт два готовых выхода. Если все
  // порты объединены, отдельная разводка четырёх ветвей уже не нужна.
  let source=trimmed;
  for (;;) {
    const previous=best;
    for (const mixed of doubleMixBlocks(plan,source)) {
      // Несколько вложенных стыков растут в глубину. Оставшиеся пары
      // можно развести обычными ветвями, сохранив общие ленты рядов.
      if (source.doubleMix && validateAreaLimit(mixed)) continue;
      consider(mixed);
      if (best!==previous) break;
    }
    if (best===previous) break;
    if (best.ports.length===groups.size) return best;
    source=best;
  }
  const recipe=scenarioRowPlan(plan,id).recipes.get(id);
  const local={...plan,recipes:new Map([[id,{...recipe,machines:scene.count}]])};
  // Общие вводы объединяются до установки маяков. Сохраняем возможность
  // их разместить при сжатии соседних рядов только в этой пробной разводке.
  if (scene.columns>1 && recipe.equipment?.beacon && recipe.equipment.beacon.count!==0)
    local.preserveBeaconAccess=true;
  const tag=e=>({...e,block:id});
  const spacings=scene.ports.filter(p=>p.input).length>=4?[0,1,2]:[0];
  // На широкой границе один сдвиг ввода перестраивает десятки ветвей.
  // Сначала сравниваем зазоры и порядок трассировки с исходными вводами.
  // Уточняем положение разделителей только у победителя этого прохода.
  const wide=best.ports.filter(p=>!p.fluid).length>=12;
  let refine;
  function route(base) {
    const layout={entities:base.entities.filter(e=>!isTerminal(e) && e.kind!=="loader").map(tag),
      ports:base.ports.map(tag),lines:base.lines.map(tag),blocks:[{id}],warnings:[],workingPorts:true};
    for (const gap of [0,1,2]) {
      for (const spacing of spacings) for (const alternate of [false,true]) {
        try {
          const trial={...layout,shareBelts:"network",blockRouting:{gap,spacing,through:plan.throughResource}};
          const inputs=wide?{}:undefined;
          const routed=wide?routePackedOnce(local,trial,alternate,undefined,undefined,inputs):
            routePackedFactory(local,trial,alternate);
          if (routed.errors.length) continue;
          const before=best;
          consider(blockFromRoutes(plan,source,consolidateEdaTerminals(local,routed)));
          if (wide && best!==before) refine=inputs.backtrack?.some(Boolean)?{trial,alternate}:undefined;
        } catch (error) {
          if (!(error instanceof FactoryRouteConflict)) throw error;
        }
      }
      if (best.ports.length===groups.size && (gap || best.width<=scene.width)) break;
    }
  }
  const base=best;
  route(base);
  // Сокращаем параллельные трассы. Если за поворотами пока только
  // стендовые окончания, сохраняем независимые подключения рядов для
  // фабрики, кроме случая, когда стыки сами завершают всю разводку.
  const merged=joinFacingOutputs(plan,source);
  if (merged && merged.ports.length===groups.size) {
    const before=best;
    consider(merged);
    if (best!==before) refine=undefined;
  } else if (merged && best!==base && !validateScene(merged,plan).length) {
    route(merged);
  }
  if (refine) {
    try {
      const routed=routePackedFactory(local,refine.trial,refine.alternate);
      if (!routed.errors.length) consider(blockFromRoutes(plan,source,consolidateEdaTerminals(local,routed)));
    } catch (error) {
      if (!(error instanceof FactoryRouteConflict)) throw error;
    }
  }
  return best;
}
