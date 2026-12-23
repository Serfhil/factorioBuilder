"use strict";

const beltSides=["left","right"];
const flowTolerance=1e-8;
const sameFlowRate=(a,b)=>Math.abs(a-b)<=flowTolerance;

function inserterBeltGaps(entities) {
  const tracks=new Map(entities.filter(e=>e.kind==="belt").map(e=>[routeKey(e.x,e.y),e]));
  const errors=new Set(),occupancy=new Map();
  for (const arm of entities.filter(e=>e.kind==="arm")) {
    const point=arm.input?arm.pickup:arm.drop;
    if (!point) continue;
    const belt=tracks.get(tileKey(point));
    if (!belt) continue;
    const lateral=arm.direction%8===4;
    const axis=lateral?"x":"y",across=lateral?"y":"x",size=lateral?"w":"h",index=lateral?0:1;
    const low=Math.min(arm[axis],belt[axis]),high=Math.max(arm[axis],belt[axis]);
    if (high-low<2) continue;
    const local=e=>e.block===arm.block && (e.column===arm.column || e.columns?.includes(arm.column)) &&
      !["beacon","lamp","pole","power"].includes(e.kind);
    for (let n=low+1;n<high;n++) {
      const key=JSON.stringify([arm.block,arm.column,axis,n]);
      if (!occupancy.has(key)) occupancy.set(key,entities.some(e=>local(e) && (
        (e[axis]<=n && n<e[axis]+e[size]) ||
        (e.pair && e[across]===e.pair[1-index] && n>Math.min(e[axis],e.pair[index]) && n<Math.max(e[axis],e.pair[index]))
      )));
      if (!occupancy.get(key)) errors.add((lateral?"Пустая колонка ":"Пустая строка ")+axis+"="+n+
        " между лентой и манипулятором "+arm.name+" ("+arm.x+", "+arm.y+").");
    }
  }
  return [...errors];
}

function validateScene(scene, plan, {partialInputs=false}={}) {
  const errors = new Set(inserterBeltGaps(scene.entities));
  const tiles = new Map();
  if (plan.policy?.disabled.length) {
    const forbidden=[
      ["shared-belt",e=>e.laneItems || e.pickupItems],
      ["end-output",e=>e.endOutput],
      ["mixed-output",e=>e.products],
      ["lane-shift",e=>e.laneShiftJoin],
      ["direct",e=>e.direct]
    ];
    for (const [id,uses] of forbidden) if (!scenarioEnabled(plan,id) && scene.entities.some(uses))
      errors.add("Раскладка использует отключённый сценарий: "+id);
  }
  const checkLanes = (lanes, limit, label) => {
    for (const [side,title] of [["left","левая"],["right","правая"]]) {
      const rate = lanes?.[side];
      if (!(Number.isFinite(rate) && rate >= -1e-8 && rate <= limit+1e-8))
        errors.add(label + " — " + title + " полоса: " + rate + " при лимите " + limit);
    }
  };
  for (const e of scene.entities) {
    const plannedMachine=e.kind==="machine" && plan.recipes?.get(e.recipe)?.equipment?.machine;
    if (plannedMachine && e.name!==plannedMachine)
      errors.add("Машина не соответствует плану: "+e.recipe+" ("+e.x+", "+e.y+").");
    if (![e.x,e.y,e.w,e.h].every(Number.isInteger) || e.w<1 || e.h<1) {
      errors.add("Некорректная геометрия: "+e.name);
      continue;
    }
    if (scene.stage>=3 && !["pole","power"].includes(e.kind) && overlapsReservation(e,scene.reservations))
      errors.add("Занят резерв прохода: "+e.name+" ("+e.x+", "+e.y+").");
    for (let x=e.x; x<e.x+e.w; x++) for (let y=e.y; y<e.y+e.h; y++) {
      const key = routeKey(x,y);
      if (tiles.has(key)) errors.add("Пересечение на тайле " + key + ": " + tiles.get(key).name + " / " + e.name);
      tiles.set(key,e);
    }
    if (e.kind==="belt" || e.kind==="beltTunnel") {
      const limit = plan.entities[e.name]?.speed * 240;
      checkLanes(e.lanes,limit,e.resource+" ("+e.x+", "+e.y+")");
      if (![0,4,8,12].includes(e.direction)) errors.add("Недопустимое направление ленты: " + e.name);
    }
  }
  const network=buildConnectivity(scene.entities,{tiles,prototypes:plan.entities});
  const {surface,brokenPairs}=network;
  validateProductTracks(scene,plan,network,errors);
  const beltTransfers=new Map();
  const armTransfers=[];
  for (const arm of scene.entities.filter(e=>e.kind==="arm")) {
    const proto = plan.entities[arm.name];
    if (!proto?.pickup_position || !proto?.insert_position || !arm.pickup || !arm.drop ||
        ![0,4,8,12].includes(arm.direction)) {
      errors.add("Не заданы точки или направление манипулятора: "+arm.name);
      continue;
    }
    if (!(Number.isFinite(arm.rate) && arm.rate>0)) errors.add("Недопустимый расход манипулятора: "+arm.resource);
    if (arm.measured && arm.rate>arm.measured.rate+1e-8)
      errors.add("Нагрузка превышает игровой замер: "+arm.name+" / "+arm.resource);
    for (const [field,key] of [["pickup","pickup_position"],["drop","insert_position"]]) {
      let [x,y] = proto[key];
      for (let i=0;i<arm.direction;i+=4) [x,y]=[-y,x];
      if (Math.abs(arm[field][0]-arm.x-x)>1e-8 || Math.abs(arm[field][1]-arm.y-y)>1e-8)
        errors.add("Точка манипулятора расходится с прототипом: " + arm.name);
    }
    const pickup = tiles.get(tileKey(arm.pickup)), drop = tiles.get(tileKey(arm.drop));
    if (arm.direct) {
      const match=pickup?.kind==="machine" && drop?.kind==="machine" &&
        [...directPairs(plan)].some(p=>p.from===pickup.recipe && p.to===drop.recipe &&
          p.name===arm.resource && p.arm.name===arm.name && sameFlowRate(p.rate,arm.rate));
      if (!match) errors.add("Неверная прямая передача: "+arm.resource);
      else armTransfers.push({arm,source:pickup,machine:drop});
      continue;
    }
    const belt = arm.input ? pickup : drop, machine = arm.input ? drop : pickup;
    const isBelt=belt?.kind==="belt" || (belt?.kind==="beltTunnel" && belt.widgetBelt);
    const valid=machine?.kind==="machine" && isBelt && belt.resource===arm.resource &&
      (!belt.laneItems || (arm.input && arm.pickupItems));
    if (!valid) {
      errors.add("Недопустимая точка манипулятора: " + arm.resource);
    } else if (arm.input) {
      const rates = arm.pickupRates;
      if (!rates || Math.abs(rates.left+rates.right-arm.rate)>1e-8 ||
          ["left","right"].some(side=>!Number.isFinite(rates[side]) || rates[side]<0 ||
            rates[side]>(belt.lanes?.[side] ?? 0)+1e-8))
        errors.add("Недостаточная подача на полосе забора: " + arm.resource);
      if (arm.pickupItems && ["left","right"].some(side=>
        arm.pickupItems[side]!==belt.laneItems?.[side] || !(rates?.[side]>0)))
        errors.add("Ингредиент отсутствует на полосе забора.");
    } else if (routeDirs[belt.direction/4]) {
      const [dx,dy]=routeDirs[belt.direction/4];
      const lateral=(arm.x-belt.x)*(-dy)+(arm.y-belt.y)*dx;
      const expected=lateral>0?"left":"right";
      if (!lateral || arm.dropLane!==expected || !(belt.lanes?.[expected]>0))
        errors.add("Выкладка вне дальней полосы: " + arm.resource);
    }
    if (valid) {
      if (!beltTransfers.has(belt)) beltTransfers.set(belt,{take:{left:0,right:0},put:{left:0,right:0}});
      const {take,put}=beltTransfers.get(belt);
      if (arm.input && arm.pickupRates) for (const side of beltSides) take[side]+=arm.pickupRates[side];
      if (!arm.input && beltSides.includes(arm.dropLane)) put[arm.dropLane]+=arm.rate;
      armTransfers.push({arm,belt,machine});
    }
  }
  if (!partialInputs) validateRequiredBeltPairs(scene,plan,armTransfers,errors);
  for (const [belt,{take,put}] of beltTransfers) {
    if (beltSides.some(side=>take[side]>belt.lanes?.[side]+flowTolerance || put[side]>belt.lanes?.[side]+flowTolerance))
      errors.add("Сумма потоков манипуляторов превышает поток полосы: "+belt.resource+" ("+belt.x+", "+belt.y+")");
  }
  const lines=Array.isArray(scene.lines)?scene.lines:[];
  for (const line of lines.filter(line=>line?.lanes)) {
    checkLanes(line.lanes,line.laneLimit,line.name);
    if (Math.abs(line.lanes.left+line.lanes.right-line.rate)>1e-8)
      errors.add("Сумма потоков полос не совпадает с потоком ряда: " + line.name);
  }
  const ports=Array.isArray(scene.ports)?scene.ports.filter(Boolean):[];
  if (ports.some(port=>port?.fluid) || scene.entities.some(e=>e.kind==="machine" && e.fluidPorts?.length)) {
    const error=pipeNetworkError(scene.entities,undefined,scene.stage>=4 || scene.workingPorts?ports:[],network);
    if (error) errors.add(error);
  }
  for (const e of scene.entities) for (const p of e.fluidPorts || []) {
    const pipe=tiles.get(routeKey(p.x,p.y));
    if (pipe?.resource!==p.name || !["pipe","underground"].includes(pipe.kind) ||
        (pipe.kind==="underground" && pipe.direction!==p.face))
      errors.add("Разрыв у жидкостного порта машины: "+p.name+" ("+p.x+", "+p.y+").");
  }
  if (scene.stage>=3) {
    const beacons=scene.entities.filter(e=>e.kind==="beacon");
    for (const m of scene.entities.filter(e=>e.kind==="machine")) {
      if (!beaconResponsive(plan,m)) continue;
      const request=beaconRequest(plan,m),cover=beacons.filter(b=>beaconCovers(b,m));
      if (cover.length!==requestedBeacons(request,plan) ||
          cover.some(b=>!request || beaconSignature(b)!==beaconSignature(request)))
        errors.add("Покрытие маяками: "+m.recipe+" ("+m.x+", "+m.y+") — "+cover.length);
    }
  }
  for (const e of brokenPairs) {
    if (e.kind==="beltTunnel") errors.add("Неверная подземная пара на тайле ("+e.x+", "+e.y+").");
    else errors.add("Разрыв подземной пары: "+e.resource+" ("+e.x+", "+e.y+")");
  }
  const widgetBelts=scene.entities.filter(e=>e.widgetBelt);
  for (const belt of widgetBelts) if ([...surface.get(belt)].some(next=>next.resource!==belt.resource))
    errors.add("Линия виджета передаёт предметы на другую ленту ("+belt.x+", "+belt.y+").");
  for (const join of widgetBelts.filter(e=>e.laneShiftJoin)) {
    // Без прямого входа игра превращает боковую загрузку в обычный поворот.
    const feeds=[...network.reverse.get(join)];
    const stub=feeds.find(e=>e.laneShiftStub),turn=feeds.find(e=>e!==stub);
    const [dx,dy]=routeDirs[join.direction/4] || [0,0];
    const side=turn && (turn.x-join.x)*(-dy)+(turn.y-join.y)*dx<0?"left":"right";
    const rate=(turn?.lanes?.left || 0)+(turn?.lanes?.right || 0);
    if (feeds.length!==2 || !stub || !turn || stub.direction!==join.direction ||
        turn.direction%8===join.direction%8 || !(rate>0) || beltSides.some(lane=>
          !sameFlowRate(stub.lanes?.[lane],0) || !sameFlowRate(join.lanes?.[lane],lane===side?rate:0)))
      errors.add("Нарушена смена полосы: "+join.resource+" ("+join.x+", "+join.y+").");
  }
  for (const {belt,directions,connected} of inserterBeltEnds(scene,network)) {
    if (!directions.has(belt.direction) || connected)
      errors.add("Конец ленты должен поворачивать к манипулятору ("+belt.x+", "+belt.y+").");
  }
  if (scene.entities.some(e=>e.laneItems)) validateSharedBelts(scene,plan,network,errors);
  if (scene.stage>=4 || scene.stage===2 && scene.blockRouting) {
    const routes=validateFactoryRoutes(scene,plan,tiles,errors,network);
    if (scene.entities.some(e=>e.kind==="machine" && plan.recipes.get(e.recipe)?.streams?.length))
      validateFactoryLogistics(scene,plan,network,routes,armTransfers,beltTransfers,errors);
  } else if (!(scene.stage>=3) && ports.length) {
    validateTestTerminals(scene,plan,network,errors);
    if (scene.compactBlock) validateBlockBelts(scene,plan,network,beltTransfers,errors);
  }
  if (scene.stage===5) validatePowerNetwork(scene,plan,errors);
  return [...errors];
}

// Прямая лента может продолжаться после боковой загрузки другого
// предмета, только если вся её нагрузка уже находится на нужной полосе.
function throughBeltSide(inlet,segment) {
  if (!segment?.laneItems || inlet?.kind!=="belt" || !inlet.resource || inlet.sideLoad ||
      inlet.direction!==(segment.endFeedDirection ?? segment.direction)) return;
  const [dx,dy]=routeDirs[inlet.direction/4] || [];
  if (inlet.x+dx!==segment.x || inlet.y+dy!==segment.y) return;
  const side=beltSides.find(s=>segment.laneItems[s]===inlet.resource);
  if (side && beltSides.every(s=>sameFlowRate(inlet.lanes?.[s],s===side?segment.lanes?.[s]:0))) return side;
}

function validateSharedBelts(scene,plan,network,errors) {
  const {tiles,reverse}=network;
  const at=(x,y)=>tiles.get(routeKey(x,y));
  const mix=scene.entities.filter(e=>e.laneItems);
  const arms=scene.entities.filter(e=>e.pickupItems);
  const consumers=new Map();
  for (const arm of arms) {
    const machine=arm.drop && tiles.get(tileKey(arm.drop));
    if (!consumers.has(machine)) consumers.set(machine,new Map());
    const groups=consumers.get(machine),key=JSON.stringify(Object.values(arm.pickupItems).sort());
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(arm);
  }
  const rowKey=e=>JSON.stringify([e.block,e.column]);
  const mixedRows=new Set(mix.map(rowKey));
  for (const e of scene.entities) if (e.kind==="machine" && mixedRows.has(rowKey(e)) && !consumers.has(e))
    errors.add("У машины нет манипулятора общей ленты: "+e.recipe);
  for (const [machine,groups] of consumers) for (const hands of groups.values()) {
    const recipe=plan.recipes.get(machine?.recipe);
    const names=new Set(hands.flatMap(a=>Object.values(a.pickupItems)));
    const streams=[...names].map(name=>recipe?.streams.find(s=>s.input && !s.fluid && s.name===name));
    if (names.size!==2 || streams.some(s=>!s)) {
      errors.add("Неизвестная пара ингредиентов общей ленты.");
      continue;
    }
    let demand=0;
    for (const stream of streams) {
      const needed=recipeMachineRate(recipe,stream);
      demand+=needed;
      const total=hands.reduce((n,a)=>n+a.pickupRates?.[a.pickupItems.left===stream.name?"left":"right"],0);
      if (!sameFlowRate(total,needed)) errors.add("Неверная подача с общей ленты: "+stream.name);
    }
    const capacities=hands.map(a=>a.measured?.rate);
    if (capacities.some(r=>!(r>0 && Number.isFinite(r)))) errors.add("Нет скорости руки общей ленты.");
    else if (capacities.reduce((n,r)=>n+r,0)-Math.min(...capacities)>=demand-1e-10)
      errors.add("Лишний манипулятор общей ленты: "+machine.recipe);
  }
  for (const segment of mix) {
    const before=[...reverse.get(segment)], [dx,dy]=routeDirs[(segment.endFeedDirection ?? segment.direction)/4] || [0,0];
    // Одиночный вход на повороте сохраняет обе полосы по ходу движения.
    const preceding=before.length===1 && before[0].laneItems?before[0]:undefined;
    for (const side of ["left","right"]) {
      const name=segment.laneItems[side],sign=side==="left"?-1:1;
      const broken=()=>errors.add("Разрыв подачи "+name+" на общей ленте ("+segment.x+", "+segment.y+").");
      if (preceding) {
        const taken=arms.filter(a=>at(...a.pickup.map(n=>Math.floor(n+.5)))===preceding)
          .reduce((sum,a)=>sum+a.pickupRates[side],0);
        if (preceding.laneItems[side]!==name || !sameFlowRate(preceding.lanes[side]-taken,segment.lanes[side])) broken();
        continue;
      }
      // Сумму двух выходов разделителя проверяет validateBeltFlows.
      const axial=at(segment.x-dx,segment.y-dy);
      const through=throughBeltSide(axial,segment)===side;
      const inlet=through?axial:at(segment.x-dy*sign,segment.y+dx*sign);
      const split=mixedSplitterSide(inlet,segment)===side;
      if (before.length!==2 || !before.includes(inlet) || inlet.resource!==name ||
          !through && !split && (inlet.sideLoad!==side || !sameFlowRate(inlet.lanes?.left+inlet.lanes?.right,segment.lanes[side]))) broken();
      if (inlet) {
        const seen=reachableLogistics([inlet],reverse,e=>e.resource===name);
        if (!(Array.isArray(scene.ports) && scene.ports.some(p=>p?.input && p.name===name && seen.has(at(p.x,p.y)))))
          errors.add("Нет связи входного порта с общей лентой: "+name);
      }
    }
  }
}

function validatePowerNetwork(scene,plan,errors) {
  const poles=scene.entities.filter(e=>e.kind==="pole"),neighbors=new Map(poles.map(p=>[p,[]]));
  const source=scene.entities.find(e=>e.kind==="power");
  for (const [a,b] of scene.wires || []) {
    const reach=Math.min(plan.entities[a?.name]?.wire_reach,plan.entities[b?.name]?.wire_reach);
    if (!neighbors.has(a) || !neighbors.has(b) ||
        !(Math.hypot(a.position.x-b.position.x,a.position.y-b.position.y)<=reach)) {
      errors.add("Недопустимое соединение опор ЛЭП.");continue;
    }
    neighbors.get(a).push(b);neighbors.get(b).push(a);
  }
  const supply=(p,e)=>poleSupplies(p,e,plan.entities[p.name].supply_distance);
  const root=poles.find(p=>source && supply(p,source));
  if (!root) errors.add("Источник энергии не подключён к сети.");
  const queue=root?[root]:[],seen=new Set(queue);
  for (const p of queue) for (const n of neighbors.get(p)) if (!seen.has(n)) {seen.add(n);queue.push(n)}
  if (seen.size!==poles.length) errors.add("Есть опоры без провода к сети источника.");
  for (const e of scene.entities.filter(e=>needsGrid(e,plan)))
    if (!queue.some(p=>supply(p,e))) errors.add("Нет электропитания: "+e.name+" ("+e.x+", "+e.y+")");
}
