"use strict";

// Для северной ленты левая полоса находится на западе.
function farLane(arm, belt) {
  const right = [[1,0],[0,1],[-1,0],[0,-1]][(belt.endFeedDirection ?? belt.direction) / 4];
  const side = (arm.x-belt.x)*right[0] + (arm.y-belt.y)*right[1];
  if (!side) throw Error("Манипулятор должен подходить к ленте сбоку.");
  return side > 0 ? "left" : "right";
}

function inserterBeltEnds(scene,network) {
  const belts=new Map(scene.entities.filter(e=>e.kind==="belt").map(e=>[routeKey(e.x,e.y),e]));
  const ports=new Set((Array.isArray(scene.ports)?scene.ports:[]).filter(Boolean).map(p=>routeKey(p.x,p.y)));
  const ends=new Map();
  for (const arm of scene.entities) {
    if (arm.kind!=="arm" || !arm.input || !arm.pickup) continue;
    const key=routeKey(...arm.pickup.map(n=>Math.floor(n+.5))),belt=belts.get(key);
    if (!belt || ports.has(key) || belt.resource!==arm.resource) continue;
    const dx=arm.x-belt.x,dy=arm.y-belt.y;
    const direction=dx && !dy?(dx>0?4:12):dy && !dx?(dy>0?8:0):undefined;
    if (direction===undefined) continue;
    if (!ends.has(belt)) ends.set(belt,new Set());
    ends.get(belt).add(direction);
  }
  if (!ends.size) return [];
  const links=network?.surface || surfaceConnections(scene.entities);
  return [...ends].flatMap(([belt,directions])=>{
    const outgoing=links.get(belt);
    const connected=outgoing.size>0;
    const continues=[...outgoing].some(next=>next.resource===belt.resource);
    return continues && belt.endFeedDirection===undefined?[]:[{belt,directions,connected}];
  });
}

function turnInserterBeltEnds(scene) {
  const turns=new Map();
  for (const {belt,directions} of inserterBeltEnds(scene)) {
    if (!directions.has(belt.direction)) turns.set(belt,{...belt,direction:directions.values().next().value,
      endFeedDirection:belt.endFeedDirection ?? belt.direction});
  }
  if (turns.size) scene.entities=scene.entities.map(e=>turns.get(e) || e);
}

// Каждый незамкнутый порт задаёт крайний тайл логистики.
function attachTestEndpoints(plan, ports, add) {
  for (const port of ports.filter(p => !p.connected)) {
    const {x,y,input,name,loader} = port;
    const step = input ? 1 : -1;
    const kind = input ? "source" : "sink";
    if (port.fluid) {
      add("infinity-pipe",kind,x,y+step,{resource:name,fluid:true,
        infinity_settings:{name,percentage:input?1:0,mode:input?"at-least":"at-most"}});
    } else {
      add(loader,"loader",x,y+step,{resource:name,direction:0,mode:input?"output":"input"});
      add("infinity-chest",kind,x,y+2*step,{resource:name,
        infinity_settings:input?{filters:[{index:1,name,count:plan.items[name]?.stack || 1,mode:"at-least"}]}:{remove_unfiltered_items:true}});
    }
  }
}

class RowGeometryConflict extends Error {}

function inserterResearchRates(plan,arm,belt,stream) {
  const profile=inserterResearchProfile,proto=profile.arms[arm.name];
  const version=String(plan.factorioVersion || "");
  const samePoint=(a,b)=>a?.length===2 && b?.length===2 && a.every((n,i)=>n===b[i]);
  if (!proto || !version || (version!==profile.version && !profile.version.startsWith(version+".")) ||
      belt.speed!==profile.belts[belt.name] || arm.rotation_speed!==proto?.rotationSpeed ||
      arm.extension_speed!==proto.extensionSpeed || !samePoint(arm.pickup_position,proto.pickup) ||
      !samePoint(arm.insert_position,proto.drop)) return [];
  const stack=plan.items[stream.name]?.stack ?? Infinity;
  const maximum=plan.inserterResearchLevel ?? 7;
  return (proto.rates[belt.name] || []).flatMap((row,level)=>{
    const [count,handSize]=stream.input?[row[0],row[2]]:[row[1],row[3]];
    return level<=maximum && handSize<=stack && count>0?[{level,rate:count/profile.window}]:[];
  });
}

// Справочник содержит счётчики предметов и тики из реальной игры.
// Базовый режим без исследований нужен для планов без уровня бонуса руки.
function measuredInserterRate(plan,arm,belt,stream,armSide) {
  const version=String(plan.factorioVersion || "").split(".").slice(0,2).join(".");
  const samples=inserterMeasurements.filter(m=>m.baseline && m.arm===arm.name && m.belt===belt.name &&
    m.input===stream.input && m.side===armSide && m.rotationSpeed===arm.rotation_speed &&
    m.extensionSpeed===arm.extension_speed && m.beltSpeed===belt.speed &&
    String(m.factorioVersion).split(".").slice(0,2).join(".")===version &&
    m.items>0 && m.ticks>0 && m.handSize<=(plan.items[stream.name]?.stack ?? Infinity));
  if (samples.length && (plan.inserterResearchLevel ?? 0)===0) {
    // При разных режимах подачи берём наименьшую из измеренных скоростей.
    const slowest=samples.reduce((a,b)=>a.items/a.ticks<=b.items/b.ticks?a:b);
    return {rate:slowest.items*60/slowest.ticks,sample:slowest};
  }
  const terminal=stream.input && stream.name==="iron-plate" &&
    belt.name==="express-transport-belt" && arm.name==="bulk-inserter";
  const rates=inserterResearchRates(plan,arm,belt,stream).map(sample=>{
    if (!terminal || sample.level<5) return sample;
    const bendRate=sample.level>=7?2860/200:2149/200;
    return {...sample,rate:Math.min(sample.rate,bendRate),terminal:true};
  });
  const level=plan.inserterResearchLevel;
  const selected=level===undefined?rates.reduce((a,b)=>!a || a.rate<b.rate?b:a,null):
    rates.find(sample=>sample.level===level);
  return selected?{rate:selected.rate,researchRates:rates,terminal:selected.terminal}:null;
}

function setInserterResearchWarning(scene) {
  const arms=scene.entities.filter(e=>e.kind==="arm" && e.measured?.researchRates);
  let highest=0;
  for (const arm of arms) {
    const required=arm.measured.researchRates.find(sample=>sample.rate+1e-8>=arm.rate);
    if (required) highest=Math.max(highest,required.level);
  }
  if (highest>0) {
    const estimate="Расчёт по игровым замерам отдельных манипуляторов даёт уровень грузоподъёмности "+highest+".";
    scene.warnings.push(estimate+(highest<7?" Для всей схемы может понадобиться более высокий уровень.":""));
  }
}

// Продолжение поиска хранится отдельно от сцены и доступно по запросу визуализатора.
const layoutContinuations=new WeakMap();

function mapLayoutVariants(first,transform) {
  const result=transform(first);
  const rest=layoutContinuations.get(first);
  if (rest) layoutContinuations.set(result,(function*(){
    for (const scene of rest) yield transform(scene);
  })());
  return result;
}

// Сравниваем уже законченные варианты одного и того же этапа.
function orientationVariants(plan,recipe,build) {
  const {machine,streams}=plan.recipes.get(recipe);
  const usesFluid=streams.some(stream=>stream.fluid);
  let directions=[0];
  if (!(machine.flags?.includes?.("not-rotatable") || machine.flags?.["not-rotatable"])) {
    if (usesFluid) directions=[0,4,8,12];
    else if (machine.size.w!==machine.size.h) directions=[0,4];
  }
  const valid=[];
  let invalid,firstError;
  for (const direction of directions) {
    try {
      const scene=build(direction);
      if (scene.errors.length) {invalid ??= scene;continue}
      const bounds=blockBounds(scene.entities);
      scene.width=bounds.width;
      scene.height=bounds.height;
      valid.push(scene);
    } catch (error) {firstError ??= error}
  }
  if (!valid.length) {
    if (invalid) return [invalid];
    throw firstError;
  }
  valid.sort((a,b)=>a.width*a.height-b.width*b.height ||
    a.entities.length-b.entities.length || a.direction-b.direction);
  return usesFluid ? valid : valid.slice(0,1);
}

function singleColumnVariants(plan,recipe) {
  const rowPlan=scenarioRowPlan(plan,recipe,{pairedColumns:plan.pairedColumns});
  return orientationVariants(rowPlan,recipe,d=>mapLayoutVariants(buildOrientedColumn(rowPlan,recipe,d),
    s=>compactFluidRow(s,rowPlan)));
}

function canAlignSolidPorts(plan,id) {
  if (!scenarioEnabled(plan,"aligned-ports")) return false;
  const {streams,machines,lanes}=plan.recipes.get(id);
  return Math.ceil(machines/lanes)===1 && streams.length===2 && streams.every(s=>!s.fluid) &&
    streams[0].input!==streams[1].input;
}

function alignedPortColumnVariants(plan,id) {
  if (!canAlignSolidPorts(plan,id)) return [];
  try {
    return singleColumnVariants({...plan,alignedSolidPorts:true},id);
  } catch (error) {
    if (!(error instanceof RowGeometryConflict)) throw error;
    return [];
  }
}

function buildSingleColumn(plan,recipe,requestedCount) {
  if (requestedCount===undefined) return singleColumnVariants(plan,recipe)[0];
  const rowPlan=scenarioRowPlan(plan,recipe,{pairedColumns:plan.pairedColumns});
  return orientationVariants(rowPlan,recipe,d=>buildOrientedColumn(rowPlan,recipe,d,requestedCount))[0];
}

function buildOrientedColumn(plan, recipe, direction, requestedCount) {
  const r=plan.recipes.get(recipe),count=requestedCount ?? Math.ceil(r.machines/r.lanes);
  const names=requiredBeltInputs(plan,r,count);
  if (names.length>=2) return buildRequiredBeltRow(plan,recipe,direction,count,names);
  // Каждая торцевая ветка занимает не более одного дополнительного ряда.
  // Между встречными группами труб может потребоваться тайл для изоляции.
  const fluidCount = plan.recipes.get(recipe).streams.filter(stream => stream.fluid).length;
  const maxClearance = fluidCount ? fluidCount+1 : 0;
  for (let clearance=0; ; clearance++) {
    try {
      return buildColumnAtClearance(plan, recipe, clearance, direction, requestedCount);
    } catch (error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
      if (clearance===maxClearance) {
        if (!scenarioEnabled(plan,"side-belts-widget") || fluidCount || plan.widgetSideBelts || plan.alignedSolidPorts || plan.recipes.get(recipe).streams.some(s=>s.mixed)) throw error;
        const widgetSideBelts=plan.widgets?.sideBelts || pairedSideTracks;
        try {return buildColumnAtClearance({...plan,widgetSideBelts},recipe,0,direction,requestedCount)}
        catch (fallback) {
          if (!(fallback instanceof RowGeometryConflict)) throw fallback;
          throw error;
        }
      }
    }
  }
}

// Номера камер считаются отдельно у входов и выходов с единицы.
// Резервируем явные номера до автоматического назначения. Возвратный
// поток может находиться в конце streams, но первым в самом рецепте.
function fluidBoxAssignments(machine,streams,definition) {
  const boxes=machine.fluid_boxes || [], reserved=new Set(), assignments=new Map();
  const pending=[];
  for (const input of [true,false]) {
    const role=input?"input":"output";
    const indices=boxes.flatMap((b,i)=>!b.production_type || [role,"input-output"].includes(b.production_type)?[i]:[]);
    const sequence=(input?definition?.ingredients:definition?.results)?.map(s=>s.name);
    const group=streams.filter(s=>s.input===input);
    if (sequence) group.sort((a,b)=>sequence.indexOf(a.name)-sequence.indexOf(b.name));
    for (const s of group) {
      if (s.boxIndex==null) {pending.push({s,indices});continue}
      const i=indices[s.boxIndex-1];
      if (!Number.isInteger(s.boxIndex) || i===undefined || reserved.has(i) ||
          (boxes[i].filter && boxes[i].filter!==s.name))
        throw Error("Несовместимый номер жидкостной камеры "+s.boxIndex+" для "+s.name);
      reserved.add(i);
      assignments.set(s,i);
    }
  }
  for (const {s,indices} of pending) {
    const i=indices.find(i=>!reserved.has(i) && (!boxes[i].filter || boxes[i].filter===s.name) &&
      boxes[i].pipe_connections?.some(p=>!p.flow_direction || [s.input?"input":"output","input-output"].includes(p.flow_direction)));
    if (i===undefined) throw Error("Нет свободного совместимого порта для "+s.name);
    reserved.add(i);
    assignments.set(s,i);
  }
  return assignments;
}

function buildColumnAtClearance(plan, recipe, clearance, direction=0, requestedCount) {
  const recipeData = plan.recipes.get(recipe);
  const {machine, streams} = recipeData;
  const sideways = direction===4 || direction===12;
  const w = sideways ? machine.size.h : machine.size.w;
  const h = sideways ? machine.size.w : machine.size.h;
  if (![w,h].every(n=>Number.isInteger(n) && n>0)) throw Error("Некорректные габариты машины.");
  const first = key => plan.equipment(key)[0];
  let solids = streams.filter(s => !s.fluid);
  const belt = solids.length && first("belt");
  const speed = belt?.speed * 480; // 60 тиков/с × 4 предмета/тайл × две полосы
  if (solids.length && !(speed > 0)) throw Error("Не указана скорость ленты.");
  const loader = solids.length && Object.entries(plan.entities).find(([name,p]) =>
    p.category === "loader-1x1" && (belt.family || []).includes(name));
  if (solids.length && !loader) throw Error("Для стенда нужен погрузчик 1×1 из семейства выбранной ленты.");
  const desired = requestedCount ?? Math.ceil(recipeData.machines / recipeData.lanes);
  const count = desired;
  // Пробуем перенести первую половину выпуска на ближнюю полосу.
  // У нечётного ряда проверяем более нагруженную половину.
  const shift=plan.widgets?.laneShift || outputLaneShift;
  const needsShift=s=>!s.input && count*s.rate>speed/2+flowTolerance &&
    Math.ceil(count/2)*s.rate<=speed/2+flowTolerance && count*s.rate<=loader[1].speed*480+flowTolerance;
  if (scenarioEnabled(plan,"lane-shift") && !plan.separateOutputs && !plan.outputShift && !plan.widgetSideBelts && !plan.alignedSolidPorts && solids.some(needsShift)) {
    try {
      return buildColumnAtClearance({...plan,outputShift:shift},recipe,clearance,direction,count);
    } catch (error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
    }
  }
  solids = solids.flatMap(stream=>{
    if (plan.outputShift && needsShift(stream)) return [{...stream,shift:true}];
    const limit=stream.mixed?speed:Math.min(speed*(stream.input?1:0.5),loader[1].speed*480);
    const hands=plan.widgetSideBelts?widgetSideMinimumTracks(plan,stream,belt,plan.equipment("inserter")):1;
    const tracks=Math.max(1,hands,Math.ceil(count*stream.rate/limit-1e-10));
    if (!Number.isFinite(tracks) || tracks>2*h)
      throw Error("Для "+stream.name+" недостаточно позиций манипуляторов на сторонах машины.");
    if (!stream.input && count===1 && tracks>1 && plan.portDemand?.name===stream.name) {
      const rate=plan.portDemand.rate,remaining=stream.rate-rate*(tracks-1);
      if (remaining>1e-8 && remaining<=rate && rate<=limit)
        return Array.from({length:tracks},(_,i)=>({...stream,rate:i===tracks-1?remaining:rate}));
    }
    return Array.from({length:tracks},()=>({...stream,rate:stream.rate/tracks}));
  });
  const dirs = routeDirs;
  const fluidLines = [];
  const fluidStreams = streams.filter(s => s.fluid);
  const assigned=fluidBoxAssignments(machine,fluidStreams,plan.recipeDefinitions?.[recipe]);
  for (const s of fluidStreams) {
    const role = s.input ? "input" : "output";
    const options = [];
    const i=assigned.get(s), b=machine.fluid_boxes[i];
    for (const p of b.pipe_connections || []) {
      const d = dirs[((p.direction+direction)%16)/4];
      if (!d || (p.flow_direction && ![role,"input-output"].includes(p.flow_direction))) continue;
      // positions уже содержит координаты для каждого поворота.
      // У связанного порта типа linked наземной точки может не быть.
      const offset=p.position ?? p.positions?.[direction/4];
      if (!Array.isArray(offset) || offset.length!==2 || !offset.every(Number.isFinite)) continue;
      let [px,py] = offset;
      if (p.position) for (let turn=0;turn<direction;turn+=4) [px,py]=[-py,px];
      const x = (w-1)/2 + px + d[0], y = (h-1)/2 + py + d[1];
      if (![x,y].every(Number.isInteger)) continue;
      if (!(d[0] ? (x===(d[0]<0?-1:w) && y>=0 && y<h) : (y===(d[1]<0?-1:h) && x>=0 && x<w))) continue;
      const side = d[0] || (x === (w-1)/2 ? (s.input ? -1 : 1) : (x < (w-1)/2 ? -1 : 1));
      options.push({i,x,y,side, lateral:!!d[0]});
    }
    options.sort((a,b) => Number(b.lateral)-Number(a.lateral));
    const port = options.find(p => !fluidLines.some(f => f.x===p.x && f.y===p.y));
    if (!port) throw Error("Нет свободного совместимого порта для " + s.name);
    fluidLines.push({...port,stream:s});
  }
  // На одном торце крайний порт поворачивает первым. Внутренние
  // проходят прямо ещё на тайл за каждую внешнюю ветку с той же стороны.
  for (const port of fluidLines) {
    const outerPorts = fluidLines.filter(other => other.side===port.side && other.y===port.y &&
      (other.x-port.x)*port.side>0);
    port.branchY = port.lateral ? port.y : port.y + (port.y<0?-1:1)*outerPorts.length;
  }
  const arms = solids.length ? plan.equipment("inserter").sort((a,b) => b.rotation_speed-a.rotation_speed) : [];
  const slots = [], tracks = new Set();
  let attempts=plan.assignmentBudget ?? Infinity;
  const tile = n => Math.floor(n+0.5);
  // Координаты — центры тайлов. Нулевое направление смотрит на север.
  function* assign(index,boundary) {
    if (--attempts<0) throw new RowGeometryConflict("Исчерпан лимит расстановок манипуляторов: "+recipe);
    if (index === solids.length) {yield [...slots];return}
    const s = solids[index];
    for (const side of (s.input ? [1,-1] : [-1,1])) {
      const edge = side === 1 ? w-1 : 0;
      for (const arm of arms) {
        const sign = s.input ? side : -side;
        const rotate = ([x,y]) => [-sign*y,sign*x];
        const pickup = rotate(arm.pickup_position), drop = rotate(arm.insert_position);
        const outer = s.input ? pickup : drop, inner = s.input ? drop : pickup;
        const ax = edge+side, bx = tile(ax+outer[0]);
        const aligned=boundary!==undefined;
        if ((bx-ax)*side < 1 || tile(ax+inner[0])<0 || tile(ax+inner[0])>=w) continue;
        if (aligned ? Math.abs(bx-ax)!==1 || Math.abs(tile(ax+inner[0])-ax)!==1 ||
            slots.some(a=>a.bx!==bx) : tracks.has(bx)) continue;
        const rows = Array.from({length:h},(_,i)=>i).sort((a,b)=>Math.abs(a-(h-1)/2)-Math.abs(b-(h-1)/2));
        const free = rows.filter(y => tile(y+inner[1])>=0 && tile(y+inner[1])<h &&
          (boundary===undefined || (y+tile(outer[1])>=boundary)===s.input) &&
          !fluidLines.some(f => f.x===ax && f.y===y) && !slots.some(a => a.ax===ax && a.rows.includes(y)));
        if (!free.length) continue;
        const profile=side=>s.mixed?mixedPickupRate(plan,arm,belt,s.mixed,side):
          measuredInserterRate(plan,arm,belt,s,side);
        const measured=profile(ax<bx?"west":"east");
        const mirrorMeasured=plan.pairedColumns?profile(ax<bx?"east":"west"):measured;
        if (s.mixed && (!measured || !mirrorMeasured)) continue;
        const measuredRates=[measured,mirrorMeasured].filter(Boolean).map(sample=>sample.rate);
        const required=measuredRates.length?Math.max(1,Math.ceil(s.rate/Math.min(...measuredRates)-1e-10)):1;
        if (required>free.length) continue;
        slots.push({stream:s,arm,ax,bx,y:free[0],rows:free.slice(0,required),boundary,
          pickup,drop,direction:sign===1?4:12,measured,mirrorMeasured});
        tracks.add(bx);
        yield* assign(index+1,boundary);
        tracks.delete(bx);
        slots.pop();
      }
    }
  }
  const assignments=plan.widgetSideBelts ?
    (clearance===0?widgetSideAssignments(solids,w,h,arms,plan.widgetSideBelts):[][Symbol.iterator]()) :
    plan.alignedSolidPorts?(function*(){
    if (!canAlignSolidPorts(plan,recipe) || count!==1 || solids.length!==2) return;
    const input=solids.find(s=>s.input).rate,output=solids.find(s=>!s.input).rate;
    // Выше границы стоят выходные руки, ниже — входные. Каждая лента
    // остаётся на своей части одной и той же колонки.
    const ideal=h*output/(input+output);
    const cuts=Array.from({length:h-1},(_,i)=>i+1).sort((a,b)=>Math.abs(a-ideal)-Math.abs(b-ideal));
    for (const cut of cuts) yield* assign(0,cut);
  })():assign(0);
  const make=slots=>{
    if (plan.widgetSideBelts) for (const a of slots) {
      a.measured=measuredInserterRate(plan,a.arm,belt,a.stream,a.side===1?"west":"east");
      a.mirrorMeasured=measuredInserterRate(plan,a.arm,belt,a.stream,a.side===1?"east":"west");
    }
    return assembleAssignedColumn({plan,recipe,recipeData,w,h,first,belt,loader,speed,count,
      desired,direction,clearance,fluidLines,dirs,tile},slots);
  };
  let firstScene,lastConflict;
  for (let next=assignments.next();!next.done;next=assignments.next()) {
    try {firstScene=make(next.value);break} catch (error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
      lastConflict=error;
    }
  }
  if (!firstScene) throw lastConflict || new RowGeometryConflict(
    "Для предметных линий не хватило доступных манипуляторов или мест с нужной производительностью.");
  const pipes=layoutContinuations.get(firstScene);
  if (solids.length) layoutContinuations.set(firstScene,(function*(){
    const pending=pipes?[pipes]:[];
    let exhausted=false;
    while (!exhausted || pending.length) {
      if (!exhausted) {
        const next=assignments.next();
        exhausted=next.done;
        if (!exhausted) {
          try {
            const scene=make(next.value),more=layoutContinuations.get(scene);
            if (more) pending.push(more);
            yield scene;
          } catch (error) {
            if (!(error instanceof RowGeometryConflict)) throw error;
          }
        }
      }
      if (pending.length) {
        const iterator=pending.shift(),next=iterator.next();
        if (!next.done) {pending.push(iterator);yield next.value}
      }
    }
  })());
  return firstScene;
}

function assembleAssignedColumn({plan,recipe,recipeData,w,h,first,belt,loader,speed,count,
    desired,direction,clearance,fluidLines,dirs,tile},slots) {
  const tracks=new Set(slots.map(a=>a.bx));
  const ports = [], entities = [], occupied = new Map(), lines = [], warnings = [];
  function add(name, kind, x, y, props = {}) {
    const e = {name,kind,x,y,w:1,h:1,...props};
    e.position = {x:x+(e.w-1)/2,y:y+(e.h-1)/2};
    for (let i=x;i<x+e.w;i++) for (let j=y;j<y+e.h;j++) {
      const key = [i,j].join();
      if (occupied.has(key)) throw new RowGeometryConflict("Пересечение: " + name + " и " + occupied.get(key).name + " (" + key + ")");
      occupied.set(key,e);
    }
    entities.push(e);
    return e;
  }
  const unmeasured=[...new Set(slots.filter(a=>!a.measured || !a.mirrorMeasured).map(a=>a.arm.name))];
  if (unmeasured.length)
    warnings.push("Производительность без подходящего игрового замера: "+unmeasured.join(", ")+".");
  // Распределяем запасные позиции на стороне пропорционально нагрузке.
  // Размер пачки и исследованные бонусы отсутствуют в плане.
  const placements = slots.filter(a=>!a.widget).flatMap(a=>a.rows.map(y=>({...a,y})));
  for (const side of [-1,1]) {
    const ax = side<0 ? -1 : w;
    const candidates = slots.filter(a => !a.widget && a.ax===ax && !a.measured && !a.mirrorMeasured);
    for (let y=0;y<h;y++) {
      if (placements.some(a=>a.ax===ax && a.y===y) || fluidLines.some(f=>f.x===ax && f.y===y)) continue;
      const score = a => a.stream.rate / (a.arm.rotation_speed * placements.filter(p=>p.stream===a.stream).length);
      const usable = candidates.filter(a => {
        const inner=a.stream.input?a.drop:a.pickup;
        const outer=a.stream.input?a.pickup:a.drop;
        return tile(y+inner[1])>=0 && tile(y+inner[1])<h &&
          (a.boundary===undefined || (y+tile(outer[1])>=a.boundary)===a.stream.input);
      });
      const best = usable.sort((a,b)=>score(b)-score(a))[0];
      if (best && score(best)>60) placements.push({...best,y});
    }
  }
  const pitch = h+clearance, top = -(count-1)*pitch, bottom = h-1;
  const alternate=!!plan.alternateFluid && count>1 && direction%8===4 && !slots.length &&
    fluidLines.length>0 && fluidLines.every(f=>f.lateral);
  const flip=k=>alternate && k%2===1;
  const socketY=(f,k)=>(flip(k)?h-1-f.y:f.y)-k*pitch;
  const split=Math.floor(count/2),turnY=-(split-1)*pitch+1;
  const shifted=slots.filter(a=>a.stream.shift);
  for (const a of shifted) {
    if (h<3 || Math.abs(a.bx-a.ax)!==1 || placements.filter(p=>p.ax===a.ax).length!==1 ||
        a.drop[1] || a.pickup[1])
      throw new RowGeometryConflict("Для смены полосы нужна свободная сторона машины.");
  }
  const transfers=new Map(slots.map(a=>[a.stream,[]]));
  const hasWidget=slots.some(a=>a.widget);
  for (let k=0;k<count;k++) {
    const y = -k*pitch;
    const fluidPorts=fluidLines.map(f=>({x:f.x,y:socketY(f,k),name:f.stream.name,input:f.stream.input,
      face:f.lateral?(f.side===1?12:4):(f.y<0?8:0)}));
    add(recipeData.equipment.machine,"machine",0,y,{w,h,recipe,direction,...(flip(k)?{mirror:true}:{}),
      ...(fluidPorts.length?{fluidPorts}:{})});
    const half=(count-1-k)%2;
    const widgetArms=slots.filter(a=>a.widget).flatMap(a=>{
      const taps=a.widgetTaps?.[half] ?? [a.widget.taps[a.widgetTrack][half]];
      return taps.map(t=>({...a,y:t-half*h,handCount:taps.length}));
    });
    for (const a of [...placements,...widgetArms]) {
      const row=a.stream.shift && k===split-1?h-1:a.stream.shift && k===split?0:a.y;
      const point = offset => [a.ax+offset[0],y+row+offset[1]];
      const arm=add(a.arm.name,"arm",a.ax,y+row,{direction:a.direction,resource:a.stream.name,
        rate:a.stream.rate / (a.widget?a.handCount:placements.filter(p=>p.stream===a.stream).length),
        measured:a.measured,mirrorMeasured:a.mirrorMeasured,pickup:point(a.pickup),drop:point(a.drop),input:a.stream.input});
      transfers.get(a.stream).push(arm);
    }
  }
  const low = Math.max(bottom+4+(hasWidget && count%2?h:0),...fluidLines.map(f=>f.branchY+1));
  const high = Math.min(top-4,...fluidLines.map(f=>top+f.branchY-1));
  for (const a of slots) {
    const {input,name,rate} = a.stream;
    const total = count*rate;
    const lanes = {left:input?total/2:0,right:input?total/2:0};
    const armsByTile = new Map();
    for (const arm of transfers.get(a.stream)) {
      const key=(input?arm.pickup:arm.drop).map(tile).join();
      if (!armsByTile.has(key)) armsByTile.set(key,[]);
      armsByTile.get(key).push(arm);
    }
    let path;
    if (a.widget) {
      const under=belt.family.map(name=>({name,...plan.entities[name]})).find(e=>e.category==="underground-belt");
      if (a.widgetTrack===0 && !(under?.max_distance>=5))
        throw new RowGeometryConflict("Для виджета нужна подземная лента с пролётом в пять тайлов.");
      path=widgetSidePath(a,top,count,low,high).map(t=>t.type?{...t,name:under.name}:t);
    } else {
      path=Array.from({length:low-2-(high+2)+1},(_,i)=>({x:a.bx,y:low-2-i,direction:0}));
    }
    if (a.stream.shift) {
      const stub=outputShiftPath(a,path,turnY);
      add(belt.name,"belt",stub.x,stub.y,{direction:0,resource:name,widgetBelt:true,laneShiftStub:true,
        lanes:emptyLanes(),laneLimit:speed/2});
    }
    const taps=path.flatMap(({x,y},i)=>armsByTile.has(routeKey(x,y))?[i]:[]);
    if (taps.length!==armsByTile.size) throw new RowGeometryConflict("Виджет не подводит ленту ко всем рукам.");
    const firstTap=taps[0];
    const outputStart=path[firstTap]?.type==="output"?firstTap-1:firstTap;
    path=input?path.slice(0,taps.at(-1)+1):path.slice(outputStart);
    for (const [i,{x,y,name:prototype,direction,type,pair,widgetBelt,shiftTo}] of path.entries()) {
      const segment = add(prototype || belt.name,type?"beltTunnel":"belt",x,y,{resource:name,direction,laneLimit:speed/2,
        ...(type?{type,pair}:{}),...(a.widget || widgetBelt?{widgetBelt:true}:{})});
      if (shiftTo) {
        segment.laneShiftJoin=true;
        const load=lanes.left+lanes.right;
        lanes.left=lanes.right=0;
        lanes[shiftTo]=load;
      }
      // Входной погрузчик питает обе полосы одним ингредиентом поровну.
      // На тайле показываем максимальную нагрузку до забора / после выкладки.
      if (input) segment.lanes = {...lanes};
      for (const arm of armsByTile.get(routeKey(x,y)) || []) {
        if (input) {
          // На выходном повороте виджета бок забора определяет входящий
          // участок. У последней руки лента затем повернётся к потребителю.
          if (a.widgetTaps && direction%8===4) {
            if (i!==path.length-1 || path[i-1]?.direction!==0)
              throw new RowGeometryConflict("Для бокового забора нужен прямой участок или конец ленты.");
            segment.direction=path[i-1].direction;
          }
          const far = farLane(arm,segment);
          const near = far==="left" ? "right" : "left";
          const fromNear = Math.min(arm.rate,Math.max(0,lanes[near]));
          arm.pickupRates = {[near]:fromNear,[far]:arm.rate-fromNear};
          lanes[near] -= fromNear;
          lanes[far] = Math.max(0,lanes[far]-arm.pickupRates[far]);
        } else {
          arm.dropLane = farLane(arm,segment);
          lanes[arm.dropLane] += arm.rate;
        }
      }
      if (!input) segment.lanes = {...lanes};
    }
    const end=input?path[0]:path.at(-1);
    ports.push({x:end.x,y:end.y,input,name,loader:loader[0]});
    lines.push({name,input,rate:total,laneLimit:speed/2,lanes:input?{left:total/2,right:total/2}:{...lanes}});
  }
  const pipe = fluidLines.length && first("pipe"), under = fluidLines.length && first("underground_pipe");
  const reach = under?.fluid_boxes?.flatMap(b => b.pipe_connections).find(c => c.connection_type==="underground")?.max_underground_distance;
  // Сухие порты уже известны. Жидкостные окончания участвуют в подборе
  // координат, поскольку соседние infinity-pipe тоже соединяются.
  attachTestEndpoints(plan,ports,add);
  function placeLine(f,trunk,tunnelBranches,tunnelTrunk) {
    const {name,input,rate} = f.stream;
    const taps = new Set();
    for (let k=0;k<count;k++) {
      const y = socketY(f,k)+f.branchY-f.y;
      taps.add(y);
      for (let py=socketY(f,k);py!==y;py+=Math.sign(f.branchY-f.y))
        add(pipe.name,"pipe",f.x,py,{resource:name});
      const start = f.lateral ? f.x : f.x+f.side;
      const end = trunk-f.side, distance = (end-start)*f.side;
      if (tunnelBranches && distance>=1 && distance<=reach) {
        if (!f.lateral) add(pipe.name,"pipe",f.x,y,{resource:name});
        add(under.name,"underground",start,y,{resource:name,direction:f.side===1?12:4,pair:[end,y]});
        add(under.name,"underground",end,y,{resource:name,direction:f.side===1?4:12,pair:[start,y]});
      } else {
        for (let x=f.x;x!==trunk;x+=f.side) add(pipe.name,"pipe",x,y,{resource:name});
      }
    }
    const firstY=input?Math.min(...taps):high+1, lastY=input?low-1:Math.max(...taps);
    // В точках ответвления нужен тройник. Между ними оставляем
    // под землёй пролёты, в пределах дальности прототипа.
    const stops=[...new Set([firstY,...taps,lastY])].sort((a,b)=>a-b);
    let next=0;
    for (let y=firstY;y<=lastY;y++) {
      while (stops[next]<y) next++;
      const end=Math.min(stops[next]-1,y+reach);
      if (tunnelTrunk && !taps.has(y) && y!==firstY && end>y) {
        add(under.name,"underground",trunk,y,{resource:name,direction:0,pair:[trunk,end]});
        add(under.name,"underground",trunk,end,{resource:name,direction:8,pair:[trunk,y]});
        y=end;
      } else add(pipe.name,"pipe",trunk,y,{resource:name});
    }
    const port={x:trunk,y:input?lastY:firstY,input,name,fluid:true};
    attachTestEndpoints(plan,[port],add);
    ports.push(port);
    lines.push({name,input,rate:rate*count,lane:"труба"});
  }
  if (fluidLines.length && !pipe) throw Error("Не задан прототип трубы.");
  // Реальные порты машины также имеют направление. Магистраль рядом
  // с чужим портом допустима только при отсутствии поверхностного стыка.
  const sockets=new Map();
  for (const f of fluidLines) for (let k=0;k<count;k++) {
    const key=[f.x,socketY(f,k)].join();
    if (occupied.has(key) || sockets.has(key))
      throw new RowGeometryConflict("Перекрыт жидкостный порт: "+f.stream.name);
    sockets.set(key,{name:f.stream.name,input:f.stream.input,face:f.lateral?(f.side===1?12:4):(f.y<0?8:0)});
  }
  for (const f of fluidLines.filter(port=>!port.lateral)) for (let k=0;k<count;k++) {
    for (const [dx,dy] of dirs) {
      const adjacent=sockets.get([f.x+dx,f.y-k*pitch+dy].join());
      if (adjacent && adjacent.face%8===0 && adjacent.name!==f.stream.name)
        throw new RowGeometryConflict("Торцевые трубы соприкасаются: "+f.stream.name+" / "+adjacent.name);
    }
  }
  function connectedFluidLines() {
    for (const port of ports.filter(p=>p.fluid)) {
      const queue=[occupied.get([port.x,port.y+(port.input?1:-1)].join())];
      const seen=new Set(queue);
      function visit(e) {
        if (e && e.resource===port.name && !seen.has(e) && (e.kind==="pipe" || e.kind==="underground" || e.fluid)) {
          seen.add(e);
          queue.push(e);
        }
      }
      for (const e of queue) {
        const faces=e.kind==="underground" ? [dirs[e.direction/4]] : dirs;
        for (const [dx,dy] of faces) {
          const n=occupied.get([e.x+dx,e.y+dy].join());
          if (n?.kind!=="underground" || (dirs[n.direction/4][0]===-dx && dirs[n.direction/4][1]===-dy)) visit(n);
        }
        if (e.kind==="underground") {
          const [dx,dy]=faces[0];
          let partner;
          for (let step=1;step<=reach;step++) {
            const n=occupied.get([e.x-dx*step,e.y-dy*step].join());
            if (n?.kind==="underground" && n.direction===(e.direction+8)%16) {partner=n;break}
          }
          if (!partner || partner.resource!==e.resource || partner.x!==e.pair[0] || partner.y!==e.pair[1]) return false;
          visit(partner);
        }
      }
      for (const [key,socket] of sockets) {
        // На стенде вход и выход катализатора имеют отдельные окончания.
        // Возврат соединяется на этапе общей трассировки фабрики.
        if (socket.name!==port.name || socket.input!==port.input) continue;
        const mouth=occupied.get(key);
        if (!seen.has(mouth) || (mouth.kind==="underground" && mouth.direction!==socket.face)) return false;
      }
    }
    return true;
  }
  function lineLayouts(f) {
    const edge=f.side<0?0:w-1;
    const sideTracks=[...tracks].filter(x=>(x-edge)*f.side>0);
    // Синтез боковых трасс сначала резервирует вертикальные коридоры.
    // Подземная ветвь может пересекать их, но устье в коридоре запрещено.
    const reserve=plan.eda && plan.edaBeltCorridors?.[f.side] || 0;
    const limit=Math.max(reserve,...sideTracks.map(x=>(x-edge)*f.side))+
      3*fluidLines.filter(line=>line.side===f.side).length;
    const candidates=[];
    for (let offset=1;offset<=limit;offset++) {
      const trunk=edge+f.side*offset;
      const canTunnelBranch=under && f.side*(trunk-f.x)>=(f.lateral?2:3);
      const layouts=[[false,false]];
      if (canTunnelBranch) layouts.push([true,false]);
      if (under) layouts.push([false,true]);
      if (canTunnelBranch) layouts.push([true,true]);
      const signatures=new Set();
      for (const [tunnelBranches,tunnelTrunk] of layouts) {
        const start=entities.length, portCount=ports.length, lineCount=lines.length;
        try {
          placeLine(f,trunk,tunnelBranches,tunnelTrunk);
          const plain=entities.slice(start);
          for (const e of plain) {
            const socket=sockets.get([e.x,e.y].join());
            if (socket?.name===e.resource) e.socketFace=socket.face;
          }
          // Длинные участки прячем. Для коротких сохраняем альтернативу
          // с изоляцией при конфликте соседних жидкостей.
          const compact=tunnelStraightPipes(plain,under,sockets);
          const insulated=tunnelStraightPipes(plain,under,sockets,2);
          for (const tiles of new Set([compact,insulated,plain])) {
            if (reserve && tiles.some(e=>{
              const distance=(e.x-edge)*f.side;
              return distance>=2 && distance<=reserve;
            })) continue;
            const contacts=[];
            let blocked=false;
            for (const e of tiles) {
              const key=[e.x,e.y].join();
              const socket=sockets.get(key);
              if (socket && socket.name!==e.resource && (e.kind!=="underground" || socket.face===e.direction)) {
                blocked=true;
                break;
              }
              const faces=e.kind==="underground"?[dirs[e.direction/4]]:dirs;
              for (const [dx,dy] of faces) contacts.push({key:[e.x+dx,e.y+dy].join(),dx,dy});
            }
            const keys=tiles.map(e=>[e.x,e.y].join());
            const signature=tiles.map((e,i)=>keys[i]+"/"+e.direction).join("|");
            if (!blocked && !signatures.has(signature)) {
              let minX=trunk,maxX=trunk;
              for (const e of tiles) {minX=Math.min(minX,e.x);maxX=Math.max(maxX,e.x)}
              candidates.push({tiles,keys,contacts,port:ports[portCount],line:lines[lineCount],
                minX,maxX});
              signatures.add(signature);
            }
          }
        } catch (error) {
          if (!(error instanceof RowGeometryConflict)) throw error;
        } finally {
          for (const e of entities.splice(start)) occupied.delete([e.x,e.y].join());
          ports.length=portCount;
          lines.length=lineCount;
        }
      }
    }
    return candidates;
  }
  const alternatives=fluidLines.map(lineLayouts);
  let remaining=plan.fluidSearchBudget ?? Infinity;
  let gap;
  function fitsLine(candidate,left,right,limit) {
    if (Math.max(right,candidate.maxX)-Math.min(left,candidate.minX)+1>limit) return false;
    if (candidate.keys.some(key=>occupied.has(key))) return false;
    return !candidate.contacts.some(({key,dx,dy})=>{
      const n=occupied.get(key);
      return n && (n.fluid || n.kind==="pipe" || (n.kind==="underground" &&
        dirs[n.direction/4][0]===-dx && dirs[n.direction/4][1]===-dy));
    });
  }
  function* routes(index,minX,maxX,limit,minimum=0) {
    if (index===fluidLines.length) {
      if (maxX-minX+1>=minimum && connectedFluidLines()) {
        const [issue]=inserterBeltGaps(entities);
        if (issue) gap=issue;
        else yield true;
      }
      return;
    }
    for (const candidate of alternatives[index]) {
      if (!fitsLine(candidate,minX,maxX,limit)) continue;
      if (--remaining<0)
        throw new RowGeometryConflict("Исчерпан лимит соединений труб ряда: "+recipe);
      const left=Math.min(minX,candidate.minX),right=Math.max(maxX,candidate.maxX);
      const {tiles,keys,port,line}=candidate;
      for (let i=0;i<tiles.length;i++) {
        occupied.set(keys[i],tiles[i]);
        entities.push(tiles[i]);
      }
      ports.push(port);
      lines.push(line);
      // Не комбинируем остальные линии, если хотя бы один порт уже отрезан.
      let feasible=true;
      for (let j=index+2;j<alternatives.length;j++) {
        if (!alternatives[j].some(c=>fitsLine(c,left,right,limit))) {feasible=false;break}
      }
      if (feasible) yield* routes(index+1,left,right,limit,minimum);
      for (const key of keys) occupied.delete(key);
      entities.length-=tiles.length;
      ports.pop();
      lines.pop();
    }
    return false;
  }
  let solutions;
  if (alternatives.length) {
    let left=0,right=w-1;
    for (const e of entities) {left=Math.min(left,e.x);right=Math.max(right,e.x+e.w-1)}
    const initial=entities.length, portCount=ports.length, lineCount=lines.length;
    let outerLeft=left,outerRight=right;
    for (const candidates of alternatives) for (const c of candidates) {
      outerLeft=Math.min(outerLeft,c.minX);
      outerRight=Math.max(outerRight,c.maxX);
    }
    let lo=right-left+1,hi=outerRight-outerLeft+1;
    while (lo<hi) {
      const mid=Math.floor((lo+hi)/2);
      if (!routes(0,left,right,mid).next().done) {
        hi=mid;
        for (const e of entities.splice(initial)) occupied.delete([e.x,e.y].join());
        ports.length=portCount;
        lines.length=lineCount;
      } else lo=mid+1;
    }
    solutions=(function*(){
      for (let width=lo;width<=outerRight-outerLeft+1;width++) yield* routes(0,left,right,width,width);
    })();
    if (solutions.next().done) throw new RowGeometryConflict(gap || "Не удалось развести изолированные жидкостные линии.");
  } else {
    const [issue]=inserterBeltGaps(entities);
    if (issue) throw new RowGeometryConflict(issue);
  }
  function snapshot() {
    const replaced=new Map();
    // Два соседних устья экономят место только изоляцией от другой жидкости.
    // Проверяем это уже в выбранной компоновке, где известны все соседи.
    for (const e of entities) {
      if (e.kind!=="underground" || Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y)!==1) continue;
      const ends=[e,occupied.get(e.pair.join())];
      const contact=ends.some(end=>{
        const port=sockets.get([end.x,end.y].join());
        if (port && port.name!==end.resource) return true;
        return dirs.some(([dx,dy],i)=>{
          const original=occupied.get([end.x+dx,end.y+dy].join());
          const n=replaced.get(original) || original;
          return n && n.resource!==end.resource && (n.fluid || n.kind==="pipe" ||
            (n.kind==="underground" && n.direction===(i*4+8)%16));
        });
      });
      if (!contact && !replaced.has(e)) for (const end of ends) {
        const visible={...end,name:pipe.name,kind:"pipe"};
        delete visible.direction;delete visible.pair;
        replaced.set(end,visible);
      }
    }
    const scene = {entities:entities.map(e=>replaced.get(e)||e),lines:[...lines],ports:[...ports],warnings:[...warnings],count,desired,direction,
      alignedSolidPorts:plan.alignedSolidPorts,widgetSideBelts:plan.widgetSideBelts,
      ...(alternate?{alternateFluid:true}:{}),
      ...(shifted.length?{laneShift:plan.outputShift}:{}),...(plan.separateOutputs?{separateOutputs:true}:{})};
    turnInserterBeltEnds(scene);
    // Поворот дальней ленты может подключить её к ближней. В этом случае
    // пробуем другой набор манипуляторов и дорожек.
    const blockedEnd=inserterBeltEnds(scene).find(({connected})=>connected);
    if (blockedEnd) {
      const {x,y}=blockedEnd.belt;
      throw new RowGeometryConflict("Конец ленты должен поворачивать к манипулятору ("+x+", "+y+").");
    }
    setInserterResearchWarning(scene);
    scene.errors = validateScene(scene,plan);
    return scene;
  }
  const firstScene=snapshot();
  if (solutions) layoutContinuations.set(firstScene,(function*(){
    for (const _ of solutions) yield snapshot();
  })());
  return firstScene;
}
