"use strict";

// Порты одной машины образуют задачу упаковки. Неделимый кандидат
// включает руку, места ленты и доступ к ней до внешней границы ячейки.
function* synthesizeCellRows(plan,id,limit=2,preferred=[],requestedCount) {
  if (!plan.eda) return;
  const local=scenarioRowPlan(plan,id),recipe=local.recipes.get(id);
  const belt=plan.equipment("belt")[0];
  const inputs=recipe.streams.filter(s=>s.input && !s.fluid);
  const outputs=recipe.streams.filter(s=>!s.input && !s.fluid);
  if (!belt || !outputs.length || inputs.length+outputs.length<3) return;
  const loader=belt.family?.find(n=>plan.entities[n]?.category==="loader-1x1");
  if (!loader) return;
  const count=requestedCount ?? Math.ceil(recipe.machines/recipe.lanes);
  if (count!==1) {
    yield* synthesizePairedTracks(local,id,inputs,outputs,belt,count,limit,preferred);
    return;
  }
  if (!scenarioEnabled(plan,"end-output")) return;
  const bare=rowWithStreams(local,id,recipe.streams.filter(s=>s.fluid));
  const capacity=scenarioEnabled(plan,"shared-belt")?belt.speed*240:0;
  const arms=plan.equipment("inserter").filter(a=>a.pickup_position?.[0]===0 && a.pickup_position[1]===-1 &&
    a.insert_position?.[0]===0 && Math.round(a.insert_position[1])===1);
  if (!arms.length) return;
  const candidates=[];
  let templates;
  try {templates=orientationVariants(bare,id,d=>buildOrientedColumn(bare,id,d,1))}
  catch (error) {if (error instanceof RowGeometryConflict) return;throw error}
  for (const template of templates) {
    if (template.errors.length) continue;
    const bounds={nodes:Math.min(10000,1500*limit),attempts:Math.min(64,12*limit)};
    const machine=template.entities.find(e=>e.kind==="machine");
    const cache=new Map();
    const required=Math.floor(requiredBeltInputs(local,recipe,1).length/2);
    // Торцевой ввод трубы и его изоляция сужают место для бокового стыка.
    const allowance=template.ports.some(p=>p.input && p.fluid)?4:6;
    const widen=inputs.length+required>machine.w+allowance;
    const choices=stream=>{
      const key=JSON.stringify(stream.mixed?.map(s=>s.name) || [stream.input,stream.name]);
      if (!cache.has(key)) cache.set(key,cellTerminals(local,stream,outputs.length,arms,belt,loader,machine,widen));
      return cache.get(key);
    };
    const slots=machine.w+2;
    // Фиксируем число пар. Проверка доступности отдельных ресурсов
    // остаётся независимой от порядка перечисления перестановок пар.
    for (let pairs=capacity?Math.min(Math.floor(inputs.length/2),Math.floor((machine.w+2)/3)+2):0;
        pairs>=required && inputs.length-pairs<=slots && bounds.nodes>0;pairs--) {
      const grouped=plannedInputGroups(inputs,capacity,inputs.length-pairs,preferred);
      let attempts=0;
      const shapes=new Set();
      for (const groups of grouped) {
        if (++attempts>16) break;
        if (groups.length!==inputs.length-pairs) continue;
        const domains=outputs.concat(groups).map(choices);
        if (domains.some(list=>!list.length)) continue;
        // Группа одной формы занимает ровно те же места для любой пары
        // с подтверждённой скоростью. Исключаем перестановки одинаковых доменов.
        const shape=groups.map(s=>(s.mixed?2:1)+":"+choices(s)[0].hands).sort().join();
        if (shapes.has(shape)) continue;
        shapes.add(shape);
        const row=completeCell(local,template,domains,bounds);
        if (row) {candidates.push(row);break}
        if (bounds.nodes<=0 || bounds.attempts<=0) break;
      }
      if (candidates.at(-1)?.direction===template.direction || bounds.attempts<=0) break;
    }
  }
  const ranked=candidates.map(row=>({row,metrics:scenarioMetrics(row,local)}));
  ranked.sort((a,b)=>compareScenarioMetrics(a.metrics,b.metrics,plan));
  for (const entry of ranked.slice(0,limit)) yield entry.row;
}

// Две пары ингредиентов можно вести по противоположным сторонам ряда.
// Общая лента проходит прямо и через подземный участок. Извилистый
// обход оставляем отдельному потоку, чтобы стороны не менялись в повороте.
function* synthesizePairedTracks(plan,id,inputs,outputs,belt,count,limit,preferred) {
  const r=plan.recipes.get(id);
  if (!scenarioEnabled(plan,"shared-belt") || !scenarioEnabled(plan,"side-belts-widget") ||
      r.machine.size.h!==3 || r.streams.some(s=>s.fluid) || inputs.length<2 || outputs.length>2) return;
  const widgetSideBelts=plan.widgets?.sideBelts || pairedSideTracks;
  let remaining=limit;
  for (const groups of plannedInputGroups(inputs,belt.speed*240/count,4-outputs.length,preferred)) {
    const pairs=groups.filter(s=>s.mixed);
    if (!pairs.length || pairs.length>2 || groups.length+outputs.length<3) continue;
    const branch=rowWithStreams({...plan,widgetSideBelts},id,groups.concat(outputs));
    let template;
    try { template=buildOrientedColumn(branch,id,0,count) }
    catch(error) {if (error instanceof RowGeometryConflict) continue;throw error}
    for (let row of scenarioVariants([template],32)) {
      if (row.errors.length) continue;
      for (const pair of pairs) {
        const line=row.ports.find(p=>p.name===pair.name && p.input);
        // При возврате вход отделяется обходом графа в attachMixedInputs.
        if (!line || !outputs.some(s=>s.name===line.name) && row.entities.some(e=>e.resource===line.name &&
            (e.kind==="belt" || e.kind==="beltTunnel") && e.x!==line.x)) {row=null;break}
        row=attachMixedInputs(row,plan,count,pair,{},pair!==pairs.at(-1));
        if (!row) break;
      }
      if (!row || row.errors.length) continue;
      const filtered=outputs.length>1;
      const arms=row.entities.filter(e=>e.kind==="arm");
      if (filtered && arms.some(e=>!e.input && !(plan.entities[e.name].filter_count>0))) continue;
      // Проверяем каждую реальную скорость, включая второй ингредиент пары
      // и отражение. Исходный виджет рассчитывает руки до объединения.
      let valid=true;
      const entities=row.entities.map(e=>{
        if (e.kind!=="arm") return e;
        if (!e.input) return filtered?{...e,itemFilter:e.resource}:e;
        if (!e.pickupItems) return e;
        const pair=pairs.find(s=>s.name===e.pickupItems.left);
        const arm={...plan.entities[e.name],name:e.name};
        const side=e.pickup[0]>e.x?"west":"east";
        const measured=mixedPickupRate(plan,arm,belt,pair.mixed,side);
        const mirrorMeasured=mixedPickupRate(plan,arm,belt,pair.mixed,side==="east"?"west":"east");
        if (!measured || !mirrorMeasured || Math.min(measured.rate,mirrorMeasured.rate)+flowTolerance<e.rate) valid=false;
        return {...e,measured,mirrorMeasured};
      });
      if (!valid) continue;
      const cell={...row,entities,cellSynthesis:true,sharedBelt:undefined,
        ingredientPairs:pairs.map(s=>s.mixed.map(i=>i.name)),
        warnings:[...row.warnings,"Скорость рук у подземной ленты оценена по прямому участку."]};
      cell.errors=validateScene(cell,plan);
      if (cell.errors.length) continue;
      yield cell;
      if (!--remaining) return;
      break;
    }
  }
}

function completeCell(plan,template,domains,budget) {
  const taken=new Set(indexTiles(template.entities).keys()),placed=[];
  const free=option=>option.cells.every(key=>!taken.has(key));
  function search(rest) {
    if (--budget.nodes<0 || budget.attempts<=0) return;
    if (!rest.length) {
      budget.attempts--;
      const merged=field=>template[field].concat(placed.flatMap(o=>o[field]));
      const scene={...template,entities:merged("entities"),ports:merged("ports"),lines:merged("lines"),
        warnings:[...template.warnings,"Скорость рук у торцов и поворотов оценена по прямой ленте."],
        ingredientPairs:placed.filter(o=>o.pair).map(o=>o.pair),cellSynthesis:true};
      setInserterResearchWarning(scene);
      finishProductRow(plan,scene,"cell");
      if (!scene.errors.length) return scene;
      return;
    }
    const next=rest.map(list=>list.filter(free)).sort((a,b)=>a.length-b.length);
    const domain=next.shift();
    // Все фильтрованные выгрузки имеют один набор мест. Перестановка
    // названий продуктов на уже выбранных местах не освобождает тайлы.
    const ordered=domain[0]?.outputIndex!==undefined;
    if (ordered && domain.length<=next.filter(list=>list[0]?.outputIndex!==undefined).length) return;
    for (const option of domain) {
      for (const key of option.cells) taken.add(key);
      placed.push(option);
      const row=search(ordered?next.map(list=>list[0]?.outputIndex===undefined?list:
        list.filter(o=>o.outputIndex>option.outputIndex)):next);
      placed.pop();
      for (const key of option.cells) taken.delete(key);
      if (row || budget.nodes<=0 || budget.attempts<=0) return row;
    }
  }
  return search(domains);
}

function cellTerminals(plan,stream,outputs,arms,belt,loader,machine,widen=false) {
  const {input,name,rate,mixed}=stream,limit=belt.speed*240;
  const {w,h}=machine,choices=[];
  const loaderCapacity=plan.entities[loader].speed*480;
  if ((mixed || [stream]).some(s=>s.rate>Math.min(limit*(input&&!mixed?2:1),loaderCapacity)+flowTolerance)) return [];
  const filtered=!input && outputs>1;
  const profiles=arms.filter(a=>!filtered || a.filter_count>0).map(arm=>{
    const samples=["east","west"].map(side=>mixed?mixedPickupRate(plan,arm,belt,mixed,side):
      measuredInserterRate(plan,arm,belt,stream,side));
    if (!samples.every(s=>s?.rate>0)) return;
    return {arm,sample:samples[0].rate<samples[1].rate?samples[0]:samples[1]};
  }).filter(Boolean).sort((a,b)=>Math.ceil(rate/a.sample.rate-1e-10)-Math.ceil(rate/b.sample.rate-1e-10));
  if (!profiles.length) return [];
  const {arm,sample}=profiles[0];
  const hands=Math.max(1,Math.ceil(rate/sample.rate-1e-10));
  if (hands>1 && (!input || hands>h)) return [];
  // Точка захвата, линия и её тестовые окончания образуют один резерв.
  function offer(x,y,dx,turn=0,reverse=false) {
    if (hands>1 && (!dx || y+hands>h)) return;
    const option={entities:[],ports:[],lines:[],hands};
    const add=(...args)=>appendProductTrack(option,...args);
    const direction=dx?(input?dx:-dx)>0?4:12:8;
    const dy=dx?0:input?1:-1;
    const sign=input?1:-1;
    const pickup=[x+dx*sign,y+dy*sign],drop=[x-dx*sign*arm.insert_position[1],y-dy*sign*arm.insert_position[1]];
    const hand=add(arm.name,"arm",x,y,{input,direction,pickup,drop,rate,
      ...(input && !dx?{cellAxial:true}:{}),
      measured:sample,mirrorMeasured:sample,...(mixed?{}:{resource:name}),
      ...(!input?{endOutput:true}:{}),...(filtered?{itemFilter:name}:{})});
    const bx=x+dx,by=y+dy;
    const connect=(x,y,s,lanes)=>{
      option.ports.push({x,y,name:s.name,input,loader});
      option.lines.push({name:s.name,input,rate:s.rate,lanes,laneLimit:limit});
    };
    const segment=(x,y,direction,lanes,properties={resource:name})=>
      add(belt.name,"belt",x,y,{direction,lanes,laneLimit:limit,...properties});
    const halves=s=>({left:s.rate/2,right:s.rate/2});
    if (input) {
      const lanes=mixed?{left:mixed[0].rate,right:mixed[1].rate}:halves(stream);
      hand.rate=rate/hands;
      hand.pickupRates={left:lanes.left/hands,right:lanes.right/hands};
      const laneItems=mixed && {left:mixed[0].name,right:mixed[1].name};
      if (mixed) {
        hand.pickupItems=laneItems;
        option.pair=mixed.map(s=>s.name);
      }
      const edge=h+1;
      // Если стыки шире доступной кромки, выносим боковой стык на
      // клетку наружу. Одиночный поворот сохраняет порядок полос.
      const center=bx+turn;
      for (let ty=by;ty<=edge;ty++) {
        if (turn && ty===edge) {
          segment(center,ty,turn>0?12:4,{...lanes},{laneItems});
        }
        const taken=Math.min(ty-by,hands-1);
        const flow={left:hand.pickupRates.left*(taken+1),right:hand.pickupRates.right*(taken+1)};
        const track=segment(bx,ty,0,flow,mixed?{laneItems}:{resource:name});
        if (ty>by && ty<by+hands)
          add(arm.name,"arm",x,ty,{input,direction,pickup:[pickup[0],ty],drop:[drop[0],ty],rate:hand.rate,
            measured:sample,mirrorMeasured:sample,pickupRates:{...hand.pickupRates},
            ...(mixed?{pickupItems:laneItems}:{resource:name})});
        if (dx && ty===by) {track.direction=dx>0?12:4;track.endFeedDirection=0}
      }
      if (!mixed) connect(bx,edge,stream,lanes);
      else {
        segment(center,edge+1,0,lanes,{laneItems});
        for (const [i,s] of mixed.entries()) {
          const sx=center+(i?1:-1);
          segment(sx,edge+1,i?12:4,halves(s),{resource:s.name,sideLoad:i?"right":"left"});
          connect(sx,edge+1,s,halves(s));
        }
      }
    } else {
      const lanes=emptyLanes(),start=segment(bx,by,!dx && turn?(turn>0?4:12):reverse?8:0,lanes);
      hand.dropLane=farLane(hand,start);
      lanes[hand.dropLane]=rate;
      // Рука выгружает поперёк ленты. Следующий тайл может увести
      // поток наружу, освобождая бок машины для другой выгрузки.
      const ty=dx?by+(reverse?1:-1):by;
      if (turn) {
        const step=Math.sign(turn);
        for(let j=dx?0:step;j!==turn;j+=step) segment(bx+j,ty,step>0?4:12,{...lanes});
        segment(bx+turn,ty,0,{...lanes});
      }
      for (let y=(turn?ty:by)-1;y>=-2;y--) segment(bx+turn,y,0,{...lanes});
      connect(bx+turn,-2,stream,lanes);
    }
    attachTestEndpoints(plan,option.ports,add);
    option.cells=option.entities.map(e=>routeKey(e.x,e.y));
    choices.push(option);
  }
  const middle=(n)=>Array.from({length:n},(_,i)=>i).sort((a,b)=>Math.abs(a-(n-1)/2)-Math.abs(b-(n-1)/2));
  for (const i of middle(w)) {
    if (input) offer(i,h,0);
    else {offer(i,-1,0,1);offer(i,-1,0,-1)}
  }
  // На каждом боку доступна одна непрерывная вертикальная линия.
  const rows=outputs<4?middle(h):Array.from({length:h},(_,i)=>input?h-i-1:i);
  for (const side of [-1,1]) for (const j of rows)
    offer(side<0?-1:w,j,side);
  if (widen && mixed) for (const side of [-1,1]) for (const j of rows)
    offer(side<0?-1:w,j,side,side);
  if (filtered && outputs>=4) for (let k=1;k<=Math.min(Math.ceil(h/2),outputs-1);k++)
    for (const side of [-1,1]) {
      for (let j=1;j<h;j++) offer(side<0?-1:w,j,side,side*k);
      for (let j=0;j<h-1;j++) offer(side<0?-1:w,j,side,side*k,true);
    }
  if (filtered && outputs>=4) choices.forEach((o,i)=>o.outputIndex=i);
  return choices;
}
