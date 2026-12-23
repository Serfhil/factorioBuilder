"use strict";

// Объединяем способы подключения на уровне отдельного рецепта. Каталог
// живёт ровно один проход: профили, виджеты и исследования уже зафиксированы.
function* edaCellCombinations(plan,network,limit) {
  const catalogs=[];
  const difficult=network.blocks.slice().sort((a,b)=>b.ports.length-a.ports.length);
  const failures=[];
  for (const block of difficult) {
    const {id,rows,machines}=block,local=scenarioRowPlan(plan,id);
    const count=Math.ceil(machines/rows),variants=[],keys=new Set(),reasons=[];
    function collect(generate) {
      try {
        let tried=0;
        for (const row of generate()) {
          if (!row.errors.length) {
            const key=layoutKey(row);
            if (!keys.has(key)) {
              keys.add(key);
              variants.push({row,metrics:scenarioMetrics(row,plan)});
            }
          }
          if (++tried>=limit) break;
        }
      } catch(error) {
        if (!(error instanceof RowGeometryConflict || error.cause instanceof RowGeometryConflict)) throw error;
        reasons.push(error.message);
      }
    }
    collect(()=>synthesizeCellRows(plan,id,limit,block.channels?.pairs));
    for (const mode of ["end-output","mixed-output"])
      if (scenarioEnabled(plan,mode)) collect(()=>productRows(local,id,mode));
    if (block.sharedPairs.length) collect(()=>sharedBeltRowVariants(local,id,count));
    collect(()=>scenarioRows(plan,id,limit));
    if (!variants.length) collect(()=>widgetSideColumnVariants(plan,id));
    const products=block.ports.filter(p=>!p.input && !p.fluid);
    const returns=products.some(p=>block.ports.some(q=>q.input && q.name===p.name));
    // Базовый ряд может уже содержать обязательную пару с возвратом.
    // Сохраняем и второй выход к периметру для общей трассировки.
    if (returns && (!variants.length || variants.some(v=>v.row.cycleRow))) collect(()=>edaCycleRows(plan,id,limit));
    if (!returns && (!variants.length || products.length>=3)) collect(()=>edaMultiRows(plan,id,limit));
    if (!variants.length) collect(()=>edaHighRateRows(plan,id,limit));
    if (!variants.length) {
      const loads=block.ports.filter(p=>!p.fluid).map(p=>
        p.name+" "+Number(p.perMachine.toPrecision(4))+"/с"+(p.hands?" (рук ≥ "+p.hands+")":""));
      failures.push(id+" · "+count+" маш. в ряду · "+(reasons[0] || "Нет допустимого подключения.")+
        (loads.length?" Нагрузка на машину — "+loads.join(", "):""));
      if (failures.length>=3) break;
      continue;
    }
    variants.sort((a,b)=>compareScenarioMetrics(a.metrics,b.metrics,plan));
    // Альтернативный выход на периметр важнее ещё одного поворота
    // тесного ряда, когда все торцевые подключения оказываются рядом.
    const side=variants.findIndex(v=>v.row.sideCorridors);
    if (side>1 && limit>1) variants.splice(1,0,...variants.splice(side,1));
    catalogs.push({id,variants});
  }
  if (failures.length) throw new RowGeometryConflict(failures.join("\n"));
  // По одной ячейке каждого рецепта. Дополнительные ветви меняют прежде
  // всего доступ к портам самых многосвязных рецептов.
  const order=new Map([...plan.recipes.keys()].map((id,i)=>[id,i]));
  const combination=indices=>catalogs.map(({id,variants},i)=>({id,scene:variants[indices.get(i) || 0].row}))
    .sort((a,b)=>order.get(a.id)-order.get(b.id));
  yield combination(new Map());
  const alternatives=catalogs.flatMap(({variants},i)=>variants.length>1?[i]:[]);
  if (alternatives.length>1) yield combination(new Map(alternatives.map(i=>[i,1])));
  for (let n=1;n<=limit;n++) for (const i of alternatives)
    if (catalogs[i].variants.length>n) yield combination(new Map([[i,n]]));
}

// Сравниваем два кратчайших коридора для каждого внутреннего потока.
// Временная перегрузка допустима только при оценке размещения. Подземный
// обход возможен не везде, поэтому занятый тайл — штраф, не запрет.
function edaCongestion(layout,useGraph=true) {
  const tiles=indexTiles(layout.entities);
  const ports=layout.ports.map((p,i)=>({...p,line:layout.lines[i],remaining:layout.lines[i].rate,
    edges:[],level:layout.blocks.find(b=>b.id===p.block).level}));
  const edges=allocateRoutes(ports).filter(e=>e.from && e.to);
  const demand=new Map(),conflicts=new Map();
  const access=p=>{
    const [dx,dy]=routeDirs[portOutward(p)/4];
    return [p.x+dx,p.y+dy];
  };
  let penalty=0,wire=0;
  for (const {from,to} of edges) {
    const [x,y]=access(from),[u,v]=access(to);
    function corridor(horizontal) {
      let cx=x,cy=y,cost=0;
      const keys=[];
      for (;;) {
        const key=routeKey(cx,cy);
        keys.push(key);
        cost+=(tiles.has(key)?3:0)+4*(demand.get(key) || 0);
        if (cx===u && cy===v) break;
        if (cx!==u && (horizontal || cy===v)) cx+=Math.sign(u-cx);
        else cy+=Math.sign(v-cy);
      }
      return {cost,keys};
    }
    const a=corridor(true),b=corridor(false),best=a.cost<=b.cost?a:b;
    for (const k of best.keys) demand.set(k,(demand.get(k)||0)+1);
    wire+=best.keys.length;
    penalty+=best.cost;
    for (const id of [from.block,to.block]) conflicts.set(id,(conflicts.get(id)||0)+best.cost);
  }
  // До расстановки развилок учитываем только межблочные ленты.
  // Непроходимость на грубой сетке не исключает допустимую геометрию.
  let overflow=0,unrouted=0;
  if (useGraph && layout.blocks.length>1) {
    const point=p=>{const [x,y]=access(p);return {x,y}};
    const requests=edges.filter(e=>!e.fluid && e.from.block!==e.to.block)
      .map(e=>({start:point(e.from),finish:point(e.to)}));
    if (requests.length) {
      const b=blockBounds(layout.entities);
      const graph=channelGuides(layout,requests,
        {left:b.left-3,right:b.right+3,top:b.top-3,bottom:b.bottom+3},3);
      overflow=graph.overflow;unrouted=graph.unrouted;
      penalty+=4*overflow+3*unrouted;
    }
  }
  return {penalty,wire,overflow,unrouted,score:layout.width*layout.height+wire+penalty*3,conflicts};
}

function* edaPlacements({plan,previous,network,limit}) {
  const choices=new Map(previous.map(e=>[e.id,e.scene]));
  const options={placement:network.placement,alignPorts:true,commonInputs:true};
  const trials=[];
  function trial(turn,recipe) {
    try {
      const layout=buildFactoryLayout(plan,choices,{...options,turn,recipe});
      if (layout.errors.length) return;
      const estimate=edaCongestion(workingLayout(layout,plan),scenarioEnabled(plan,"global-routing"));
      trials.push({layout,estimate});
    } catch (e) {
      if (!/поворот|покрытием маяками|связност/.test(e.message)) throw e;
    }
  }
  trial();
  const conflicts=trials[0]?.estimate.conflicts;
  const ordered=network.blocks.slice().sort((a,b)=>(conflicts?.get(b.id)||0)-(conflicts?.get(a.id)||0)
    || b.connections-a.connections);
  if (scenarioEnabled(plan,"rotate")) for (const {id} of ordered.slice(0,limit))
    for (const turn of [90,270,180]) trial(turn,id);
  trials.sort((a,b)=>a.estimate.score-b.estimate.score);
  for (const {layout,estimate} of trials) {
    layout.edaEstimate={congestion:estimate.penalty,distance:estimate.wire,
      overflow:estimate.overflow,unrouted:estimate.unrouted};
    yield layout;
  }
}

// Не меняем сеть, план или профиль, откатываем только пробную трассировку.
// Следующий проход начинает с заблокированной линии и учитывает занятые
// участки предыдущего. Для нового размещения история начинается заново.
function* negotiatedRoutes({plan,previous,limit}) {
  const working=workingLayout(previous,plan);
  for (const result of edaOutputChannels(plan,working)) {
    yield result;
    return;
  }
  let last;
  if (working.blocks.length>1 && working.ports.some(p=>p.input && !p.fluid &&
      working.ports.some(q=>!q.input && p.block===q.block && q.name===p.name))) {
    // Замыкаем возврат в своём ряду до распределения между блоками.
    // Поперечные проходы для встречных ветвей растут вместе с сетью.
    const depth=Math.ceil(Math.sqrt(working.ports.length));
    for (let pass=0;pass<limit;pass++) {
      const state={localFirst:true,priority:new Map(),history:new Map(),iteration:0,
        margin:depth+1+pass*2,pipeAccess:1};
      try {
        const result=routePackedFactory(plan,working,true,undefined,state);
        if (result.errors.length) continue;
        result.edaRouting={gap:0,iteration:pass,history:0};
        workingStages.set(result,working);
        yield result;
        return;
      } catch (e) {
        if (!(e instanceof FactoryRouteConflict)) throw e;
        last=e;
        if (!state.failed) break;
      }
    }
  }
  for (let pass=0;pass<Math.min(limit+1,4);pass++) {
    // На широкой границе соседним делителям нужны разные поперечные проходы.
    const gap=pass*(working.ports.length>32?4:1);
    const layout=pass===0 || working.blocks.length===1?working:repackWorkingLayout(plan,working,gap);
    if (!layout) continue;
    const state={history:new Map(),priority:new Map(),iteration:0,margin:1+pass*2};
    for (let i=0;i<=Math.min(4,limit);i++) {
      state.iteration=i;
      try {
        const result=routePackedFactory(plan,layout,false,undefined,state);
        if (result.errors.length) {last=new FactoryRouteConflict(result.errors[0],[]);break}
        if (validateAreaLimit(result)) yield* edaInputChannels(plan,layout);
        result.edaRouting={gap:working.blocks.length===1?0:gap,iteration:i,history:state.history.size};
        workingStages.set(result,layout);
        yield result;
        return;
      } catch (error) {
        if (!(error instanceof FactoryRouteConflict)) throw error;
        last=error;
        if (!state.failed) break;
        state.priority.set(state.failed,i+1);
        state.failed=undefined;
      }
    }
    if (working.reservations?.length || working.backbone || working.packingOptions?.direct) break;
  }
  for (const result of edaInputChannels(plan,working)) {
    yield result;
    return;
  }
  if (last) throw last;
}

// Новый проход меняет размещение блоков. При закреплённой вручную
// компоновке сохраняем исходное расположение и резерв под опоры.
function* recoveryRoutes({plan,previous,limit,network},remote) {
  const working=workingLayout(previous,plan);
  let last;
  const aligned=!!working.packingOptions?.alignRows;
  const movable=(network || aligned) && working.blocks.length>1;
  const cycle=working.ports.some(p=>p.input && !p.fluid &&
    working.ports.some(q=>!q.input && !q.fluid && p.block===q.block && p.name===q.name));
  for (let pass=0;pass<(movable?Math.min(4,limit):1);pass++) {
    // На широкой границе сначала оставляем две полосы под повороты
    // с обеих сторон. После переупаковки конфликты относятся к другим
    // проходам, поэтому не переносим приоритеты предыдущей геометрии.
    const wide=remote && working.ports.length>64;
    // При фиксированных осях один тайл меняет доступ к устьям тоннелей.
    // Проверяем промежуточную ширину, прежде чем расширять весь проход.
    const extra=aligned ? (pass<2?pass:4*(pass-1)) : 4*(wide && pass<2?1-pass:pass);
    const gap=movable?8+extra:0;
    const layout=gap?repackWorkingLayout(plan,working,gap):working;
    if (!layout) continue;
    const localFirst=cycle && pass===0;
    const state={portAccess:!remote,remote,localFirst,priority:new Map(),history:new Map(),iteration:0,
      pipeAccess:remote && movable?2:0,margin:remote?(working.blocks.length===1?5:6):3};
    try {
      const routed=routePackedFactory(plan,layout,localFirst && !remote,undefined,state);
      if (routed.errors.length) {last=new FactoryRouteConflict(routed.errors[0],[]);continue}
      routed.edaRouting={gap,iteration:pass};
      workingStages.set(routed,layout);
      yield routed;
      return;
    } catch (e) {
      if (!(e instanceof FactoryRouteConflict)) throw e;
      last=e;
    }
  }
  if (last) throw last;
}

function negotiateOrder(queue,groups,state,context,bounds) {
  const {history,priority,iteration}=state;
  context.history=history;
  const rank=name=>priority.get(name) || 0;
  if (iteration%2) {queue.reverse();groups.reverse()}
  groups.sort((a,b)=>rank(b[0].name)-rank(a[0].name));
  queue.sort((a,b)=>rank(b.name)-rank(a.name));
  for (const edge of queue) {
    try {traceRoute(edge,bounds,context)}
    catch (error) {
      state.failed=edge.name;
      // Штраф только на уже проложенных участках в коридоре отказа.
      // На следующем проходе их можно обойти, в том числе под землёй.
      const {start,finish}=edge;
      for (const other of queue) for (const [x,y] of other.path || []) {
        if (x<Math.min(start.x,finish.x)-1 || x>Math.max(start.x,finish.x)+1 ||
            y<Math.min(start.y,finish.y)-1 || y>Math.max(start.y,finish.y)+1) continue;
        const key=routeKey(x,y);
        history.set(key,(history.get(key)||0)+2);
      }
      throw error;
    }
  }
}

function edaStrategies(network,step,scenarios) {
  const original=networkStrategies(network,step,scenarios);
  if (step===1) return [{id:"synthesis",title:"Синтез подключений",
    build:({plan,limit})=>edaCellCombinations(plan,network,limit)},...original];
  if (step===2 && network.blocks.some(b=>b.channels?.adjacent.length))
    return [...original,{id:"shared-columns",title:"Общая линия между рядами",build:edaSharedColumns}];
  if (step===3 && network.blocks.length>1 && scenarios.some(s=>s.id==="network"))
    return [{id:"congestion",title:"Размещение по загрузке проходов",build:edaPlacements,
      parametersFor:l=>({...l.edaEstimate,recipe:l.packingOptions.recipe})},...original];
  if (step===4 && scenarios.some(s=>s.id==="flexible")) {
    const retry={id:"negotiate",title:"Перепрокладка конфликтующих линий",
      build:negotiatedRoutes,previousStage:value=>workingStages.get(value),
      parametersFor:s=>s.edaRouting};
    return network.blocks.length>1?[...original,retry]:[original[0],retry,...original.slice(1)];
  }
  return original;
}
