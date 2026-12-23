// Сгенерировано командой node scripts/build-core.js.
function createBuilderCore() {
  "use strict";

// core/layout/geometry.js
const routeDirs=[[0,-1],[1,0],[0,1],[-1,0]];
const routeKey=(x,y)=>x+","+y;

function tileKey([x,y]) {
  return routeKey(Math.floor(x+.5),Math.floor(y+.5));
}

function indexTiles(entities) {
  const tiles=new Map();
  for (const e of entities) {
    for (let x=e.x;x<e.x+e.w;x++) {
      for (let y=e.y;y<e.y+e.h;y++) tiles.set(routeKey(x,y),e);
    }
  }
  return tiles;
}

function blockBounds(entities) {
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for (const e of entities) {
    left=Math.min(left,e.x);
    right=Math.max(right,e.x+e.w-1);
    top=Math.min(top,e.y);
    bottom=Math.max(bottom,e.y+e.h-1);
  }
  return {left,right,top,bottom,width:right-left+1,height:bottom-top+1};
}

// core/layout/connectivity.js
const isFluidTrack=e=>!!e && (e.kind==="pipe" || e.kind==="underground" || e.fluid===true);
const isConveyor=e=>!!e && ["belt","beltTunnel","splitter","loader"].includes(e.kind);
const isTerminal=e=>e?.kind==="source" || e?.kind==="sink";
const oppositeDirection=d=>(d+8)%16;

function pipeReach(prototype) {
  return prototype?.fluid_boxes?.flatMap(box=>box.pipe_connections || [])
    .find(connection=>connection.connection_type==="underground")?.max_underground_distance;
}

function hasSurfaceConnection(from,to,direction) {
  if (!from || !to || from===to) return false;
  if (isFluidTrack(from) && isFluidTrack(to)) {
    return (from.kind!=="underground" || from.direction===direction) &&
      (to.kind!=="underground" || to.direction===oppositeDirection(direction));
  }
  if (from.kind==="source" && to.kind==="loader") return !from.fluid && to.mode==="output" && to.direction===direction;
  if (from.kind==="loader" && to.kind==="sink") return !to.fluid && from.mode==="input" && from.direction===direction;
  return isConveyor(from) && isConveyor(to) && from.direction===direction &&
    (from.kind!=="beltTunnel" || from.type==="output") &&
    (from.kind!=="loader" || from.mode==="output") &&
    (to.kind==="belt" ? to.direction!==oppositeDirection(direction) : to.direction===direction) &&
    (to.kind!=="beltTunnel" || to.type==="input") &&
    (to.kind!=="loader" || to.mode==="input");
}

function surfaceConnections(entities,tiles=indexTiles(entities)) {
  const surface=new Map(entities.map(e=>[e,new Set()]));
  for (const e of entities) {
    if (!isFluidTrack(e) && !isConveyor(e) && !isTerminal(e)) continue;
    for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++) {
      for (const [i,[dx,dy]] of routeDirs.entries()) {
        const next=tiles.get(routeKey(x+dx,y+dy));
        if (hasSurfaceConnection(e,next,4*i)) surface.get(e).add(next);
      }
    }
  }
  return surface;
}

function buildConnectivity(entities,{tiles=indexTiles(entities),prototypes,pipeLimit}={}) {
  const surface=surfaceConnections(entities,tiles);
  const links=new Map([...surface].map(([e,neighbors])=>[e,new Set(neighbors)]));
  const candidates=new Map(),pairs=new Map(),brokenPairs=new Set();
  for (const e of entities) {
    const fluid=e.kind==="underground";
    if (!fluid && e.kind!=="beltTunnel") continue;
    const proto=prototypes?.[e.name];
    const reach=fluid ? (pipeReach(proto) ?? pipeLimit) : proto?.max_distance;
    if (!prototypes && (!fluid || pipeLimit===undefined)) continue;
    const direction=routeDirs[e.direction/4];
    if (!direction || (!fluid && !["input","output"].includes(e.type))) continue;
    const sign=fluid || e.type==="output" ? -1 : 1;
    const [dx,dy]=direction;
    for (let distance=1;distance<=reach;distance++) {
      const next=tiles.get(routeKey(e.x+sign*dx*distance,e.y+sign*dy*distance));
      if (!next || next.kind!==e.kind) continue;
      const facing=fluid ? next.direction===oppositeDirection(e.direction) :
        next.name===e.name && next.direction===e.direction && next.type===(e.type==="input"?"output":"input");
      if (facing) {candidates.set(e,next);break}
    }
  }
  for (const e of entities) {
    if (e.kind!=="underground" && e.kind!=="beltTunnel") continue;
    if (!prototypes && (e.kind!=="underground" || pipeLimit===undefined)) continue;
    const paired=candidates.get(e);
    if (!paired || candidates.get(paired)!==e || paired.resource!==e.resource ||
        e.pair?.[0]!==paired.x || e.pair?.[1]!==paired.y || paired.pair?.[0]!==e.x || paired.pair?.[1]!==e.y) {
      brokenPairs.add(e);
      continue;
    }
    pairs.set(e,paired);
    if (e.kind==="underground" || e.type==="input") links.get(e).add(paired);
  }
  const reverse=new Map(entities.map(e=>[e,new Set()]));
  for (const [e,neighbors] of links) for (const next of neighbors) reverse.get(next).add(e);

  function connects(from,to) {
    const a=tiles.get(tileKey(from)),b=tiles.get(tileKey(to));
    if (!links.get(a)?.has(b)) return false;
    if (pairs.get(a)===b) return true;
    const dx=to[0]-from[0],dy=to[1]-from[1];
    const direction=routeDirs.findIndex(([x,y])=>x===dx && y===dy);
    return direction>=0 && hasSurfaceConnection(a,b,direction*4);
  }
  return {tiles,surface,links,reverse,pairs,brokenPairs,connects};
}

function reachableLogistics(starts,links,accept) {
  const seen=new Set(starts.filter(e=>e && accept(e))),queue=[...seen];
  for (const e of queue) for (const next of links.get(e) || []) {
    if (accept(next) && !seen.has(next)) {seen.add(next);queue.push(next)}
  }
  return seen;
}

// core/plan/productionFlows.js
// flows хранит разность. Для физической петли нужны обе валовые скорости.
function restoreReturnStreams(row,ingredients,results,streams,items,eda=false) {
  const inputs=ingredients || [],outputs=results || [];
  const outputNames=new Set(outputs.map(s=>s.name));
  const common=inputs.filter(s=>outputNames.has(s.name));
  if (!common.length) return streams;
  const flows=row.flows || {};
  const hasEquipmentEffects=row.equipment.modules?.some(Boolean) || row.equipment.beacon;
  const reference=inputs.find(s=>!outputNames.has(s.name) && s.amount>0 && flows[s.name]<0);
  const product=outputs.find(s=>!inputs.some(i=>i.name===s.name) && s.amount>0 &&
    (s.p ?? s.probability ?? 1)===1 && flows[s.name]>0);
  const delta=common.find(s=>{
    const out=outputs.find(o=>o.name===s.name);
    return Number.isFinite(out.amount) && (out.p ?? out.probability ?? 1)===1 &&
      out.amount!==s.amount && flows[s.name] && !hasEquipmentEffects;
  });
  // Для старых планов без частоты оставляем вывод по независимому потоку.
  const operations=eda && row.crafts_per_second!==undefined ? row.crafts_per_second :
    reference ? -flows[reference.name]/reference.amount :
    delta ? flows[delta.name]/(outputs.find(o=>o.name===delta.name).amount-delta.amount) :
    product && !hasEquipmentEffects ? flows[product.name]/product.amount : NaN;
  if (eda && reference && Math.abs(operations*reference.amount+flows[reference.name])>1e-8)
    throw Error("Частота операций не совпадает с расходом "+reference.name+" для "+row.recipe+".");
  const restored=streams.filter(s=>!common.some(i=>i.name===s.name));
  for (const input of common) {
    const {name}=input,output=outputs.find(s=>s.name===name);
    const gross=eda && row.return_flows!==undefined ? row.return_flows?.[name] : undefined;
    const used=input.amount*operations,returned=gross ? gross.output : used+(flows[name] ?? 0);
    if (eda && row.return_flows!==undefined &&
        (!Number.isFinite(gross?.input) || !Number.isFinite(gross?.output) ||
          Math.abs(gross.input-used)>1e-8 || Math.abs(gross.output-gross.input-(flows[name] ?? 0))>1e-8))
      throw Error("Валовые потоки возврата "+name+" не совпадают с расходом или балансом для "+row.recipe+".");
    if (!(operations>0 && used>0 && returned>0 && Number.isFinite(returned)))
      throw Error("Не определены валовые потоки возврата "+name+" для "+row.recipe+". Проверьте состав рецепта и расход за операцию.");
    for (const entry of [input,output]) {
      const incoming=entry===input;
      restored.push({name,input:incoming,fluid:(entry.type || items[name]?.type)==="fluid",
        boxIndex:entry.fluidbox_index,rate:(incoming?used:returned)/row.machines});
    }
  }
  return restored;
}

// Компонента взаимозависимых рецептов занимает один уровень в графе размещения.
function assignProductionLevels(recipes,definitions,items) {
  const producers=new Map(),balance=new Map();
  for (const recipe of recipes.values()) for (const s of recipe.streams) {
    balance.set(s.name,(balance.get(s.name) || 0)+(s.input?-1:1)*s.rate*recipe.machines);
    if (s.input) continue;
    if (!producers.has(s.name)) producers.set(s.name,[]);
    producers.get(s.name).push(recipe);
  }
  for (const r of recipes.values()) delete r.cycle;
  const stack=[],active=new Set(),index=new Map(),low=new Map();
  function visit(r) {
    index.set(r,index.size);low.set(r,index.get(r));stack.push(r);active.add(r);
    const dependencies=r.streams.filter(s=>s.input).flatMap(s=>producers.get(s.name) || []);
    for (const d of dependencies) {
      if (!index.has(d)) {
        visit(d);low.set(r,Math.min(low.get(r),low.get(d)));
      } else if (active.has(d)) low.set(r,Math.min(low.get(r),index.get(d)));
    }
    if (low.get(r)!==index.get(r)) return;
    const group=new Set();
    do {const member=stack.pop();active.delete(member);group.add(member)} while (!group.has(r));
    let level=0;
    for (const member of group) for (const s of member.streams.filter(s=>s.input))
      for (const d of producers.get(s.name) || []) if (!group.has(d)) level=Math.max(level,d.level+1);
    for (const member of group) {
      member.level=level;
      if (group.size>1 || dependencies.includes(r)) member.cycle=r.recipe;
    }
  }
  for (const r of recipes.values()) if (!index.has(r)) visit(r);

  // Сначала запускаем всё, что снабжается извне или уже работающими рецептами.
  const available=new Set([...balance].filter(([,v])=>v < -1e-8).map(([name])=>name));
  const waiting=new Set(recipes.values()),hints=[];
  while (waiting.size) {
    const missing=r=>r.streams.filter(s=>s.input && !available.has(s.name));
    const ready=[...waiting].find(r=>!missing(r).length);
    if (ready) {
      waiting.delete(ready);
      for (const s of ready.streams) if (!s.input) available.add(s.name);
      continue;
    }
    const blocked=[...waiting].find(r=>r.cycle && missing(r).every(s=>
      producers.get(s.name)?.some(p=>p.cycle===r.cycle)));
    if (!blocked) throw Error("Не удалось определить начальную загрузку цикла.");
    for (const s of missing(blocked)) {
      const amount=definitions?.[blocked.recipe]?.ingredients?.find(i=>i.name===s.name)?.amount;
      const name=items[s.name]?.name?.ru || s.name;
      const product=items[definitions?.[blocked.recipe]?.main || blocked.recipe]?.name?.ru || blocked.recipe;
      hints.push("Для запуска «"+product+"» вручную внесите "+name+
        (amount>0?" × "+amount:" (количество за одну операцию не указано)")+" в первую машину.");
      available.add(s.name);
    }
  }
  return hints;
}

// core/search/metrics.js
const metricOrder=Object.freeze(["manipulators","externalPorts","area","splitters","beltLength","turns"]);

function defaultPriorities(eda) {
  return metricOrder.filter(key=>eda || key!=="externalPorts");
}

function validatePriorities(order,eda) {
  const expected=defaultPriorities(eda);
  if (order===undefined) return expected;
  if (!Array.isArray(order) || order.length!==expected.length || !expected.every(key=>order.includes(key)))
    throw Error("Проверьте приоритеты. Каждый критерий должен встречаться ровно один раз.");
  return [...order];
}

function customPriorities(plan) {
  const order=plan.policy?.priorities;
  if (!order) return false;
  const expected=defaultPriorities(plan.eda);
  return order.some((key,i)=>key!==expected[i]);
}

// Порядок хранится в плане. Параллельные поиски не меняют настройки друг друга.
function compareScenarioMetrics(a,b,plan) {
  for (const key of plan?.policy?.priorities ?? metricOrder) {
    const delta=(a[key] ?? 0)-(b[key] ?? 0);
    if (delta) return delta;
  }
  return 0;
}

// Считаем физические колена один раз, даже когда несколько потоков
// проходят по общему участку. Тройник и боковая загрузка не являются коленами.
function countLogisticTurns(entities) {
  const tiles=indexTiles(entities.filter(e=>isConveyor(e) || isFluidTrack(e)));
  let turns=0;
  for (const e of entities) {
    if (e.kind!=="pipe" && e.kind!=="belt") continue;
    const faces=[];
    for (const [i,[dx,dy]] of routeDirs.entries()) {
      const n=tiles.get(routeKey(e.x+dx,e.y+dy)),d=4*i;
      if (e.kind==="pipe" ? e.socketFace===d || hasSurfaceConnection(e,n,d) :
          hasSurfaceConnection(n,e,oppositeDirection(d))) faces.push(d);
    }
    if (e.kind==="belt") faces.push(e.direction);
    if (faces.length===2 && faces[0]%8!==faces[1]%8) turns++;
  }
  return turns;
}

function scenarioMetrics(scene,plan) {
  const {width,height}=scene.entities.length?blockBounds(scene.entities):{width:0,height:0};
  const distance=(a,b)=>Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
  let manipulators=0,splitters=0,beltLength=0,routeLength=0,underground=0,machineArea=0,beacons=0,poles=0,longInserters=0;
  for (const e of scene.entities) {
    if (e.kind==="machine") machineArea+=e.w*e.h;
    if (e.kind==="beacon") beacons++;
    if (e.kind==="pole") poles++;
    if (e.kind==="splitter") splitters++;
    if (e.kind==="belt" || e.kind==="beltTunnel") beltLength+=e.w*e.h;
    if (e.kind==="arm") {
      manipulators++;
      const proto=plan.entities[e.name];
      if (Math.hypot(...(proto?.pickup_position || [0,0]))>=2 ||
          Math.hypot(...(proto?.insert_position || [0,0]))>=2 || e.name==="long-handed-inserter") longInserters++;
    }
    if (["belt","pipe","splitter","beltTunnel","underground"].includes(e.kind)) routeLength+=e.w*e.h;
    if (e.pair && (e.x<e.pair[0] || (e.x===e.pair[0] && e.y<e.pair[1]))) {
      underground++;
      if (e.kind==="beltTunnel") beltLength+=distance([e.x,e.y],e.pair)-1;
      routeLength+=distance([e.x,e.y],e.pair)-1;
    }
  }
  // На ранних этапах окончания стендовые. После трассировки считаем
  // физические источники и поглотители, даже если у них несколько трасс.
  const ports=plan.eda && (scene.stage>=4 || plan.policy?.compactBlocks && !scene.stage && scene.ports)?
    {externalPorts:scene.entities.filter(isTerminal).length}:{};
  return {manipulators,...ports,splitters,beltLength,width,height,area:width*height,machineArea,routeLength,underground,beacons,poles,longInserters,
    turns:countLogisticTurns(scene.entities)};
}

// core/search/scenarioPolicy.js
// Только данные профиля пересекают границу Worker. Исполнители и проверки
// берутся из ядра, импорт проекта не загружает исполняемый код.
const scenarioProfiles={
  se:{title:"Space Exploration",space:true,multipleBeacons:false},
  vanilla:{title:"Базовая игра",space:false,multipleBeacons:true},
  custom:{title:"Другой набор модов",space:false,multipleBeacons:false}
};

function scenarioEnabled(plan,id) {
  if (!plan?.eda && factoryScenarios[4].some(s=>s.edaOnly && s.id===id)) return false;
  const disabled=plan?.policy?.disabled;
  if (!disabled?.length) return true;
  if (disabled.includes(id)) return false;
  return !Object.values(factoryScenarios).some(group=>group.some(s=>s.id===id &&
    Object.values(s.requires||{}).some(parent=>disabled.includes(parent))));
}

function scenarioPolicy(settings={}) {
  if (!settings || typeof settings!=="object" || Array.isArray(settings)) throw Error("Некорректные настройки сценариев.");
  const {profile="se",disabled=[]}=settings;
  if (typeof profile!=="string" || !Object.hasOwn(scenarioProfiles,profile)) throw Error("Неизвестный профиль модов.");
  const preset=scenarioProfiles[profile];
  const optional=Object.values(factoryScenarios).flat().filter(s=>!["base","manual"].includes(s.id));
  if (!Array.isArray(disabled) || disabled.some(id=>!optional.some(s=>s.id===id)))
    throw Error("Отключать можно только дополнительные сценарии построителя.");
  const policy={profile,disabled:optional.map(s=>s.id).filter(id=>disabled.includes(id))};
  if (settings.compactBlocks!==undefined && typeof settings.compactBlocks!=="boolean")
    throw Error("Проверьте настройку минимума сундуков.");
  // Сохраняем и явное отключение при передаче в Worker и экспорте проекта.
  if (settings.eda===true) policy.compactBlocks=settings.compactBlocks ?? true;
  for (const key of ["space","multipleBeacons"]) {
    policy[key]=profile==="custom" && Object.hasOwn(settings,key)?settings[key]:preset[key];
    if (typeof policy[key]!=="boolean") throw Error("Проверьте правила профиля модов.");
  }
  policy.priorities=validatePriorities(settings.priorities,settings.eda===true);
  return policy;
}

function requestedBeacons(request,plan) {
  if (!request) return 0;
  const n=request.count===undefined?1:request.count;
  if (!plan.policy?.multipleBeacons && n!==0 && n!==1)
    throw Error("Количество маяков должно быть равно 0 или 1");
  if (!Number.isSafeInteger(n) || n<0) throw Error("Нужно целое неотрицательное количество маяков");
  return n;
}

// core/plan/parser.js
function recipeMachineRate(recipe,stream) {
  const count=Math.ceil(recipe.machines);
  return count===recipe.machines?stream.rate:stream.rate*recipe.machines/count;
}

function scenarioRowPlan(plan,id,flags={}) {
  const recipe=plan.recipes.get(id),total=Math.ceil(recipe.machines);
  const options={pairedColumns:Math.min(total,recipe.lanes)>1,...flags};
  if (total===recipe.machines)
    return Object.entries(options).every(([key,value])=>plan[key]===value)?plan:{...plan,...options};
  const recipes=new Map(plan.recipes);
  recipes.set(id,{...recipe,machines:total,
    streams:recipe.streams.map(stream=>({...stream,rate:recipeMachineRate(recipe,stream)}))});
  return {...plan,...options,recipes};
}

function rateUnitSeconds(unit) {
  const time=typeof unit==="string" &&
    /^(?:items?|fluids?|(?:fluid[ _-])?units?)?\s*\/\s*(s|min|h)$/i.exec(unit.trim())?.[1];
  if (!time) throw Error("Неизвестная единица производительности: "+unit);
  return {s:1,min:60,h:3600}[time.toLowerCase()];
}

function validateProductionTargets(raw,recipes) {
  const targets=raw.targets;
  if (targets!=null && !Array.isArray(targets))
    throw Error("Цели производства должны быть массивом.");
  const defaultUnit=raw.unit ?? raw.rateUnit ?? "/s";
  const defaultSeconds=rateUnitSeconds(defaultUnit);
  if (!targets?.length) return;
  const required=new Map(),net=new Map();
  for (const [index,target] of targets.entries()) {
    const name=target?.product ?? target?.item;
    if (typeof name!=="string" || !name.trim())
      throw Error("Некорректная цель производства: "+name);
    // Подцель SE Planner описывает внутренний расход, уже учтённый в flows.
    if (target.parent!==undefined) {
      const seen=new Set([index+1]);
      for (let parent=target.parent;parent!==undefined;parent=targets[parent-1].parent) {
        if (!Number.isInteger(parent) || !targets[parent-1] || seen.has(parent))
          throw Error("Некорректная связь подцели: "+name);
        seen.add(parent);
      }
      if (target.rate===undefined) continue;
    }
    if (!Number.isFinite(target.rate) || target.rate<0)
      throw Error("Некорректная цель производства: "+name);
    const unit=target.unit ?? target.rateUnit;
    const seconds=unit==null?defaultSeconds:rateUnitSeconds(unit);
    required.set(name,(required.get(name) ?? 0)+target.rate/seconds);
  }
  for (const recipe of recipes.values()) {
    for (const [name,rate] of Object.entries(recipe.flows || {}))
      net.set(name,(net.get(name) ?? 0)+rate);
    const fuel=recipe.equipment.fuel;
    if (fuel) net.set(fuel.name,(net.get(fuel.name) ?? 0)-fuel.rate);
  }
  for (const [name,rate] of required)
    if ((net.get(name) ?? 0)+1e-8<rate)
      throw Error("Чистый выпуск ниже цели производства: "+name);
}

function validateModules(modules,prototype,label) {
  if (modules==null) return;
  if (!Array.isArray(modules))
    throw Error("Модули должны быть массивом слотов: "+label);
  for (const name of modules)
    if (name!==null && (typeof name!=="string" || !name.trim()))
      throw Error("Некорректное имя модуля: "+label);
  if (Number.isFinite(prototype.module_slots) && modules.length>prototype.module_slots)
    throw Error("Недостаточно слотов для модулей: "+label);
}

function coalFuel(machine,machines,recipe) {
  const usage=typeof machine.energy_usage==="string" &&
    /^(\d+(?:\.\d+)?)\s*(W|kW|MW|GW)$/.exec(machine.energy_usage.trim());
  const watts=usage?Number(usage[1])*{W:1,kW:1e3,MW:1e6,GW:1e9}[usage[2]]:NaN;
  const source=machine.energy_source;
  if (!(Number.isFinite(watts) && watts>0) ||
      (source?.type ?? "burner")!=="burner" || !(Number.isFinite(source?.effectivity ?? 1) && (source?.effectivity ?? 1)>0))
    throw Error("Не удалось рассчитать расход угля для рецепта "+recipe+". Проверьте мощность и КПД.");
  const coalEnergy=4e6;
  return {name:"coal",rate:watts/(coalEnergy*(source?.effectivity ?? 1))*Math.ceil(machines)};
}

// Информация о подвозе из решателя отличается от распоряжения raw в настройках.
// Дефицит не может превращаться во внешний вход при переходе к геометрии.
function checkBuildBalance(raw,recipes) {
  const balance=raw.balance;
  if (balance!==undefined) {
    for (const rates of [balance.deficit,balance.imports]) {
      if (!rates || typeof rates!=="object" || Array.isArray(rates) ||
          Object.values(rates).some(rate=>!Number.isFinite(rate) || rate<0))
        throw Error("Некорректный баланс ввоза или дефицита.");
    }
    const missing=Object.entries(balance.deficit).filter(([,rate])=>rate>1e-8);
    if (missing.length) throw Error("Дефицит в планировщике: "+missing.map(([name,rate])=>name+" ("+Number(rate.toPrecision(6))+"/с)").join(", ")+
      ". Добавьте производство или разрешите ввоз в планировщике.");
  }
  if (raw.produce!==undefined && !Array.isArray(raw.produce)) throw Error("Поле produce должно быть массивом.");
  const mandatory=new Set(raw.produce || []),net=new Map();
  for (const r of recipes.values()) for (const [name,rate] of Object.entries(r.flows || {}))
    net.set(name,(net.get(name) || 0)+rate);
  for (const [name,rate] of net) {
    if (rate>=-1e-8) continue;
    if (mandatory.has(name)) throw Error("Недостаточно собственного производства "+name+". Ввоз запрещён в плане.");
    if (balance && -rate>(balance.imports[name] ?? 0)+1e-8)
      throw Error("Планировщик не подтвердил необходимый ввоз "+name+".");
  }
}

function checkBuildSurface(raw,recipes,policy) {
  let kind,name;
  function requireKind(value,id) {
    if (!value || value==="any") return;
    if (value==="space" && !policy.space) throw Error("Профиль не поддерживает космическую поверхность: "+id);
    if (!["ground","space"].includes(value) || (kind && value!==kind))
      throw Error("Несовместимые поверхности у "+id+". В разделе «Фабрика → Для сборки» выберите общую поверхность.");
    kind=value;
  }
  for (const [id,row] of recipes) {
    const surface=row.surface ?? raw.surface;
    requireKind(surface?.kind,id);
    if (surface?.name) {
      if (name && name!==surface.name)
        throw Error("Нельзя разместить один чертёж на разных поверхностях: "+name+" и "+surface.name+".");
      name=surface.name;
    }
    requireKind(row.machine.placement,id);
    if (row.equipment.beacon) requireKind(raw.meta.entities[row.equipment.beacon.name].placement,id);
  }
  return kind;
}

function parsePlan(raw,settings) {
  const policy=scenarioPolicy(settings);
  const eda=settings?.eda===true,edaNotes=[],idle=[],seen=new Set();
  if (eda && raw?.balance!==undefined && raw.balance?.status!=="ok")
    throw Error(raw.balance?.message || "Нет успешного расчёта фабрики в планировщике.");
  if (!policy.space && raw?.surface?.kind==="space")
    throw Error("Профиль не поддерживает космическую поверхность. Выберите другой профиль сценариев.");
  const entities = raw?.meta?.entities;
  if (!entities || !Array.isArray(raw.recipes) || !raw.recipes.length)
    throw Error("Нужны meta.entities и непустой список recipes.");
  const defaults = raw.settings?.build_defaults || {};
  let surfaceKind;
  const equipment = key => [defaults[key] || []].flat().map(name => {
    if (!entities[name]) throw Error("Нет прототипа " + name);
    return { ...entities[name], name };
  }).filter(p=>!surfaceKind || !p.placement || p.placement==="any" || p.placement===surfaceKind);
  let items=raw.meta.items || {};
  const recipes = new Map();
  for (const row of raw.recipes) {
    const id = row.recipe;
    const machine = entities[row.equipment?.machine];
    if (eda && row.unavailable) throw Error("Для рецепта нет доступной машины: "+id);
    if (!id || seen.has(id) || !machine?.size) throw Error("Некорректный рецепт или машина: " + id);
    seen.add(id);
    if (eda && row.machines===0 && row.crafts_per_second===0 &&
        row.flows && typeof row.flows==="object" && !Array.isArray(row.flows) &&
        Object.values(row.flows).every(rate=>rate===0) && !row.equipment.fuel && !row.return_flows) {
      idle.push(id);
      continue;
    }
    if (eda && row.crafts_per_second!==undefined && !(Number.isFinite(row.crafts_per_second) && row.crafts_per_second>0))
      throw Error("Некорректная частота операций crafts_per_second для "+id+".");
    if (!(Number.isFinite(row.machines) && row.machines > 0 && Number.isInteger(row.lanes) && row.lanes > 0))
      throw Error("Проверьте machines и lanes: " + id);
    const {modules, beacon} = row.equipment;
    validateModules(modules,machine,id+" — машина");
    let beaconCount;
    try {beaconCount=requestedBeacons(beacon,{policy})}
    catch (error) {throw Error(error.message+": "+id)}
    if (beacon!=null && beaconCount!==0) {
      if (!beaconResponsive({entities},{name:row.equipment.machine}))
        throw Error("Машина не воспринимает эффекты маяка: "+id);
      const name=beacon.name;
      const prototype=typeof name==="string" && name.trim() && Object.hasOwn(entities,name) && entities[name];
      if (!prototype) throw Error("Нет прототипа маяка "+(name ?? "без имени")+" для рецепта "+id);
      validateModules(beacon.modules,prototype,id+" — маяк "+name);
    }
    const definition = raw.meta.recipes?.[id] || {};
    const ingredients = definition.ingredients;
    const results = definition.results?.filter(entry => (entry.p ?? entry.probability ?? 1) !== 0);
    const inputNames = new Set(ingredients?.map(entry => entry.name));
    const outputNames = new Set(results?.map(entry => entry.name));
    const flows = row.flows || {};
    const hasFuel=Object.hasOwn(row.equipment,"fuel");
    const useCoal=!hasFuel && (machine.energy_source?.type==="burner" ||
      ["steel-furnace","stone-furnace","burner-assembling-machine"].includes(row.equipment.machine));
    const fuel=useCoal?coalFuel(machine,row.machines,id):row.equipment.fuel;
    if (hasFuel || useCoal) {
      if (!fuel || typeof fuel!=="object" || Array.isArray(fuel) ||
          typeof fuel.name!=="string" || !fuel.name.trim() || !Number.isFinite(fuel.rate) || fuel.rate<=0)
        throw Error("Некорректное топливо для рецепта "+id+". Укажите имя и положительный расход в секунду.");
      const {name}=fuel;
      if (Object.hasOwn(flows,name))
        throw Error("Топливо "+name+" уже указано в flows для рецепта "+id+".");
      if (name==="coal" && !Object.hasOwn(items,name))
        items={...items,coal:{type:"item",stack:50}};
      const item=Object.hasOwn(items,name)?items[name]:undefined;
      if (!Number.isInteger(item?.stack) || item.stack<=0 || item.type==="fluid")
        throw Error("Не указан положительный размер стопки топлива "+name+" для рецепта "+id+".");
    }
    for (const name of inputNames)
      if (!outputNames.has(name) && !(flows[name] < 0))
        throw Error("Отсутствует входной поток " + name + " для рецепта " + id);
    for (const name of outputNames)
      if (!inputNames.has(name) && !(flows[name] > 0))
        throw Error("Отсутствует выходной поток " + name + " для рецепта " + id);
    const order = [...inputNames, ...outputNames];
    let streams = Object.entries(flows).filter(([,rate]) => rate !== 0).map(([name,rate]) => {
      if (!Number.isFinite(rate)) throw Error("Некорректный поток: " + name);
      const input = rate < 0;
      const entries = input ? ingredients : results;
      const entry = entries?.find(x => x.name === name);
      if (entries && !entry) throw Error("Недопустимый поток " + name + " для рецепта " + id);
      return {name, input, fluid: (entry?.type || items[name]?.type) === "fluid",
        boxIndex: entry?.fluidbox_index, rate: Math.abs(rate) / row.machines};
    }).sort((a,b) => order.indexOf(a.name)-order.indexOf(b.name));
    streams=restoreReturnStreams(row,ingredients,results,streams,items,eda);
    if (!streams.length) throw Error("Нет потоков: " + id);
    if (fuel) streams.push({name:fuel.name,input:true,fluid:false,fuel:true,rate:fuel.rate/row.machines});
    const rowEquipment=beaconCount===0?{...row.equipment,beacon:null}:row.equipment;
    recipes.set(id, {...row, machine, streams,
      equipment:useCoal?{...rowEquipment,fuel}:rowEquipment});
  }
  const fluidboxIndices=raw.meta.model?.fluidbox_indices===true;
  if (eda) {
    checkBuildBalance(raw,recipes);
    if (!recipes.size) throw Error("Нет активных рецептов. Проверьте цели и расчёт в планировщике.");
    if (idle.length) edaNotes.push("Пропущены строки с нулевым выпуском и расходом: "+idle.join(", ")+".");
    surfaceKind=checkBuildSurface(raw,recipes,policy);
    const streams=[...recipes.values()].flatMap(r=>r.streams);
    const fluid=streams.some(s=>s.fluid);
    if (fluid && !fluidboxIndices)
      edaNotes.push("Старый план может не содержать индексы жидкостных портов. Обновите JSON в планировщике.");
    const categories={pole:"опоры",lamp:"лампы"};
    if (streams.some(s=>!s.fluid)) Object.assign(categories,{belt:"конвейеры",inserter:"манипуляторы"});
    if (fluid) Object.assign(categories,{pipe:"трубы",underground_pipe:"подземные трубы"});
    for (const [key,label] of Object.entries(categories)) {
      if (defaults[key]?.length && !equipment(key).length)
        throw Error("Выбранные "+label+" несовместимы с машинами. В разделе «Фабрика → Для сборки» выберите "+
          (surfaceKind==="space"?"орбиту":"планету")+" и повторите расчёт.");
    }
  }
  validateProductionTargets(raw,recipes);
  const startupHints=assignProductionLevels(recipes,raw.meta.recipes,items);
  const inserterResearchLevel=raw.settings?.inserter_research_level ?? undefined;
  if (inserterResearchLevel!==undefined &&
      (!Number.isInteger(inserterResearchLevel) || inserterResearchLevel<0 || inserterResearchLevel>7))
    throw Error("Уровень грузоподъёмности манипуляторов должен быть целым числом от 0 до 7.");
  return {policy,startupHints,recipes, entities, equipment, items, factorioVersion:raw.meta.model?.factorio,
    ...(eda?{eda:true,edaNotes,recipeDefinitions:raw.meta.recipes || {},fluidboxIndices}:{}),
    inserterResearchLevel};
}

// core/plan/widgetCatalog.js
async function readWidgetCatalog(files) {
  const catalog={},errors=[];
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith(".txt")) continue;
    try {
      const text=(await file.text()).trim();
      if (!text.startsWith("0")) throw Error("Нужна строка чертежа Factorio.");
      const bytes=Uint8Array.from(atob(text.slice(1)),ch=>ch.charCodeAt(0));
      const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
      const {blueprint}=JSON.parse(await new Response(stream).text());
      if (!Array.isArray(blueprint?.entities)) throw Error("В файле нет отдельного чертежа.");
      const widget=classifyWidget(blueprint.entities);
      if (!widget) throw Error("Геометрия не совпадает с поддерживаемым виджетом.");
      if (catalog[widget.kind]) throw Error("В каталоге уже есть виджет этой схемы.");
      catalog[widget.kind]={...widget,name:file.name.replace(/\.txt$/i,"")};
    } catch(error) {errors.push(file.name+" — "+error.message)}
  }
  return {catalog,errors};
}

function classifyWidget(entities) {
  if (matchesDoubleMix(entities)) return {kind:"doubleMix"};
  const belts=entities.filter(e=>e.name.endsWith("transport-belt"));
  const at=(x,y)=>belts.find(e=>e.position.x===x && e.position.y===y);
  const direction=e=>e?.direction ?? 0;
  if (belts.length===3 && entities.length===7) {
    const center=belts.find(e=>direction(e)===0),{x,y}=center?.position || {};
    if (center && direction(at(x-1,y))===4 && direction(at(x+1,y))===12 &&
        [-1,1].every(dx=>entities.some(e=>e.type==="output" && e.position.x===x+dx &&
          e.position.y===y+1 && direction(e)===0)))
      return {kind:"sharedBelt",branches:[{side:"left",dx:-1,direction:4},{side:"right",dx:1,direction:12}]};
  }
  // В примере могут остаться машины, питание и стендовые окончания.
  for (const turn of belts) {
    if (![4,12].includes(direction(turn))) continue;
    const side=direction(turn)===12?1:-1,{x,y}=turn.position;
    if (laneShiftTiles.every(([dx,dy,d])=>{
      const e=at(x+side*dx,y+dy);
      return e && direction(e)===(side===1?d:(16-d)%16);
    })) return {...outputLaneShift};
  }
  const mouths=entities.filter(e=>e.name.endsWith("underground-belt"));
  const head=mouths.find(e=>e.type==="output"),tail=mouths.find(e=>e.type==="input");
  if (belts.length!==8 || mouths.length!==2 || !head || !tail) return null;
  const {x,y}=head.position;
  const arms=entities.filter(e=>e.name.endsWith("inserter")).map(e=>e.position.y-y).sort((a,b)=>a-b);
  if (tail.position.x!==x || tail.position.y!==y+5 || direction(head)!==0 || direction(tail)!==0 ||
      arms.join()!=="0,2,3,5" || entities.some(e=>e.name.endsWith("inserter") &&
        (e.position.x!==x+1 || direction(e)!==12))) return null;
  const path=[[x-1,5],[x-1,4],[x,4],[x,3],[x,2],[x,1],[x-1,1],[x-1,0]];
  if (path.some(([px,dy],i)=>!at(px,y+dy) || direction(at(px,y+dy))!==({1:4,5:12}[i] || 0))) return null;
  return {kind:"sideBelts",pitch:6,paths:[
    [{dx:0,dy:5,direction:0,type:"input",mate:0},{dx:0,dy:0,direction:0,type:"output",mate:5}],
    path.map(([px,dy])=>({dx:px-x,dy,direction:direction(at(px,y+dy))}))
  ],taps:[[arms[0],arms[3]],[arms[1],arms[2]]]};
}

// Встроенный вариант распознанной схемы «Два белта в одну машину без длинных».
// Нужен и при локальном открытии HTML без доступа браузера к папке виджетов.
const pairedSideTracks={kind:"sideBelts",name:"Две линии с подземным обходом",pitch:6,
  paths:[
    [{dx:0,dy:5,direction:0,type:"input",mate:0},{dx:0,dy:0,direction:0,type:"output",mate:5}],
    [[-1,5,0],[-1,4,4],[0,4,0],[0,3,0],[0,2,0],[0,1,12],[-1,1,0],[-1,0,0]]
      .map(([dx,dy,direction])=>({dx,dy,direction}))
  ],taps:[[0,5],[2,3]]};

function* widgetSideAssignments(solids,w,h,arms,widget) {
  if (h!==3 || solids.length<(widget.pairOnly?2:3) || solids.length>4) return;
  const arm=arms.find(a=>Math.round(-a.pickup_position[1])===1 &&
    Math.round(a.insert_position[1])===1 && !a.pickup_position[0] && !a.insert_position[0]);
  if (!arm) return;
  for (let mask=0;mask<2**solids.length;mask++) {
    const groups=[0,1].map(side=>solids.filter((_,i)=>((mask>>i)&1)===side));
    if (groups.some(g=>g.length>2)) continue;
    for (let order=0;order<4;order++) {
      if (groups.some((g,i)=>g.length<2 && ((order>>i)&1))) continue;
      yield groups.flatMap((group,i)=>{
        const side=i===0?-1:1,ax=i===0?-1:w;
        const ordered=(order>>i)&1?[...group].reverse():group;
        return ordered.map((stream,index)=>{
          const sign=stream.input?side:-side,rotate=([x,y])=>[-sign*y,sign*x];
          return {stream,arm,ax,bx:ax+side*(index+1),direction:sign===1?4:12,
            pickup:rotate(arm.pickup_position),drop:rotate(arm.insert_position),side,
            widget:group.length===2?widget:undefined,widgetTrack:index,rows:[1]};
        });
      });
    }
  }
}

function widgetSideMinimumTracks(plan,stream,belt,arms) {
  const rate=Math.max(0,...arms.filter(a=>Math.round(-a.pickup_position[1])===1 &&
    Math.round(a.insert_position[1])===1).flatMap(a=>inserterResearchRates(plan,a,belt,stream)
    .filter(s=>plan.inserterResearchLevel===undefined || s.level===plan.inserterResearchLevel).map(s=>s.rate)));
  return rate>0?Math.ceil(stream.rate/rate-1e-10):1;
}

function widgetSidePath(slot,top,count,low,high) {
  const {widget,widgetTrack,side,ax,bx}=slot,inner=ax+side;
  const groups=Math.ceil(count/2),path=[];
  for (let y=low-2;y>=top+groups*widget.pitch;y--) path.push({x:bx,y,direction:0});
  for (let group=groups-1;group>=0;group--) {
    const y=top+group*widget.pitch;
    for (const spec of widget.paths[widgetTrack]) {
      const x=inner-side*spec.dx;
      path.push({x,y:y+spec.dy,direction:side===1?(16-spec.direction)%16:spec.direction,
        ...(spec.type?{type:spec.type,pair:[x,y+spec.mate]}:{})});
    }
  }
  for (let y=top-1;y>=high+2;y--) path.push({x:bx,y,direction:0});
  return path;
}

// Обход на правой стороне машины от нижнего поворота к верхнему.
// Последний тайл оставляет прямой вход у места боковой загрузки.
const laneShiftTiles=[[0,0,12],[-1,0,0],[-1,-1,0],[-1,-2,4],[0,-2,0],[0,-1,0]];
const outputLaneShift={kind:"laneShift",name:"Смена полосы на выходе"};

function outputShiftPath(slot,path,y) {
  const side=slot.bx-slot.ax;
  const start=path.findIndex(t=>t.y===y);
  if (Math.abs(side)!==1 || start<0 || start+2>=path.length)
    throw new RowGeometryConflict("Нет места для смены полосы.");
  const tiles=laneShiftTiles.map(([dx,dy,d])=>({
    x:slot.bx+side*dx,y:y+dy,direction:side===1?d:(16-d)%16,widgetBelt:true
  }));
  const stub=tiles.pop();
  tiles.at(-1).shiftTo=side===1?"left":"right";
  path.splice(start,3,...tiles);
  return stub;
}

// core/validation/validator.js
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

// core/logistics/factoryLogistics.js
function validateTerminal(anchor,port,plan,network,used,errors) {
  const {input,name,fluid,loader}=port;
  const direction=input?network.reverse:network.links;
  const kind=input?"source":"sink";
  const terminal=fluid?anchor:[...(direction.get(anchor) || [])].find(e=>e.kind===kind);
  const label=name+" ("+(anchor?anchor.x+", "+anchor.y:"нет стыка")+")";
  if (terminal?.kind!==kind || terminal.resource!==name || used.has(terminal)) {
    errors.add("Нет отдельного внешнего окончания: "+label);
    return;
  }
  used.add(terminal);
  const settings=terminal.infinity_settings;
  if (fluid) {
    if (terminal.name!=="infinity-pipe" || terminal.fluid!==true || settings?.name!==name ||
        settings.percentage!==(input?1:0) || settings.mode!==(input?"at-least":"at-most"))
      errors.add("Неверные настройки бесконечной трубы: "+label);
    return terminal;
  }
  const directionOut=portOutward(port);
  const expectedDirection=input?oppositeDirection(directionOut):directionOut;
  if (anchor.kind!=="loader" || anchor.name!==loader || anchor.resource!==name ||
      anchor.mode!==(input?"output":"input") || anchor.direction!==expectedDirection || used.has(anchor))
    errors.add("Неверный загрузчик: "+label);
  used.add(anchor);
  const filter=settings?.filters?.[0];
  const valid=input?settings?.filters?.length===1 && filter?.index===1 && filter.name===name &&
    filter.count===(plan.items[name]?.stack || 1) && filter.mode==="at-least" && !settings.remove_unfiltered_items:
    settings?.remove_unfiltered_items===true && !settings.filters?.length;
  if (terminal.name!=="infinity-chest" || terminal.fluid || !valid)
    errors.add("Неверные настройки бесконечного сундука: "+label);
  return terminal;
}

function validateTestTerminals(scene,plan,network,errors) {
  const used=new Set();
  for (const port of scene.ports.filter(p=>p && !p.connected)) {
    const at=network.tiles.get(routeKey(port.x,port.y));
    const links=(port.input?network.reverse:network.links).get(at);
    const anchor=[...(links || [])].find(e=>e.kind===(port.fluid?(port.input?"source":"sink"):"loader") &&
      e.resource===port.name);
    validateTerminal(anchor,port,plan,network,used,errors);
  }
  validateUnusedTerminals(scene,used,errors);
}

function validateUnusedTerminals(scene,used,errors) {
  for (const e of scene.entities) {
    if ((isTerminal(e) || e.kind==="loader" || ["infinity-pipe","infinity-chest"].includes(e.name)) && !used.has(e))
      errors.add("Окончание без порта или трассы: "+e.resource+" ("+e.x+", "+e.y+").");
  }
}

function validateFactoryRoutes(scene,plan,tiles,errors,network=buildConnectivity(scene.entities,{tiles,prototypes:plan.entities})) {
  const at=point=>point && tiles.get(tileKey(point));
  const routes=new Map(),loads=new Map();
  for (const route of Array.isArray(scene.routes)?scene.routes:[]) {
    const {start,finish}=route || {};
    const point=p=>p && Number.isInteger(p.x) && Number.isInteger(p.y);
    const a=route?.startAnchor || (point(start) && {x:start.x,y:start.y+1});
    const b=route?.finishAnchor || (point(finish) && {x:finish.x,y:finish.y-1});
    if (!point(start) || !point(finish) || !point(a) || !point(b) || !Array.isArray(route.path) || !route.path.every(p=>
        Array.isArray(p) && p.length===2 && p.every(Number.isInteger))) {
      errors.add("Некорректные координаты трассы: "+route?.name);
      continue;
    }
    const points=[[a.x,a.y],...route.path,[b.x,b.y]];
    let terminalLanes=route.lanes;
    const onRoute=e=>e?.resource===route.name && (route.fluid?isFluidTrack(e):isConveyor(e));
    if (scene.stage>=4 || scene.blockRouting) {
      const limit=route.fluid?Infinity:plan.equipment("belt")[0]?.speed*240;
      const validLanes=route.fluid?!route.lanes:route.lanes && beltSides.every(side=>
        route.lanes[side]>=0 && route.lanes[side]<=limit+flowTolerance) &&
        sameFlowRate(route.lanes.left+route.lanes.right,route.rate);
      if (!(Number.isFinite(route.rate) && route.rate>0) || !validLanes)
        errors.add("Недопустимый поток трассы: "+route.name);
      // До разделителя один участок несёт сумму потоков всех его ветвей.
      if (!route.fluid && route.lanes) for (const [i,point] of route.path.entries()) {
        const e=at(point);
        if (!["belt","beltTunnel"].includes(e?.kind)) continue;
        // При боковой загрузке выпускной ленты обе исходные полосы
        // попадают на ближнюю. Направление определяется фактическим стыком.
        if (plan.eda && !route.to && e.kind==="belt" && network.reverse.get(e).size>1) {
          const prev=at(points[i]);
          if (prev?.kind==="belt" && prev.direction!==e.direction) {
            const [dx,dy]=routeDirs[e.direction/4] || [0,0];
            const side=(prev.x-e.x)*(-dy)+(prev.y-e.y)*dx<0?"left":"right";
            terminalLanes={...emptyLanes(),[side]:route.rate};
          }
        }
        if (!loads.has(e)) loads.set(e,emptyLanes());
        for (const side of beltSides) loads.get(e)[side]+=terminalLanes[side];
      }
    }
    const track=points.map(at);
    const broken=points.findIndex((p,i)=>{
      if (!onRoute(track[i])) return true;
      if (!i || network.connects(points[i-1],p)) return false;
      // Два соседних тайла одного разделителя связаны внутри сущности.
      return track[i].kind!=="splitter" || track[i-1]!==track[i] ||
        Math.abs(points[i-1][0]-p[0])+Math.abs(points[i-1][1]-p[1])!==1;
    });
    if (broken>=0) {
      errors.add("Разрыв трассы "+route.name+" у тайла ("+points[broken]+").");
      continue;
    }
    routes.set(route,{first:track[0],last:track.at(-1),terminalLanes});
  }
  for (const [e,load] of loads) if (beltSides.some(side=>!sameFlowRate(e.lanes?.[side],load[side])))
    errors.add("Поток на участке расходится с полосами трассы: "+e.resource);
  const bounds=blockBounds(scene.entities);
  for (const e of scene.entities) {
    if ((e.kind==="source" && e.y!==bounds.bottom) || (e.kind==="sink" && e.y!==bounds.top))
      errors.add("Окончание вне периметра: "+e.resource);
  }
  return routes;
}


const streamKey=({input,fluid,name},block)=>JSON.stringify([block,!!input,!!fluid,name]);
const portKey=(block,{x,y,input,fluid,name})=>JSON.stringify([block,x,y,!!input,!!fluid,name]);
const emptyLanes=()=>({left:0,right:0});
const addRate=(rates,key,rate)=>rates.set(key,(rates.get(key) || 0)+rate);

function validateFactoryLogistics(scene,plan,network,routes,armTransfers,beltTransfers,errors) {
  const {tiles,links,reverse}=network;
  const at=p=>tiles.get(routeKey(p.x,p.y));
  const ports=new Map(),portRates=new Map(),lineTotals=new Map();
  const used=new Set(),loaderFlows=new Map(),external=new Map(),connections=new Map();
  const fluidTerminals=new Map();
  const lists=Array.isArray(scene.ports) && Array.isArray(scene.lines);
  if (!lists || !scene.ports.length || scene.ports.length!==scene.lines.length)
    errors.add("Не заданы порты и линии фабрики.");
  if (!routes.size) errors.add("Не заданы трассы фабрики.");

  for (const [i,p] of (lists?scene.ports:[]).entries()) {
    const line=scene.lines[i],label=p?.name+" ("+p?.x+", "+p?.y+")";
    const end=p && at(p);
    if (!p || !line || typeof p.input!=="boolean" || p.name!==line.name || p.input!==line.input ||
        p.block!==line.block || !plan.recipes.has(p.block) || !(line.rate>0 && Number.isFinite(line.rate)) ||
        end?.block!==p.block || end?.resource!==p.name ||
        (p.fluid?!isFluidTrack(end) || !!line.lanes:!isConveyor(end) ||
          beltSides.some(side=>!sameFlowRate(end.lanes?.[side],line.lanes?.[side])))) {
      errors.add("Порт не соответствует линии или физическому стыку: "+label);
      continue;
    }
    const key=portKey(p.block,p);
    if (ports.has(key)) {
      errors.add("Повторный порт: "+label);
      continue;
    }
    const matches=e=>p.fluid?isFluidTrack(e) && e.resource===p.name:
      isConveyor(e) && (e.resource===p.name || e.products?.includes(p.name) || beltSides.some(side=>e.laneItems?.[side]===p.name));
    const local=reachableLogistics([end],p.input?links:reverse,e=>e.block===p.block && matches(e));
    const outer=reachableLogistics([end],p.input?reverse:links,matches);
    ports.set(key,{p,line,local,outer});
    portRates.set(key,[]);
    addRate(lineTotals,streamKey(p,p.block),line.rate);
  }

  for (const [route,{first,last,terminalLanes}] of routes) {
    for (const [block,point,anchor,input] of [[route.from,route.fromPort,first,false],[route.to,route.toPort,last,true]]) {
      if (block!==undefined && block!==null) {
        const key=point && portKey(block,{...point,input,name:route.name,fluid:route.fluid});
        const entry=ports.get(key);
        if (!entry?.outer.has(anchor)) errors.add("Нет связи трассы с портом блока: "+route.name+" / "+block);
        else {
          portRates.get(key).push(route);
          // При внешней подпитке или сбросе излишков внешняя ветвь
          // разделителя должна уступать противоположной внутренней.
          // Развилка самого блока распределяет уже принятый поток. Приоритет
          // нужен только при объединении внешней и внутренней трасс.
          if (anchor.kind==="splitter" && !(anchor.blockJunction && anchor===at(point)) && (!route.from || !route.to)) {
            const [dx,dy]=routeDirs[anchor.direction/4] || [0,0];
            const junction=input?route.finishAnchor:route.startAnchor;
            const opposite=(junction?.x-anchor.x-(anchor.w-1)/2)*(-dy)+(junction?.y-anchor.y-(anchor.h-1)/2)*dx<0?"right":"left";
            if (anchor[input?"input_priority":"output_priority"]!==opposite)
              errors.add("Нарушен приоритет внутренней линии: "+route.name);
          }
        }
      } else {
        if (!(input?route.from:route.to)) errors.add("Трасса без блока: "+route.name);
        const recipePoint=input?route.fromPort:route.toPort;
        const recipeBlock=input?route.from:route.to;
        const key=recipePoint && portKey(recipeBlock,{...recipePoint,input:!input,name:route.name,fluid:route.fluid});
        const fluidKey=route.fluid && streamKey({input:!input,fluid:true,name:route.name});
        const shared=fluidKey && fluidTerminals.get(fluidKey);
        if (shared && shared!==anchor) errors.add("Повторное окончание жидкости: "+route.name);
        const previous=route.fluid?shared:connections.get(anchor);
        if (!route.fluid && previous && (previous.name!==route.name || previous.input!==!input ||
            previous.loader!==ports.get(key)?.p.loader)) {
          errors.add("Несовместимые ветви общего подключения: "+route.name);
          continue;
        }
        const terminal=previous || validateTerminal(anchor,{input:!input,name:route.name,fluid:route.fluid,
          loader:ports.get(key)?.p.loader},plan,network,used,errors);
        if (!terminal) continue;
        if (route.fluid) fluidTerminals.set(fluidKey,anchor);
        else if (!input || plan.eda) connections.set(anchor,{name:route.name,input:!input,loader:ports.get(key)?.p.loader});
        addRate(external,streamKey({input:!input,fluid:route.fluid,name:route.name}),route.rate);
        if (!route.fluid) {
          const limit=Math.min(plan.entities[anchor.name]?.speed*240,plan.equipment("belt")[0]?.speed*240);
          const total=loaderFlows.get(anchor) || emptyLanes();
          for (const side of beltSides) total[side]+=terminalLanes?.[side] ?? 0;
          if (beltSides.some(side=>!(total[side]<=limit+flowTolerance)))
            errors.add("Поток превышает лимит загрузчика: "+route.name);
          loaderFlows.set(anchor,total);
        }
      }
    }
    if (route.from && route.to) {
      const a=plan.recipes.get(route.from),b=plan.recipes.get(route.to);
      if (!a || !b || !(a.level<b.level || (a.cycle && a.cycle===b.cycle)))
        errors.add("Трасса соединяет блоки в неверном порядке: "+route.name);
    }
  }
  validateUnusedTerminals(scene,used,errors);

  const served=new Map();
  for (const [key,{p,line,local}] of ports) {
    const matching=portRates.get(key);
    if (!sameFlowRate(matching.reduce((sum,r)=>sum+r.rate,0),line.rate) || (!p.fluid &&
        beltSides.some(side=>!sameFlowRate(matching.reduce((sum,r)=>sum+(r.lanes?.[side] ?? 0),0),line.lanes[side]))))
      errors.add("Потоки трасс не совпадают с линией порта: "+p.name+" ("+p.x+", "+p.y+").");
    const keyForBlock=streamKey(p,p.block);
    if (!served.has(keyForBlock)) served.set(keyForBlock,new Set());
    const tracks=served.get(keyForBlock);
    for (const e of local) tracks.add(e);
  }

  for (const {arm,source,machine} of armTransfers) if (arm.direct) {
    for (const [m,input] of [[source,false],[machine,true]])
      addRate(lineTotals,streamKey({name:arm.resource,input},m.block),arm.rate);
  }
  validateMachineLogistics(scene,plan,network,armTransfers,served,errors);
  validatePlannedFlows(plan,lineTotals,external,errors);
  validateBeltFlows(scene,network,beltTransfers,loaderFlows,errors);
}

function validateMachineLogistics(scene,plan,network,armTransfers,served,errors) {
  const {tiles}=network,delivered=new Map();
  for (const {arm,belt,machine,source} of armTransfers) {
    if (arm.direct) {
      for (const [m,input] of [[source,false],[machine,true]]) {
        if (!delivered.has(m)) delivered.set(m,new Map());
        addRate(delivered.get(m),streamKey({name:arm.resource,input}),arm.rate);
      }
      continue;
    }
    if (!delivered.has(machine)) delivered.set(machine,new Map());
    const items=arm.pickupItems?beltSides.map(side=>[arm.pickupItems[side],arm.pickupRates?.[side]]):
      arm.products?arm.products.map((name,i)=>[name,arm.dropRates?.[i]]):[[arm.resource,arm.rate]];
    for (const [name,rate] of items) {
      const stream={name,input:arm.input,fluid:false};
      if (!served.get(streamKey(stream,machine.block))?.has(belt))
        errors.add("Нет связи ленты манипулятора с портом: "+name);
      addRate(delivered.get(machine),streamKey(stream),rate);
    }
  }

  for (const machine of scene.entities.filter(e=>e.kind==="machine")) {
    const recipe=plan.recipes.get(machine.recipe);
    const rates=delivered.get(machine) || new Map();
    const fluidNames=new Set();
    if (!recipe || machine.block!==machine.recipe) {
      errors.add("Машина без блока рецепта: "+machine.recipe);
      continue;
    }
    for (const stream of recipe.streams) {
      const key=streamKey(stream);
      if (stream.fluid) {
        const sockets=(machine.fluidPorts || []).filter(p=>p.name===stream.name && (p.input===undefined || p.input===stream.input));
        fluidNames.add(stream.name);
        if (!sockets.length || sockets.some(p=>{
          const face=routeDirs[p.face/4];
          return !face || tiles.get(routeKey(p.x+face[0],p.y+face[1]))!==machine ||
            !served.get(streamKey(stream,machine.block))?.has(tiles.get(routeKey(p.x,p.y)));
        })) errors.add("Нет связи жидкостного порта машины с портом блока: "+stream.name+
          " ("+machine.x+", "+machine.y+").");
      } else {
        const rate=recipeMachineRate(recipe,stream);
        if (!sameFlowRate(rates.get(key) ?? 0,rate))
          errors.add("Поток машины не совпадает с планом: "+stream.name+" ("+machine.x+", "+machine.y+").");
        rates.delete(key);
      }
    }
    if (rates.size || machine.fluidPorts?.some(p=>!fluidNames.has(p.name)))
      errors.add("Лишний поток машины: "+machine.recipe+" ("+machine.x+", "+machine.y+").");
  }

}

function validatePlannedFlows(plan,lineTotals,external,errors) {
  const expected=new Map(),net=new Map();
  for (const [id,recipe] of plan.recipes) for (const stream of recipe.streams) {
    const rate=stream.rate*recipe.machines;
    expected.set(streamKey(stream,id),rate);
    addRate(net,streamKey({...stream,input:false}),(stream.input?-1:1)*rate);
  }
  for (const key of new Set([...expected.keys(),...lineTotals.keys()])) {
    if (!sameFlowRate(lineTotals.get(key) ?? 0,expected.get(key) ?? 0)) {
      const [block,,,name]=JSON.parse(key);
      errors.add("Поток линий не совпадает с планом: "+name+" / "+block);
    }
  }
  const externalExpected=new Map();
  for (const [key,rate] of net) {
    const [,,fluid,name]=JSON.parse(key);
    externalExpected.set(streamKey({input:rate<0,fluid,name}),Math.abs(rate));
  }
  for (const key of new Set([...external.keys(),...externalExpected.keys()])) {
    const [,,,name]=JSON.parse(key);
    const rate=externalExpected.get(key) ?? 0;
    if (!sameFlowRate(external.get(key) ?? 0,rate)) errors.add("Внешний поток не совпадает с планом: "+name);
  }
}

function validateBeltFlows(scene,network,transfers,loaderFlows,errors) {
  const {links,reverse}=network;
  const track=e=>e.kind==="belt" || e.kind==="beltTunnel";
  const after=(e,side)=>(e.lanes || loaderFlows.get(e))?.[side]-(transfers.get(e)?.take[side] ?? 0);
  const before=(e,side)=>(e.lanes || loaderFlows.get(e))?.[side]-(transfers.get(e)?.put[side] ?? 0);
  const conveyorLinks=(graph,e)=>[...graph.get(e)].filter(isConveyor);
  const sources=[],sinks=[];
  for (const [belt,{take,put}] of transfers) {
    if (beltSides.some(side=>put[side]>flowTolerance)) sources.push(belt);
    if (beltSides.some(side=>take[side]>flowTolerance)) sinks.push(belt);
  }
  for (const e of loaderFlows.keys()) (e.mode==="output"?sources:sinks).push(e);
  const suppliedTracks=reachableLogistics(sources,links,isConveyor);
  const drainedTracks=reachableLogistics(sinks,reverse,isConveyor);
  const examined=new Set();
  for (const e of scene.entities.filter(isConveyor)) {
    const incoming=conveyorLinks(reverse,e),outgoing=conveyorLinks(links,e);
    const error=()=>errors.add("Разрыв потока полос ленты: "+(e.resource ?? Object.values(e.laneItems || {}).join(" / "))+
      " ("+e.x+", "+e.y+").");
    if (outgoing.some(next=>next.resource!==e.resource && !(e.kind==="splitter" && e.products?.includes(next.resource)) &&
        !(next.laneItems && next.laneItems[e.sideLoad ?? mixedSplitterSide(e,next)]===e.resource) &&
        !(throughBeltSide(e,next) && beltSides.every(s=>sameFlowRate(after(e,s),e.lanes[s])))))
      error();
    if (track(e) && beltSides.some(side=>e.lanes?.[side]>flowTolerance) &&
        (!suppliedTracks.has(e) || !drainedTracks.has(e))) error();
    if (e.kind==="splitter") {
      if (e.doubleMix) {
        const sides=outgoing.map(next=>mixedSplitterSide(e,next));
        if (incoming.length!==1 || incoming[0].resource!==e.resource || outgoing.length!==2 ||
            !sides.every(Boolean) || sides[0]===sides[1] ||
            !sameFlowRate(after(incoming[0],"left")+after(incoming[0],"right"),
              outgoing.reduce((sum,next,i)=>sum+before(next,sides[i]),0))) error();
        continue;
      }
      if (examined.has(e)) continue;
      const group=new Set([e]);
      for (const part of group) {
        examined.add(part);
        for (const other of [...links.get(part),...reverse.get(part)])
          if (other.kind==="splitter" && other.resource===e.resource) group.add(other);
      }
      const entries=[...group].flatMap(part=>conveyorLinks(reverse,part).filter(prev=>!group.has(prev)));
      const exits=[...group].flatMap(part=>conveyorLinks(links,part).filter(next=>!group.has(next)));
      if (beltSides.some(side=>!sameFlowRate(entries.reduce((sum,prev)=>sum+after(prev,side),0),
          exits.reduce((sum,next)=>sum+before(next,side),0)))) error();
      continue;
    }
    if (e.laneItems) {
      if (!outgoing.length && beltSides.some(side=>!sameFlowRate(after(e,side),0))) error();
      continue;
    }
    if (incoming.every(prev=>prev.kind!=="splitter") && !(e.kind==="loader" && e.mode==="output")) {
      const direction=e.endFeedDirection ?? e.direction;
      if (beltSides.some(side=>{
        const supplied=incoming.reduce((sum,prev)=>{
          if (e.kind!=="belt" || incoming.length===1 || !network.surface.get(prev).has(e) ||
              prev.direction===direction) return sum+after(prev,side);
          const [dx,dy]=routeDirs[direction/4] || [0,0];
          const left=(prev.x-e.x)*(-dy)+(prev.y-e.y)*dx<0;
          return sum+((side==="left")===left?after(prev,"left")+after(prev,"right"):0);
        },0);
        return !sameFlowRate(supplied,before(e,side));
      })) error();
    }
    if (track(e) && !outgoing.length && beltSides.some(side=>!sameFlowRate(after(e,side),0))) error();
  }
}

// core/plan/inserterMeasurements.js
// Factorio 2.1.25, сборка 88022. Space Exploration 0.7.64 и активные моды из локального профиля.
// Каждый опыт проведён через --test-scenario на отдельной поверхности, с отдельной лентой длиной 37 клеток.
// После разгона 1000 тиков измерены три последовательных окна по 12000 тиков.
// Размер пачки — наблюдавшийся максимум в руке. targetPickupCount — цель движка с учётом лимита.
// baseline — базовая вместимость без исследований и ручного лимита. 0 в overrideStackSize означает отсутствие лимита.
// Скорость передачи в предметах/с равна items * 60 / ticks.
const inserterMeasurements = [
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
];

// Для железных плит на повёрнутом конце скоростной ленты пакетная рука
// передала в худшем окне 2149 плит на уровне 5 и 2860 на уровне 7.
// Три окна по 200 секунд на каждой стороне, Factorio 2.1.25 / SE 0.7.64.
// Профиль archive/legacy/tools/inserter_rates.json для предметов на прямой ленте.
// Строка уровня содержит минимумы входа и выхода за окно, затем размеры пачки.
// Для входа берём худший результат среди подачи на ближней, дальней и обеих полосах.
const inserterResearchProfile = {
  "version": "2.1.25",
  "belts": {
    "express-transport-belt": 0.09375,
    "se-space-transport-belt": 0.09375
  },
  "arms": {
    "inserter": {
      "rotationSpeed": 0.014000000000000002,
      "extensionSpeed": 0.035,
      "pickup": [0, -1],
      "drop": [0, 1.2],
      "rates": {
        "express-transport-belt": [
          [52, 51, 1, 1],
          [52, 51, 1, 1],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [135, 150, 3, 3]
        ],
        "se-space-transport-belt": [
          [52, 51, 1, 1],
          [52, 51, 1, 1],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [135, 150, 3, 3]
        ]
      }
    },
    "fast-inserter": {
      "rotationSpeed": 0.04,
      "extensionSpeed": 0.1,
      "pickup": [0, -1],
      "drop": [0, 1.2],
      "rates": {
        "express-transport-belt": [
          [156, 150, 1, 1],
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [399, 414, 3, 3]
        ],
        "se-space-transport-belt": [
          [156, 150, 1, 1],
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [399, 414, 3, 3]
        ]
      }
    },
    "long-handed-inserter": {
      "rotationSpeed": 0.02,
      "extensionSpeed": 0.05,
      "pickup": [0, -2],
      "drop": [0, 2.2],
      "rates": {
        "express-transport-belt": [
          [70, 75, 1, 1],
          [70, 75, 1, 1],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [201, 216, 3, 3]
        ],
        "se-space-transport-belt": [
          [70, 75, 1, 1],
          [70, 75, 1, 1],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [201, 216, 3, 3]
        ]
      }
    },
    "bulk-inserter": {
      "rotationSpeed": 0.04,
      "extensionSpeed": 0.1,
      "pickup": [0, -1],
      "drop": [0, 1.2],
      "rates": {
        "express-transport-belt": [
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [399, 414, 3, 3],
          [552, 496, 4, 4],
          [580, 561, 5, 5],
          [784, 680, 7, 7],
          [855, 769, 9, 9],
          [990, 825, 11, 11]
        ],
        "se-space-transport-belt": [
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [399, 414, 3, 3],
          [552, 496, 4, 4],
          [580, 561, 5, 5],
          [784, 680, 7, 7],
          [855, 769, 9, 9],
          [990, 825, 11, 11]
        ]
      }
    }
  },
  "window": 60
};

// core/layout/pipeRuns.js
// Ищем прямые отрезки по фактическим наземным соединениям. Устье
// имеет один наземный выход; второй конец пары ищется строго по оси.
function tunnelStraightPipes(entities, prototype, sockets=new Map(), minimum=4, protectedTiles) {
  const reach=pipeReach(prototype);
  if (!(reach>=1)) return entities;
  const tiles=indexTiles(entities.filter(isFluidTrack));
  const changes=new Map();
  const axes=new Map();
  for (const e of tiles.values()) {
    if (e.kind!=="pipe" || e.sharedSocket || protectedTiles?.has(routeKey(e.x,e.y))) continue;
    const faces=[];
    const socket=sockets.get(routeKey(e.x,e.y));
    const machineFace=e.socketFace ?? (socket?.name===e.resource ? socket.face : undefined);
    if (machineFace!==undefined) faces.push(machineFace);
    for (const [i,[dx,dy]] of routeDirs.entries()) {
      const n=tiles.get(routeKey(e.x+dx,e.y+dy));
      if (n?.resource===e.resource && hasSurfaceConnection(e,n,4*i))
        faces.push(4*i);
    }
    if (faces.length===2 && (faces[0]+8)%16===faces[1]) axes.set(e,faces[0]%8);
  }
  for (const [e,axis] of axes) {
    const dx=axis===4?1:0, dy=1-dx;
    const prev=tiles.get(routeKey(e.x-dx,e.y-dy));
    if (prev?.resource===e.resource && axes.get(prev)===axis) continue;
    const run=[];
    let next=e;
    while (next?.resource===e.resource && axes.get(next)===axis) {
      run.push(next);
      next=tiles.get(routeKey(e.x+dx*run.length,e.y+dy*run.length));
    }
    for (let i=0;i+minimum<=run.length;) {
      const length=Math.min(reach+1,run.length-i);
      if (length<minimum) break;
      const start=run[i], end=run[i+length-1];
      for (const [mouth,partner,direction] of [[start,end,dx?12:0],[end,start,dx?4:8]]) {
        const converted={...mouth,name:prototype.name,kind:"underground",direction,pair:[partner.x,partner.y]};
        changes.set(mouth,converted);
      }
      for(let j=i+1;j<i+length-1;j++) changes.set(run[j],null);
      i+=length;
    }
  }
  if (!changes.size) return entities;
  const result=entities.flatMap(e=>changes.has(e)?(changes.get(e) || []):[e]);
  // Если новое устье перехватило чужую подземную пару, сохраняем исходную трассу.
  return buildConnectivity(result,{pipeLimit:reach}).brokenPairs.size ? entities : result;
}
function pipeNetworkError(entities,reach,ports=[],network=buildConnectivity(entities,{pipeLimit:reach})) {
  const fluid=entities.filter(isFluidTrack);
  const {tiles,links,brokenPairs}=network;
  const starts=fluid.filter(isTerminal);
  for (const p of ports.filter(p=>p.fluid)) {
    const end=tiles.get(routeKey(p.x,p.y));
    if (!isFluidTrack(end) || end.resource!==p.name) return "Разрыв у порта блока: "+p.name;
    starts.push(end);
  }
  for (const e of fluid) {
    if (brokenPairs.has(e))
      return "Разрыв подземной пары: "+e.resource+" ("+e.x+", "+e.y+")";
    if (e.kind==="underground" && e.socketFace!==undefined && e.socketFace!==e.direction)
      return "Разрыв у порта машины: "+e.resource;
    for (const next of links.get(e)) if (isFluidTrack(next) && next.resource!==e.resource)
      return "Смешение жидкостей: "+next.resource+" / "+e.resource;
  }
  const seen=reachableLogistics(starts,links,isFluidTrack);
  return seen.size===fluid.length ? null : "Участок трубы изолирован от внешнего порта.";
}
// Короткая пара оправдана, если она позволяет сдвинуть соседнюю линию
// и действительно удалить столбец. Сравниваем уже проверенные ряды.
function compactFluidRow(scene,plan) {
  const ordinary=compactPipeColumns(scene,plan);
  if (scene.errors?.length || !scene.ports.some(p=>p.fluid)) return ordinary;
  const under=plan.equipment("underground_pipe")[0];
  const entities=tunnelStraightPipes(scene.entities,under,undefined,3);
  if (entities===scene.entities) return ordinary;
  const narrow=compactPipeColumns({...scene,entities},plan);
  return blockBounds(narrow.entities).width<blockBounds(ordinary.entities).width &&
    !validateScene(narrow,plan).length?narrow:ordinary;
}

// Сжимаем только столбцы сквозных горизонтальных труб. Сохраняем
// порт машины, тройник или устье даже тогда, когда столбец почти пуст.
function compactPipeColumns(scene,plan) {
  if (!scene.ports.some(p=>p.fluid) || scene.errors?.length) return scene;
  const pipe=plan.equipment("pipe")[0].name;
  function rewire(entities,ports,bounds,moved=new Set()) {
    const terminals=entities.filter(e=>e.fluid);
    for (const a of terminals) {
      const b=terminals.find(e=>e.x===a.x+1 && e.y===a.y && e.resource!==a.resource);
      if (!b) continue;
      for (const [e,dx] of [[a,-1],[b,1]]) {
        const sign=e.kind==="source"?1:-1;
        const y=e.y-sign,x=e.x+dx;
        if (x<bounds.left || x>bounds.right) continue;
        const index=ports.findIndex(p=>p.fluid && p.x===e.x && p.y===y && p.name===e.resource);
        if (index<0 || moved.has(index)) continue;
        const at=(px,py)=>entities.find(n=>px>=n.x && px<n.x+n.w && py>=n.y && py<n.y+n.h);
        if (at(x,y) || at(x,e.y)) continue;
        const end=at(e.x,y);
        if (!end || end.resource!==e.resource || end.socketFace!==undefined) continue;
        const edits=new Map();
        const ordinary=(px,py)=>({name:pipe,kind:"pipe",x:px,y:py,w:1,h:1,
          position:{x:px,y:py},resource:e.resource,column:e.column});
        if (end.kind==="underground") {
          if (end.direction!==(sign===1?8:0)) continue;
          const partner=at(...end.pair);
          const py=y-sign;
          if (!partner || partner.kind!=="underground" || partner.x!==e.x || !partner.pair ||
              partner.pair[0]!==e.x || partner.pair[1]!==y) continue;
          if (partner.y===py) {
            edits.set(partner,{...ordinary(partner.x,py),socketFace:partner.socketFace});
          } else {
            if (at(e.x,py)) continue;
            edits.set(partner,{...partner,pair:[e.x,py]});
          }
        } else if (end.kind!=="pipe") continue;
        edits.set(end,ordinary(e.x,y));
        edits.set(e,{...e,x,position:{x,y:e.y}});
        const next=entities.map(n=>edits.get(n) || n);
        if (end.kind==="underground" && end.pair[1]!==y-sign)
          next.push({...end,y:y-sign,position:{x:e.x,y:y-sign}});
        next.push(ordinary(x,y));
        const nextPorts=ports.map((p,i)=>i===index?{...p,x}:p);
        const result=rewire(next,nextPorts,bounds,new Set([...moved,index]));
        if (result) return result;
      }
      return null;
    }
    const trial={...scene,entities,ports};
    return validateScene(trial,plan).length ? null : trial;
  }
  let x=blockBounds(scene.entities).left;
  while (x<blockBounds(scene.entities).right) {
    const strip=scene.entities.filter(e=>e.x<=x && x<e.x+e.w);
    if (!strip.length || strip.some(e=>e.kind!=="pipe" || e.socketFace!==undefined || e.sharedSocket) ||
        scene.ports.some(p=>p.x===x)) {x++;continue}
    const tiles=indexTiles(scene.entities);
    function connects(e,dx,dy,face) {
      const x=e.x+dx,y=e.y+dy,n=tiles.get(routeKey(x,y));
      return n && n.x===x && n.y===y && n.resource===e.resource &&
        (n.fluid || n.kind==="pipe" || (n.kind==="underground" && n.direction===face));
    }
    if (!strip.every(e=>connects(e,-1,0,4) && connects(e,1,0,12) &&
        !connects(e,0,-1,8) && !connects(e,0,1,0))) {x++;continue}
    const shift=px=>px>x?px-1:px;
    const entities=scene.entities.filter(e=>e.x!==x).map(e=>{
      const n={...e,x:shift(e.x),position:{...e.position,x:shift(e.position.x)}};
      for (const field of ["pair","pickup","drop"]) if (e[field]) n[field]=[shift(e[field][0]),e[field][1]];
      if (e.fluidPorts) n.fluidPorts=e.fluidPorts.map(p=>({...p,x:shift(p.x)}));
      return n;
    });
    const ports=scene.ports.map(p=>({...p,x:shift(p.x)}));
    const bounds=blockBounds(entities);
    const result=rewire(entities,ports,bounds);
    if (result) scene={...result,width:bounds.width,height:bounds.height};
    else x++;
  }
  return scene;
}

// core/layout/rowBuilder.js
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

// core/layout/recipeBlock.js
function swapBeltLanes(lanes) {
  return {left:lanes.right,right:lanes.left};
}

// x — смещение начала локальных координат. При отражении меняются также
// дробные точки рук, направления устьев и концы подземных пар.
function columnGeometry(template,index,x,mirrored,keepEndpoints=false) {
  const locate=v=>x+(mirrored?-v:v);
  const point=([px,py])=>[locate(px),py];
  const entities=[];
  for (const original of template.entities) {
    if (!keepEndpoints && ["loader","source","sink"].includes(original.kind)) continue;
    const e={...original,column:index,x:locate(original.x+(mirrored?original.w-1:0))};
    // После объединения линий последний тайл может оказаться посреди общей ленты.
    if (!keepEndpoints && e.endFeedDirection!==undefined) {
      e.direction=e.endFeedDirection;
      delete e.endFeedDirection;
    }
    e.position={x:e.x+(e.w-1)/2,y:e.y+(e.h-1)/2};
    if (mirrored && e.direction!==undefined) e.direction=(16-e.direction)%16;
    if (mirrored && e.endFeedDirection!==undefined) e.endFeedDirection=(16-e.endFeedDirection)%16;
    if (mirrored && e.socketFace!==undefined) e.socketFace=(16-e.socketFace)%16;
    if (e.kind==="machine") e.mirror=mirrored!==!!original.mirror;
    if (e.pickup) e.pickup=point(original.pickup);
    if (e.drop) e.drop=point(original.drop);
    if (e.pair) e.pair=point(original.pair);
    if (e.fluidPorts) e.fluidPorts=e.fluidPorts.map(p=>({...p,x:locate(p.x),face:mirrored?(16-p.face)%16:p.face}));
    if (mirrored && e.output_priority) e.output_priority=e.output_priority==="left"?"right":"left";
    if (mirrored && e.lanes) e.lanes=swapBeltLanes(e.lanes);
    if (mirrored && e.laneItems) e.laneItems=swapBeltLanes(e.laneItems);
    if (mirrored && e.pickupRates) e.pickupRates=swapBeltLanes(e.pickupRates);
    if (mirrored && e.pickupItems) e.pickupItems=swapBeltLanes(e.pickupItems);
    if (mirrored && e.sideLoad) e.sideLoad=e.sideLoad==="left"?"right":"left";
    if (e.laneItems && e.kind==="belt") e.mixId=index;
    if (mirrored && e.kind==="arm" && !e.direct) e.measured=e.mirrorMeasured;
    if (mirrored && e.dropLane) e.dropLane=e.dropLane==="left"?"right":"left";
    entities.push(e);
  }
  const ports=template.ports.map(p=>({...p,x:locate(p.x),columns:[index]}));
  const lines=template.lines.map(l=>{
    const line={...l,columns:[index]};
    if (mirrored && line.lanes) line.lanes=swapBeltLanes(line.lanes);
    return line;
  });
  return {entities,ports,lines};
}

function positionColumn(template,index,x,high,low,plan,reverse=false) {
  const mirrored=(index%2===1)!==reverse;
  const {entities,ports,lines}=columnGeometry(template,index,x,mirrored);
  for (const [i,port] of ports.entries()) {
    const line=lines[i];
    const sign=port.input?1:-1;
    const endpointY=port.input?low:high;
    const lastY=endpointY-sign*(port.fluid?1:2);
    const end=entities.find(e=>e.x===port.x && e.y===port.y && e.resource===port.name);
    for (let y=port.y; y!==lastY;) {
      y+=sign;
      if (port.fluid) {
        entities.push({name:plan.equipment("pipe")[0].name,kind:"pipe",column:index,x:port.x,y,
          position:{x:port.x,y},w:1,h:1,resource:port.name});
      } else {
        const segment={...end,y,position:{x:port.x,y},lanes:{...line.lanes}};
        if (segment.sideLoad) {
          segment.direction=0;
          delete segment.sideLoad;
        }
        entities.push(segment);
      }
    }
    port.y=lastY;
  }
  attachTestEndpoints(plan,ports,(name,kind,px,y,props)=>{
    entities.push({name,kind,x:px,y,w:1,h:1,position:{x:px,y},column:index,...props});
  });
  return {entities,lines,ports};
}

function joinColumns(block,column,plan) {
  const portKey=p=>[p.x,p.input].join();
  const trackKey=(x,name)=>[x,name].join();
  const byTrack=new Map(block.ports.map((p,i)=>[portKey(p),i]));
  const shared=new Map(),sharedTracks=new Set();
  for (const [j,p] of column.ports.entries()) {
    const i=byTrack.get(portKey(p));
    if (i===undefined) continue;
    const q=block.ports[i],a=block.lines[i],b=column.lines[j];
    if (p.name!==q.name || p.input!==q.input || p.y!==q.y || p.fluid!==q.fluid || p.loader!==q.loader) return null;
    if (a.lanes && (a.lanes.left+b.lanes.left>a.laneLimit+1e-8 ||
        a.lanes.right+b.lanes.right>a.laneLimit+1e-8 ||
        a.rate+b.rate>plan.entities[p.loader].speed*480+1e-8)) return null;
    shared.set(j,i);
    sharedTracks.add(trackKey(p.x,p.name));
  }
  const tiles=indexTiles(block.entities);
  const additions=[],replacements=new Map();
  const fluid=e=>e && (e.kind==="pipe" || e.kind==="underground" || e.fluid);
  const hasFace=(e,d)=>e.kind!=="underground" || e.direction===d;
  for (const e of column.entities) {
    const old=tiles.get([e.x,e.y].join());
    if (old) {
      const samePair=e.kind==="underground" && old.direction===e.direction &&
        old.pair?.[0]===e.pair[0] && old.pair?.[1]===e.pair[1];
      if (!sharedTracks.has(trackKey(e.x,e.resource)) || e.laneItems || old.laneItems || e.sideLoad || old.sideLoad ||
          e.widgetBelt || old.widgetBelt ||
          (!samePair && !["belt","pipe","loader","source","sink"].includes(e.kind)) ||
          old.kind!==e.kind || old.name!==e.name || old.resource!==e.resource) return null;
      const joined={...old,columns:[...(old.columns || [old.column]),e.column]};
      if (e.socketFace!==undefined) {
        if (old.socketFace!==undefined && old.socketFace!==e.socketFace) joined.sharedSocket=true;
        joined.socketFace=e.socketFace;
      }
      if (e.lanes) {
        const lanes={left:e.lanes.left+old.lanes.left,right:e.lanes.right+old.lanes.right};
        if (Math.max(lanes.left,lanes.right)>e.laneLimit+1e-8) return null;
        joined.lanes=lanes;
      }
      replacements.set(old,joined);
    } else {
      if (e.w>1 || e.h>1) {
        for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++)
          if (tiles.has([x,y].join())) return null;
      }
      additions.push(e);
    }
    if (!fluid(e)) continue;
    for (const [dx,dy,d] of [[1,0,4],[-1,0,12],[0,1,8],[0,-1,0]]) {
      const n=tiles.get([e.x+dx,e.y+dy].join());
      if (fluid(n) && hasFace(e,d) && hasFace(n,(d+8)%16) &&
        (e.resource!==n.resource || (!sharedTracks.has(trackKey(e.x,e.resource)) &&
          !sharedTracks.has(trackKey(n.x,n.resource))))) return null;
    }
  }
  const ports=[...block.ports],lines=[...block.lines];
  for (const [j,p] of column.ports.entries()) {
    const i=shared.get(j),b=column.lines[j];
    if (i===undefined) {ports.push(p);lines.push(b);continue}
    const a=lines[i],columns=[...a.columns,...b.columns];
    ports[i]={...ports[i],columns};
    lines[i]={...a,columns,rate:a.rate+b.rate};
    if (a.lanes) lines[i].lanes={left:a.lanes.left+b.lanes.left,right:a.lanes.right+b.lanes.right};
  }
  const entities=block.entities.map(e=>replacements.get(e) || e).concat(additions);
  if (ports.some(p=>p.fluid) && pipeNetworkError(entities,pipeReach(plan.equipment("underground_pipe")[0]))) return null;
  return {entities,ports,lines};
}

function buildRecipeBlock(plan,recipe) {
  return recipeBlockVariants(plan,recipe)[0];
}

function recipeBlockVariants(plan,recipe) {
  return orientationVariants(plan,recipe,d=>buildOrientedBlock(plan,recipe,d));
}

function buildOrientedBlock(plan,recipe,direction,columnGap=0,preferredRow,reverse=false) {
  // Массив задаёт расстояния осей от правого ряда. У каждого ряда
  // остаются собственные руки, порты, отражение и проверка стыка.
  const offsets=Array.isArray(columnGap)?columnGap:null;
  const r=plan.recipes.get(recipe),total=Math.ceil(r.machines),n=Math.min(total,r.lanes);
  const base=Math.floor(total/n),extra=total%n;
  const flags={};
  if (preferredRow?.separateOutputs) flags.separateOutputs=true;
  if (preferredRow?.alternateFluid) flags.alternateFluid=true;
  if (preferredRow?.alignedSolidPorts) flags.alignedSolidPorts=true;
  if (preferredRow?.widgetSideBelts) flags.widgetSideBelts=preferredRow.widgetSideBelts;
  const rowPlan=scenarioRowPlan(plan,recipe,flags);
  const buildRow=(dir,count)=>preferredRow?.highRate ? buildShortHighRateRow(plan,recipe,count) :
    preferredRow?.productMode==="mixed-output" ?
    sortedOutputs(rowPlan,recipe,dir,count) : preferredRow?.sharedBelt &&
      requiredBeltInputs(rowPlan,rowPlan.recipes.get(recipe),count).length<4 ?
    buildSharedBeltColumn(rowPlan,recipe,dir,count,preferredRow.sharedBelt) :
    buildOrientedColumn(rowPlan,recipe,dir,count);
  const requested=base+(extra>0?1:0);
  const first=preferredRow?.count===requested?preferredRow:buildRow(direction,requested);
  const shorter=extra ? buildRow(first.direction,base) : first;
  function assemble(first,shorter) {
    const templates=Array.from({length:n},(_,i)=>i<extra?first:shorter);
    const a=blockBounds(first.entities),b=blockBounds(shorter.entities);
    const high=Math.min(a.top,b.top),low=Math.max(a.bottom,b.bottom);
    let block=positionColumn(first,0,0,high,low,plan,reverse);
    const under=first.ports.some(p=>p.fluid) ? plan.equipment("underground_pipe")[0] : null;
    for (let i=1;i<n;i++) {
      const template=templates[i],original=blockBounds(template.entities);
      const mirrored=(i%2===1)!==reverse;
      const localRight=mirrored?-original.left:original.right;
      // Первая колонка справа: выход базового ряда смотрит в общий коридор пары.
      let x;
      if (offsets) {
        const origin=block.entities.find(e=>e.kind==="machine").position.x;
        const center=template.entities.find(e=>e.kind==="machine").position.x;
        x=origin-offsets[i]-(mirrored?-center:center);
      } else {
        const gap=typeof columnGap==="function"?columnGap(i):columnGap;
        x=blockBounds(block.entities).left-localRight-gap;
      }
      const isolatedX=offsets?x:x-2;
      let next;
      do {
        const column=positionColumn(template,i,x,high,low,plan,reverse);
        next=joinColumns(block,column,plan);
        if (!next && under) {
          const left=tunnelStraightPipes(column.entities,under,undefined,2);
          const right=tunnelStraightPipes(block.entities,under,undefined,2);
          if (left!==column.entities) next=joinColumns(block,{...column,entities:left},plan);
          if (!next && right!==block.entities) next=joinColumns({...block,entities:right},column,plan);
          if (!next && left!==column.entities && right!==block.entities)
            next=joinColumns({...block,entities:right},{...column,entities:left},plan);
        }
        x--;
      } while (!next && x>=isolatedX);
      if (!next) throw new RowGeometryConflict("Нарушена связность при размещении колонки "+(i+1)+".");
      block=next;
    }
    if (under) block.entities=tunnelStraightPipes(block.entities,under);
    const bounds=blockBounds(block.entities);
    const count=templates.reduce((sum,s)=>sum+s.count,0);
    const warnings=[...new Set(templates.flatMap(s=>s.warnings))];
    if (n<r.lanes) warnings.push("Пустых колонок по плану: "+(r.lanes-n)+".");
    const scene={...block,width:bounds.width,height:bounds.height,count,columns:n,sharedBelt:first.sharedBelt,
      alignedSolidPorts:first.alignedSolidPorts,
      widgetSideBelts:first.widgetSideBelts,
      fixedColumnGap:!!offsets || typeof columnGap==="function",
      direction:first.direction,warnings,errors:[]};
    turnInserterBeltEnds(scene);
    scene.errors=validateScene(scene,plan);
    if (count<total) scene.errors.push("План требует "+total+" машин, пропускная способность заданных колонок допускает "+count+".");
    // Общий выход блока снова свёл бы потоки разных рядов к одному
    // порту. В этой ветви оставляем отдельные линии до трассировки фабрики.
    if (offsets) return scene;
    return compactRecipeBlock(plan,recipe,compactPipeColumns(scene,plan));
  }
  let invalid,conflict;
  const more=layoutContinuations.get(first), moreShort=extra && layoutContinuations.get(shorter);
  const candidates=(function*(){
    const shortRows=[shorter];
    function* attempt(a,b) {
      try {
        const scene=assemble(a,b);
        if (!scene.errors.length) yield scene;
        else invalid ??=scene;
      } catch(error) {
        if (!(error instanceof RowGeometryConflict)) throw error;
        conflict=error;
      }
    }
    yield* attempt(first,shorter);
    if (moreShort) for (const short of moreShort) {
      shortRows.push(short);
      yield* attempt(first,short);
    }
    if (more) for (const next of more) {
      if (extra) for (const short of shortRows) yield* attempt(next,short);
      else yield* attempt(next,next);
    }
  })();
  const result=candidates.next();
  if (result.done) {if (invalid) return invalid;throw conflict}
  if (more || moreShort) layoutContinuations.set(result.value,candidates);
  return result.value;
}

// core/layout/rowAlignment.js
// Ветви и циклы не должны требовать двух блоков на одном месте.
// Из нескольких поставщиков сначала пробуем ближайший по уровню.
function matchingRowPairs(plan) {
  const recipes=[...plan.recipes.values()];
  const count=r=>Math.min(r.lanes,Math.ceil(r.machines));
  const pairs=[];
  for (const to of recipes) for (const from of recipes) {
    if (from.level>=to.level || count(from)!==count(to)) continue;
    if (from.streams.some(p=>!p.input && to.streams.some(q=>q.input &&
        q.name===p.name && !!q.fluid===!!p.fluid)))
      pairs.push({from:from.recipe,to:to.recipe,distance:to.level-from.level});
  }
  return pairs.sort((a,b)=>a.distance-b.distance);
}

function rowAxes(scene) {
  const axes=new Map();
  for (const e of scene.entities) if (e.kind==="machine") {
    if (axes.has(e.column) && axes.get(e.column)!==e.position.x) return [];
    axes.set(e.column,e.position.x);
  }
  return [...axes.values()].sort((a,b)=>b-a);
}

function matchesRowOffsets(scene,offsets) {
  const axes=rowAxes(scene);
  return axes.length===offsets.length && axes.every((x,i)=>axes[0]-x===offsets[i]);
}

const alignedBlocks=new WeakMap();
const alignedRows=new WeakMap();

function* alignedRowLayouts({plan,previous,rows,beaconGap,network,limit=2}) {
  const choices=new Map(previous.map(b=>[b.id,b.scene]));
  const templates=new Map(rows?.map(b=>[b.id,b.scene]));
  const pairs=[],above=new Map(),below=new Set();
  for (const {from,to} of matchingRowPairs(plan)) {
    if (above.has(from) || below.has(to)) continue;
    above.set(from,to);
    below.add(to);
  }
  for (const start of above.keys()) {
    if (below.has(start)) continue;
    const chain=[];
    for (let id=start;id;id=above.get(id)) chain.push(id);
    const axes=chain.map(id=>rowAxes(choices.get(id)));
    const n=axes[0].length;
    if (!n || axes.some(a=>a.length!==n || !Number.isInteger(a[0]-axes[0][0]))) continue;
    // Соседние зеркальные ряды могут иметь разный шаг даже в одном
    // блоке. Расширяем только те промежутки, где соседу тесно.
    const offsets=[0];
    for (let i=1;i<n;i++)
      offsets.push(offsets[i-1]+Math.max(...axes.map(a=>a[i-1]-a[i])));
    const replacements=new Map();
    for (const id of chain) {
      let scene=choices.get(id);
      if (!matchesRowOffsets(scene,offsets)) {
        const row=templates.get(id);
        if (!row) break;
        try {scene=buildOrientedBlock(plan,id,row.direction,offsets,row)}
        catch (error) {
          if (!(error instanceof RowGeometryConflict)) throw error;
          break;
        }
        if (scene.errors.length || !matchesRowOffsets(scene,offsets)) break;
        if (beaconGap && plan.eda && plan.policy.compactBlocks) {
          const compact=compactRecipeBlock({...plan,preserveRowSpacing:true},id,scene);
          if (matchesRowOffsets(compact,offsets)) scene=compact;
        }
      }
      replacements.set(id,scene);
    }
    if (replacements.size!==chain.length) continue;
    for (const [id,scene] of replacements) {
      choices.set(id,scene);
      if (above.has(id)) pairs.push({from:id,to:above.get(id)});
    }
  }
  if (!pairs.length) return;
  const options={alignRows:pairs,alignPorts:true,commonInputs:true,
    placement:beaconGap && scenarioEnabled(plan,"network")?(network || planFactoryNetwork(plan)).placement:undefined};
  const snapshot=blocks=>previous.map(({id})=>({id,scene:blocks.get(id)}));
  const layout=buildFactoryLayout(plan,choices,options);
  alignedBlocks.set(layout,snapshot(choices));
  yield layout;
  for (const pair of pairs) {
    const {from,to}=pair;
    for (const {source,consumer,name,row,through} of throughRowBlocks(plan,choices,templates,pair,limit)) {
      const blocks=new Map(choices).set(from,source).set(to,consumer);
      const direct=buildFactoryLayout(plan,blocks,{...options,throughBelts:[{from,to,name}]});
      alignedBlocks.set(direct,snapshot(blocks));
      alignedRows.set(direct,new Map([[from,row],[to,through]]));
      yield direct;
    }
  }
}

// core/layout/throughBelts.js
// Вторая ветвь входит сбоку. Первая приходит прямо от рук соседнего
// ряда на своей полосе, поэтому перед стыком ей не нужен поворот.
function throughInputRow(plan,row,feed,name,side) {
  const {join,ports}=feed;
  const flip=join.laneItems[side]!==name;
  const entries=row.ports.map((p,i)=>{
    const line=row.lines[i];
    if (!ports.includes(p)) return {port:p,line};
    if (p.name===name) {
      const lanes={...emptyLanes(),[side]:line.rate};
      return {port:{...p,x:join.x,y:join.y+1},line:{...line,lanes}};
    }
    return {port:{...p,x:join.x+(side==="left"?1:-1)},line};
  });
  const entities=[];
  for (const e of row.entities) {
    if (isTerminal(e) || e.kind==="loader") continue;
    const branch=e.sideLoad && ports.find(p=>p.x===e.x && p.y===e.y);
    if (branch) {
      const {port:{x,y},line}=entries[row.ports.indexOf(branch)];
      const axial=line.name===name;
      entities.push({...e,x,y,position:{x,y},lanes:line.lanes,direction:axial?0:x<join.x?4:12,
        sideLoad:axial?undefined:x<join.x?"left":"right"});
    } else if (flip && e.laneItems && e.laneItems[side]===join.laneItems[side] &&
        Object.values(e.laneItems).includes(name)) {
      entities.push({...e,laneItems:swapBeltLanes(e.laneItems),lanes:swapBeltLanes(e.lanes)});
    } else if (flip && e.pickupItems && Object.values(e.pickupItems).includes(name)) {
      entities.push({...e,pickupItems:swapBeltLanes(e.pickupItems),pickupRates:swapBeltLanes(e.pickupRates)});
    } else entities.push(e);
  }
  const result={...row,entities,ports:entries.map(e=>e.port),lines:entries.map(e=>e.line)};
  attachTestEndpoints(plan,result.ports,(name,kind,x,y,props)=>
    entities.push({name,kind,x,y,w:1,h:1,position:{x,y},...props}));
  const {width,height}=blockBounds(entities);
  return {...result,width,height,errors:validateScene(result,plan)};
}

function* throughRowBlocks(plan,blocks,rows,pair,limit) {
  const {from,to}=pair;
  const upper=rows.get(to),lower=rows.get(from);
  if (!upper || !lower) return;
  const axes=rowAxes(blocks.get(to)),offsets=axes.map(x=>axes[0]-x);
  if (axes.length*upper.count!==blocks.get(to).count || axes.length*lower.count!==blocks.get(from).count) return;
  const center=s=>s.entities.find(e=>e.kind==="machine").position.x;
  const outputs=lower.ports.filter(p=>!p.input && !p.fluid);
  for (const feed of doubleMixFeeds(upper)) {
    const input=feed.ports.find(p=>outputs.some(q=>q.name===p.name));
    if (!input) continue;
    const {name}=input,required=upper.lines[upper.ports.indexOf(input)].rate;
    const target=feed.join.x-center(upper);
    const seen=new Set();
    for (const row of [lower,...scenarioRows(plan,from,limit)]) {
      const i=row.ports.findIndex(p=>!p.input && p.name===name);
      if (i<0 || row.errors.length || row.count!==lower.count) continue;
      const dx=row.ports[i].x-center(row);
      if (Math.abs(dx)!==Math.abs(target)) continue;
      const reverse=dx!==target;
      const lanes=reverse?swapBeltLanes(row.lines[i].lanes):row.lines[i].lanes;
      const side=beltSides.find(s=>sameFlowRate(lanes[s],required));
      if (!side || !sameFlowRate(row.lines[i].rate,required)) continue;
      const key=layoutKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      const through=throughInputRow(plan,upper,feed,name,side);
      if (through.errors.length) continue;
      try {
        const source=buildOrientedBlock(plan,from,row.direction,offsets,row,reverse);
        const consumer=buildOrientedBlock(plan,to,upper.direction,offsets,through);
        if (source.errors.length || consumer.errors.length) continue;
        // Оставляем отдельные выходы и входы только для сквозного потока.
        // Остальные материалы по-прежнему можно собрать на общих линиях.
        const local={...plan,preserveRowSpacing:true,throughResource:name};
        const compact=(id,scene)=>{
          const block=compactRecipeBlock(local,id,scene);
          const ports=s=>s.ports.filter(p=>p.name===name).map(p=>p.x).sort((a,b)=>a-b);
          return matchesRowOffsets(block,offsets) && JSON.stringify(ports(block))===JSON.stringify(ports(scene))?block:scene;
        };
        yield {source:compact(from,source),consumer:compact(to,consumer),name,row,through};
      } catch (error) {
        if (!(error instanceof RowGeometryConflict)) throw error;
      }
    }
  }
}

// core/layout/beaconPlacer.js
function beaconResponsive(plan,machine) {
  const proto=plan.entities[machine.name];
  return (proto?.effect_receiver?.uses_beacon_effects ?? proto?.usesBeacons)!==false;
}

function beaconRequest(plan,machine) {
  const request=plan.recipes.get(machine.recipe)?.equipment?.beacon;
  if (!request || request.count===0) return null;
  return request;
}

function beaconCovers(beacon,machine) {
  const r=beacon.radius;
  return beacon.x-r<machine.x+machine.w && machine.x<beacon.x+beacon.w+r &&
    beacon.y-r<machine.y+machine.h && machine.y<beacon.y+beacon.h+r;
}

function beaconSignature(request) {
  return JSON.stringify([request.name,[...(request.modules || [])].sort()]);
}

function placeBeacons(plan,entities,reservations=[]) {
  const machines=entities.filter(e=>e.kind==="machine" && beaconResponsive(plan,e));
  const requests=machines.map(m=>beaconRequest(plan,m));
  const groups=new Map(), signatures=requests.map(r=>r && beaconSignature(r));
  const deficits=requests.map(r=>requestedBeacons(r,plan));
  const bits=machines.map((_,i)=>1n<<BigInt(i));
  let needed=0n;
  for (const [i,r] of requests.entries()) if (r) {
    groups.set(signatures[i],r);
    needed|=bits[i];
  }
  if (!needed) {
    for (const machine of machines) machine.beaconCount=0;
    return [];
  }
  const bounds=blockBounds(entities),occupied=new Map();
  for (const e of entities) for (let y=e.y;y<e.y+e.h;y++) {
    if (!occupied.has(y)) occupied.set(y,new Set());
    const row=occupied.get(y);
    for (let x=e.x;x<e.x+e.w;x++) row.add(x);
  }
  function blocked(x,y,w,h) {
    for (let yy=y;yy<y+h;yy++) {
      const row=occupied.get(yy);
      if (row) for (let xx=x;xx<x+w;xx++) if (row.has(xx)) return true;
    }
    return false;
  }
  const sets=new Map();
  for (const [signature,r] of groups) {
    const proto=plan.entities[r.name];
    const w=proto?.size?.w,h=proto?.size?.h,radius=proto?.supply_distance;
    if (![w,h].every(v=>Number.isInteger(v) && v>0) || !(Number.isFinite(radius) && radius>=0))
      throw Error("Нет габаритов или дальности маяка "+r.name);
    // Для каждой горизонтали один раз отбираем достижимые по вертикали
    // машины. Порядок обхода позиций, машин и равных вариантов сохраняется.
    const rows=new Map();
    let covered=0n;
    for (const [i,m] of machines.entries()) {
      if (signatures[i]!==signature) continue;
      for (let y=Math.floor(m.y-h-radius)+1;y<m.y+m.h+radius;y++) {
        if (!rows.has(y)) {
          const targets=[];
          for (const [j,t] of machines.entries())
            if (y-radius<t.y+t.h && t.y<y+h+radius) targets.push(j);
          rows.set(y,{targets,visited:new Set()});
        }
        const {targets,visited}=rows.get(y);
        for (let x=Math.floor(m.x-w-radius)+1;x<m.x+m.w+radius;x++) {
          if (visited.has(x)) continue;
          visited.add(x);
          if (blocked(x,y,w,h)) continue;
          const hits=[];
          let mask=0n,valid=true;
          for (const j of targets) {
            const t=machines[j];
            if (x-radius>=t.x+t.w || t.x>=x+w+radius) continue;
            if (signatures[j]!==signature) {valid=false;break}
            hits.push(j); mask|=bits[j];
          }
          if (!valid) continue;
          const e={kind:"beacon",name:r.name,x,y,w,h,radius,direction:0,
            position:{x:x+(w-1)/2,y:y+(h-1)/2},modules:[...(r.modules || [])]};
          if (overlapsReservation(e,reservations)) continue;
          covered|=mask;
          const area=(Math.max(bounds.right+1,x+w)-Math.min(bounds.left,x))*
            (Math.max(bounds.bottom+1,y+h)-Math.min(bounds.top,y));
          const recipes=new Set(hits.map(j=>machines[j].recipe)).size;
          const distance=hits.reduce((sum,j)=>sum+Math.abs(e.position.x-machines[j].position.x)+
            Math.abs(e.position.y-machines[j].position.y),0);
          const candidate={e,hits,mask,area,recipes,distance};
          if (!sets.has(mask)) sets.set(mask,[]);
          sets.get(mask).push(candidate);
        }
      }
      // Вся область покрытия i-й машины уже просмотрена, включая позиции
      // предыдущих машин. Позже новых мест для неё появиться не может.
      // Для нескольких групп сохраняем проверку прототипов остальных маяков.
      if (groups.size===1 && !(covered & bits[i])) return null;
    }
  }
  // Сначала подбираем непересекающиеся наборы машин, затем координаты.
  // Сотни позиций с одной зоной покрытия участвуют в одном выборе набора.
  const options=machines.map(()=>[]);
  for (const list of sets.values()) {
    list.sort((a,b)=>a.area-b.area || a.distance-b.distance);
    for (const j of list[0].hits) options[j].push(list);
  }
  for (const groups of options) groups.sort((a,b)=>b[0].hits.length-a[0].hits.length ||
    b[0].recipes-a[0].recipes || a[0].area-b[0].area);
  const selected=[],chosen=[];
  const multiple=deficits.some(n=>n>1);
  if (multiple && deficits.some((n,i)=>n>options[i].reduce((sum,g)=>sum+g.length,0))) return null;
  let budget=plan.beaconSearchBudget ?? (multiple?100000:Infinity);
  function locate(i) {
    if (i===selected.length) return true;
    for (const {e} of selected[i]) {
      if (--budget<0) return false;
      if (chosen.some(b=>b.x<e.x+e.w && e.x<b.x+b.w && b.y<e.y+e.h && e.y<b.y+b.h)) continue;
      chosen.push(e);
      if (locate(i+1)) return true;
      chosen.pop();
    }
    return false;
  }
  function cover(remaining) {
    if (!remaining) return locate(0);
    let choices;
    for (let i=0;i<machines.length;i++) {
      if (!(remaining & bits[i])) continue;
      const available=options[i].filter(g=>(g[0].mask & remaining)===g[0].mask);
      if (!available.length) return false;
      if (!choices || available.length<choices.length) choices=available;
    }
    for (const g of choices) {
      if (--budget<0) return false;
      selected.push(g);
      let next=remaining;
      for (const j of g[0].hits) if (--deficits[j]===0) next &= ~bits[j];
      if (cover(next)) return true;
      for (const j of g[0].hits) deficits[j]++;
      selected.pop();
    }
    return false;
  }
  if (!cover(needed)) return null;
  for (const machine of machines) machine.beaconCount=chosen.filter(b=>beaconCovers(b,machine)).length;
  return chosen;
}

// core/layout/packer.js
function translateBlock(entry,x,y) {
  const {scene,id,bounds}=entry, dx=x-bounds.left,dy=y-bounds.top;
  const entities=scene.entities.map(e=>{
    const moved={...e,x:e.x+dx,y:e.y+dy,block:id,position:{x:e.position.x+dx,y:e.position.y+dy}};
    for (const field of ["pair","pickup","drop"]) if (e[field]) moved[field]=[e[field][0]+dx,e[field][1]+dy];
    if (e.fluidPorts) moved.fluidPorts=e.fluidPorts.map(p=>({...p,x:p.x+dx,y:p.y+dy}));
    return moved;
  });
  const ports=scene.ports.map(p=>({...p,x:p.x+dx,y:p.y+dy,block:id}));
  return {entities,ports};
}

function packBlocks(entries,clearances,options={}) {
  const blocks=[],entities=[],ports=[],lines=[],fluidTiles=new Map();
  const axes=new Map();
  const centralWidth=options.corridor || options.bus;
  let left=0,right=0,top=0;
  for (const entry of entries) {
    const {id,level,scene,bounds}=entry,w=bounds.width,h=bounds.height;
    const gap=clearances.get(id) || 0;
    const previous=blocks.filter(b=>b.level<level);
    const peers=blocks.filter(b=>b.level===level);
    const candidates=[];
    const supplier=options.alignRows?.find(pair=>pair.to===id)?.from;
    const localAxis=options.alignRows && rowAxes(scene)[0]-bounds.left;
    const alignedX=supplier?axes.get(supplier)-localAxis:undefined;
    if (supplier && !Number.isInteger(alignedX)) return null;
    for (let x=alignedX ?? left-w-gap;x<=(alignedX ?? right+gap);x++) {
      const overlaps=b=>x<b.x+b.w+gap && x+w+gap>b.x;
      const below=previous.filter(overlaps);
      // Над невысоким соседом блок опускается до его собственной крыши.
      const floor=below.length?Math.min(...below.map(b=>b.y))-gap:
        previous.length?Math.max(...previous.filter(b=>b.level===previous.at(-1).level).map(b=>b.y))-gap:0;
      const y=floor-h;
      if (peers.some(b=>overlaps(b) && y<b.y+b.h+gap && floor>b.y-gap)) continue;
      const width=Math.max(right,x+w)-Math.min(left,x);
      const height=-Math.min(top,y);
      candidates.push({x,y,area:width*height,center:Math.abs(x+w/2-(left+right)/2)});
    }
    // Вариант с привязкой к портам сохраняет плотность упаковки,
    // а при равной площади сближает связанные входы и выходы.
    if (options.alignPorts) {
      const connected=scene.ports.map(p=>({p,others:ports.filter(q=>
        p.name===q.name && (p.input!==q.input || options.commonInputs && p.input) && !!p.fluid===!!q.fluid)})).filter(e=>e.others.length);
      for (const candidate of candidates) {
        const dx=candidate.x-bounds.left,dy=candidate.y-bounds.top;
        candidate.distance=connected.reduce((sum,{p,others})=>sum+Math.min(...others.map(q=>
          Math.abs(p.x+dx-q.x)+Math.abs(p.y+dy-q.y))),0);
      }
    }
    const hint=options.placement?.find(p=>p.id===id);
    if (hint) for (const c of candidates) {
      const offset=Math.abs(c.x+w/2-hint.x-hint.w/2);
      c.estimate=c.area+c.distance+offset;
    }
    candidates.sort((a,b)=>(a.estimate ?? a.area)-(b.estimate ?? b.area) || (a.distance ?? 0)-(b.distance ?? 0) ||
      b.y-a.y || a.center-b.center || a.x-b.x);
    const pipes=scene.entities.filter(isFluidTrack);
    function isolated(c) {
      for (const e of pipes) for (let i=0;i<4;i++) {
        if (e.kind==="underground" && e.direction!==4*i) continue;
        const [dx,dy]=routeDirs[i], n=fluidTiles.get([e.x+c.x-bounds.left+dx,e.y+c.y-bounds.top+dy].join());
        if (n && (n.kind!=="underground" || n.direction===(4*i+8)%16)) return false;
      }
      return true;
    }
    const chosen=centralWidth ? {
      x:blocks.length%2===0?-w-gap:centralWidth+gap,
      y:Math.min(0,...blocks.filter((_,i)=>i%2===blocks.length%2).map(b=>b.y))-h-Math.max(2,gap)
    } : candidates.find(isolated) || (supplier?null:{x:right+Math.max(1,gap),
      y:(previous.length?Math.min(...previous.map(b=>b.y)):0)-h-gap});
    if (!chosen) return null;
    const {x,y}=chosen,moved=translateBlock(entry,x,y);
    if (options.alignRows) axes.set(id,x+localAxis);
    for (const e of moved.entities) {
      entities.push(e);
      if (isFluidTrack(e)) fluidTiles.set([e.x,e.y].join(),e);
    }
    ports.push(...moved.ports);
    lines.push(...scene.lines.map(l=>({...l,block:id})));
    blocks.push({id,level,x,y,w,h});
    if (blocks.length===1) {left=x;right=x+w;top=y}
    else {left=Math.min(left,x);right=Math.max(right,x+w);top=Math.min(top,y)}
  }
  const reservations=options.corridor?[{x:0,y:top,w:options.corridor,h:-top,kind:"power"}]:[];
  const backbone=options.bus?{x:0,y:top,w:options.bus,h:-top}:undefined;
  return {entities,ports,lines,blocks,reservations,backbone};
}

function overlapsReservation(rect,reservations=[]) {
  return reservations.some(r=>r.x<rect.x+rect.w && rect.x<r.x+r.w &&
    r.y<rect.y+rect.h && rect.y<r.y+r.h);
}

function rotateRecipeBlock(scene,plan,turn) {
  if (![90,180,270].includes(turn)) throw Error("Поворот блока должен быть 90°, 180° или 270°.");
  const turns=turn/90,dir=d=>(d+turns*4)%16;
  const point=([x,y])=>{
    for (let i=0;i<turns;i++) [x,y]=[-y,x];
    return [x,y];
  };
  const entities=scene.entities.map(e=>{
    const [x0,y0]=point([e.x,e.y]),[x1,y1]=point([e.x+e.w-1,e.y+e.h-1]);
    const x=Math.min(x0,x1),y=Math.min(y0,y1),w=Math.abs(x1-x0)+1,h=Math.abs(y1-y0)+1;
    const rotated={...e,x,y,w,h,position:{x:x+(w-1)/2,y:y+(h-1)/2}};
    const flags=plan.entities[e.name]?.flags;
    const fixed=flags?.includes?.("not-rotatable") || flags?.["not-rotatable"];
    if (fixed && (w!==e.w || h!==e.h || (e.kind==="machine" && plan.entities[e.name]?.fluid_boxes?.length)))
      throw Error("Прототип не допускает поворот: "+e.name);
    if (e.direction!==undefined && !fixed) rotated.direction=dir(e.direction);
    if (e.endFeedDirection!==undefined) rotated.endFeedDirection=dir(e.endFeedDirection);
    if (e.socketFace!==undefined) rotated.socketFace=dir(e.socketFace);
    for (const field of ["pair","pickup","drop"]) if (e[field]) rotated[field]=point(e[field]);
    if (e.fluidPorts) rotated.fluidPorts=e.fluidPorts.map(p=>{
      const [x,y]=point([p.x,p.y]);
      return {...p,x,y,face:dir(p.face)};
    });
    return rotated;
  });
  const ports=scene.ports.map(p=>{
    const [x,y]=point([p.x,p.y]);
    return {...p,x,y,outward:dir(portOutward(p))};
  });
  const bounds=blockBounds(entities);
  return {...scene,entities,ports,width:bounds.width,height:bounds.height};
}

function portOutward(port) {
  return port.outward ?? (port.input?8:0);
}

function buildFactoryLayout(plan,choices=new Map(),options={}) {
  for (const width of [options.corridor,options.bus])
    if (width!==undefined && (!Number.isInteger(width) || width<1))
      throw Error("Ширина прохода или магистрали должна быть положительным целым числом.");
  if (options.recipe && !plan.recipes.has(options.recipe)) throw Error("Неизвестный блок: "+options.recipe);
  const entries=[...plan.recipes.values()].map(r=>{
    let scene=choices.get(r.recipe) || buildRecipeBlock(plan,r.recipe);
    if (scene.errors.length) throw Error(r.recipe+" — "+scene.errors.join("\n"));
    if (options.turn && (!options.recipe || options.recipe===r.recipe)) scene=rotateRecipeBlock(scene,plan,options.turn);
    return {id:r.recipe,level:r.level,scene,bounds:blockBounds(scene.entities)};
  }).sort((a,b)=>a.level-b.level || b.bounds.height-a.bounds.height || a.id.localeCompare(b.id));
  if (options.alignRows) {
    // Сначала размещаем привязанные блоки, пока их оси не заняли соседи.
    const linked=new Set(options.alignRows.map(p=>p.to));
    entries.sort((a,b)=>a.level-b.level || Number(linked.has(b.id))-Number(linked.has(a.id)));
  }
  if (options.placement) {
    const order=new Map(options.placement.map((p,i)=>[p.id,i]));
    entries.sort((a,b)=>order.get(a.id)-order.get(b.id));
  }
  const clearances=new Map();
  let layout,beacons;
  function attempt() {
    layout=packBlocks(entries,clearances,options);
    if (!layout) return false;
    beacons=placeBeacons(plan,layout.entities,layout.reservations);
    return beacons!==null;
  }
  if (!attempt()) {
    // Освобождаем место только там, где локальное покрытие блока невозможно.
    for (const entry of entries) {
      const r=plan.recipes.get(entry.id), proto=plan.entities[r.equipment?.beacon?.name];
      if (options.alignRows?.some(p=>p.from===entry.id || p.to===entry.id) ||
          options.turn || entry.scene.fixedColumnGap || entry.scene.sharedBelt || entry.scene.alignedSolidPorts ||
          entry.scene.widgetSideBelts) continue;
      if (!proto || r.lanes<2 || placeBeacons(plan,entry.scene.entities)) continue;
      for (let gap=1;gap<=proto.size.w+1;gap++) {
        const expanded=buildOrientedBlock(plan,r.recipe,entry.scene.direction,gap);
        if (expanded.errors.length || !placeBeacons(plan,expanded.entities)) continue;
        entry.scene=expanded;entry.bounds=blockBounds(expanded.entities);
        break;
      }
    }
    if (!attempt()) {
      const extent=Math.max(0,...entries.map(({id})=>{
        const r=plan.recipes.get(id),p=plan.entities[r.equipment?.beacon?.name];
        return p?Math.ceil(2*p.supply_distance+Math.max(p.size.w,p.size.h)):0;
      }));
      for (const entry of entries.slice(1)) {
        for (let gap=1;gap<=extent;gap++) {
          clearances.set(entry.id,gap);
          if (attempt()) break;
        }
        if (beacons) break;
      }
    }
  }
  if (!layout) throw new RowGeometryConflict("Не удалось совместить оси связанных рядов.");
  if (!beacons) throw Error("Не найдена компоновка с допустимым покрытием маяками.");
  layout.entities=layout.entities.concat(beacons);
  const bounds=blockBounds(layout.entities);
  Object.assign(layout,{stage:3,width:bounds.width,height:bounds.height,
    count:layout.entities.filter(e=>e.kind==="machine").length,beacons:beacons.length,
    packingOptions:options,warnings:[...new Set(entries.flatMap(b=>b.scene.warnings))]});
  layout.errors=validateScene(layout,plan);
  return layout;
}

// core/logistics/factorySupply.js
// Для теста блока у каждого порта есть своё окончание. При сборке фабрики
// оставляем рабочую часть, включая все точки захвата, повороты и развилки.
function workingLayout(layout,plan) {
  const tiles=indexTiles(layout.entities),protectedKeys=new Set(),removed=new Set();
  for (const e of layout.entities) {
    for (const point of [e.pickup,e.drop]) if (point) protectedKeys.add(tileKey(point));
    for (const p of e.fluidPorts || []) protectedKeys.add(routeKey(p.x,p.y));
    if (isTerminal(e) || e.kind==="loader") removed.add(e);
  }
  const ports=layout.ports.map(original=>{
    const port={...original},[dx,dy]=routeDirs[portOutward(port)/4];
    const direction=port.input?oppositeDirection(portOutward(port)):portOutward(port);
    const straight=e=>e && e.block===port.block && e.resource===port.name &&
      (port.fluid?e.kind==="pipe" && e.socketFace===undefined && !e.sharedSocket:
        e.kind==="belt" && e.direction===direction && !e.laneItems && !e.sideLoad);
    for (;;) {
      const {x,y}=port,key=routeKey(x,y),e=tiles.get(key),next=tiles.get(routeKey(x-dx,y-dy));
      if (!straight(e) || protectedKeys.has(key) || !straight(next)) break;
      if (port.fluid && [-1,1].some(sign=>isFluidTrack(tiles.get(routeKey(x+sign*dy,y+sign*dx))))) break;
      removed.add(e);
      port.x-=dx;port.y-=dy;
    }
    return port;
  });
  const entities=layout.entities.filter(e=>!removed.has(e)).map(e=>({...e}));
  const {width,height}=blockBounds(entities);
  const result={...layout,entities,ports,lines:layout.lines.map(l=>({...l})),width,height,workingPorts:true};
  result.blocks=workingBlocks(result).map(({id,level,bounds:b})=>({id,level,x:b.left,y:b.top,w:b.width,h:b.height}));
  return result;
}

// У каждого потока остаётся свой путь для проверки расхода, но физические
// участки сети могут принадлежать нескольким путям в любом направлении.
function fluidGroups(edges) {
  const groups=new Map();
  for (const e of edges) if (e.fluid) {
    if (!groups.has(e.name)) groups.set(e.name,[]);
    groups.get(e.name).push(e);
  }
  return [...groups.values()];
}

function connectFluidGroup(plan,group,entities,add,canPlace,perimeter,tunnelSpace) {
  const name=group[0].name,pipe=plan.equipment("pipe")[0];
  const bounds=blockBounds(entities),under=plan.equipment("underground_pipe")[0];
  const reach=pipeReach(under) || 0;
  const fail=()=>{throw new FactoryRouteConflict("Не удалось соединить трубы "+name,
    group.flatMap(e=>[e.from?.block,e.to?.block]).filter(Boolean))};
  const key=e=>routeKey(e.x,e.y);
  const anchors=new Set(group.flatMap(e=>[key(e.startAnchor),key(e.finishAnchor)]));
  const root=group.find(e=>!e.from)?.startAnchor || group[0].startAnchor;
  for (let attempt=0;attempt<anchors.size;attempt++) {
    const {links,tiles,brokenPairs}=buildConnectivity(entities,{prototypes:plan.entities});
    const accepts=e=>isFluidTrack(e) && e.resource===name;
    if (brokenPairs.size || [...anchors].some(k=>!accepts(tiles.get(k)))) fail();
    function parents(source) {
      const tree=new Map([[source,null]]);
      for (const e of tree.keys()) for (const n of links.get(e))
        if (accepts(n) && !tree.has(n)) tree.set(n,e);
      return tree;
    }
    const source=tiles.get(key(root)),tree=parents(source);
    const targets=[...anchors].map(k=>tiles.get(k)).filter(e=>!tree.has(e));
    if (!targets.length) {
      const paths=new Map([[source,tree]]);
      for (const edge of group) {
        const a=tiles.get(key(edge.startAnchor)),b=tiles.get(key(edge.finishAnchor));
        if (!paths.has(a)) paths.set(a,parents(a));
        const prev=paths.get(a),path=[];
        for (let e=prev.get(b);e && e!==a;e=prev.get(e)) path.push([e.x,e.y]);
        edge.path=path.reverse();
        edge.start=path.length?{x:path[0][0],y:path[0][1]}:{...edge.finishAnchor};
        edge.finish=path.length?{x:path.at(-1)[0],y:path.at(-1)[1]}:{...edge.startAnchor};
      }
      return;
    }
    const goal=reachableLogistics(targets,links,accepts);
    const queue=[],seen=new Set(),tunnels=new Set();
    for (const e of tree.keys()) queue.push({x:e.x,y:e.y});
    for (const e of entities) if (e.kind==="underground" && e.pair) {
      const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
      const length=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);
      for (let j=0;j<=length;j++) tunnels.add([!!dx,e.x+j*dx,e.y+j*dy].join());
    }
    const open=(x,y)=>x>=bounds.left-group.length-1 && x<=bounds.right+group.length+1 && y>perimeter.top && y<perimeter.bottom &&
      !tiles.has(routeKey(x,y)) && canPlace(x,y,name);
    let end=tunnelSpace && channelPipePath(queue,goal,tiles,tunnels,open,tunnelSpace,reach);
    search:for (const node of end?[]:queue) {
      for (const [i,[dx,dy]] of routeDirs.entries()) {
        if (node.jump!==undefined && node.jump!==i) continue;
        const origin=tiles.get(routeKey(node.x,node.y));
        if (origin?.kind==="underground" && origin.direction!==4*i) continue;
        const x=node.x+dx,y=node.y+dy,at=tiles.get(routeKey(x,y));
        if (goal.has(at) && (at.kind!=="underground" || at.direction===oppositeDirection(i*4))) {
          end=node;break search;
        }
        if (!open(x,y) || seen.has(routeKey(x,y))) continue;
        let ancestor=node;
        while (ancestor && (ancestor.x!==x || ancestor.y!==y)) ancestor=ancestor.prev;
        if (ancestor) continue;
        seen.add(routeKey(x,y));
        const next={x,y,prev:node};
        queue.push(next);
        // Обход пересечения. За устьем обязательно продолжение по прямой.
        if (open(x+dx,y+dy) || !reach || tunnels.has([!!dx,x,y].join()) ||
            tunnels.has([!!dx,x+dx,y+dy].join())) continue;
        for (let span=2;span<=reach;span++) {
          const bx=x+dx*span,by=y+dy*span;
          if (tunnels.has([!!dx,bx,by].join())) break;
          if (!open(bx,by) || !open(bx+dx,by+dy)) continue;
          let prior=node;
          while (prior && (prior.x!==bx || prior.y!==by)) prior=prior.prev;
          if (prior) continue;
          const token=[bx,by,i].join();
          if (!seen.has(token)) {
            seen.add(token);queue.push({x:bx,y:by,prev:next,jump:i});
          }
        }
      }
    }
    if (!end?.prev) fail();
    for (let node=end;node.prev;node=node.prev) {
      if (node.jump===undefined) add(pipe.name,"pipe",node.x,node.y,{resource:name});
      else {
        const a=node.prev,b=node;
        add(under.name,"underground",a.x,a.y,{resource:name,direction:oppositeDirection(node.jump*4),pair:[b.x,b.y]});
        add(under.name,"underground",b.x,b.y,{resource:name,direction:node.jump*4,pair:[a.x,a.y]});
        node=a;
      }
    }
  }
  fail();
}

// Пара потребителей разных блоков может разделить ввод, если и лента,
// и погрузчик выдерживают сумму на каждой полосе отдельно.
function pairedBeltInputs(plan,edges) {
  const pairs=[],taken=new Set(),belt=plan.equipment("belt")[0];
  const candidates=edges.filter(e=>!e.from && !e.fluid && e.to.edges.length===1)
    .sort((a,b)=>b.finish.y-a.finish.y);
  for (const a of candidates) {
    if (taken.has(a)) continue;
    const limit=Math.min(belt.speed,plan.entities[a.to.loader]?.speed)*240;
    const distance=b=>Math.abs(a.finish.x-b.finish.x)+Math.abs(a.finish.y-b.finish.y);
    const b=candidates.filter(b=>!taken.has(b) && b.name===a.name && b.to.block!==a.to.block &&
      b.to.loader===a.to.loader && beltSides.every(side=>a.lanes[side]+b.lanes[side]<=limit+flowTolerance))
      .sort((a,b)=>distance(a)-distance(b))[0];
    if (!b) continue;
    taken.add(a);taken.add(b);pairs.push([a,b]);
  }
  return pairs;
}

// Группы формируются до прокладки трасс. Для каждого порта используем
// ближайшую открытую группу с запасом на обеих полосах.
function networkBeltInputs(plan,edges) {
  const groups=[],belt=plan.equipment("belt")[0];
  const byX=(a,b)=>a.finish.x-b.finish.x || b.finish.y-a.finish.y;
  for (const e of edges.filter(e=>!e.from && !e.fluid && e.to.edges.length===1).sort(byX)) {
    const limit=Math.min(belt.speed,plan.entities[e.to.loader]?.speed)*240;
    let group=groups.findLast(g=>g.name===e.name && g.loader===e.to.loader &&
      beltSides.every(side=>g[side]+e.lanes[side]<=limit+flowTolerance));
    if (!group) {
      group={name:e.name,loader:e.to.loader,left:0,right:0,branches:[]};
      groups.push(group);
    }
    group.branches.push(e);
    for (const side of beltSides) group[side]+=e.lanes[side];
  }
  return groups.filter(g=>g.branches.length>1).map(g=>g.branches);
}

// Лестница из n−1 разделителей. У каждой ветви остаётся собственный путь
// от общего погрузчика для независимой проверки полос и связности.
function placeNetworkInputs(plan,banks,bottom,splitter,free,add,reserve,spacing=0,positions) {
  const y=bottom-2;
  const occupied=[];
  for (const [index,bank] of banks.entries()) {
    const n=bank.length,first=bank[0];
    const center=Math.round(bank.reduce((sum,e,i)=>sum+e.finish.x-i,0)/n);
    const fits=x=>occupied.every(o=>x+n+spacing<=o.left || o.right+spacing<=x) &&
      free(x,y+1) && free(x,y+2) && bank.every((_,i)=>
      free(x+i,y-i) && (i===0 || free(x+i,y-i+1)) && (i===n-1 || free(x+i,y-i-1)));
    let x=positions?.[index] ?? center;
    if (positions && !fits(x)) throw new FactoryRouteConflict("Нет места для переноса ввода: "+first.name,[]);
    for (let d=1;!fits(x);d++) x=center+(d%2?-(d+1)/2:d/2);
    if (spacing) occupied.push({left:x,right:x+n});
    attachTestEndpoints(plan,[{...first.to,x,y,connected:false}],add);
    const prefix=[];
    for (const [i,e] of bank.entries()) {
      const last=i===n-1;
      if (!last) {
        add(splitter,"splitter",x+i,y-i,{w:2,h:1,resource:e.name,direction:0});
        prefix.push([x+i,y-i]);
      }
      e.start={x:x+i,y:y-i-(last?0:1)};
      e.startAnchor={x,y:y+1};
      e.inlet=prefix.slice();
      reserve(e.start.x,e.start.y);
      if (!last) prefix.push([x+i+1,y-i]);
    }
  }
}

// Считаем движение назад относительно последнего разделителя ветви.
// Переход между половинами самого разделителя в длину обхода не входит.
function inputBacktrack(bank,tiles) {
  let distance=0;
  for (const edge of bank) {
    const fork=tiles.get(tileKey(edge.inlet.at(-1)));
    const [dx,dy]=routeDirs[fork.direction/4];
    let {x,y}=edge.start;
    for (const [u,v] of edge.path) {
      distance+=Math.max(0,(x-u)*dx+(y-v)*dy);
      x=u;y=v;
    }
  }
  return distance;
}

function placeFactoryEnds(plan,external,pairs,groups,perimeter,splitter,free,isolated,add,reserve,reserved,spread=false,channel,blockRouting) {
  const partners=new Map(pairs);
  if (pairs.length) {
    const size=plan.entities[splitter]?.size;
    if (size?.w!==2 || size.h!==1) throw new FactoryRouteConflict("Для общей подачи требуется разделитель 2 × 1.",[]);
  }
  for (const input of [true,false]) {
    const step=input?1:-1,side=input?"bottom":"top",end=input?"start":"finish";
    const anchor=e=>input?e.finish:e.start;
    const banks=new Map();
    for (const e of [...external,...partners.keys()]) if (input?!e.from:!e.to) {
      // У сквозной ленты каждого ряда собственное окончание на её оси.
      const key=blockRouting?.through===e.name?e:e.name;
      if (!banks.has(key)) banks.set(key,[]);
      banks.get(key).push(e);
    }
    const lines=[...banks.values()].reduce((sum,g)=>sum+g.length,0);
    // Для крупных групп оставляем больше места под повороты и пересечения.
    // Лишние прямые участки уберёт финальное уплотнение.
    const clearance=lines>4?Math.min(lines,10):2;
    // Сохраняем порядок портов внутри группы, чтобы не перекрещивать ленты.
    for (const bank of banks.values()) {
      bank.sort((a,b)=>Number(partners.has(a))-Number(partners.has(b)) || anchor(a).x-anchor(b).x);
      const count=bank.filter(e=>partners.has(e)).length;
      if (count || bank.some((e,i)=>anchor(e).x!==anchor(bank[0]).x+i))
        for (const e of bank) perimeter[side]=step*Math.max(step*perimeter[side],step*anchor(e).y+Math.max(clearance,bank.length)+2*count);
    }
    const fluids=groups.map(g=>g.filter(e=>input?!e.from:!e.to)).filter(g=>g.length);
    for (const g of fluids) for (const e of g) {
      const p=e.from || e.to;
      perimeter[side]=step*Math.max(step*perimeter[side],step*p.y+2);
    }
    if (channel) perimeter[side]=channel[side];
    const y=perimeter[side]-step*2;
    for (const bank of [...banks.values()].sort((a,b)=>b.length-a.length)) {
      const center=channel?.positions.get(bank[0].name) ?? Math.round(bank.reduce((v,e,i)=>v+anchor(e).x-i,0)/bank.length);
      const direct=(e,x)=>!partners.has(e) && anchor(e).x===x && anchor(e).y===y+step &&
        portOutward(e.from || e.to)===(input?8:0);
      const fork=(x,i)=>i===0 && bank.length===2?{row:y,branch:x-1}:{row:y-2*(bank.length-i-1),branch:x+1};
      const gaps=channel || blockRouting?[]:spread?[1,2]:[1];
      const fits=left=>(bank.length===1 || gaps.every(d=>free(left-d,y+step) &&
        free(left+bank.length-1+d,y+step))) && bank.every((e,i)=>{
        const x=left+i;
        if (!free(x,y+2*step) || (!direct(e,x) && (!free(x,y+step) || !free(x,y)))) return false;
        if (!partners.has(e)) return true;
        const {row,branch}=fork(x,i);
        for (let j=y;j>=row-1;j--) if (!free(x,j)) return false;
        return free(branch,row) && free(branch,row-1);
      });
      let left=center;
      for (let d=1;!fits(left);d++) left=center+(spread?-1:1)*(d%2?-(d+1)/2:d/2);
      for (const [i,e] of bank.entries()) {
        const x=left+i,p=e.from || e.to;
        if (direct(e,x)) reserved.delete(routeKey(x,y+step));
        attachTestEndpoints(plan,[{...p,x,y,connected:false}],add);
        e[end]={x,y};
        e[end+"Anchor"]={x,y:y+step};
        const other=partners.get(e);
        if (other) {
          const {row,branch}=fork(x,i),inlet=[];
          for (let j=y;j>row;j--) {
            const lanes={left:e.lanes.left+other.lanes.left,right:e.lanes.right+other.lanes.right};
            const belt=plan.equipment("belt")[0];
            add(belt.name,"belt",x,j,{resource:e.name,direction:0,lanes,laneLimit:belt.speed*240});
            inlet.push([x,j]);
          }
          add(splitter,"splitter",Math.min(x,branch),row,{w:2,h:1,resource:e.name,direction:0});
          for (const [edge,bx] of [[e,x],[other,branch]]) {
            edge.start={x:bx,y:row-1};
            edge.startAnchor={x,y:y+1};
            edge.inlet=[...inlet,[x,row]];
            if (bx!==x) edge.inlet.push([bx,row]);
            reserve(bx,row-1,edge.to);
          }
        } else if (direct(e,x)) e.path=[];
        else reserve(x,y,p);
      }
    }
    for (const g of fluids) {
      const p=g.map(e=>e.from || e.to).sort((a,b)=>step*(b.y-a.y))[0];
      const row=perimeter[side];
      let x=p.x;
      for (let d=1;![row,row-step].every(j=>free(x,j) && free(x-1,j) && free(x+1,j) && isolated(x,j,p.name));d++)
        x=p.x+(d%2?-(d+1)/2:d/2);
      attachTestEndpoints(plan,[{...p,x,y:row-step,connected:false}],add);
      for (const e of g) e[end+"Anchor"]={x,y:row};
    }
  }
}

// Меняем направление только у цельного прямого участка. Геометрия виджетов,
// боковые загрузки и тоннели требуют собственного способа прокладки.
function reverseWorkingBelt(scene,index) {
  const p=scene.ports[index],line=scene.lines[index];
  if (p.fluid) return false;
  const out=portOutward(p),[dx,dy]=routeDirs[out/4],tiles=indexTiles(scene.entities);
  const original=p.input?oppositeDirection(out):out;
  const path=[];
  for (let x=p.x,y=p.y;;x-=dx,y-=dy) {
    const e=tiles.get(routeKey(x,y));
    if (e?.block!==p.block || e?.resource!==p.name || !e) break;
    if (e.kind!=="belt" || e.widgetBelt || e.laneItems || e.sideLoad ||
        (e.endFeedDirection ?? e.direction)!==original) return false;
    path.push(e);
    if (e.endFeedDirection!==undefined) break;
  }
  if (path.length<2) return false;
  const end=path.at(-1);
  if (tiles.has(routeKey(end.x-dx,end.y-dy))) return false;
  const arms=scene.entities.filter(e=>e.kind==="arm" && !e.direct && e.block===p.block &&
    e.resource===p.name && e.input===p.input);
  const taps=new Map();
  for (const arm of arms) {
    const belt=tiles.get(tileKey(p.input?arm.pickup:arm.drop));
    if (!path.includes(belt)) continue;
    if (!taps.has(belt)) taps.set(belt,[]);
    taps.get(belt).push(arm);
  }
  if (!sameFlowRate([...taps.values()].flat().reduce((s,a)=>s+a.rate,0),line.rate)) return false;
  p.x=end.x;p.y=end.y;p.outward=oppositeDirection(out);
  const lanes=p.input?{...line.lanes}:emptyLanes();
  for (const belt of path.reverse()) {
    delete belt.endFeedDirection;
    belt.direction=oppositeDirection(original);
    if (p.input) belt.lanes={...lanes};
    for (const arm of taps.get(belt) || []) {
      const far=farLane(arm,belt);
      if (p.input) {
        const near=far==="left"?"right":"left",take=Math.min(arm.rate,lanes[near]);
        arm.pickupRates={[near]:take,[far]:arm.rate-take};
        lanes[near]-=take;lanes[far]-=arm.rate-take;
      } else {
        arm.dropLane=far;lanes[far]+=arm.rate;
      }
    }
    if (!p.input) belt.lanes={...lanes};
  }
  if (!p.input) line.lanes=lanes;
  else turnInserterBeltEnds(scene);
  return true;
}

function orientWorkingPorts(scene) {
  const tiles=indexTiles(scene.entities);
  for (const [i,p] of scene.ports.entries()) {
    const peers=scene.ports.filter(q=>q.block!==p.block && q.name===p.name &&
      (q.input!==p.input || p.fluid && p.input));
    if (!peers.length) continue;
    const distance=(x,y)=>Math.min(...peers.map(q=>Math.abs(x-q.x)+Math.abs(y-q.y)));
    const cost=(port,d)=>{
      const [dx,dy]=routeDirs[d/4],x=port.x+dx,y=port.y+dy;
      return tiles.has(routeKey(x,y))?Infinity:distance(x,y);
    };
    const old=portOutward(p);
    if (p.fluid) {
      const e=tiles.get(routeKey(p.x,p.y));
      if (e.kind==="pipe") p.outward=[old,0,4,8,12].sort((a,b)=>cost(p,a)-cost(p,b))[0];
    } else {
      const [dx,dy]=routeDirs[old/4];
      if (cost(p,old)>distance(p.x-dx,p.y-dy)) reverseWorkingBelt(scene,i);
    }
  }
  return scene;
}

function workingBlocks(scene) {
  return scene.blocks.map(({id,level})=>{
    const entities=scene.entities.filter(e=>e.block===id && e.kind!=="beacon");
    return {id,level,bounds:blockBounds(entities),scene:{entities,
      ports:scene.ports.filter(p=>p.block===id),lines:scene.lines.filter(l=>l.block===id)}};
  });
}

function repackWorkingLayout(plan,scene,gap) {
  const entries=workingBlocks(scene);
  let packed;
  if (scene.packingOptions?.direct) {
    // Оба конца прямой передачи остаются в одной жёсткой группе.
    const tiles=indexTiles(scene.entities),paired=new Set();
    for (const e of scene.entities.filter(e=>e.direct))
      for (const point of [e.pickup,e.drop]) paired.add(tiles.get(tileKey(point)).block);
    const fixed=entries.filter(e=>paired.has(e.id)),other=entries.filter(e=>!paired.has(e.id));
    if (!other.length) return;
    const shift=Math.min(...other.map(e=>e.bounds.top))-Math.max(...fixed.map(e=>e.bounds.bottom))-1-gap;
    if (shift<=0) return;
    packed={blocks:[],ports:[],entities:[],lines:[]};
    for (const e of entries) {
      const {left:x,top,width:w,height:h}=e.bounds,y=top-(paired.has(e.id)?0:shift);
      const moved=translateBlock(e,x,y);
      packed.blocks.push({id:e.id,level:e.level,x,y,w,h});
      packed.ports.push(...moved.ports);packed.entities.push(...moved.entities);packed.lines.push(...e.scene.lines);
    }
  } else {
    packed=packBlocks(entries,new Map(entries.map(e=>[e.id,gap])),{alignPorts:true,commonInputs:true,
      placement:scene.packingOptions?.placement,alignRows:scene.packingOptions?.alignRows});
    if (!packed) return;
  }
  const beacons=placeBeacons(plan,packed.entities,packed.reservations);
  if (!beacons) return;
  packed.entities.push(...beacons);
  const {width,height}=blockBounds(packed.entities);
  return {...scene,...packed,width,height,beacons:beacons.length};
}

const workingStages=new WeakMap();

function* flexibleFactoryRoutes(plan,layout) {
  const working=workingLayout(layout,plan);
  const hasCommon=working.ports.some((p,i)=>p.input && !p.fluid &&
    working.ports.slice(i+1).some(q=>q.input && !q.fluid && q.name===p.name && q.block!==p.block));
  const canMove=!layout.reservations?.length && !layout.backbone && layout.blocks.length>1;
  let conflict,found=false;
  // Сначала пробуем разместить рабочие части вплотную к коридору между
  // рядами. Затем проверяем исходную расстановку без стендовых окончаний.
  const layouts=[];
  if (canMove) {
    const packed=repackWorkingLayout(plan,working,2);
    if (packed) layouts.push(orientWorkingPorts({...packed,lines:packed.lines.map(l=>({...l}))}));
  }
  layouts.push(working);
  const grouped=layout.packingOptions?.placement && working.ports.some((p,i)=>p.input && !p.fluid &&
    working.ports.slice(i+1).some(q=>q.input && q.name===p.name));
  for (const shareBelts of grouped?["network",false]:hasCommon?[false,true]:[false]) {
    for (const candidate of layouts) {
      let result;
      for (const alternate of shareBelts==="network"?[false,true,"spread"]:[false,true]) {
        try {
          const routed=routePackedFactory(plan,{...candidate,shareBelts},alternate);
          if (routed.errors.length) {conflict=new FactoryRouteConflict(routed.errors[0],[]);continue}
          result=routed;
          break;
        } catch(error) {
          if (!(error instanceof FactoryRouteConflict)) throw error;
          conflict=error;
        }
      }
      if (!result) continue;
      found=true;
      workingStages.set(result,candidate);
      yield result;
      if (hasCommon || grouped) break;
    }
  }
  if (!found && conflict) throw conflict;
}

// core/search/factoryOptimizer.js
// Сравниваем дешёвые геометрические оценки до дорогостоящей трассировки.
// Прямые передачи фиксируют участвующие блоки в общей системе координат.
function placementMoves(plan,layout,routed,local=false) {
  const entries=workingBlocks(layout),tiles=indexTiles(layout.entities),fixed=new Set();
  for (const {from,to} of layout.packingOptions?.alignRows || []) {
    fixed.add(from);
    fixed.add(to);
  }
  for (const e of layout.entities) if (e.direct)
    for (const point of [e.pickup,e.drop]) fixed.add(tiles.get(tileKey(point)).block);
  const moves=[],seen=new Set();
  for (const entry of entries) {
    if (fixed.has(entry.id)) continue;
    const rest=entries.filter(e=>e!==entry);
    const bounds=blockBounds(rest.flatMap(e=>e.scene.entities));
    const others=rest.flatMap(e=>e.scene.ports);
    const {left,top}=entry.bounds;
    const links=routed.routes.filter(r=>r.from && r.to && (r.from===entry.id)!==(r.to===entry.id));
    for (const turn of local || !scenarioEnabled(plan,"rotate")?[0]:[0,90,180,270]) {
      let scene=entry.scene;
      if (turn) {
        try {scene=rotateRecipeBlock(scene,plan,turn)}
        catch (error) {
          if (error.message.startsWith("Прототип не допускает поворот")) continue;
          throw error;
        }
      }
      const b=blockBounds(scene.entities),w=b.width,h=b.height;
      const moving={...entry,scene,bounds:b};
      const ports=scene.ports.map(p=>({...p,x:p.x-b.left,y:p.y-b.top,
        peers:others.filter(q=>q.name===p.name && q.input!==p.input && !!q.fluid===!!p.fluid)}));
      function offer(x,y) {
        const key=[entry.id,turn,x,y].join();
        if ((!turn && x===left && y===top) || seen.has(key)) return;
        seen.add(key);
        if (rest.some(({bounds:q})=>x<=q.right && x+w>q.left && y<=q.bottom && y+h>q.top)) return;
        const minX=Math.min(bounds.left,x),maxX=Math.max(bounds.right,x+w-1);
        let minY=Math.min(bounds.top,y),maxY=Math.max(bounds.bottom,y+h-1);
        let distance=0;
        for (const p of ports) {
          const [dx,dy]=routeDirs[portOutward(p)/4],a=x+p.x+dx,c=y+p.y+dy;
          if (rest.some(({bounds:q})=>a>=q.left && a<=q.right && c>=q.top && c<=q.bottom)) return;
          if (p.peers.length) distance+=Math.min(...p.peers.map(q=>Math.abs(a-q.x)+Math.abs(c-q.y)));
          else distance+=p.input?maxY-c:c-minY;
        }
        if (local) for (const r of links) {
          const [a,c]=r.from===entry.id?[r.fromPort,r.toPort]:[r.toPort,r.fromPort];
          distance+=Math.abs(a.x+x-left-c.x)+Math.abs(a.y+y-top-c.y);
        }
        const area=(maxX-minX+1)*(maxY-minY+1);
        moves.push({moving,x,y,turn,area,score:area+distance,local});
      }
      if (local) {
        for (const step of [1,2,3,4]) for (const [dx,dy] of routeDirs) offer(left+dx*step,top+dy*step);
      } else for (const {bounds:q} of rest) {
        for (const gap of [1,2,0,3]) {
          for (const x of [left,q.left,q.right-w+1,Math.floor((q.left+q.right-w+1)/2)]) {
            offer(x,q.top-h-gap);offer(x,q.bottom+1+gap);
          }
          for (const y of [top,q.top,q.bottom-h+1,Math.floor((q.top+q.bottom-h+1)/2)]) {
            offer(q.left-w-gap,y);offer(q.right+1+gap,y);
          }
        }
      }
    }
  }
  return moves.sort((a,b)=>a.score-b.score || a.area-b.area);
}

function applyPlacement(plan,layout,{moving,x,y,turn,local}) {
  const moved=translateBlock(moving,x,y),id=moving.id;
  const entities=layout.entities.filter(e=>e.block!==id && e.kind!=="beacon").map(e=>({...e})).concat(moved.entities);
  const beacons=placeBeacons(plan,entities);
  if (!beacons) return;
  entities.push(...beacons);
  let index=0;
  const ports=layout.ports.map(p=>p.block===id?moved.ports[index++]:{...p});
  const lines=layout.lines.map(l=>({...l}));
  const {width,height}=blockBounds(entities);
  const blocks=layout.blocks.map(b=>b.id===id?{...b,x,y,w:moving.bounds.width,h:moving.bounds.height}:b);
  const moves=[...(layout.moves || []),{id,x,y,turn,local}];
  return {...layout,entities,ports,lines,blocks,moves,width,height,beacons:beacons.length};
}

function reroutePlacement(plan,layout,original) {
  if (!layout || validateScene(layout,plan).length) return;
  let routed,scene;
  try {
    const options={...layout,shareBelts:original.stages[3].shareBelts};
    for (const alternate of [!!layout.packingOptions?.direct,!layout.packingOptions?.direct]) {
      try {
        routed=routePackedFactory(plan,options,alternate);
        if (!routed.errors.length) break;
      } catch(error) {
        if (!(error instanceof FactoryRouteConflict) && !error.message.startsWith("Пересечение трассы")) throw error;
      }
    }
    if (!routed) return;
    if (routed.errors.length) return;
    if (plan.eda) routed=consolidateEdaTerminals(plan,routed);
    const power=original.choices[4];
    scene=power?placeFactoryPower(plan,routed,power.id==="branches"?{connect:nearestPowerWires}:power.id==="adaptive-grid"?{selectGrid:adaptivePowerGrid}:{}):routed;
  } catch(error) {
    if (error.message.startsWith("В габаритах чертежа не найдена") ||
        error.message==="Не удалось связать все зоны питания." || error.message==="Исчерпан лимит перебора сеток опор.") return;
    throw error;
  }
  if (scene.errors.length) return;
  const compact=compactFactoryScene(scene,plan);
  const final={...compact.scene,scenarioFinal:true};
  if (validateFinalScene(final,plan).length) return;
  const stages=[...original.stages.slice(0,2),layout,routed];
  if (original.choices[4]) stages.push(scene);
  return {...original,stages,scene:final,metrics:scenarioMetrics(final,plan),removed:compact.removed};
}

// Оставляем разные ориентации и габариты даже при большом числе
// равноценных сдвигов вдоль одной стороны.
function optimizePlacement(plan,original,budget) {
  let best=original;
  const tested=new Set();
  for (const local of [false,true]) {
    const base=best,layout=base.stages[2];
    const moves=placementMoves(plan,layout,base.stages[3],local);
    const groups=new Set(),priority=[],other=[];
    for (const move of moves) {
      const key=JSON.stringify([move.moving.id,move.turn,move.area]);
      (groups.has(key)?other:priority).push(move);
      groups.add(key);
    }
    let remaining=budget;
    for (const move of [...priority,...other]) {
      const key=JSON.stringify([layout.moves,move.moving.id,move.turn,move.x,move.y]);
      if (tested.has(key)) continue;
      tested.add(key);
      const trial=reroutePlacement(plan,applyPlacement(plan,layout,move),base);
      if (trial && compareScenarioMetrics(trial.metrics,best.metrics,plan)<0) best=trial;
      if (--remaining===0) break;
    }
  }
  if (best===original) return null;
  const choices=best.choices.map(c=>c.step===3?{...c,parameters:{...c.parameters,moves:best.stages[2].moves}}:c);
  return {...best,choices};
}

// core/logistics/router.js
// Каждое ребро несёт долю реального потока выходной магистрали.
function allocateRoutes(ports,balance=false,localFirst=false,portAccess=false,alignRows) {
  const edges=[];
  function connect(from,to,rate) {
    const line=from?.line || to.line;
    const lanes=line.lanes && {left:rate*line.lanes.left/line.rate,right:rate*line.lanes.right/line.rate};
    const edge={from,to,rate,lanes,name:line.name,fluid:!!(from || to).fluid};
    edges.push(edge);
    for (const port of [from,to].filter(Boolean)) {
      port.remaining-=rate;
      port.edges.push(edge);
    }
  }
  // Сначала замыкаем обратные линии, затем распределяем остаток другим блокам.
  const outputLevels=new Set(ports.filter(p=>!p.input).map(p=>JSON.stringify([p.name,p.level])));
  const returns=p=>outputLevels.has(JSON.stringify([p.name,p.level]));
  // У равных потоков на двух отдельных рядах сначала проверяем
  // собственную пару. Общие линии и возвраты распределяем как обычно.
  for (const {from,to} of alignRows || []) {
    const outputs=ports.filter(p=>p.block===from && !p.input && !p.fluid && p.columns?.length===1);
    for (const input of ports) {
      if (input.block!==to || !input.input || input.fluid || input.columns?.length!==1 ||
          input.remaining<=flowTolerance || returns(input)) continue;
      const source=outputs.find(p=>p.name===input.name && p.columns[0]===input.columns[0] &&
        sameFlowRate(p.remaining,input.remaining));
      if (source) connect(source,input,input.remaining);
    }
  }
  // Обрабатываем параллельные ряды вместе. Если полностью наполнить первый
  // вход до обхода остальных, он может забрать возврат соседнего ряда.
  if (localFirst) {
    const links=[];
    for (const to of ports.filter(p=>p.input && !p.fluid)) {
      for (const from of ports.filter(p=>!p.input && p.name===to.name && !p.fluid)) {
        const local=from.block===to.block;
        const rank=local && from.columns?.some(i=>to.columns?.includes(i))?0:local?1:from.level===to.level?2:3;
        links.push({from,to,rank,distance:Math.abs(from.x-to.x)+Math.abs(from.y-to.y)});
      }
    }
    links.sort((a,b)=>a.rank-b.rank || a.distance-b.distance);
    for (const {from,to} of links) {
      const amount=Math.min(from.remaining,to.remaining);
      if (amount>flowTolerance) connect(from,to,amount);
    }
  }
  // У заполненных лент с одинаковой загрузкой полос сохраняем связи 1:1.
  // Если сначала раздать этот выход мелким потребителям, на обоих концах
  // понадобятся лишние разделители, которым некуда выйти у плотного блока.
  if (portAccess && balance && !localFirst) {
    const inputs=ports.filter(p=>p.input && !p.fluid);
    const cycles=new Set(inputs.filter(returns).map(p=>p.name));
    for (const to of inputs) {
      if (cycles.has(to.name) || to.remaining<=flowTolerance) continue;
      const sources=ports.filter(p=>!p.input && !p.fluid && p.name===to.name);
      if (sources.some(p=>!p.line.lanes || !sameFlowRate(p.line.lanes.left,p.line.lanes.right))) continue;
      const distance=p=>Math.abs(p.x-to.x)+Math.abs(p.y-to.y);
      const source=sources.filter(p=>sameFlowRate(p.remaining,to.remaining)).sort((a,b)=>distance(a)-distance(b))[0];
      if (source) connect(source,to,to.remaining);
    }
  }
  for (const to of ports.filter(p=>p.input).sort((a,b)=>Number(returns(b))-Number(returns(a)))) {
    const distance=p=>Math.abs(p.x-to.x)+Math.abs(p.y-to.y);
    const sources=ports.filter(p=>!p.input && p.name===to.name && !!p.fluid===!!to.fluid)
      .sort((a,b)=>Number(b.level===to.level)-Number(a.level===to.level) ||
        (to.preferExact?Number(sameFlowRate(b.remaining,to.remaining))-Number(sameFlowRate(a.remaining,to.remaining)):0) ||
        distance(a)-distance(b));
    if (balance && !to.fluid) {
      // Делим между потребителями фактическое соотношение левой и правой
      // полос. Односторонние выходы противоположных рядов работают парой.
      const share=p=>p.line.lanes.left/p.line.rate;
      const available=sources.reduce((v,p)=>v+p.remaining,0);
      const fraction=sources.reduce((v,p)=>v+share(p)*p.remaining,0)/available;
      while (to.remaining>1e-8) {
        const live=sources.filter(p=>p.remaining>1e-8);
        const equal=live.find(p=>Math.abs(share(p)-fraction)<1e-8);
        if (equal) {connect(equal,to,Math.min(equal.remaining,to.remaining));continue}
        const low=live.find(p=>share(p)<fraction),high=live.find(p=>share(p)>fraction);
        if (!low || !high) break;
        const f=(fraction-share(low))/(share(high)-share(low));
        const amount=Math.min(to.remaining,low.remaining/(1-f),high.remaining/f);
        connect(low,to,amount*(1-f));connect(high,to,amount*f);
      }
    }
    for (const from of sources) {
      const amount=Math.min(from.remaining,to.remaining);
      if (amount>1e-8) connect(from,to,amount);
    }
  }
  for (const p of ports) if (p.remaining>1e-8)
    connect(p.input?null:p,p.input?p:null,p.remaining);
  return edges;
}

class FactoryRouteConflict extends Error {
  constructor(message,blocks) {
    super(message);
    this.blocks=blocks;
  }
}

// Сначала сохраняем укладку шага 3. Если стыку тесно, пробуем освободить
// место у затронутого блока и заново проверяем глобальное покрытие маяков.
function routeFactory(plan,layout) {
  let conflict;
  try {return routePackedFactory(plan,layout)} catch (error) {
    if (!(error instanceof FactoryRouteConflict)) throw error;
    // Меняем порядок на исходной геометрии до расширения зазоров.
    if (layout.ports.length>1) {
      try {return routePackedFactory(plan,layout,true)}
      catch (retry) {if (!(retry instanceof FactoryRouteConflict)) throw retry}
    }
    if (layout.packingOptions?.direct || error.fixedPorts) throw error;
    conflict=error;
  }
  const entries=layout.blocks.map(({id,level})=>{
    const entities=layout.entities.filter(e=>e.block===id && e.kind!=="beacon");
    return {id,level,bounds:blockBounds(entities),scene:{entities,
      ports:layout.ports.filter(p=>p.block===id),lines:layout.lines.filter(l=>l.block===id)}};
  });
  // При нескольких выходных магистралях одного ресурса узлы разведения
  // могут упереться друг в друга независимо от зазора между блоками.
  if (!layout.packingOptions?.alignRows && !layout.backbone && !layout.reservations?.length &&
      layout.ports.every(p=>p.outward===undefined) &&
      layout.ports.some((port,i)=>!port.input && !port.fluid && layout.ports.slice(0,i).some(other=>
      !other.input && other.block===port.block && other.name===port.name &&
      other.columns?.some(col=>port.columns?.includes(col))))) {
    const routed=routeThroughChannels(plan,layout);
    if (routed.errors.length) routed.errors.unshift(conflict.message);
    return routed;
  }
  const shifted=layout.entities.some(e=>e.laneShiftStub);
  const affected=entries.filter(e=>conflict.blocks.includes(e.id));
  const maxGap=layout.ports.length;
  // На сотнях портов каждая повторная расстановка заново подбирает маяки
  // и трассы. Проверяем небольшой, разнесённый диапазон зазоров.
  const gaps=maxGap>128 || (maxGap>32 && layout.entities.some(e=>e.widgetBelt))?[1,4,16]:
    plan.gapBudget && maxGap>plan.gapBudget?[1,2,4,plan.gapBudget,maxGap]:
      Array.from({length:maxGap},(_,i)=>i+1);
  for (const gap of gaps) {
    for (const group of [...affected.map(e=>[e]),entries]) {
      const packed=packBlocks(entries,new Map(group.map(e=>[e.id,gap])),layout.packingOptions);
      if (!packed) continue;
      const beacons=placeBeacons(plan,packed.entities,packed.reservations);
      if (!beacons) continue;
      packed.entities.push(...beacons);
      const candidate={...layout,...packed,beacons:beacons.length};
      for (const order of shifted && group===entries?["spread",false]:[false]) {
        try {return routePackedFactory(plan,candidate,order)} catch (error) {
          if (!(error instanceof FactoryRouteConflict)) throw error;
        }
      }
    }
  }
  throw conflict;
}

function traceRoute(edge,limits,context) {
  const {plan,layout,underPipe,underBelt,pipe,belt,tiles,tunnels,free,isolated,reserved,add,local}=context;
  const {start,finish,fluid,name,lanes,startDir=0,finishDir=0}=edge;
  const underground=fluid?underPipe?.name:underBelt;
  const reach=fluid?pipeReach(underPipe):plan.entities[underBelt]?.max_distance;
  const props={resource:name,...(lanes?{lanes,laneLimit:belt.speed*240}:{})};
  const bus=edge.from && edge.to && layout.backbone;
  // В пределах поиска одной ленты препятствия неподвижны. Разные
  // направления и длины тоннелей часто запрашивают один и тот же тайл.
  const width=limits.right-limits.left+1;
  const tileId=(x,y)=>(y-limits.top)*width+x-limits.left;
  const open=new Map(),blocked=new Map();
  function clear(x,y,face) {
    if (x<limits.left || x>limits.right || y<limits.top || y>limits.bottom) return false;
    if (context.corridor && !context.corridor(x,y)) return false;
    if (fluid) return available(x,y,face);
    const k=tileId(x,y);
    if (!open.has(k)) open.set(k,available(x,y));
    return open.get(k);
  }
  function occupied(x,y,horizontal) {
    const access=context.approaches?.get(routeKey(x,y));
    if (access && access.edge!==edge && access.edge.name===name && access.horizontal===horizontal) return true;
    if (!tunnels.size) return false;
    const k=tileId(x,y)*2+Number(horizontal);
    if (!blocked.has(k)) blocked.set(k,tunnels.has([underground,horizontal,x,y].join()));
    return blocked.get(k);
  }
  function available(x,y,face) {
    if (context.blockers) {
      const owner=context.owners.get(tiles.get(routeKey(x,y)));
      if (owner) context.blockers.set(owner,(context.blockers.get(owner)||0)+1);
    }
    if (!free(x,y) || x<limits.left || x>limits.right || y<limits.top || y>limits.bottom) return false;
    if (context.access) {
      const owner=context.access.get(routeKey(x,y));
      if (owner && owner!==edge) return false;
    }
    if (!fluid) {
      for (const [d,[dx,dy]] of routeDirs.entries()) {
        const feeder=tiles.get(routeKey(x-dx,y-dy));
        if (feeder?.block && (feeder.kind==="belt" || feeder.kind==="beltTunnel" && feeder.type==="output") && feeder.direction===4*d &&
            !(x===start.x && y===start.y && feeder.resource===name)) return false;
      }
    }
    if (fluid && !isolated(x,y,name,face)) return false;
    return true;
  }
  reserved.delete(routeKey(start.x,start.y));reserved.delete(routeKey(finish.x,finish.y));
  // Боковой подход к финишу возможен по земле. Из тоннеля лента
  // выходит только прямо. Не обходим весь периметр ради закрытого конца.
  if (!fluid && (start.x!==finish.x || start.y!==finish.y)) {
    const reachable=routeDirs.some(([dx,dy],d)=>{
      if (d===(finishDir+2)%4) return false;
      if (clear(finish.x-dx,finish.y-dy)) return true;
      if (d!==finishDir || !underground) return false;
      for (let i=0;i<=reach;i++) {
        const x=finish.x-dx*i,y=finish.y-dy*i;
        if (tunnels.has([underground,!!dx,x,y].join())) break;
        if (i>=2 && clear(x,y)) return true;
      }
      return false;
    });
    if (!reachable) throw new FactoryRouteConflict("Не найдена трасса "+name+
      " ("+[start.x,start.y]+") → ("+[finish.x,finish.y]+"). Нет подхода к концу трассы.",[edge.from?.block,edge.to?.block]);
  }
  // Поиск с манхэттенской эвристикой. Вход и выход тоннеля всегда на одной прямой.
  const buckets=new Map(),best=new Map();
  const stateKey=n=>(tileId(n.x,n.y)*4+n.dir)*2+Number(n.locked);
  let min=Infinity,pending=0;
  function push(n) {
    const key=stateKey(n);
    if ((best.get(key)??Infinity)<=n.cost) return;
    best.set(key,n.cost);
    const score=n.cost+(context.remote?3:fluid?2:1)*(Math.abs(n.x-finish.x)+Math.abs(n.y-finish.y));
    if (!buckets.has(score)) buckets.set(score,[]);
    buckets.get(score).push(n);min=Math.min(min,score);pending++;
  }
  if (clear(start.x,start.y) && clear(finish.x,finish.y)) push({...start,dir:startDir,locked:false,cost:0});
  let end;
  while (pending) {
    const list=buckets.get(min);
    if (!list?.length) {min++;continue}
    const n=list.pop();pending--;
    if (best.get(stateKey(n))!==n.cost) continue;
    if (plan.routingBudget && --plan.routingBudget.remaining<0)
      throw Error("Исчерпан бюджет трассировки ветви для "+name+" ("+[start.x,start.y]+") → ("+[finish.x,finish.y]+").");
    if (n.x===finish.x && n.y===finish.y && n.dir!==(finishDir+2)%4 && (!n.locked || n.dir===finishDir)) {end=n;break}
    for (const [d,[dx,dy]] of routeDirs.entries()) {
      if (d===(n.dir+2)%4 || (n.locked && d!==n.dir)) continue;
      for (let span=1;span<=Math.max(1,reach || 0);span++) {
        if (span>1 && (d!==n.dir || n.locked || !underground)) break;
        const x=n.x+span*dx,y=n.y+span*dy;
        if (x<limits.left || x>limits.right || y<limits.top || y>limits.bottom) break;
        if (context.corridor && !context.corridor(x,y)) break;
        if (span>1 && (occupied(x,y,!!dx) ||
            span===2 && (occupied(n.x+dx,n.y+dy,!!dx) || occupied(n.x,n.y,!!dx)))) break;
        if (!clear(x,y,local && span>1?d:undefined)) continue;
        let prior=n;
        while (prior && (prior.x!==x || prior.y!==y)) prior=prior.prev;
        if (prior) continue;
        const outside=bus && dy && (x<bus.x || x>=bus.x+bus.w);
        const cost=n.cost+(context.remote?span+Number(span===1):fluid?2*span+Number(span===1):span+Number(span>1))+(outside?span:0)
          +(local?2*Number(d!==n.dir)+2*Number(x===finish.x && y===finish.y && d!==finishDir):0)
          +(context.history?.get(routeKey(x,y)) || 0);
        push({x,y,dir:d,locked:span>1,cost,prev:n});
      }
    }
  }
  if (!end) throw new FactoryRouteConflict("Не найдена трасса "+name+" ("+[start.x,start.y]+") → ("+[finish.x,finish.y]+").",[edge.from?.block,edge.to?.block]);
  const path=[];
  for (let n=end;n;n=n.prev) path.push(n);
  path.reverse();
  edge.path=path.map(n=>[n.x,n.y]);
  for (let i=0;i<path.length;i++) {
    const n=path[i],next=path[i+1];
    if (n.locked || next?.locked) {
      const other=n.locked?n.prev:next,d=n.locked?n.dir:next.dir;
      add(underground,fluid?"underground":"beltTunnel",n.x,n.y,{...props,
        direction:4*(fluid && !n.locked?(d+2)%4:d),pair:[other.x,other.y],type:n.locked?"output":"input"});
    } else add(fluid?pipe.name:belt.name,fluid?"pipe":"belt",n.x,n.y,{...props,direction:(next?.dir ?? finishDir)*4});
  }
}

function routePackedFactory(plan,layout,alternate=false,channels,negotiation) {
  const inspect=plan.eda && layout.shareBelts==="network" && !channels && !negotiation?.channel;
  const initial=inspect?{}:undefined;
  let best=routePackedOnce(plan,layout,alternate,channels,negotiation,initial);
  if (best.errors.length || !initial?.backtrack?.some(Boolean)) return best;

  // Если выход упёрся в препятствие, пробуем сдвинуть весь ввод в обе
  // стороны в пределах ширины разделителя. Остальные вводы остаются на месте.
  let current=initial,metrics=scenarioMetrics(best,plan);
  for (const [i,amount] of initial.backtrack.entries()) {
    if (!amount || !current.backtrack[i]) continue;
    const center=current.positions[i];
    for (const offset of [-1,1,-2,2]) for (const reverse of [false,true]) {
      const trial={positions:current.positions.slice(),reverse:new Set(current.reverse)};
      if (reverse) trial.reverse.add(i);
      trial.positions[i]=center+offset;
      // Конфликт пробного маршрута не должен менять историю основного поиска.
      const state=negotiation && {...negotiation,history:new Map(negotiation.history)};
      let routed;
      try {
        routed=routePackedOnce(plan,layout,alternate,channels,state,trial);
      } catch (error) {
        if (!(error instanceof FactoryRouteConflict)) throw error;
        continue;
      }
      if (routed.errors.length || trial.backtrack[i] ||
          trial.backtrack.some((n,k)=>n>current.backtrack[k])) continue;
      const score=scenarioMetrics(routed,plan);
      const order=compareScenarioMetrics(score,metrics,plan);
      if (order>0 || !order && !current.backtrack[i]) continue;
      best=routed;metrics=score;current=trial;
    }
  }
  return best;
}

function routePackedOnce(plan,layout,alternate,channels,negotiation,inputs) {
  const entities=layout.entities.filter(e=>!["loader","source","sink"].includes(e.kind)).map(e=>({...e}));
  const tiles=new Map(),reserved=new Set(),tunnels=new Set();
  function index(e) {
    for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++) {
      const key=routeKey(x,y);
      if (tiles.has(key)) throw Error("Пересечение трассы: "+key);
      tiles.set(key,e);
    }
    if (e.pair) {
      const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
      for (let i=0;i<=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);i++)
        tunnels.add([e.name,!!dx,e.x+i*dx,e.y+i*dy].join());
    }
  }
  entities.forEach(index);
  function add(name,kind,x,y,props={}) {
    const {w=1,h=1}=props;
    const e={name,kind,x,y,w,h,position:{x:x+(w-1)/2,y:y+(h-1)/2},routed:true,...props};
    index(e);entities.push(e);return e;
  }
  const ports=channels?.ports || layout.ports.map((p,i)=>({...p,preferExact:!!layout.packingOptions?.direct,line:{...layout.lines[i]},edges:[],
    remaining:layout.lines[i].rate,level:plan.recipes.get(p.block).level}));
  const edges=channels?.edges || allocateRoutes(ports,!!layout.workingPorts && !layout.packingOptions?.direct,
    negotiation?.localFirst,negotiation?.portAccess,layout.packingOptions?.alignRows);
  const belt=plan.equipment("belt")[0],pipe=plan.equipment("pipe")[0];
  const underPipe=plan.equipment("underground_pipe")[0];
  const family=category=>belt?.family?.find(name=>plan.entities[name]?.category===category);
  const underBelt=family("underground-belt"),splitter=family("splitter");
  const outward=p=>routeDirs[portOutward(p)/4],portLanes=new Map();
  const spareOutlets=new Set();
  const usesWidget=entities.some(e=>e.widgetBelt);
  let activePort;
  const free=(x,y)=>{
    const key=routeKey(x,y),lane=portLanes.get(key);
    return !tiles.has(key) && !reserved.has(key) && !spareOutlets.has(key) && (!lane || lane===activePort) &&
      !overlapsReservation({x,y,w:1,h:1},layout.reservations);
  };
  const reserve=(x,y)=>reserved.add(routeKey(x,y));
  function isolated(x,y,name) {
    return routeDirs.every(([dx,dy],i)=>{
      const n=tiles.get(routeKey(x+dx,y+dy));
      return !n || n.resource===name || !(n.fluid || n.kind==="pipe" ||
        (n.kind==="underground" && n.direction===((i+2)%4)*4));
    });
  }
  for (const p of ports) {
    if (p.fluid || channels) continue;
    const [dx,dy]=outward(p);
    reserve(p.x+dx,p.y+dy,p);
    // У выпуска блока лента перед соседним выходом разделителя
    // создаст боковую загрузку. Труба предметы принять не может.
    const end=tiles.get(routeKey(p.x,p.y));
    if (!p.input && end?.kind==="splitter" && end.blockJunction) {
      const x=2*end.x+end.w-1-p.x,y=2*end.y+end.h-1-p.y;
      spareOutlets.add(routeKey(x+dx,y+dy));
    }
    if (usesWidget && p.edges.length>1) {
      for (let distance=2;distance<=3;distance++)
        portLanes.set(routeKey(p.x+dx*distance,p.y+dy*distance),p);
    }
  }
  // Только пробный проход второй версии меняет порядок подключения.
  // У всех портов по-прежнему зарезервирован первый свободный тайл.
  const trunks=negotiation?.remote?remoteJunctions(ports,{free,reserve,add,splitter}):[];
  const portQueue=negotiation?.remote?ports.filter(p=>p.fluid):negotiation && layout.blocks.length>1 ?
    ports.slice().sort((a,b)=>b.edges.length-a.edges.length):ports;
  for (const p of portQueue) {
    if (p.fluid) {
      for (const edge of p.edges) edge[p.input?"finishAnchor":"startAnchor"]={x:p.x,y:p.y};
      continue;
    }
    if (channels) {
      for (const edge of p.edges) if (!edge.from || !edge.to) {
        const point=edge[p.input?"finish":"start"];
        reserve(point.x,point.y,p);
      }
      continue;
    }
    activePort=p;
    const [dx,dy]=outward(p);
    const direction=(portOutward(p)+(p.input?8:0))%16;
    let {x,y}=p;
    const props={resource:p.name,direction};
    reserved.delete(routeKey(x+dx,y+dy));
    for (const [i,edge] of p.edges.entries()) {
      let branch=[x,y];
      if (i<p.edges.length-1) {
        x+=dx;y+=dy;
        const load={left:0,right:0};
        for (const e of p.edges.slice(i)) {
          load.left+=e.lanes.left;load.right+=e.lanes.right;
        }
        branch=undefined;
        while (free(x,y)) {
          const sides=[[x-Math.abs(dy),y-Math.abs(dx)],[x+Math.abs(dy),y+Math.abs(dx)]];
          if (edge.from && edge.to && edge.from.level===edge.to.level) {
            const other=p.input?edge.from:edge.to;
            sides.sort(([u,v],[a,b])=>Math.abs(a-other.x)+Math.abs(b-other.y)-Math.abs(u-other.x)-Math.abs(v-other.y));
          }
          branch=sides.find(([bx,by])=>{
            if (!free(bx,by) || !free(bx+dx,by+dy) || !free(x+dx,y+dy)) return false;
            // Вторая половина разделителя не должна самопроизвольно
            // подавать предмет в соседний порт или принимать чужой поток.
            if (!negotiation?.localFirst) return true;
            const neighbor=tiles.get(routeKey(bx-dx,by-dy));
            const fork={kind:"splitter",direction};
            return !(p.input?hasSurfaceConnection(fork,neighbor,direction):
              hasSurfaceConnection(neighbor,fork,direction));
          });
          if (branch!==undefined) break;
          add(belt.name,"belt",x,y,{...props,lanes:load,laneLimit:p.line.laneLimit});
          x+=dx;y+=dy;
        }
        if (branch===undefined) {
          if (negotiation?.global) negotiation.obstacle={x,y};
          const conflict=new FactoryRouteConflict("Нет места для разветвления: "+p.name+" ("+x+", "+y+")",[p.block]);
          // При плотно стоящих портах виджета три параллельные полосы
          // зарезервированы самим блоком. Перенос всего блока их не освободит.
          conflict.fixedPorts=usesWidget && [-1,1].every(sign=>
            ports.some(q=>q.block===p.block && portOutward(q)===portOutward(p) &&
              q.x===p.x+sign*dy && q.y===p.y+sign*dx && q.edges.length>1));
          throw conflict;
        }
        if (!splitter) throw Error("Нет разделителя семейства "+belt.name);
        if (negotiation?.localFirst && p.input) reserve(branch[0]-dx,branch[1]-dy);
        const [fx,fy]=routeDirs[direction/4];
        const side=(branch[0]-x)*(-fy)+(branch[1]-y)*fx<0?"left":"right";
        const priority=p.edges.some(e=>!e.from || !e.to) || (edge.from?.level===edge.to?.level) ? {[p.input?"input_priority":"output_priority"]:side} : {};
        const size=plan.entities[splitter].size;
        add(splitter,"splitter",Math.min(x,branch[0]),Math.min(y,branch[1]),
          {...props,...priority,w:dx?size.h:size.w,h:dx?size.w:size.h});
      }
      const end=p.input?"finish":"start";
      edge[end]={x:branch[0]+dx,y:branch[1]+dy};
      edge[end+"Anchor"]={x:branch[0],y:branch[1]};
      edge[end+"Dir"]=direction/4;
      reserve(branch[0]+dx,branch[1]+dy,p);
    }
  }
  portLanes.clear();

  const pad=ports.length+1;
  function limits(bounds) {
    return {left:bounds.left-pad,right:bounds.right+pad,top:bounds.top-pad,bottom:bounds.bottom+pad};
  }

  const bounds=blockBounds(entities.concat(layout.entities));
  const groups=fluidGroups(edges);
  const belts=edges.filter(e=>!e.fluid);
  const network=layout.shareBelts==="network";
  const through=layout.blockRouting?.through;
  const banks=network?networkBeltInputs(plan,through?edges.filter(e=>e.name!==through):edges):[];
  const pairs=layout.shareBelts && !network?pairedBeltInputs(plan,edges):[];
  const paired=new Set([...pairs,...banks].flat());
  const external=belts.filter(e=>(!e.from || !e.to) && !paired.has(e));
  const perimeter={top:bounds.top,bottom:bounds.bottom};
  for (const p of ports) if (p.fluid) {
    perimeter.top=Math.min(perimeter.top,p.y-1);
    perimeter.bottom=Math.max(perimeter.bottom,p.y+1);
  }
  // У обратной связи оба конца могут смотреть наружу за габариты блока.
  for (const e of belts) if (e.from && e.to && e.from.level>=e.to.level) {
    perimeter.top=Math.min(perimeter.top,e.start.y-1,e.finish.y-1);
    perimeter.bottom=Math.max(perimeter.bottom,e.start.y+1,e.finish.y+1);
  }
  for (const e of external) {
    const p=e.from || e.to,anchor=e.start || e.finish,step=p.input?1:-1;
    // Между соседними выходами отражённых рядов нет места для обхода.
    // Оставляем перед погрузчиками прямой участок за пределами машин.
    const adjacent=!p.input && layout.packingOptions?.pairedLines && external.some(other=>
      other!==e && !other.to && other.name===e.name && Math.abs(other.start.x-anchor.x)===1);
    const length=2+(p.outward!==undefined || adjacent?2:0);
    const side=p.input?"bottom":"top";
    perimeter[side]=step*Math.max(step*perimeter[side],step*anchor.y+length-1);
  }
  if (layout.blockRouting) {
    for (const bank of banks) for (const e of bank)
      perimeter.bottom=Math.max(perimeter.bottom,e.finish.y+bank.length+1+layout.blockRouting.gap);
  } else {
    for (const e of paired) perimeter.bottom=Math.max(perimeter.bottom,e.finish.y+6);
    for (const bank of banks) for (const e of bank)
      perimeter.bottom=Math.max(perimeter.bottom,e.finish.y+bank.length+3);
  }
  if (negotiation) {
    perimeter.top-=negotiation.margin;
    perimeter.bottom+=negotiation.margin;
  }
  placeFactoryEnds(plan,external,pairs,groups,perimeter,splitter,free,isolated,add,reserve,reserved,
    alternate==="spread",negotiation?.channel,layout.blockRouting);
  if (banks.length) {
    const size=plan.entities[splitter]?.size;
    if (size?.w!==2 || size.h!==1) throw new FactoryRouteConflict("Для общей подачи требуется разделитель 2 × 1.",[]);
    placeNetworkInputs(plan,banks,perimeter.bottom,splitter,free,add,reserve,layout.blockRouting?.spacing,inputs?.positions);
  }
  const area=limits(blockBounds(entities));
  const distance=e=>Math.abs(e.start.x-e.finish.x)+Math.abs(e.start.y-e.finish.y);
  if (external.some(e=>e.start.x!==e.finish.x)) external.sort((a,b)=>distance(a)-distance(b));
  const queue=[...trunks,...paired,...external.filter(e=>!e.path),...belts.filter(e=>e.from && e.to && !e.path).reverse()];
  if (alternate) queue.reverse();
  // У прижатой к препятствию ветви может быть только один проход.
  // Пробуем занять его первой, не меняя очерёдность остальных ресурсов.
  for (const i of inputs?.reverse || []) {
    const group=banks[i],indices=group.map(e=>queue.indexOf(e)).sort((a,b)=>a-b);
    const reversed=indices.map(j=>queue[j]).reverse();
    indices.forEach((j,k)=>queue[j]=reversed[k]);
  }
  // У плотно стоящих групп оставляем место для поворотов. Вначале
  // соединяем блоки, затем прокладываем внешние ленты от коротких к длинным.
  if (alternate==="spread") {
    const rank=e=>e.from && e.to?-1:distance(e);
    queue.sort((a,b)=>rank(a)-rank(b));
  }
  const context={plan,layout,underPipe,underBelt,pipe,belt,tiles,tunnels,free,isolated,reserved,add};
  if (negotiation?.portAccess) context.remote=true;
  if (layout.blockRouting) context.local=true;
  const routeBounds={...area,top:perimeter.top+1,bottom:perimeter.bottom-1};
  if (through || layout.packingOptions?.throughBelts) for (let i=queue.length-1;i>=0;i--) {
    const edge=queue[i];
    if (edge.name!==through && !layout.packingOptions?.throughBelts?.some(p=>
        p.from===edge.from?.block && p.to===edge.to?.block && p.name===edge.name)) continue;
    if (edge.start.x!==edge.finish.x || edge.start.y<edge.finish.y)
      throw new FactoryRouteConflict("Смещены концы прямой ленты: "+edge.name,[]);
    // Сначала занимаем ось сквозной линии. Остальные трассы могут
    // пересечь её тоннелем, но не сдвинуть её в соседний ряд.
    traceRoute(edge,{...routeBounds,left:edge.start.x,right:edge.start.x},context);
    queue.splice(i,1);
  }
  const stubs=[];
  if (negotiation?.grid) for (const p of ports) if (p.fluid) {
    const anchor=tiles.get(routeKey(p.x,p.y));
    if (anchor.kind!=="underground" && !negotiation.priority.has(p.name)) continue;
    const [dx,dy]=routeDirs[(anchor.kind==="underground"?anchor.direction:portOutward(p))/4];
    if (free(p.x+dx,p.y+dy)) {
      reserve(p.x+dx,p.y+dy);
      stubs.push(routeKey(p.x+dx,p.y+dy));
    }
  }
  if (negotiation?.pipeAccess) {
    for (const group of groups) for (const edge of group)
      for (const p of [edge.startAnchor,edge.finishAnchor]) {
        const dy=p.y===perimeter.bottom?-1:p.y===perimeter.top?1:0;
        if (!dy) continue;
        for (let i=1;i<=negotiation.pipeAccess;i++)
          if (free(p.x,p.y+i*dy)) {
            reserve(p.x,p.y+i*dy);
            stubs.push(routeKey(p.x,p.y+i*dy));
          }
      }
  }
  const routeFluids=()=>{
    for (const group of groups) {
      const tunnelSpace=negotiation?.grid && ((x,y)=>x>=area.left && x<=area.right &&
        y>perimeter.top && y<perimeter.bottom && free(x,y));
      try {connectFluidGroup(plan,group,entities,add,(x,y,name)=>free(x,y) && isolated(x,y,name),perimeter,tunnelSpace)}
      catch (error) {
        if (negotiation) negotiation.failed=group[0].name;
        throw error;
      }
    }
  };
  if (negotiation?.remote) {
    context.remote=true;
    context.access=new Map();
    if (negotiation.guard) context.approaches=new Map();
    const leaveOpen=(edge,point,dir,sign,n)=>{
      const [dx,dy]=routeDirs[dir];
      context.approaches?.set(routeKey(point.x,point.y),{edge,horizontal:!!dx});
      for (let i=1;i<=n;i++) {
        const x=point.x+i*dx*sign,y=point.y+i*dy*sign,key=routeKey(x,y);
        if (!free(x,y) || context.access.has(key)) break;
        context.access.set(key,edge);
      }
    };
    for (const e of queue) {
      leaveOpen(e,e.start,e.startDir || 0,1,e.startDir===undefined?5:2);
      leaveOpen(e,e.finish,e.finishDir || 0,-1,e.finishDir===undefined?5:2);
    }
    const rank=e=>negotiation.priority.get(e.name)||0;
    if (negotiation.grid) groups.sort((a,b)=>rank(b[0])-rank(a[0]));
    queue.sort((a,b)=>rank(b)-rank(a)||distance(a)-distance(b));
    for (const edge of queue) {
      try {traceRoute(edge,routeBounds,context)}
      catch(error) {negotiation.failed=edge.name;throw error}
      for (const [k,e] of context.access) if (edge===e) context.access.delete(k);
      if (context.approaches) for (const p of [edge.start,edge.finish])
        context.approaches.delete(routeKey(p.x,p.y));
    }
  } else if (negotiation?.global) {
    // Снимаем только сущности, добавленные для выбранных трасс. Индексы
    // восстанавливаем из оставшихся объектов, включая подземки блоков.
    context.removeRoutes=removed=>{
      let count=0;
      tiles.clear();tunnels.clear();
      for (const entity of entities) {
        if (removed.has(context.owners.get(entity))) continue;
        entities[count++]=entity;index(entity);
      }
      entities.length=count;
    };
    routeGlobalBelts(queue,negotiation,context,routeBounds);
  } else if (negotiation?.channel) routeEdaChannel(queue,negotiation.channel,context);
  else if (negotiation) negotiateOrder(queue,groups,negotiation,context,routeBounds);
  else for (const e of queue) traceRoute(e,routeBounds,context);
  if (inputs && banks.length) {
    inputs.positions=banks.map(bank=>bank[0].startAnchor.x);
    inputs.backtrack=banks.map(bank=>inputBacktrack(bank,tiles));
  }
  for (const e of paired) e.path=e.inlet.concat(e.path);
  for (const key of stubs) reserved.delete(key);
  spareOutlets.clear();
  routeFluids();
  return finishRoutedFactory(plan,layout,entities,ports,edges,tiles,add,perimeter);
}

function finishRoutedFactory(plan,layout,entities,ports,edges,tiles,add,perimeter) {
  const outputs=new Set(ports.filter(p=>!p.fluid && !p.input).map(p=>routeKey(p.x,p.y)));
  for (const p of ports.filter(p=>p.input && !p.fluid)) {
    const lanes={left:0,right:0};
    for (const edge of p.edges) for (const side of ["left","right"]) lanes[side]+=edge.lanes[side];
    p.line.lanes={...lanes};
    const [dx,dy]=routeDirs[portOutward(p)/4];
    const arms=entities.filter(e=>e.kind==="arm" && e.input && e.block===p.block && e.resource===p.name);
    const seen=new Set();
    for (let x=p.x,y=p.y;;) {
      // На оборотной линии выход того же ресурса может начинаться
      // сразу за последним забором. Его полосы задают руки выгрузки.
      if (outputs.has(routeKey(x,y))) break;
      const segment=tiles.get(routeKey(x,y));
      // Перед внутренним стыком после переноса порта может остаться
      // прямая подводка. До стыка доходит остаток после всех заборов.
      if (segment?.blockJunction && segment.block===p.block && segment.resource===p.name) {
        distributeBlockInput({...p,x,y,line:{...p.line,lanes}},entities,plan);
        break;
      }
      if (!segment || (segment.kind!=="belt" && !segment.widgetBelt) || segment.block!==p.block ||
          segment.resource!==p.name || seen.has(segment)) break;
      seen.add(segment);
      segment.lanes={...lanes};
      for (const a of arms.filter(a=>Math.floor(a.pickup[0]+.5)===x && Math.floor(a.pickup[1]+.5)===y)) {
        assignInputPickup(plan,a,segment,lanes);
      }
      if (segment.widgetBelt && segment.type==="input") [x,y]=segment.pair;
      else if (segment.widgetBelt) {
        const [sx,sy]=routeDirs[segment.direction/4];
        x+=sx;y+=sy;
      } else {x-=dx;y-=dy}
    }
  }
  const power="creative-mod_energy-source",size=plan.entities[power]?.size;
  const actual=blockBounds(entities);
  // Прототип CreativeMod (prototypes/entity.lua, Energy Source) занимает 2 × 2 тайла.
  const footprint=size || {w:2,h:2};
  const corridor=layout.reservations?.find(r=>r.kind==="power");
  let powerX=corridor?.x ?? actual.right-footprint.w+1;
  function fitsPower(x) {
    for (let i=0;i<footprint.w;i++) for (let j=0;j<footprint.h;j++)
    if (tiles.has(routeKey(x+i,actual.top+j))) return false;
    return true;
  }
  while (!fitsPower(powerX)) powerX++;
  if (!layout.blockRouting) add(power,"power",powerX,actual.top,footprint);
  const final=blockBounds(entities);
  const scene={...layout,entities,stage:layout.blockRouting?2:4,width:final.width,height:final.height,
    ports:ports.map(({edges,remaining,line,...p})=>({...p,connected:true})),perimeter,
    lines:ports.map(p=>p.line),routes:edges.map(e=>({name:e.name,rate:e.rate,from:e.from?.block,to:e.to?.block,
      start:e.start,finish:e.finish,startAnchor:e.startAnchor,finishAnchor:e.finishAnchor,
      fromPort:e.from && {x:e.from.x,y:e.from.y},toPort:e.to && {x:e.to.x,y:e.to.y},
      lanes:e.lanes,path:e.path,fluid:e.fluid})),warnings:[...layout.warnings]};
  scene.errors=validateScene(scene,plan);
  if (scene.channelRouting && validateAreaLimit(scene)) {
    const minimum=mandatoryStripArea(scene);
    const machineArea=entities.filter(e=>e.kind==="machine").reduce((sum,e)=>sum+e.w*e.h,0);
    if (machineArea && minimum>20*machineArea)
      scene.errors.push("Разводка по каналам после возможного удаления полос займёт не менее "+minimum+
        " тайлов. Предел для "+machineArea+" тайлов машин — "+20*machineArea+".");
  }
  return scene;
}

// Запасная разводка для блока с параллельными линиями одного продукта.
// Каждой ветви отводится свой вертикальный вывод, каждому межблочному
// соединению — поперечный ряд. На пересечениях ставится подземная пара.
function routeThroughChannels(plan,layout) {
  if (layout.backbone || layout.reservations?.length || layout.ports.some(p=>p.outward!==undefined))
    throw new FactoryRouteConflict("Каналы требуют северных и южных портов без резерва прохода.",[]);
  const ports=layout.ports.map((p,i)=>({...p,line:{...layout.lines[i]},edges:[],
    remaining:layout.lines[i].rate,level:plan.recipes.get(p.block).level}));
  const edges=allocateRoutes(ports,true),entities=[],tiles=new Map(),blocks=[];
  const belt=plan.equipment("belt")[0];
  const member=category=>belt?.family.find(n=>plan.entities[n]?.category===category);
  function put(e) {
    for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++) {
      const key=routeKey(x,y);
      if (tiles.has(key)) throw Error("Пересечение канала: "+key+" ("+tiles.get(key).name+" / "+e.name+")");
      tiles.set(key,e);
    }
    entities.push(e);
  }
  function add(name,kind,x,y,props={}) {
    const {w=1,h=1}=props;
    put({name,kind,x,y,w,h,routed:true,position:{x:x+(w-1)/2,y:y+(h-1)/2},...props});
  }
  function segment(x,y,d,p,lanes) {
    add(belt.name,"belt",x,y,{resource:p.name,direction:d,lanes,laneLimit:belt.speed*240});
  }
  function load(branches) {
    return branches.reduce((l,e)=>({left:l.left+(e.lanes?.left || 0),right:l.right+(e.lanes?.right || 0)}),{left:0,right:0});
  }
  // Между осями вертикалей нужны два тайла для устьев соседних переходов.
  const spacing=3;
  let left=0,ceiling=0;
  for (const b of layout.blocks) {
    const local=ports.filter(p=>p.block===b.id),dx=left-b.x;
    let width=b.w;
    const depth=[];
    for (const input of [false,true]) {
      const bank=local.filter(p=>!p.fluid && p.input===input).sort((a,b)=>a.x-b.x);
      let last=-Infinity;
      for (const p of bank) {
        p.x+=dx;
        p.trunk=Math.max(p.x,last+spacing);
        p.last=p.trunk+(p.edges.length-1)*spacing;
        last=p.last;width=Math.max(width,last-left+1);
      }
      const placed=[];
      for (const p of bank.reverse()) {
        const peers=placed.filter(q=>q.x<=p.last+1);
        p.depth=1+Math.max(0,...peers.map(q=>q.depth+1));
        p.end=p.depth+2*(p.edges.length-1)+1;
        placed.push(p);
      }
      depth[Number(input)]=Math.max(0,...placed.map(p=>p.end));
    }
    const bottom=ceiling-depth[1]-1,top=bottom-b.h+1,dy=top-b.y;
    const original=layout.entities.filter(e=>e.block===b.id && !["source","sink","loader","beacon"].includes(e.kind));
    translateBlock({scene:{entities:original,ports:[]},id:b.id,bounds:{left:b.x,top:b.y}},left,top).entities.forEach(put);
    blocks.push({...b,x:left,y:top});
    for (const p of local) {
      p.y+=dy;
      if (p.fluid) {p.x+=dx;continue}
      const step=p.input?1:-1,base=p.input?bottom:top;
      const row=k=>base+k*step;
      const branches=p.edges,whole=load(branches);
      for (let y=p.y+step;y!==row(p.depth);y+=step) segment(p.x,y,0,p,whole);
      for (let x=p.x;x<=p.trunk;x++) {
        const turning=p.input?x>p.x:x<p.trunk;
        segment(x,row(p.depth),turning?(p.input?12:4):0,p,whole);
      }
      for (const [i,e] of branches.entries()) {
        const k=p.depth+2*i+1,leaf=p.last-spacing*i;
        if (i===branches.length-1) segment(p.trunk,row(k),0,p,load([e]));
        else {
          const name=member("splitter");
          if (!name) throw Error("Нет разделителя семейства "+belt.name);
          const priority=branches.some(e=>!e.from || !e.to) || e.from?.level===e.to?.level?{[p.input?"input_priority":"output_priority"]:"right"}:{};
          add(name,"splitter",p.trunk,row(k),{resource:p.name,direction:0,w:2,...priority});
          segment(p.trunk,row(k+1),0,p,load(branches.slice(i+1)));
          for (let x=p.trunk+1;x<=leaf;x++) {
            const turning=p.input?x>p.trunk+1:x<leaf;
            segment(x,row(k+1),turning?(p.input?12:4):0,p,e.lanes);
          }
          for (let j=k+2;j<=p.end;j++) segment(leaf,row(j),0,p,e.lanes);
        }
        e[p.input?"finish":"start"]={x:leaf,y:row(p.end+1)};
      }
    }
    let y=top-depth[0]-1;
    for (const e of edges.filter(e=>!e.fluid && e.from?.block===b.id && e.to)) {e.cross=y-1;y--}
    ceiling=y-1;left+=width+spacing;
  }
  // Внешние ленты и жидкостные сети подключаем общим маршрутизатором.
  for (const e of edges.filter(e=>e.cross!==undefined)) {
    e.path=[];e.tail=[];
    for (let y=e.start.y;y>=e.cross;y--) {
      segment(e.start.x,y,y===e.cross?4:0,e,e.lanes);e.path.push([e.start.x,y]);
    }

    for (let y=e.cross;y>=e.finish.y;y--) {
      segment(e.finish.x,y,0,e,e.lanes);e.tail.push([e.finish.x,y]);
    }
  }
  for (const e of edges.filter(e=>e.cross!==undefined)) {
    const y=e.cross;
    for (let x=e.start.x+1;x<e.finish.x;x++) {
      if (tiles.has(routeKey(x+1,y)) && x+1<e.finish.x) {
        const name=member("underground-belt");
        const reach=plan.entities[name]?.max_distance;
        if (!(reach>=2)) throw Error("Нет подземного перехода для "+e.name);
        for (const [at,other,first] of [[x,x+2,true],[x+2,x,false]]) {
          add(name,"beltTunnel",at,y,{resource:e.name,pair:[other,y],
            direction:4,type:first?"input":"output",
            lanes:e.lanes,laneLimit:belt.speed*240});
          e.path.push([at,y]);
        }
        x+=2;
      } else {segment(x,y,4,e,e.lanes);e.path.push([x,y])}
    }
    e.path.push(...e.tail);
  }
  const beacons=placeBeacons(plan,entities);
  if (!beacons) throw Error("Нет допустимого покрытия маяками после разводки каналов.");
  beacons.forEach(put);
  const packed={...layout,blocks,entities,beacons:beacons.length,channelRouting:true};
  try {return routePackedFactory(plan,packed,false,{ports,edges})}
  catch (error) {
    if (!(error instanceof FactoryRouteConflict)) throw error;
    for (const e of edges) if (!e.from || !e.to) delete e.path;
    return routePackedFactory(plan,packed,true,{ports,edges});
  }
}

// core/logistics/remoteJunctions.js
// Новое размещение заменяет предыдущую геометрию. При повторном
// конфликте одного ресурса защищаем подход к его следующей ветви.
function* gridRoutes({plan,previous,limit}) {
  const working=workingLayout(previous,plan);
  let last;
  for (let pass=0;pass<Math.min(limit,4);pass++) {
    const gap=12+4*pass;
    const layout=working.packingOptions?.alignRows?repackWorkingLayout(plan,working,gap):
      junctionGrid(plan,working,6+4*(pass%2),gap);
    if (!layout || mandatoryStripArea(layout)>20*layout.entities.reduce((n,e)=>
      n+(e.kind==="machine"?e.w*e.h:0),0)) continue;
    const priority=new Map();
    let guard=false;
    // Отдельные повторы для подходов к портам, лент и труб.
    for (let iteration=0;iteration<=Math.min(limit+1,4);iteration++) {
      const state={remote:true,grid:true,guard,localFirst:true,margin:7,pipeAccess:2,priority};
      const trial={...plan,routingBudget:{remaining:10000*limit}};
      try {
        const routed=routePackedFactory(trial,layout,false,undefined,state);
        if (routed.errors.length) {last=new FactoryRouteConflict(routed.errors[0],[]);break}
        routed.edaRouting={gap,iteration};
        workingStages.set(routed,layout);
        yield routed;
        return;
      } catch (error) {
        if (!(error instanceof FactoryRouteConflict) && trial.routingBudget.remaining>=0) throw error;
        last=error;
        if (!state.failed) break;
        if (priority.has(state.failed)) {
          if (guard) break;
          guard=true;
        }
        priority.set(state.failed,iteration+1);
      }
    }
  }
  if (last) throw last;
}

// У подземной трубы открыт только торец. Два устья разных сетей
// могут стоять рядом, если обращены к своим продолжениям. Ближайшее
// ответвление ищем от всей уже соединённой сети.
function channelPipePath(sources,goal,tiles,tunnels,open,space,reach) {
  if (!reach) return;
  const distances=new Map(),buckets=new Map(),targets=[...goal];
  let pending=0,score=Infinity;
  function enqueue(node,cost) {
    const {x,y,jump}=node,key=[x,y,jump].join();
    if ((distances.get(key)??Infinity)<=cost) return;
    distances.set(key,cost);
    const weight=cost+2*targets.reduce((d,p)=>Math.min(d,Math.abs(p.x-x)+Math.abs(p.y-y)),Infinity);
    if (!buckets.has(weight)) buckets.set(weight,[]);
    buckets.get(weight).push({...node,key,cost});
    score=Math.min(score,weight);pending++;
  }
  function used(node,x,y) {
    for (let q=node;q;q=q.prev) if (x===q.x && y===q.y) return true;
    return false;
  }
  for (const source of sources) enqueue(source,0);
  let budget=8000;
  while (pending && budget>0) {
    const list=buckets.get(score);
    if (!list?.length) {score++;continue}
    const node=list.pop();
    pending--;
    if (distances.get(node.key)!==node.cost) continue;
    budget--;
    const origin=tiles.get(routeKey(node.x,node.y));
    for (const [i,[dx,dy]] of routeDirs.entries()) {
      if (node.jump!==undefined && node.jump!==i || origin?.kind==="underground" && origin.direction!==4*i) continue;
      const x=node.x+dx,y=node.y+dy,at=tiles.get(routeKey(x,y));
      if (goal.has(at) && (at.kind!=="underground" || at.direction===oppositeDirection(i*4))) return node;
      if (!space(x,y) || used(node,x,y)) continue;
      const next={x,y,prev:node};
      if (open(x,y)) enqueue(next,node.cost+2);
      if (tunnels.has([!!dx,x,y].join()) || tunnels.has([!!dx,x+dx,y+dy].join())) continue;
      for (let span=2;span<=reach;span++) {
        const bx=x+dx*span,by=y+dy*span;
        if (tunnels.has([!!dx,bx,by].join())) break;
        if (!space(bx,by) || used(node,bx,by)) continue;
        const beyond=tiles.get(routeKey(bx+dx,by+dy));
        if (beyond && !goal.has(beyond)) continue;
        enqueue({x:bx,y:by,prev:next,jump:i},node.cost+span+3);
      }
    }
  }
}

// В большом графе один уровень может содержать почти всю фабрику.
// Ограничиваем длину рядов по суммарной площади рабочих блоков.
function junctionGrid(plan,working,gapX,gapY) {
  const entries=workingBlocks(working);
  const area=entries.reduce((n,e)=>n+(e.bounds.width+gapX)*(e.bounds.height+gapY),0);
  const span=Math.ceil(Math.sqrt(area*1.7));
  const entities=[],ports=[],lines=[],blocks=[];
  let x=0,y=0,height=0;
  for (const e of entries) {
    const {width:w,height:h}=e.bounds;
    if (x && x+w>span) {x=0;y-=height+gapY;height=0}
    const moved=translateBlock(e,x,y-h);
    blocks.push({id:e.id,level:e.level,x,y:y-h,w,h});
    entities.push(...moved.entities);ports.push(...moved.ports);lines.push(...e.scene.lines);
    x+=w+gapX;
    height=Math.max(height,h);
  }
  const beacons=placeBeacons(plan,entities);
  if (!beacons) return;
  entities.push(...beacons);
  const {width,height:total}=blockBounds(entities);
  return {...working,entities,ports,lines,blocks,beacons:beacons.length,width,height:total,
    reservations:[],backbone:undefined,packingOptions:{gapX,gapY}};
}

// Освобождаем соседние порты. Каскад разделителей занимает ступени
// в проходе, до него ведёт одна лента с суммарным потоком всех ветвей.
function remoteJunctions(ports,{free,reserve,add,splitter}) {
  const trunks=[];
  const ordered=ports.filter(p=>!p.fluid).sort((a,b)=>b.edges.length-a.edges.length);
  for (const p of ordered) {
    const [dx,dy]=routeDirs[portOutward(p)/4],dir=(portOutward(p)/4+(p.input?2:0))%4;
    const end=p.input?"finish":"start",other=p.input?"start":"finish";
    const n=p.edges.length;
    const socket=(e,side,x,y,sign)=>{
      e[side+"Anchor"]={x,y};
      e[side+"Dir"]=dir;
      e[side]={x:x+sign*dx,y:y+sign*dy};
      reserve(e[side].x,e[side].y);
    };
    if (n===1) {socket(p.edges[0],end,p.x,p.y,1);continue}
    if (!splitter || !n) throw new FactoryRouteConflict("Нет разделителя для "+p.name,[p.block]);
    const candidates=[];
    for (let distance=2;distance<=12;distance++) for (let shift=-9;shift<=9;shift++) {
      if (shift && distance<4) continue;
      for (const sign of [-1,1]) {
        const at=(i,j)=>[p.x+dx*(distance+j)-dy*(shift+i*sign),p.y+dy*(distance+j)+dx*(shift+i*sign)];
        const cells=[at(0,-1)];
        for (let i=0;i<n-1;i++) cells.push(at(i,i),at(i+1,i),at(i,i+1),at(i+1,i-1));
        cells.push(at(n-1,n-1));
        if (!cells.every(([x,y])=>free(x,y))) continue;
        let score=distance+Math.abs(shift)+Number(!!shift)*2;
        for (let i=0;i<n;i++) for(let d=1;d<=2;d++)
          if(!free(...at(i,Math.min(i+1,n-1)+d))) score+=5;
        candidates.push({score,at,cells});
      }
    }
    candidates.sort((a,b)=>a.score-b.score);
    if (!candidates.length) throw new FactoryRouteConflict("Для выносной развилки нет прохода: "+p.name,[p.block]);
    const {at,cells}=candidates[0];
    for (const [x,y] of cells) reserve(x,y);
    const lanes=emptyLanes();
    for (const e of p.edges) for (const side of beltSides) lanes[side]+=e.lanes[side];
    const trunk={name:p.name,lanes,rate:p.line.rate};
    socket(trunk,end,p.x,p.y,1);
    socket(trunk,other,...at(0,0),-1);
    trunks.push(trunk);
    for (let i=0;i<n-1;i++) {
      const [x,y]=at(i,i),[u,v]=at(i+1,i);
      const [fx,fy]=routeDirs[dir];
      const side=(x-u)*(-fy)+(y-v)*fx<0?"left":"right";
      const edge=p.edges[i];
      const priority=p.edges.some(e=>!e.from || !e.to) || edge.from?.level===edge.to?.level ?
        {[p.input?"input_priority":"output_priority"]:side}:{};
      add(splitter,"splitter",Math.min(x,u),Math.min(y,v),{resource:p.name,direction:dir*4,
        w:dx?1:2,h:dx?2:1,...priority});
      socket(edge,end,x,y,1);
      if (i===n-2) socket(p.edges[i+1],end,u,v,1);
    }
  }
  return trunks;
}

// core/logistics/localLogistics.js
// Сценарий отдельных каналов задаёт вертикальный стык без явного якоря.
function routeAnchors(r) {
  if (r.startAnchor && r.finishAnchor) return r;
  return {...r,startAnchor:r.startAnchor || {x:r.start.x,y:r.start.y+1},
    finishAnchor:r.finishAnchor || {x:r.finish.x,y:r.finish.y-1}};
}

function routeShape(r) {
  const {startAnchor:a,finishAnchor:b}=routeAnchors(r);
  const points=[[a.x,a.y],...r.path,[b.x,b.y]];
  let length=0,turns=0,last;
  for(let i=1;i<points.length;i++) {
    const dx=points[i][0]-points[i-1][0],dy=points[i][1]-points[i-1][1];
    const dir=routeDirs.findIndex(([x,y])=>x===Math.sign(dx) && y===Math.sign(dy));
    if (last!==undefined && last!==dir) turns++;
    last=dir;
    length+=Math.abs(dx)+Math.abs(dy);
  }
  const excess=length-Math.abs(a.x-b.x)-Math.abs(a.y-b.y);
  return {points,length,turns,excess};
}

function analyzeLogistics(scene) {
  const issues=[],branches=new Map(),supplies=new Map();
  const tiles=indexTiles(scene.entities);
  for (const [i,route] of (scene.routes || []).entries()) {
    if (!route.path?.length && !route.fluid) continue;
    const r=routeAnchors(route);
    const {points,turns,excess}=routeShape(r);
    const origin=tiles.get(routeKey(r.startAnchor.x,r.startAnchor.y));
    if (origin?.kind==="splitter" && !origin.output_priority && r.from && r.to) {
      if (!branches.has(origin)) branches.set(origin,[]);
      branches.get(origin).push(i);
    }
    if (r.fluid && !r.from) {
      if (!supplies.has(r.name)) supplies.set(r.name,new Map());
      supplies.get(r.name).set(origin,points[0]);
    }
    if (r.path.length && (excess>0 || turns>2)) issues.push({kind:excess?"detour":"turns",name:r.name,
      indices:[i],paths:[points],excess,turns});
  }
  issues.sort((a,b)=>b.excess-a.excess || b.turns-a.turns);
  for (const indices of branches.values()) {
    if (indices.length!==2) continue;
    const [a,b]=indices.map(i=>routeAnchors(scene.routes[i]));
    const axis=a.startAnchor.x===b.startAnchor.x?"y":"x";
    if ((a.startAnchor[axis]-b.startAnchor[axis])*(a.finishAnchor[axis]-b.finishAnchor[axis])<0)
      issues.unshift({kind:"cross",name:a.name,indices,paths:[routeShape(a).points,routeShape(b).points]});
  }
  for(const [name,ports] of supplies) if (ports.size>1)
    issues.push({kind:"supply",name,paths:Array.from(ports.values(),point=>[point])});
  // У верхнего блока над концом магистрали может оставаться свободное место.
  if (scene.backbone && scene.blocks?.length>1) {
    const [top,...rest]=scene.blocks.slice().sort((a,b)=>a.y-b.y);
    const left=Math.min(...rest.map(b=>b.x)),right=Math.max(...rest.map(b=>b.x+b.w));
    const overhang=Math.max(0,left-top.x,top.x+top.w-right);
    if (top.y+top.h<=rest[0].y && overhang && top.w<=right-left) {
      const x=top.x,y=top.y,r=x+top.w-1,b=y+top.h-1;
      issues.push({kind:"width",name:top.id,overhang,paths:[[[x,y],[r,y],[r,b],[x,b],[x,y]]]});
    }
  }
  return issues;
}

// Остальные трассы, электросеть и порты служат неподвижными препятствиями.
function retryLocalRoutes(scene,plan,issue,reverseOrder) {
  const routes=scene.routes.slice(),old=indexTiles(scene.entities),removed=new Set();
  const edges=issue.indices.map(i=>routes[i]={...routeAnchors(routes[i])});
  for (const r of edges) for (const pt of r.path) {
    const e=old.get(pt.join());
    if (!e?.routed || e.block || !["pipe","underground","belt","beltTunnel"].includes(e.kind) ||
        e.resource!==r.name || e.sideLoad || e.laneItems) return;
    removed.add(e);
  }
  // Не затрагиваем участки общей сети, по которым идут и другие потоки.
  for (const r of routes) if (!edges.includes(r) && r.path.some(pt=>removed.has(old.get(pt.join())))) return;
  if (issue.kind==="cross") {
    const [a,b]=edges;
    [a.start,b.start]=[b.start,a.start];
    [a.startAnchor,b.startAnchor]=[b.startAnchor,a.startAnchor];
  }
  const entities=scene.entities.filter(e=>!removed.has(e)),tiles=indexTiles(entities);
  const tunnels=new Set(),reserved=new Set();
  function indexTunnel(e) {
    if (!e.pair) return;
    const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
    const length=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);
    for (let i=0;i<=length;i++) tunnels.add([e.name,!!dx,e.x+i*dx,e.y+i*dy].join());
  }
  entities.forEach(indexTunnel);
  for (const r of edges) {
    const direction=(a,b)=>routeDirs.findIndex(([dx,dy])=>a.x+dx===b.x && a.y+dy===b.y);
    r.startDir=direction(r.startAnchor,r.start);
    r.finishDir=direction(r.finish,r.finishAnchor);
    if (r.startDir<0 || r.finishDir<0) return;
    for(const p of [r.start,r.finish]) reserved.add(routeKey(p.x,p.y));
  }
  const add=(name,kind,x,y,props)=>{
    const e={name,kind,x,y,w:1,h:1,position:{x,y},routed:true,...props};
    tiles.set(routeKey(x,y),e);entities.push(e);indexTunnel(e);
  };
  const free=(x,y)=>!tiles.has(routeKey(x,y)) && !reserved.has(routeKey(x,y)) &&
    !overlapsReservation({x,y,w:1,h:1},scene.reservations);
  const isolated=(x,y,name,face)=>routeDirs.every(([dx,dy],d)=>{
    if (face!==undefined && face!==d) return true;
    const n=tiles.get(routeKey(x+dx,y+dy));
    return !n || n.resource===name || !(n.fluid || n.kind==="pipe" ||
      n.kind==="underground" && n.direction===4*((d+2)%4));
  });
  const belt=plan.equipment("belt")[0],pipe=plan.equipment("pipe")[0];
  const underBelt=belt?.family?.find(n=>plan.entities[n]?.category==="underground-belt");
  const underPipe=plan.equipment("underground_pipe")[0];
  const context={plan,layout:scene,belt,pipe,underBelt,underPipe,tiles,tunnels,reserved,free,isolated,add,local:true};
  const bounds=blockBounds(scene.entities);
  if (reverseOrder) edges.reverse();
  try {
    for (const r of edges) {
      traceRoute(r,bounds,context);
      delete r.startDir;delete r.finishDir;
    }
  } catch(error) {
    if (error instanceof FactoryRouteConflict) return;
    throw error;
  }
  return {...scene,entities,routes};
}

function logisticsQuality(scene) {
  let turns=0;
  for(const r of scene.routes) turns+=routeShape(r).turns;
  return {turns,pipes:scene.entities.filter(e=>e.kind==="pipe" || e.kind==="underground").length};
}

// После стыковки блоков часть коротких обходов уже не нужна. Сохраняем
// их, если занят промежуток или наземная труба создаст боковое соединение.
function surfaceShortPipes(entities,pipe) {
  const tiles=indexTiles(entities),edits=new Map(),extra=[];
  for (const e of entities) {
    if (e.kind!=="underground" || !e.pair) continue;
    const [x,y]=e.pair,other=tiles.get(routeKey(x,y)),distance=x-e.x+y-e.y;
    if (distance<1 || distance>2 || other?.kind!=="underground" ||
        other.pair?.[0]!==e.x || other.pair?.[1]!==e.y) continue;
    const dx=Math.sign(x-e.x),dy=Math.sign(y-e.y);
    const span=[e,other];
    if (distance===2) {
      const x=e.x+dx,y=e.y+dy;
      if (tiles.has(routeKey(x,y))) continue;
      span.push({x,y,w:1,h:1,position:{x,y},resource:e.resource,routed:e.routed,block:e.block,column:e.column});
    }
    const plain=span.map(({pair,direction,type,...p})=>({...p,kind:"pipe",name:pipe.name}));
    if (plain.some(p=>routeDirs.some(([sx,sy],k)=>!(sx*dx+sy*dy) &&
        hasSurfaceConnection(p,tiles.get(routeKey(p.x+sx,p.y+sy)),4*k)))) continue;
    for (const [i,p] of plain.entries()) {
      tiles.set(routeKey(p.x,p.y),p);
      if (i===2) extra.push(p);
      else edits.set(span[i],p);
    }
  }
  return edits.size?entities.map(e=>edits.get(e) || e).concat(extra):entities;
}

function finishPipeRuns(plan,scene) {
  const pipe=plan.equipment("pipe")[0],under=plan.equipment("underground_pipe")[0];
  if (!pipe || !under || !scene.routes.some(r=>r.fluid)) return scene;
  const keep=new Set();
  for (const p of scene.ports || []) if (p.fluid) keep.add(routeKey(p.x,p.y));
  for (const r of scene.routes) if (r.fluid) {
    const {startAnchor:a,finishAnchor:b}=routeAnchors(r);
    for (const p of [r.start,r.finish,a,b]) keep.add(routeKey(p.x,p.y));
  }
  const surface=surfaceShortPipes(scene.entities,pipe);
  const entities=tunnelStraightPipes(surface,under,undefined,4,keep);
  if (entities===scene.entities) return scene;
  const tiles=indexTiles(entities);
  const routes=scene.routes.map(r=>{
    if (!r.fluid) return r;
    const points=routeShape(r).points,path=[];
    for (const p of points) {
      if (!tiles.has(routeKey(...p))) continue;
      const last=path.at(-1);
      if (last && tiles.get(routeKey(...last)).kind==="pipe" &&
          Math.abs(p[0]-last[0])+Math.abs(p[1]-last[1])===2)
        path.push([(p[0]+last[0])/2,(p[1]+last[1])/2]);
      path.push(p);
    }
    return {...r,path:path.slice(1,-1)};
  });
  const trial={...scene,entities,routes};
  if (compareScenarioMetrics(scenarioMetrics(trial,plan),scenarioMetrics(scene,plan),plan)>0 ||
      validateFinalScene(trial,plan).length || verifyExportScene(trial,plan).length) return scene;
  return trial;
}

function improveLocalLogistics(plan,original,budget) {
  let scene=original.scene,metrics=original.metrics;
  const before=logisticsQuality(scene),tried=new Set();
  let quality=before,changes=0;
  for(let attempt=0;attempt<budget;attempt++) {
    const issue=analyzeLogistics(scene).find(i=>i.indices && !tried.has(i.indices.join()));
    if (!issue) break;
    tried.add(issue.indices.join());
    for (const reverse of issue.kind==="cross"?[false,true]:[false]) {
      const trial=retryLocalRoutes(scene,plan,issue,reverse);
      if (!trial) continue;
      const next=scenarioMetrics(trial,plan),order=compareScenarioMetrics(next,metrics,plan);
      if (order>0) continue;
      const q=logisticsQuality(trial);
      if (!order && (q.turns>quality.turns || q.turns===quality.turns && q.pipes>=quality.pipes)) continue;
      if (validateFinalScene(trial,plan).length) continue;
      scene=trial;metrics=next;quality=q;changes++;
      break;
    }
  }
  if (plan.eda) {
    const trial=finishPipeRuns(plan,scene);
    if (trial!==scene) {
      scene=trial;
      metrics=scenarioMetrics(scene,plan);
      quality=logisticsQuality(scene);
      changes++;
    }
  }
  if (!changes) return original;
  // Предпросмотр сохраняет точную исходную геометрию с той же электросетью.
  const logistics={changes,turns:before.turns-quality.turns,pipes:before.pipes-quality.pipes,
    belts:original.metrics.beltLength-metrics.beltLength};
  return {...original,beforeLogistics:original.scene,scene:{...scene,logistics},metrics};
}

// core/layout/powerPlacer.js
function powerFixture(proto,kind,x,y) {
  const {w,h}=proto.size;
  return {name:proto.name,kind,x,y,w,h,position:{x:x+(w-1)/2,y:y+(h-1)/2}};
}

function poleSupplies(p,e,radius) {
  return Math.abs(p.position.x-e.position.x)<radius+e.w/2 &&
    Math.abs(p.position.y-e.position.y)<radius+e.h/2;
}

function needsGrid(e,plan) {
  const type=plan.entities[e.name]?.energy_source?.type;
  return e.kind==="power" || (type?type==="electric":["machine","arm","beacon","lamp","loader"].includes(e.kind));
}

function electricalWorkspace(entities,scene,plan) {
  const tiles=indexTiles(entities),protectedTiles=new Set(),buried=new Set();
  const key=routeKey;
  const underPipe=plan.equipment("underground_pipe")[0];
  for (const e of entities) {
    for (const point of [e.pickup,e.drop]) if (point)
      protectedTiles.add(tileKey(point));
    if (e.pair) {
      const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
      const length=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);
      for (let i=0;i<=length;i++) buried.add([e.name,!!dx,e.x+i*dx,e.y+i*dy].join());
    }
  }
  for (const p of scene.ports) protectedTiles.add(key(p.x,p.y));
  for (const r of scene.routes) {
    for (const [point,anchor,offset] of [[r.start,r.startAnchor,1],[r.finish,r.finishAnchor,-1]]) {
      protectedTiles.add(key(point.x,point.y));
      protectedTiles.add(anchor?key(anchor.x,anchor.y):key(point.x,point.y+offset));
    }
  }
  function straight(e) {
    if (!e || protectedTiles.has(key(e.x,e.y)) || e.socketFace!==undefined || e.sharedSocket ||
        e.laneItems || e.products || e.sideLoad) return;
    if (e.kind==="pipe") {
      const faces=routeDirs.flatMap(([dx,dy],i)=>{
        const n=tiles.get(key(e.x+dx,e.y+dy));
        return n?.resource===e.resource && (n.fluid || n.kind==="pipe" ||
          (n.kind==="underground" && n.direction===((i+2)%4)*4))?[i]:[];
      });
      if (faces.length===2 && faces[1]-faces[0]===2) return faces[0];
    }
    if (e.kind==="belt") {
      const d=e.direction/4,[dx,dy]=routeDirs[d];
      const before=tiles.get(key(e.x-dx,e.y-dy)),after=tiles.get(key(e.x+dx,e.y+dy));
      if (before?.direction!==e.direction || before.resource!==e.resource || after?.resource!==e.resource) return;
      for (const side of [-1,1]) {
        const n=tiles.get(key(e.x+side*dy,e.y-side*dx));
        if (n && ["belt","splitter","loader","beltTunnel"].includes(n.kind)) {
          const [nx,ny]=routeDirs[n.direction/4];
          if (nx===-side*dy && ny===side*dx) return;
        }
      }
      return d;
    }
  }
  function cutsFor(fixture) {
    const cuts=[],used=new Set();
    const inside=e=>e && e.x>=fixture.x && e.x<fixture.x+fixture.w && e.y>=fixture.y && e.y<fixture.y+fixture.h;
    for (let x=fixture.x;x<fixture.x+fixture.w;x++) for (let y=fixture.y;y<fixture.y+fixture.h;y++) {
      const e=tiles.get(key(x,y));
      if (!e || used.has(e)) continue;
      const d=straight(e);
      if (d===undefined) return null;
      const pipe=e.kind==="pipe",[dx,dy]=routeDirs[d];
      const belt=plan.entities[e.name];
      const name=pipe?underPipe?.name:(belt?.related_underground_belt ||
        belt?.family?.find(n=>plan.entities[n]?.category==="underground-belt"));
      const reach=pipe?pipeReach(underPipe):plan.entities[name]?.max_distance;
      if (!(reach>=2)) return null;
      let ax=x,ay=y;
      while (inside({x:ax,y:ay})) {ax-=dx;ay-=dy}
      const run=[];
      for (let i=0;;i++) {
        const part=tiles.get(key(ax+i*dx,ay+i*dy));
        if (!(i<=reach) || straight(part)!==d || part.name!==e.name || part.resource!==e.resource ||
            used.has(part) || buried.has([name,!!dx,part.x,part.y].join())) return null;
        run.push(part);used.add(part);
        if (i && !inside(part)) break;
      }
      cuts.push({run,d,pipe,name});
    }
    return cuts;
  }
  return {cutsFor};
}

function applyElectricalCuts(entities,routes,cuts) {
  const changed=new Map(),removed=new Set();
  for (const {run,d,pipe,name} of cuts) {
    const a=run[0],b=run.at(-1);
    for (const [part,mate,input] of [[a,b,true],[b,a,false]]) {
      changed.set(part,{...part,name,kind:pipe?"underground":"beltTunnel",
        pair:[mate.x,mate.y],direction:(pipe && input?(d+2)%4:d)*4,...(pipe?{}:{type:input?"input":"output"})});
    }
    for (const e of run.slice(1,-1)) {changed.set(e,null);removed.add(routeKey(e.x,e.y))}
  }
  return {entities:entities.flatMap(e=>changed.has(e)?(changed.get(e) || []):e),
    routes:routes.map(r=>({...r,path:r.path.filter(([x,y])=>!removed.has(routeKey(x,y)))}))};
}

function wireNetwork(poles,reach) {
  const wires=[],seen=new Set(poles.slice(0,1)),queue=[...seen];
  for (const a of queue) for (const b of poles) {
    if (seen.has(b) || Math.hypot(a.position.x-b.position.x,a.position.y-b.position.y)>reach) continue;
    seen.add(b);queue.push(b);wires.push([a,b]);
  }
  return {wires,seen};
}

function powerCandidates(proto,targets,bounds,workspace) {
  const radius=proto.supply_distance,reach=proto.wire_reach;
  if (!(radius>0 && reach>=1 && Number.isFinite(radius) && Number.isFinite(reach)))
    throw Error("В прототипе опоры нужны supply_distance и wire_reach.");
  const candidates=[],cx=(bounds.left+bounds.right)/2,cy=(bounds.top+bounds.bottom)/2;
  for (let x=bounds.left;x<=bounds.right-proto.size.w+1;x++) for (let y=bounds.top;y<=bounds.bottom-proto.size.h+1;y++) {
    const p=powerFixture(proto,"pole",x,y),cuts=workspace.cutsFor(p);
    if (!cuts) continue;
    const covers=targets.map(e=>poleSupplies(p,e,radius));
    candidates.push({p,cuts,covers,center:Math.hypot(p.position.x-cx,p.position.y-cy)});
  }
  candidates.sort((a,b)=>a.cuts.length-b.cuts.length || a.center-b.center);
  return candidates;
}

// Растим связанную сеть от источника. Если до следующего потребителя
// нужна промежуточная опора, ищем кратчайшую цепочку доступных мест.
function adaptivePowerGrid(proto,targets,bounds,workspace) {
  const list=powerCandidates(proto,targets,bounds,workspace);
  const reach=proto.wire_reach;
  const pending=new Set(targets.map((_,i)=>i));
  const source=targets.findIndex(e=>e.kind==="power");
  const chosen=[],used=new Set();
  for (const c of list) c.indices=c.covers.flatMap((yes,i)=>yes?[i]:[]);
  const gain=c=>c.indices.reduce((n,i)=>n+Number(pending.has(i)),0);
  const conflict=(a,b)=>Math.abs(a.p.x-b.p.x)<proto.size.w && Math.abs(a.p.y-b.p.y)<proto.size.h;
  // В каждой волне ищем соседей только в пределах провода. После
  // объединения соседей возвращаем порядок исходного списка кандидатов.
  const buckets=new Map(),connected=new Set();
  const cell=v=>Math.floor(v/reach);
  for (const [i,c] of list.entries()) {
    const key=routeKey(cell(c.p.x),cell(c.p.y));
    if (!buckets.has(key)) buckets.set(key,[]);
    buckets.get(key).push(c);
    c.rank=i;
  }
  function neighbors(c,visit) {
    const x=cell(c.p.x),y=cell(c.p.y);
    for (let i=x-1;i<=x+1;i++) for (let j=y-1;j<=y+1;j++) {
      for (const other of buckets.get(routeKey(i,j)) || []) {
        const dx=c.p.x-other.p.x,dy=c.p.y-other.p.y;
        if (Math.abs(dx)>reach || Math.abs(dy)>reach || conflict(c,other)) continue;
        if (Math.hypot(dx,dy)<=reach) visit(other);
      }
    }
  }
  // В большой сети сотни опор могут достать до одного места. Для
  // однотайловой опоры исключаем уже достигнутые места целыми отрезками.
  const stride=bounds.width+1;
  const dense=proto.size.w===1 && proto.size.h===1 && list.length>1000 &&
    stride*bounds.height<1000000;
  const offset=c=>(c.p.y-bounds.top)*stride+c.p.x-bounds.left;
  const spans=[];
  if (dense) for(let dy=-Math.min(bounds.height,Math.floor(reach));dy<=Math.min(bounds.height,Math.floor(reach));dy++) {
    let dx=Math.min(bounds.width,Math.floor(Math.sqrt(reach*reach-dy*dy)));
    while (dx && Math.hypot(dx,dy)>reach) dx--;
    while (dx<bounds.width && Math.hypot(dx+1,dy)<=reach) dx++;
    spans.push({dy,dx});
  }
  function expandRows(previous) {
    const size=stride*bounds.height,skip=new Int32Array(size+1),slots=new Array(size);
    for (const c of available) if (!previous.has(c)) slots[offset(c)]=c;
    skip[size]=size;
    for (let k=size-1;k>=0;k--) skip[k]=slots[k]?k:skip[k+1];
    function find(k) {
      while (k!==skip[k]) k=skip[k]=skip[skip[k]];
      return k;
    }
    return (parent,visit)=>{
      const x=parent.p.x-bounds.left,y=parent.p.y-bounds.top;
      for(const {dy,dx} of spans) {
        if(y+dy<0 || y+dy>=bounds.height) continue;
        const row=(y+dy)*stride,end=row+Math.min(bounds.width-1,x+dx);
        for(let k=find(row+Math.max(0,x-dx));k<=end;k=skip[k]) {
          visit(slots[k]);
          skip[k]=find(k+1);
        }
      }
    };
  }
  let available=list;
  while (pending.size) {
    const previous=new Map();
    let frontier=available.filter(c=>chosen.length?connected.has(c):source<0 || c.covers[source]);
    for (const c of frontier) previous.set(c,null);
    let best,expand;
    while (frontier.length) {
      for (const c of frontier) if (gain(c) && (!best || gain(c)>gain(best))) best=c;
      if (best) break;
      const next=[];
      expand ??= dense?expandRows(previous):neighbors;
      for (const parent of frontier) expand(parent,c=>{
        if (!c.excluded && !previous.has(c)) {previous.set(c,parent);next.push(c)}
      });
      frontier=next.sort((a,b)=>a.rank-b.rank);
    }
    if (!best) throw Error("Не удалось связать все зоны питания.");
    while (previous.get(best)) best=previous.get(best);
    chosen.push(best);
    for (const cut of best.cuts) for (const e of cut.run) used.add(e);
    for (const i of best.indices) pending.delete(i);
    neighbors(best,c=>connected.add(c));
    available=available.filter(c=>{
      c.excluded=conflict(best,c) || best.cuts.length>0 && c.cuts.some(cut=>cut.run.some(e=>used.has(e)));
      return !c.excluded;
    });
  }
  for (let i=chosen.length-1;i>=0;i--) {
    const rest=chosen.filter((_,j)=>j!==i);
    if (chosen[i].indices.every(t=>rest.some(c=>c.covers[t])) &&
        wireNetwork(rest.map(c=>c.p),reach).seen.size===rest.length) chosen.splice(i,1);
  }
  for (const c of chosen) {delete c.rank;delete c.excluded}
  return chosen;
}

// Все опоры связной сети должны лежать в одной компоненте. Проверяем
// достижимость без учёта конфликтов подземных обходов: это необходимое,
// но не достаточное условие. Исходный порядок кандидатов сохраняется.
function viablePowerNodes(grid,reach) {
  const rest=new Set(grid.map(c=>c.p)),viable=new Set();
  while (rest.size) {
    const {seen}=wireNetwork([...rest],reach);
    const group=grid.filter(c=>seen.has(c.p));
    if (group[0].covers.every((_,i)=>group.some(c=>c.covers[i])))
      for (const c of group) viable.add(c);
    for (const p of seen) rest.delete(p);
  }
  return viable;
}

function choosePowerGrid(proto,targets,bounds,workspace,reservations,budget=Infinity) {
  const radius=proto.supply_distance,reach=proto.wire_reach;
  const candidates=powerCandidates(proto,targets,bounds,workspace);
  const single=candidates.find(c=>c.covers.every(Boolean));
  if (single) return [single];
  // Для каждого смещения сетки ищем наименьшее связное подмножество её узлов.
  const maxPitch=Math.floor(Math.min(radius*2,reach));
  for (let pitch=maxPitch;pitch>=Math.max(proto.size.w,proto.size.h);pitch--) {
    const grids=new Map();
    for (const c of candidates) {
      const id=routeKey((c.p.x-bounds.left)%pitch,(c.p.y-bounds.top)%pitch);
      if (!grids.has(id)) grids.set(id,[]);
      grids.get(id).push(c);
    }
    let best;
    for (const rawGrid of grids.values()) {
      const exact=budget===Infinity;
      // Сортируем до отсечения, чтобы не изменить выбор при равных оценках.
      const allOptions=targets.map((_,i)=>rawGrid.filter(c=>c.covers[i])).sort((a,b)=>a.length-b.length);
      if (!allOptions[0]?.length) continue;
      const viable=exact?viablePowerNodes(rawGrid,reach):null;
      const grid=viable?rawGrid.filter(c=>viable.has(c)):rawGrid;
      if (!grid.length) continue;
      const options=viable?allOptions.map(group=>group.filter(c=>viable.has(c))):allOptions;
      const visited=new Set();
      let ceiling=Infinity;
      function search(chosen,used) {
        if (--budget<0) return;
        if (best && chosen.length>=best.length) return;
        const id=chosen.map(c=>grid.indexOf(c)).sort((a,b)=>a-b).join();
        if (visited.has(id)) return;
        visited.add(id);
        let next=options.find(group=>!group.some(c=>chosen.includes(c)));
        if (!next) {
          const network=wireNetwork(chosen.map(c=>c.p),reach);
          if (network.seen.size===chosen.length) {best=chosen;return}
          if (chosen.length>=ceiling) return;
          next=grid.filter(c=>[...network.seen].some(p=>Math.hypot(p.x-c.p.x,p.y-c.p.y)<=reach));
        }
        if (chosen.length>=ceiling) return;
        for (const c of next) {
          if (chosen.includes(c)) continue;
          const parts=c.cuts.flatMap(cut=>cut.run);
          if (parts.some(p=>used.has(p))) continue;
          search([...chosen,c],new Set([...used,...parts]));
          if (exact && best && best.length<=ceiling) return;
        }
      }
      // При конечном бюджете каждый вызов учитывается в прежнем порядке.
      // Без лимита итеративное углубление сразу отсекает длинные цепочки
      // перемычек. Первая минимальная сеть выбирается тем же обходом.
      if (!exact) search([],new Set());
      else {
        const bound=Math.min(grid.length,best?best.length-1:grid.length);
        for (ceiling=2;ceiling<=bound;ceiling++) {
          visited.clear();
          search([],new Set());
          if (best && best.length<=ceiling) break;
        }
      }
      if (budget<0) {
        if (best) return best;
        throw Error("Исчерпан лимит перебора сеток опор.");
      }
    }
    if (best) return best;
  }
  throw Error("В габаритах чертежа не найдена связная сетка опор для всех потребителей.");
}

function chooseCorridorPowerGrid(proto,targets,bounds,workspace,reservations,budget) {
  return choosePowerGrid(proto,targets,bounds,{cutsFor(p){
    if (!reservations.some(r=>p.x>=r.x && p.x+p.w<=r.x+r.w && p.y>=r.y && p.y+p.h<=r.y+r.h)) return null;
    return workspace.cutsFor(p);
  }},reservations,budget);
}

function nearestPowerWires(poles,reach,source,proto) {
  const root=poles.find(p=>poleSupplies(p,source,proto.supply_distance));
  if (!root) return [];
  const seen=new Set([root]),wires=[];
  while (seen.size<poles.length) {
    let best,distance=Infinity;
    for (const a of seen) for (const b of poles) if (!seen.has(b)) {
      const length=Math.hypot(a.position.x-b.position.x,a.position.y-b.position.y);
      if (length<=reach && length<distance) {best=[a,b];distance=length}
    }
    if (!best) break;
    wires.push(best);seen.add(best[1]);
  }
  return wires;
}

function corridorPowerWires(poles,reach) {
  const ordered=[...poles].sort((a,b)=>a.y-b.y || a.x-b.x);
  return ordered.slice(1).map((p,i)=>[ordered[i],p]);
}

function placeFactoryPower(plan,layout,options={}) {
  const pole=plan.equipment("pole")[0],lamp=plan.equipment("lamp")[0];
  if (!pole) throw Error("Для шага 5 укажите settings.build_defaults.pole и его прототип в meta.entities.");
  const bounds=blockBounds(layout.entities),targets=layout.entities.filter(e=>needsGrid(e,plan));
  const selectGrid=options.selectGrid || (layout.channelRouting?chooseChannelPowerGrid:choosePowerGrid);
  const chosen=selectGrid(pole,targets,bounds,electricalWorkspace(layout.entities,layout,plan),layout.reservations || [],plan.gridBudget);
  const poles=chosen.map(c=>c.p),cuts=chosen.flatMap(c=>c.cuts);
  let {entities,routes}=applyElectricalCuts(layout.entities,layout.routes,cuts);
  entities.push(...poles);
  const warnings=[...layout.warnings];
  let lamps=0,bypasses=cuts.length;
  if (!lamp) warnings.push("Тип лампы отсутствует в settings.build_defaults.lamp.");
  else for (const b of layout.blocks) {
    // Квадратные зоны вдоль длинной стороны блока, лампа вблизи центра каждой.
    const nx=Math.max(1,Math.round(b.w/b.h)),ny=Math.max(1,Math.round(b.h/b.w));
    for (let i=0;i<nx;i++) for (let j=0;j<ny;j++) {
      const left=b.x+Math.floor(b.w*i/nx),right=b.x+Math.floor(b.w*(i+1)/nx)-1;
      const top=b.y+Math.floor(b.h*j/ny),bottom=b.y+Math.floor(b.h*(j+1)/ny)-1;
      const workspace=electricalWorkspace(entities,layout,plan),options=[];
      for (let x=left;x<=right-lamp.size.w+1;x++) for (let y=top;y<=bottom-lamp.size.h+1;y++) {
        const light=powerFixture(lamp,"lamp",x,y);
        if (!poles.some(p=>poleSupplies(p,light,pole.supply_distance))) continue;
        const cuts=workspace.cutsFor(light);
        if (cuts) options.push({light,cuts,distance:Math.hypot(light.position.x-(left+right)/2,light.position.y-(top+bottom)/2)});
      }
      options.sort((a,b)=>a.cuts.length-b.cuts.length || a.distance-b.distance);
      if (!options.length) {warnings.push("Нет безопасного освещаемого места в блоке "+b.id+".");continue}
      const option=options[0];
      if (option.cuts.length) ({entities,routes}=applyElectricalCuts(entities,routes,option.cuts));
      entities.push(option.light);lamps++;bypasses+=option.cuts.length;
    }
  }
  const wires=options.connect?options.connect(poles,pole.wire_reach,targets.find(e=>e.kind==="power"),pole):
    wireNetwork(poles,pole.wire_reach).wires;
  const scene={...layout,entities,routes,wires,stage:5,lamps,bypasses,warnings};
  scene.errors=validateScene(scene,plan);
  return scene;
}

// На больших разнесённых блоках перебираем узлы самой сетки, включая
// промежуточные опоры на свободных участках между группами потребителей.
function chooseChannelPowerGrid(proto,targets,bounds,workspace) {
  const pitch=Math.floor(Math.min(proto.supply_distance,proto.wire_reach));
  if (!(pitch>=Math.max(proto.size.w,proto.size.h))) throw Error("Недостаточная дальность опоры ЛЭП.");
  const source=targets.find(e=>e.kind==="power");
  const offsets=Array.from({length:pitch},(_,i)=>i).sort((a,b)=>Math.abs(a-pitch/2)-Math.abs(b-pitch/2));
  for (const sy of offsets) for (const sx of offsets) {
    const grid=new Map(),candidates=[];
    for (let x=bounds.left+sx;x<=bounds.right-proto.size.w+1;x+=pitch) {
      for (let y=bounds.top+sy;y<=bounds.bottom-proto.size.h+1;y+=pitch) {
        const p=powerFixture(proto,"pole",x,y),cuts=workspace.cutsFor(p);
        if (!cuts) continue;
        const covers=targets.filter(e=>poleSupplies(p,e,proto.supply_distance));
        const c={p,cuts,covers};
        candidates.push(c);grid.set(routeKey(x,y),c);
      }
    }
    const root=candidates.find(c=>c.covers.includes(source));
    if (!root || new Set(candidates.flatMap(c=>c.covers)).size!==targets.length) continue;
    const used=new Set([root]),pending=new Set(targets.filter(e=>!root.covers.includes(e)));
    while (pending.size) {
      const queue=[...used],previous=new Map(queue.map(c=>[c,null]));
      let next;
      for (const c of queue) {
        if (c.covers.some(e=>pending.has(e))) {next=c;break}
        for (const [dx,dy] of routeDirs) {
          const n=grid.get(routeKey(c.p.x+dx*pitch,c.p.y+dy*pitch));
          if (n && !previous.has(n)) {queue.push(n);previous.set(n,c)}
        }
      }
      if (!next) break;
      for (let c=next;c && !used.has(c);c=previous.get(c)) {
        used.add(c);
        for (const e of c.covers) pending.delete(e);
      }
    }
    if (pending.size) continue;
    for (const c of [...used].reverse()) {
      const rest=[...used].filter(n=>n!==c);
      if (new Set(rest.flatMap(n=>n.covers)).size===targets.length &&
          wireNetwork(rest.map(n=>n.p),proto.wire_reach).seen.size===rest.length) used.delete(c);
    }
    return [...used];
  }
  throw Error("Нет связной сетки опор между каналами.");
}

// core/search/compactness.js
function validateAreaLimit(scene) {
  const {width,height}=blockBounds(scene.entities);
  const area=width*height;
  const machineArea=scene.entities.reduce((sum,e)=>sum+(e.kind==="machine"?e.w*e.h:0),0);
  const ratio=area/machineArea;
  return area<=20*machineArea?null:
    "Площадь чертежа "+area+" тайлов, площадь машин "+machineArea+" тайлов, отношение "+
    (Number.isFinite(ratio)?ratio.toFixed(4):"∞")+", порог 20.";
}

function mandatoryStrips(scene) {
  const columns=new Set(),rows=new Set();
  const include=({x,y,w=1,h=1})=>{
    for (let i=0;i<w;i++) columns.add(x+i);
    for (let j=0;j<h;j++) rows.add(y+j);
  };
  for (const port of scene.ports || []) include(port);
  for (const e of scene.entities) {
    if (!["belt","pipe"].includes(e.kind) || e.socketFace!==undefined || e.sharedSocket || e.sideLoad)
      include(e);
  }
  return {x:columns,y:rows};
}

function mandatoryStripArea(scene) {
  const {x,y}=mandatoryStrips(scene);
  return x.size*y.size;
}

function tryRemoveFactoryStrip(scene,plan,axis,coordinate,network=buildConnectivity(scene.entities,{prototypes:plan.entities})) {
  const {links,reverse}=network;
  const index=axis==="x"?0:1,size=axis==="x"?"w":"h";
  const strip=scene.entities.filter(e=>e[axis]<=coordinate && e[axis]+e[size]>coordinate);
  const removed=new Set(strip);
  const points=e=>[e.pickup,e.drop].filter(Boolean);
  if ((scene.ports || []).some(p=>p[axis]===coordinate) ||
      scene.entities.some(e=>points(e).some(p=>Math.floor(p[index]+.5)===coordinate) ||
        e.fluidPorts?.some(p=>p[axis]===coordinate)))
    return null;
  const sameFlow=(a,b)=>a.resource===b.resource && ["left","right"].every(side=>
    a.laneItems?.[side]===b.laneItems?.[side] && Math.abs((a.lanes?.[side] || 0)-(b.lanes?.[side] || 0))<=1e-8);
  for (const e of strip) {
    if (!["belt","pipe"].includes(e.kind) || e.socketFace!==undefined || e.sharedSocket || e.sideLoad ||
        e.w!==1 || e.h!==1) return null;
    const next=[...links.get(e)],prev=[...reverse.get(e)];
    const neighbors=[...new Set([...next,...prev])];
    if (neighbors.length!==2 || !neighbors.every(n=>!removed.has(n) && n[axis]!==coordinate &&
        n[index===0?"y":"x"]===e[index===0?"y":"x"] && sameFlow(n,e))) return null;
    if (e.kind==="belt" && (next.length!==1 || prev.length!==1 || prev[0].direction!==e.direction ||
        next[0].direction!==e.direction)) return null;
  }
  const shift=n=>n>coordinate?n-1:n;
  const point=p=>p.map((n,i)=>i===index?shift(n):n);
  const position=p=>({...p,[axis]:shift(p[axis])});
  const moved=new Map();
  for (const e of scene.entities) {
    if (removed.has(e)) continue;
    const n=position(e);
    n.position={...e.position,[axis]:n[axis]+(e[size]-1)/2};
    for (const field of ["pair","pickup","drop"]) if (e[field]) n[field]=point(e[field]);
    if (e.fluidPorts) {
      n.fluidPorts=e.fluidPorts.map(position);
      if (e.fluidPorts.some((p,i)=>p[axis]-e[axis]!==n.fluidPorts[i][axis]-n[axis])) return null;
    }
    moved.set(e,n);
  }
  const routes=scene.routes && [];
  for (const r of scene.routes || []) {
    const anchor=(key,offset)=>r[key+"Anchor"] || {x:r[key].x,y:r[key].y+offset};
    const coordinates=p=>[p.x,p.y];
    const toPosition=([x,y])=>({x,y});
    const chain=[coordinates(anchor("start",1)),...r.path,coordinates(anchor("finish",-1))]
      .filter(p=>p[index]!==coordinate).map(point);
    if (chain.length<2) return null;
    const path=chain.slice(1,-1);
    routes.push({...r,start:path.length?toPosition(path[0]):position(r.start),
      finish:path.length?toPosition(path.at(-1)):position(r.finish),
      startAnchor:toPosition(chain[0]),finishAnchor:toPosition(chain.at(-1)),path,
      ...(r.fromPort?{fromPort:position(r.fromPort)}:{}),...(r.toPort?{toPort:position(r.toPort)}:{})});
  }
  const entities=[...moved.values()];
  const nextLinks=buildConnectivity(entities,{prototypes:plan.entities}).links;
  for (const [original,entity] of moved) {
    const expected=new Set();
    for (const n of links.get(original)) {
      if (!removed.has(n)) expected.add(moved.get(n));
      else for (const exit of links.get(n)) if (exit!==original) expected.add(moved.get(exit));
    }
    const actual=nextLinks.get(entity);
    if (expected.size!==actual.size || [...expected].some(n=>!actual.has(n))) return null;
  }
  const bounds=blockBounds(entities);
  const trial={...scene,entities,routes,ports:scene.ports?.map(position),width:bounds.width,height:bounds.height};
  if (scene.wires) trial.wires=scene.wires.map(([a,b])=>[moved.get(a),moved.get(b)]);
  if (scene.perimeter && axis==="y") trial.perimeter={top:bounds.top,bottom:bounds.bottom};
  const resize=b=>{
    const end=b[axis]+b[size];
    const length=b[size]-Number(b[axis]<=coordinate && coordinate<end);
    return length?{...position(b),[size]:length}:null;
  };
  for (const field of ["blocks","reservations"]) if (scene[field]) trial[field]=scene[field].map(resize).filter(Boolean);
  if (scene.backbone) trial.backbone=resize(scene.backbone);
  return validateScene(trial,plan).length?null:trial;
}

function findRemovableStrips(scene,plan,{first=false}={}) {
  if (!scene.entities.length) return [];
  const bounds=blockBounds(scene.entities),fixed=mandatoryStrips(scene),strips=[];
  // При сборке одного блока нельзя вырезать столбец между осями,
  // согласованными с соседним рецептом. Фабрика сжимается целиком.
  if (plan.preserveRowSpacing) {
    const centers=scene.entities.filter(e=>e.kind==="machine").map(e=>e.position.x);
    const right=Math.max(...centers);
    for (let x=Math.ceil(Math.min(...centers));x<right;x++) fixed.x.add(x);
  }
  let network;
  for (const [axis,min,max] of [["x",bounds.left,bounds.right],["y",bounds.top,bounds.bottom]]) {
    for (let coordinate=min+1;coordinate<max;coordinate++) {
      if (fixed[axis].has(coordinate)) continue;
      network ??= buildConnectivity(scene.entities,{prototypes:plan.entities});
      const trial=tryRemoveFactoryStrip(scene,plan,axis,coordinate,network);
      if (!trial) continue;
      // Проверка размещения записывает beaconCount в машины. Пробные
      // значения не передаём общей сборке, которая ставит маяки заново.
      if (plan.preserveBeaconAccess &&
          !placeBeacons(plan,trial.entities.map(e=>e.kind==="machine"?{...e}:e),trial.reservations)) continue;
      strips.push({axis,coordinate,scene:trial});
      if (first) return strips;
    }
  }
  return strips;
}

function compactFactoryScene(scene,plan) {
  const removed=[];
  for (;;) {
    const [strip]=findRemovableStrips(scene,plan,{first:true});
    if (!strip) return {scene,removed};
    removed.push({axis:strip.axis,coordinate:strip.coordinate});
    scene=strip.scene;
  }
}

function validateFinalScene(scene,plan) {
  const errors=[...(scene.errors || []),...validateScene(scene,plan)];
  const expectedStage=plan.equipment("pole").length?5:4;
  if (scene.stage!==expectedStage) {
    const expected=expectedStage===5?"5 (электроснабжение)":"4 (трассировка)";
    const actual=scene.stage==null?"этап не указан":"указан этап "+scene.stage;
    errors.push("Для готовой фабрики требуется этап "+expected+", "+actual+".");
  }
  if (!scene.entities.length) errors.push("Сцена не содержит сущностей.");
  else {
    const areaError=validateAreaLimit(scene);
    if (areaError) errors.push(areaError);
    const counts=new Map();
    for (const e of scene.entities) if (e.kind==="machine") counts.set(e.recipe,(counts.get(e.recipe) || 0)+1);
    for (const [id,r] of plan.recipes)
      if (counts.get(id)!==Math.ceil(r.machines)) errors.push("Неполный блок рецепта: "+id);
    if (!errors.length) for (const {axis,coordinate} of findRemovableStrips(scene,plan))
      errors.push("Удаляемая полоса "+axis+"="+coordinate+".");
  }
  return [...new Set(errors)];
}

// core/search/layoutKey.js
// Сравнение для каталога не меняет физические координаты самой сцены.
// Ось можно сжать в месте, где нет ничего, кроме сквозных прямых линий.
function layoutKey(scene) {
  const horizontal=new Set(), vertical=new Set(), tiles=new Map(), transfers=new Set();
  const tile=n=>Math.floor(n+.5);
  for (const e of scene.entities) {
    tiles.set([e.x,e.y].join(),e);
    for (const point of [e.pickup,e.drop]) if (point)
      transfers.add(point.map(tile).join());
  }
  const dirs=[[0,-1],[1,0],[0,1],[-1,0]];
  // В графе жидкости туннель — такое же прямое ребро, как ряд труб.
  // Его длина и место перехода под землю не образуют нового маршрута.
  const graph=new Map(), landmarks=new Set(), faces=new Map();
  for (const e of scene.entities) {
    let straightX=false,straightY=false;
    if (e.kind==="pipe" || e.kind==="underground" || e.fluid) {
      const neighbors=[];
      let mask=0;
      for (const [i,[dx,dy]] of dirs.entries()) {
        if (e.kind==="underground" && e.direction!==4*i) continue;
        const n=tiles.get([e.x+dx,e.y+dy].join());
        if (n && n.resource===e.resource && (n.kind==="pipe" || n.fluid ||
            (n.kind==="underground" && n.direction===(4*i+8)%16))) {
          mask|=1<<i;
          neighbors.push(n);
        }
      }
      if (e.pair) {
        const n=tiles.get(e.pair.join());
        if (n) {neighbors.push(n);mask|=1<<((e.direction/4+2)%4)}
      }
      graph.set(e,neighbors);
      faces.set(e,mask);
      if (!e.fluid && e.socketFace===undefined && !e.sharedSocket &&
          neighbors.length===2 && (mask===5 || mask===10)) continue;
      landmarks.add(e);
    } else if (e.kind==="belt" && !transfers.has([e.x,e.y].join())) {
      const [dx,dy]=dirs[e.direction/4];
      const continues=sign=>{
        const n=tiles.get([e.x+dx*sign,e.y+dy*sign].join());
        return n && (n.kind==="belt" || n.kind==="loader") &&
          n.resource===e.resource && n.direction===e.direction && (n.kind==="loader" || n.name===e.name);
      };
      if (continues(-1) && continues(1)) {straightX=dx!==0;straightY=dy!==0}
    }
    if (!straightX) for (let x=e.x;x<e.x+e.w;x++) horizontal.add(x);
    if (!straightY) for (let y=e.y;y<e.y+e.h;y++) vertical.add(y);
  }
  const ranks=set=>new Map([...set].sort((a,b)=>a-b).map((v,i)=>[v,i]));
  const xs=ranks(horizontal),ys=ranks(vertical);
  const point=p=>p && [xs.get(tile(p[0])),ys.get(tile(p[1]))];
  const records=[];
  const location=e=>[xs.get(e.x),ys.get(e.y)];
  function otherEnd(start,neighbor) {
    let prev=start,next=neighbor;
    while (!landmarks.has(next)) {
      const edges=graph.get(next);
      const onward=edges[0]===prev?edges[1]:edges[0];
      prev=next;
      next=onward;
    }
    return location(next);
  }
  for (const e of scene.entities) {
    if (graph.has(e)) {
      if (!landmarks.has(e)) continue;
      const links=graph.get(e).map(n=>otherEnd(e,n)).sort();
      records.push(JSON.stringify([location(e),e.fluid?e.kind:"fluid-node",e.resource,
        e.socketFace,!!e.sharedSocket,faces.get(e),links]));
      continue;
    }
    if (!xs.has(e.x) || !ys.has(e.y)) continue;
    records.push(JSON.stringify([location(e),e.kind,e.name,e.w,e.h,e.direction,
      e.resource,e.recipe,!!e.mirror,point(e.pickup),point(e.drop),e.dropLane,e.laneItems,e.pickupItems,e.sideLoad,e.itemFilter,e.output_priority]));
  }
  return JSON.stringify([scene.direction,records.sort()]);
}

// core/layout/sharedBeltScenario.js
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

// core/layout/directTransfer.js
// Профиль archive/legacy/tools/inserter_rates.json, Factorio 2.1.25. Для каждого уровня
// исследований используем меньшее из двух измерений по 60 секунд.
const directMeasurements={"inserter":[[51,1],[51,1],[102,2],[102,2],[102,2],[102,2],[102,2],[153,3]],"fast-inserter":[[150,1],[150,1],[300,2],[300,2],[300,2],[300,2],[300,2],[450,3]],"long-handed-inserter":[[75,1],[75,1],[150,2],[150,2],[150,2],[150,2],[150,2],[225,3]],"bulk-inserter":[[150,1],[300,2],[450,3],[600,4],[750,5],[1050,7],[1350,9],[1650,11]]};

function directArmRate(plan,arm,item) {
  const profile=inserterResearchProfile,proto=profile.arms[arm.name];
  const version=plan.factorioVersion;
  if (!proto || !version || !(profile.version===version || profile.version.startsWith(version+".")) ||
      arm.rotation_speed!==proto.rotationSpeed || arm.extension_speed!==proto.extensionSpeed ||
      !proto.pickup.every((n,i)=>arm.pickup_position?.[i]===n) ||
      !proto.drop.every((n,i)=>arm.insert_position?.[i]===n)) return null;
  const researchRates=(directMeasurements[arm.name] || []).flatMap(([count,hand],level)=>
    hand<=(plan.items[item]?.stack ?? 1) && level<=(plan.inserterResearchLevel ?? 7)?
      [{level,rate:count/60}]:[]);
  const sample=plan.inserterResearchLevel===undefined?researchRates.at(-1):
    researchRates.find(s=>s.level===plan.inserterResearchLevel);
  return sample && {rate:sample.rate,researchRates,direct:true};
}

function* directPairs(plan) {
  const all=[...plan.recipes.values()];
  for (const source of all) {
    const count=Math.ceil(source.machines);
    if (source.cycle) continue;
    const outputs=source.streams.filter(s=>!s.input);
    if (outputs.length!==1 || outputs[0].fluid) continue;
    const {name}=outputs[0],rate=outputs[0].rate*source.machines/count;
    const targets=all.filter(r=>r.streams.some(s=>s.input && s.name===name));
    const target=targets[0];
    if (targets.length!==1 || target===source || Math.ceil(target.machines)!==count || source.lanes!==target.lanes ||
        all.some(r=>r!==source && r.streams.some(s=>!s.input && s.name===name))) continue;
    const input=target.streams.find(s=>s.input && s.name===name);
    if (input.fluid || !sameFlowRate(input.rate*target.machines/count,rate)) continue;
    const options=plan.equipment("inserter").map(arm=>({arm,measured:directArmRate(plan,arm,name)}))
      .filter(o=>o.measured && o.measured.rate+flowTolerance>=rate)
      .sort((a,b)=>Math.abs(a.arm.pickup_position[1])-Math.abs(b.arm.pickup_position[1]));
    if (options.length) yield {from:source.recipe,to:target.recipe,name,rate,...options[0]};
  }
}

// Два блока сохраняют отдельные рецепты, но соседние машины получают
// общий манипулятор вместо двух портов и промежуточной ленты.
function* directLayouts(plan,previous) {
  for (const pair of directPairs(plan)) {
    const {from,to,name,rate,arm,measured}=pair;
    if (Math.ceil(plan.recipes.get(from).machines)>1) {
      yield* pairedLineLayouts(plan,pair,previous);
      continue;
    }
    const blocks=previous.filter(b=>b.id===from || b.id===to);
    if (blocks.some(b=>b.scene.entities.some(e=>e.pickupItems || e.widgetBelt))) continue;
    const entries=previous.map(({id,scene})=>{
      if (id===from || id===to) scene={...scene,entities:scene.entities.filter(e=>e.resource!==name),
        ports:scene.ports.filter(p=>p.name!==name),lines:scene.lines.filter(l=>l.name!==name)};
      return {id,level:plan.recipes.get(id).level,scene,bounds:blockBounds(scene.entities)};
    });
    const rest=entries.filter(e=>e.id!==from && e.id!==to).sort((a,b)=>a.level-b.level);
    const base=packBlocks(rest,new Map()),startX=rest.length?blockBounds(base.entities).right+1:0;
    const a=entries.find(e=>e.id===from),b=entries.find(e=>e.id===to);
    const machine=e=>e.scene.entities.find(m=>m.kind==="machine");
    const src=machine(a),dst=machine(b);
    const reach=-arm.pickup_position[1],drop=arm.insert_position[1];
    const tried=new Set();
    for (let i=0;i<src.w;i++) for (let j=0;j<dst.w;j++) {
      const x=startX+Math.max(src.x-a.bounds.left+i,dst.x-b.bounds.left+j);
      const y=-Math.max(src.h,dst.h)-1;
      if (tried.has(i-j)) continue;
      tried.add(i-j);
      const layout=copyScenarioData(base);
      for (const [entry,m,top] of [[a,src,y+reach],[b,dst,y-Math.round(drop)-dst.h+1]]) {
        const left=x-(m===src?i:j)+entry.bounds.left-m.x;
        const upper=top+entry.bounds.top-m.y;
        const moved=translateBlock(entry,left,upper);
        layout.entities.push(...moved.entities);
        layout.ports.push(...moved.ports);
        layout.lines.push(...entry.scene.lines.map(line=>({...line,block:entry.id})));
        layout.blocks.push({id:entry.id,level:entry.level,x:left,y:upper,w:entry.bounds.width,h:entry.bounds.height});
      }
      layout.entities.push({kind:"arm",name:arm.name,resource:name,block:to,direct:true,
        x,y,w:1,h:1,position:{x,y},direction:8,pickup:[x,y+reach],drop:[x,y-drop],rate,measured});
      const beacons=placeBeacons(plan,layout.entities);
      if (!beacons) continue;
      layout.entities.push(...beacons);
      const {width,height}=blockBounds(layout.entities);
      Object.assign(layout,{width,height,count:entries.reduce((sum,e)=>sum+e.scene.entities.filter(m=>m.kind==="machine").length,0),
        stage:3,beacons:beacons.length,packingOptions:{direct:true},warnings:[...new Set(entries.flatMap(e=>e.scene.warnings))]});
      setInserterResearchWarning(layout);
      layout.errors=validateScene(layout,plan);
      if (!layout.errors.length) yield layout;
    }
  }
}

// Серия независимых пар 1:1. По внешним сторонам остаются две линии
// потребителя и вход производителя. Между машинами — одна короткая рука.
function* pairedLineLayouts(plan,pair,previous) {
  const {from,to,name,rate,arm,measured}=pair;
  const a=plan.recipes.get(from),b=plan.recipes.get(to);
  const columns=a.lanes,rows=Math.ceil(a.machines)/columns;
  if (!Number.isInteger(rows) || rows<1 || arm.pickup_position[1]!==-1 ||
      [a,b].some(r=>r.machine.size.w!==3 || r.machine.size.h!==3 || r.streams.some(s=>s.fluid)) ||
      a.streams.length!==2 || b.streams.length!==3 || b.streams.filter(s=>s.input).length!==2) return;
  const recipes=new Map(plan.recipes);
  for (const r of [a,b]) recipes.set(r.recipe,{...r,streams:r.streams.filter(s=>s.name!==name)});
  const reduced={...plan,recipes};
  const left=buildOrientedColumn({...scenarioRowPlan(reduced,to),widgetSideBelts:{...pairedSideTracks,pairOnly:true}},to,0);
  const right=buildOrientedColumn(scenarioRowPlan(reduced,from),from,0);
  if (left.ports.some(p=>p.x>=0) || right.ports.some(p=>p.x<3)) return;
  const input=left.lines.find(l=>l.input);
  const others=previous.filter(e=>e.id!==from && e.id!==to);
  const support=[];
  for (const {id} of others) {
    const r=plan.recipes.get(id);
    if (r.lanes!==Math.ceil(r.machines) || r.streams.some(s=>s.fluid)) return;
    const row=buildOrientedColumn({...scenarioRowPlan(plan,id),portDemand:{name:input.name,rate:input.rate}},id,0);
    for (let i=0;i<r.lanes;i++) support.push({id,row,column:i});
  }
  // Собираем единый шаблон, чтобы при отражении рука осталась между
  // теми же машинами, а выходы соседних рядов оказались рядом.
  const shifted=translateBlock({id:from,scene:right,bounds:{left:0,top:0}},4,0);
  const pairRow={
    entities:[...left.entities.map(e=>({...e,block:to})),...shifted.entities],
    ports:[...left.ports.map(p=>({...p,block:to})),...shifted.ports],
    lines:[...left.lines.map(l=>({...l,block:to})),...right.lines.map(l=>({...l,block:from}))]
  };
  for (let k=0;k<rows;k++) {
    const y=1-3*k;
    pairRow.entities.push({kind:"arm",name:arm.name,block:to,direct:true,resource:name,
      x:3,y,w:1,h:1,position:{x:3,y},direction:4,pickup:[4,y],
      drop:[3-arm.insert_position[1],y],rate,measured});
  }
  const pairBounds=blockBounds(pairRow.entities),unit=pairBounds.width;
  const bottom=blockBounds(left.entities).bottom;
  for (const gap of [0,2,4]) {
    const entities=[],ports=[],lines=[],blocks=[],warnings=[...left.warnings,...right.warnings];
    for (let i=0;i<columns;i++) {
      // Как в блоке рецепта, нумеруем справа налево.
      const mirrored=i%2===1;
      const x=(columns-1-i)*(unit+gap)+(mirrored?pairBounds.left+pairBounds.right:0);
      const row=columnGeometry(pairRow,i,x,mirrored,true);
      entities.push(...row.entities);
      ports.push(...row.ports);
      lines.push(...row.lines);
    }
    const width=columns*(unit+gap);
    for (const [i,{id,row,column}] of support.entries()) {
      const bounds=blockBounds(row.entities);
      // При одном поставщике на ряд сохраняем совпадение его выхода
      // со входом потребителя и после отражения.
      const output=support.length===columns && others.length===1 && columns>1 &&
        row.ports.find(p=>!p.input && p.name===input.name);
      const target=output && ports.find(p=>p.block===to && p.input && p.name===input.name && p.columns[0]===column);
      const mirror=!!target && column%2===1;
      const x=target?target.x-(mirror?-output.x:output.x):Math.floor(width*(i+.5)/support.length)-4;
      const scene=columnGeometry(row,column,x,mirror,true);
      const moved=translateBlock({id,scene,bounds:{left:0,top:bounds.top}},0,bottom+1+gap);
      entities.push(...moved.entities);
      ports.push(...moved.ports);
      lines.push(...scene.lines.map(l=>({...l,block:id})));
      warnings.push(...row.warnings);
    }
    for (const [id,r] of plan.recipes) {
      const bounds=blockBounds(entities.filter(e=>e.block===id));
      blocks.push({id,level:r.level,x:bounds.left,y:bounds.top,w:bounds.width,h:bounds.height});
    }
    const beacons=placeBeacons(plan,entities);
    if (!beacons) continue;
    entities.push(...beacons);
    const bounds=blockBounds(entities);
    const layout={entities,ports,lines,blocks,stage:3,beacons:beacons.length,
      width:bounds.width,height:bounds.height,count:entities.filter(e=>e.kind==="machine").length,
      packingOptions:{direct:true,pairedLines:true},
      warnings:[...new Set(warnings.filter(w=>!w.startsWith("Расчёт по игровым замерам")))]};
    setInserterResearchWarning(layout);
    layout.errors=validateScene(layout,plan);
    yield layout;
  }
}

// core/layout/productScenarios.js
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

// core/search/factoryScenarios.js
function* separateOutputRows(plan,id,limit) {
  // Сохраняем независимые линии как вариант для последующей трассировки.
  // Если они не помещаются, пробуем смену полосы и в базовом сценарии.
  try {
    yield* scenarioRows({...plan,separateOutputs:true},id,limit);
  } catch (error) {
    if (!(error.cause instanceof RowGeometryConflict)) throw error;
    yield* scenarioRows(plan,id,limit);
  }
}

function* scenarioRows(plan,id,limit) {
  try {
    yield* scenarioVariants(singleColumnVariants(scenarioRowPlan(plan,id),id),limit);
  } catch (error) {
    const name=plan.items[id]?.name?.ru || id;
    throw new Error(name+" — "+error.message,{cause:error});
  }
}

function pairedBeaconBlock(plan,id,row,gap) {
  const r=plan.recipes.get(id),paired=Math.min(Math.ceil(r.machines),r.lanes)%2===0;
  return buildOrientedBlock(plan,id,row.direction,paired?i=>i%2?gap+1:0:0,row);
}

function widgetSideColumnVariants(plan,id) {
  if (!scenarioEnabled(plan,"side-belts-widget")) return [];
  const widget=plan.widgets?.sideBelts || pairedSideTracks;
  if (!plan.widgets?.sideBelts && plan.recipes.get(id).streams.some(s=>s.fluid)) return [];
  try {return singleColumnVariants(scenarioRowPlan(plan,id,{widgetSideBelts:widget}),id).filter(row=>row.widgetSideBelts)}
  catch (error) {
    if (!(error instanceof RowGeometryConflict)) throw error;
    return [];
  }
}

// Подключите JS-модуль перед этим файлом в scripts/build-core.js и добавьте
// {id, title, defaults?, requires?, applies?, build} в список нужного шага.
// В requires можно указать обязательные сценарии предыдущих шагов.
// applies и build получают {plan, previous, parameters, limit}.
// build возвращает итерируемый набор сцен. На шагах 1–2 каждый кандидат —
// набор {id, scene} по рецептам. Шаги 3–5 возвращают общую сцену.
// Параметры конкретной раскладки можно вернуть через parametersFor(scene).
function recipeScenarioVariants(recipes,build) {
  const candidates=recipes.map(([id,previous])=>({id,iterator:build(id,previous)[Symbol.iterator]()}));
  return (function*(){
    const base=candidates.map(({id,iterator})=>({id,scene:iterator.next().value}));
    if (base.some(entry=>!entry.scene)) return;
    yield base;
    const pending=candidates.map((entry,index)=>({...entry,index}));
    while (pending.length) {
      const entry=pending.shift(),next=entry.iterator.next();
      if (next.done) continue;
      yield base.map((value,i)=>i===entry.index?{id:entry.id,scene:next.value}:value);
      pending.push(entry);
    }
  })();
}

const factoryScenarios={
  1:[
    {id:"end-output",title:"Торцевая выгрузка и парные входы",...productScenario("end-output")},
    {id:"mixed-output",title:"Два продукта с сортировкой на выходе",...productScenario("mixed-output")},
    {id:"alternating",title:"Чередование жидкостных портов",hidden:true,
      applies:({network})=>!!network,
      build:({plan,network,regularRows})=>alternatingRows(plan,network,regularRows)},
    {id:"shared-belt",title:"Два ингредиента на ленте",...sharedBeltScenario},
    {id:"side-belts-widget",title:"Две ленты сбоку с подземным обходом",
      applies:({plan})=>scenarioEnabled(plan,"side-belts-widget"),
      parametersFor:rows=>({widget:rows.find(({scene})=>scene.widgetSideBelts)?.scene.widgetSideBelts.name}),
      build:({plan,limit})=>{
        let used=false;
        const rows=[...plan.recipes.keys()].map(id=>{
          const [row]=widgetSideColumnVariants(plan,id);
          if (row && !row.errors.length) {used=true;return {id,scene:row}}
          return {id,scene:scenarioRows(plan,id,limit).next().value};
        });
        return used?[rows]:[];
      }},
    {id:"base",title:"Раздельные линии",
      parametersFor:rows=>({widget:rows.find(({scene})=>scene.laneShift)?.scene.laneShift.name}),
      build:({plan,limit})=>recipeScenarioVariants([...plan.recipes.keys()].map(id=>[id]),
        id=>separateOutputRows(plan,id,limit))},
    {id:"lane-shift",title:"Смена полосы на выходе",
      applies:({plan})=>[...plan.recipes.values()].some(r=>r.streams.some(s=>!s.input && !s.fluid &&
        Math.ceil(r.machines/r.lanes)*recipeMachineRate(r,s)>plan.equipment("belt")[0]?.speed*240+flowTolerance)),
      *build({plan,limit}) {
        const rows=recipeScenarioVariants([...plan.recipes.keys()].map(id=>[id]),id=>scenarioRows(plan,id,limit));
        for (const variant of rows) if (variant.some(({scene})=>scene.laneShift)) yield variant;
      }},
    {id:"aligned-ports",title:"Вход и выход в одной колонке",
      applies:({plan})=>[...plan.recipes.keys()].some(id=>canAlignSolidPorts(plan,id)),
      build:({plan,limit})=>{
        let aligned=false;
        const rows=[...plan.recipes.keys()].map(id=>{
          if (canAlignSolidPorts(plan,id)) {
            const [scene]=alignedPortColumnVariants(scenarioRowPlan(plan,id),id);
            if (scene && !scene.errors.length) {aligned=true;return {id,scene}}
          }
          return {id,scene:scenarioRows(plan,id,limit).next().value};
        });
        return aligned?[rows]:[];
      }}
  ],
  2:[
    {id:"base",title:"Базовый блок рецепта",
      build:({plan,previous,limit})=>recipeScenarioVariants(previous.map(({id,scene})=>[id,scene]),
        (id,row)=>scenarioVariants([buildOrientedBlock(plan,id,row.direction,0,row)],limit))},
    {id:"beacon-gap",title:"Зазор под маяк",defaults:{gap:4},
      applies:({plan})=>[...plan.recipes.values()].some(r=>Math.min(Math.ceil(r.machines),r.lanes)%2===0),
      build:({plan,previous,parameters:{gap}})=>{
        if (!Number.isInteger(gap) || gap<1) throw Error("Зазор должен быть положительным целым числом.");
        return [previous.map(({id,scene})=>({id,scene:pairedBeaconBlock(plan,id,scene,gap)}))];
      }},
    {id:"manual",title:"Выбранные блоки рецептов",hidden:true,
      applies:({parameters})=>!!parameters.blocks?.length,
      build:({plan,previous,parameters:{blocks}})=>{
        const chosen=new Map(blocks);
        return [previous.map(({id,scene})=>({id,scene:chosen.get(id) ||
          buildOrientedBlock(plan,id,scene.direction,0,scene)}))];
      }}
  ],
  3:[
    {id:"align-rows",title:"Ряды машин друг под другом",
      applies:({plan})=>matchingRowPairs(plan).length>0,
      build:alignedRowLayouts,previousStage:layout=>alignedBlocks.get(layout)},
    {id:"network",title:"Компоновка по потокам",hidden:true,
      applies:({network})=>!!network,
      build:({plan,previous,network})=>[buildFactoryLayout(plan,new Map(previous.map(e=>[e.id,e.scene])),
        {placement:network.placement,alignPorts:true,commonInputs:true})]},
    {id:"direct",title:"Прямая передача 1 к 1",
      applies:({plan})=>!directPairs(plan).next().done,
      build:({plan,previous})=>directLayouts(plan,previous)},
    {id:"base",title:"По уровням",build:({plan,previous})=>[buildFactoryLayout(plan,new Map(previous.map(e=>[e.id,e.scene])))]},
    {id:"align-links",title:"Сблизить связанные порты",
      applies:({plan})=>plan.recipes.size>1,
      build:({plan,previous})=>[buildFactoryLayout(plan,new Map(previous.map(e=>[e.id,e.scene])),{alignPorts:true})]},
    {id:"rotate",title:"Поворот блоков",defaults:{turn:90},
      parametersFor:scene=>({recipe:scene.packingOptions?.recipe || "all"}),
      *build({plan,previous,parameters:{turn,recipe}}) {
        const choices=new Map(previous.map(e=>[e.id,e.scene]));
        const selected=recipe?[recipe]:[...choices.keys()].sort((a,b)=>plan.recipes.get(b).level-plan.recipes.get(a).level);
        if (!recipe && selected.length>1) selected.push("all");
        for (const id of selected) {
          try {yield buildFactoryLayout(plan,choices,{turn,recipe:id==="all"?undefined:id})}
          catch(error) {yield {entities:[],errors:[error.message],packingOptions:{recipe:id}}}
        }
      }},
    {id:"corridor",title:"Вдоль прохода для ЛЭП",defaults:{width:2},
      build:({plan,previous,parameters:{width}})=>[buildFactoryLayout(plan,
        new Map(previous.map(e=>[e.id,e.scene])),{corridor:width})]},
    {id:"bus",title:"Вдоль центральной магистрали",defaults:{width:4},
      applies:({plan})=>plan.recipes.size>1,
      build:({plan,previous,parameters:{width}})=>[buildFactoryLayout(plan,
        new Map(previous.map(e=>[e.id,e.scene])),{bus:width})]}
  ],
  4:[
    {id:"flexible",title:"Короткие подводки и общие вводы",
      previousStage:value=>workingStages.get(value),
      build:({plan,previous})=>flexibleFactoryRoutes(plan,previous)},
    {id:"base",title:"Базовая трассировка",build:({plan,previous})=>[routeFactory(plan,previous)]},
    {id:"global-routing",title:"Граф каналов и расширение проходов",edaOnly:true,recovery:true,
      applies:({previous})=>previous.blocks.length>1 && !previous.packingOptions?.direct &&
        !previous.backbone && !previous.reservations?.length && previous.ports.some(p=>!p.fluid),
      build:args=>globalFactoryRoutes(args),previousStage:value=>workingStages.get(value),parametersFor:s=>s.edaRouting},
    ...[
      {id:"port-access",title:"Подбор развилок у портов"},
      {id:"remote-junctions",title:"Выносные развилки в проходах",remote:true},
      {id:"grid-junctions",title:"Блоки по рядам с поперечными проходами",grid:true}
    ].map(({id,title,remote,grid})=>({
      id,title,edaOnly:true,recovery:true,
      applies:({plan,previous,network})=>plan.eda && (!grid || network) && (previous.blocks.length>1 ||
        remote && previous.ports.some(p=>p.input && !p.fluid &&
          previous.ports.some(q=>!q.input && !q.fluid && q.name===p.name))) &&
        !previous.packingOptions?.direct && previous.ports.some(p=>!p.fluid),
      build:context=>grid?gridRoutes(context):recoveryRoutes(context,!!remote),
      previousStage:value=>workingStages.get(value),parametersFor:s=>s.edaRouting
    })),
    {id:"channels",title:"Разводка по каналам",requires:{3:"base"},
      applies:({previous})=>!previous.packingOptions?.direct && !previous.packingOptions?.alignRows &&
      !previous.backbone && !previous.reservations?.length &&
      previous.ports.every(p=>p.outward===undefined),
      build:({plan,previous})=>[routeThroughChannels(plan,previous)]}
  ],
  5:[
    {id:"adaptive-grid",title:"Связная сеть опор с переменным шагом",
      build:({plan,previous})=>[placeFactoryPower(plan,previous,{selectGrid:adaptivePowerGrid})]},
    {id:"base",title:"Базовая электросеть",build:({plan,previous})=>[placeFactoryPower(plan,previous)]},
    {id:"corridor-power",title:"Опоры в проходе",requires:{3:"corridor",4:"base"},
      applies:({previous})=>!!previous.reservations?.length,
      build:({plan,previous})=>[placeFactoryPower(plan,previous,
        {selectGrid:chooseCorridorPowerGrid,connect:corridorPowerWires})]},
    {id:"branches",title:"Ветви от источника",build:({plan,previous})=>
      [placeFactoryPower(plan,previous,{connect:nearestPowerWires})]}
  ]
};

// core/eda/networkPlanner.js
// До построения рядов работаем с нагрузками и прямоугольниками без тайлов.
// Цифры по рукам и лентам здесь являются нижними оценками. Геометрия,
// погрузчики и доступные стороны проверяются при материализации.
function planFactoryNetwork(plan) {
  const belt=plan.equipment("belt")[0],capacity=(belt?.speed || 0)*480;
  const arms=plan.equipment("inserter"),resources=new Map(),blocks=[];
  const belts=rate=>rate>flowTolerance && capacity>0?Math.ceil(rate/capacity-1e-10):0;
  const direct=scenarioEnabled(plan,"direct")?Array.from(directPairs(plan),({from,to,name,rate})=>({from,to,name,rate})):[];
  for (const r of plan.recipes.values()) {
    const id=r.recipe,machines=Math.ceil(r.machines),rows=Math.min(r.lanes,machines);
    const longest=Math.ceil(machines/rows);
    const ports=r.streams.map(s=>{
      const {name,input,fluid}=s,rate=s.rate*r.machines,perMachine=recipeMachineRate(r,s);
      if (!resources.has(name)) resources.set(name,{name,fluid,produced:0,consumed:0,producers:[],consumers:[]});
      const group=resources.get(name);
      group[input?"consumed":"produced"]+=rate;
      group[input?"consumers":"producers"].push({id,rate});
      const perRow=longest*perMachine;
      const peak=fluid || !belt?0:Math.max(0,...arms.flatMap(arm=>["east","west"].map(side=>
        measuredInserterRate(plan,arm,belt,s,side)?.rate || 0)));
      return {name,input,fluid,rate,perMachine,perRow,tracks:fluid?1:belts(perRow),
        hands:fluid?0:peak?Math.ceil(perMachine/peak-1e-10):null};
    });
    const inputs=ports.filter(p=>p.input && !p.fluid && p.perRow<=capacity/2+flowTolerance);
    const sharedPairs=scenarioEnabled(plan,"shared-belt")?inputs.flatMap((a,i)=>inputs.slice(i+1).map(b=>[a.name,b.name])):[];
    const widgets=[];
    if (sharedPairs.length && plan.widgets?.sharedBelt) widgets.push("sharedBelt");
    if (scenarioEnabled(plan,"side-belts-widget") && plan.widgets?.sideBelts && ports.filter(p=>!p.fluid).length>=2) widgets.push("sideBelts");
    const shift=scenarioEnabled(plan,"lane-shift") && ports.some(p=>!p.input && !p.fluid && p.perRow>capacity/2+flowTolerance &&
      Math.ceil(longest/2)*p.perMachine<=capacity/2+flowTolerance);
    if (shift && plan.widgets?.laneShift) widgets.push("laneShift");
    const tracks=ports.reduce((n,p)=>n+p.tracks,0)-(sharedPairs.length?1:0);
    const width=rows*(r.machine.size.w+tracks+(ports.some(p=>!p.fluid)?2:0));
    const height=longest*r.machine.size.h;
    const beacon=!!r.equipment.beacon && r.equipment.beacon.count!==0;
    blocks.push({id,level:r.level,rows,machines,ports,sharedPairs,widgets,shift,width,height,beacon});
  }
  for (const g of resources.values()) {
    const delta=g.consumed-g.produced;
    g.externalInput=delta>flowTolerance?delta:0;
    g.externalOutput=delta< -flowTolerance?-delta:0;
    g.inputBelts=g.fluid?0:belts(g.externalInput);
    g.outputBelts=g.fluid?0:belts(g.externalOutput);
  }
  // При равном уровне начинаем с наиболее связанного блока. Внутренние
  // потоки и общие вводы важнее одиночных стыков с периметром.
  for (const b of blocks) {
    b.connections=b.ports.reduce((sum,p)=>{
      const g=resources.get(p.name);
      const partners=(p.input?g.producers:g.consumers).length;
      return sum+p.tracks*(2*partners+(p.input && g.consumers.length>1?1:0));
    },0);
    b.sharedPairs.sort((a,b)=>score(b)-score(a));
    function score(pair) {
      return pair.reduce((n,name)=>n+(resources.get(name).externalInput>0?1:0)-
        (direct.some(d=>d.name===name && d.to===b.id)?3:0),0);
    }
  }
  const order=blocks.slice().sort((a,b)=>a.level-b.level || b.connections-a.connections ||
    b.height-a.height || (a.id<b.id?-1:a.id>b.id?1:0)).map(b=>b.id);
  const placement=planNetworkFootprints(blocks,order);
  if (plan.eda) {
    planEdaChannels(plan,blocks,resources,direct);
    return {blocks,resources:[...resources.values()],order,direct,placement,
      sharedPlacement:planNetworkFootprints(blocks,order)};
  }
  return {blocks,resources:[...resources.values()],order,direct,placement};
}

// Один проход по уровням. Для каждого блока рассматриваем края прямоугольников
// и оси его поставщиков, не перебирая сочетания позиций остальных блоков.
function planNetworkFootprints(blocks,order) {
  const byId=new Map(blocks.map(b=>[b.id,b])),placed=[];
  let left=0,right=0,top=0;
  for (const id of order) {
    const b=byId.get(id),w=b.width,h=b.height;
    const neighbors=placed.map(p=>{
      const ports=byId.get(p.id).ports;
      const weight=b.ports.reduce((sum,a)=>sum+(ports.some(q=>a.name===q.name &&
        (a.input || q.input))?a.tracks:0),0);
      return {p,weight};
    }).filter(n=>n.weight);
    const xs=new Set([left-w,right,Math.floor((left+right-w)/2)]);
    for (const {p} of neighbors) {
      xs.add(p.x);xs.add(p.x+p.w-w);xs.add(Math.floor(p.x+(p.w-w)/2));
    }
    let best;
    for (const x of xs) {
      const below=placed.filter(p=>p.x<x+w && p.x+p.w>x);
      if (below.some(p=>p.level===b.level)) continue;
      const y=Math.min(0,...below.map(p=>p.y),...neighbors.filter(n=>n.p.level<b.level).map(n=>n.p.y))-h;
      const area=(Math.max(right,x+w)-Math.min(left,x))*(-Math.min(top,y));
      const distance=neighbors.reduce((n,{p,weight})=>n+weight*(
        Math.abs(x+w/2-p.x-p.w/2)+Math.abs(y+h-p.y)),0);
      const score=area+distance;
      if (!best || score<best.score) best={id,x,y,w,h,level:b.level,score};
    }
    placed.push(best);
    left=Math.min(left,best.x);right=Math.max(right,best.x+w);top=Math.min(top,best.y);
  }
  return placed;
}

// Список сценариев зависит только от сети. Ограничиваем варианты одной
// пары на рецепт локально, не строим декартово произведение вариантов рядов.
function networkRows(plan,network,limit) {
  let mixed=false;
  const rows=network.blocks.map(b=>{
    const rowPlan=scenarioRowPlan(plan,b.id);
    for (const ingredients of b.sharedPairs.slice(0,limit)) {
      const variants=sharedBeltRowVariants(rowPlan,b.id,Math.ceil(b.machines/b.rows),{ingredients});
      const first=variants.next();
      if (!first.done) {
        mixed=true;
        return [b.id,(function*(){yield first.value;yield* variants})()];
      }
    }
    if (requiredBeltInputs(rowPlan,rowPlan.recipes.get(b.id),Math.ceil(b.machines/b.rows)).length>=2) mixed=true;
    return [b.id,scenarioRows(plan,b.id,limit)];
  });
  return mixed?recipeScenarioVariants(rows,(_,values)=>values):[];
}

function* alternatingRows(plan,network,regularRows) {
  if (!regularRows) return;
  const changes=new Map();
  // Одна попытка на рецепт. Сравниваем положение портов на плотном ряду.
  for (const b of network.blocks.filter(canAlternateFluid).sort((a,b)=>b.ports.length-a.ports.length)) {
    const row=regularRows.find(r=>r.id===b.id).scene;
    if (row.direction%8!==4) continue;
    try {
      const p=scenarioRowPlan(plan,b.id,{alternateFluid:true});
      const scene=compactFluidRow(buildColumnAtClearance(p,b.id,0,row.direction,row.count),p);
      if (scene.alternateFluid && !scene.errors.length) {
        const score=s=>s.entities.filter(e=>e.kind==="underground").length;
        if (score(scene)<score(row) || scene.entities.length<row.entities.length)
          changes.set(b.id,scene);
      }
    } catch (error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
    }
  }
  for (const [id,scene] of changes) {
    yield regularRows.map(entry=>entry.id===id?{id,scene}:entry);
    break;
  }
  if (changes.size>1)
    yield regularRows.map(entry=>changes.has(entry.id)?{id:entry.id,scene:changes.get(entry.id)}:entry);
}

function canAlternateFluid(b) {
  return b.machines>b.rows && b.ports.length>=2 && b.ports.every(p=>p.fluid);
}

function networkStrategies(network,step,scenarios) {
  const {blocks,direct}=network;
  const ids=[];
  if (step===1) {
    if (blocks.some(b=>b.rows===b.machines && b.ports.length>2 && b.ports.every(p=>!p.fluid))) ids.push("end-output");
    if (blocks.some(b=>b.ports.filter(p=>!p.input && !p.fluid).length===2)) ids.push("mixed-output");
    if (blocks.some(b=>b.sharedPairs.length)) ids.push("shared-belt");
    if (blocks.some(b=>b.shift)) ids.push("lane-shift");
    ids.push("base");
    if (blocks.some(canAlternateFluid)) ids.push("alternating");
    if (blocks.some(b=>b.widgets.includes("sideBelts"))) ids.push("side-belts-widget");
    if (blocks.some(b=>b.machines===b.rows)) ids.push("aligned-ports");
  } else if (step===2) {
    ids.push("base");
    if (blocks.some(b=>b.rows%2===0 && b.beacon)) ids.push("beacon-gap");
  } else if (step===3) {
    if (direct.length) ids.push("direct");
    if (blocks.length>1) ids.push("network");
    ids.push("base","rotate");
    if (blocks.length>1) ids.push("corridor","bus");
  } else if (step===4) {
    ids.push("flexible","base");
  } else {
    if (blocks.reduce((n,b)=>n+b.machines,0)>=6) ids.push("adaptive-grid");
    ids.push("base","branches");
  }
  return ids.map(id=>scenarios.find(s=>s.id===id)).filter(Boolean);
}

// Ограничиваем дорогие попытки до расстановки маяков. У каждой схемы
// проверяем несколько исходных блоков. Комбинации поворотов не строим.
function* networkPlacements(parents,strategies,limit,perScenario) {
  let remaining=Math.max(4,2*limit);
  const count=Math.min(parents.length,Math.ceil(limit/2));
  // Сначала проверяем каждый способ на лучшей основе. Иначе дорогая
  // прямая передача может израсходовать лимит до первого поворота.
  for (const parent of parents.slice(0,count)) {
    for (const scenario of strategies) {
      if (parent!==parents[0] && ["corridor","bus"].includes(scenario.id)) continue;
      if (!remaining) return;
      const variants=Math.min(remaining,["direct","rotate"].includes(scenario.id)?perScenario:1);
      remaining-=variants;
      yield {parent,scenario,variants};
    }
  }
}

// core/eda/edaChannels.js
// Оценки для поиска, без координат и без изменений рецепта. На общей ленте
// одна и та же рука должна справляться с суммой в обеих ориентациях ряда.
function channelHands(plan,belt,streams,mirrored) {
  const rate=streams.reduce((sum,s)=>sum+s.rate,0);
  let speed=0;
  for (const arm of plan.equipment("inserter")) {
    const sides=["east","west"].map(side=>(streams.length===2?
      mixedPickupRate(plan,arm,belt,streams,side):measuredInserterRate(plan,arm,belt,streams[0],side))?.rate || 0);
    speed=Math.max(speed,mirrored?Math.min(...sides):Math.max(...sides));
  }
  return speed?Math.max(1,Math.ceil(rate/speed-1e-10)):null;
}

// Вершина — ингредиент. Вес ребра — экономия рук на одной машине.
// При равенстве выбираем меньше лент, затем меньше внутренних подводов
// к боковым входам. На больших рецептах сохраняем лучшее найденное разбиение.
function matchInputChannels(edges,mandatory=false) {
  const names=[...new Set(edges.flatMap(e=>e.names))];
  const memo=new Map();
  let remaining=4096;
  const empty={saved:0,access:0,pairs:[]};
  function visit(rest) {
    if (rest.length<2) return empty;
    const key=JSON.stringify(rest);
    if (memo.has(key)) return memo.get(key);
    if (!remaining) return empty;
    remaining--;
    let best=empty;
    function take(trial) {
      if (mandatory && trial.pairs.length!==best.pairs.length) {
        if (trial.pairs.length>best.pairs.length) best=trial;
        return;
      }
      if (trial.saved>best.saved || trial.saved===best.saved &&
          (trial.pairs.length>best.pairs.length ||
            trial.pairs.length===best.pairs.length && trial.access>best.access)) best=trial;
    }
    for (const edge of edges) {
      if (!edge.names.includes(rest[0]) || !edge.names.every(n=>rest.includes(n))) continue;
      const next=visit(rest.filter(n=>!edge.names.includes(n)));
      take({saved:next.saved+edge.saved,access:next.access+edge.access,pairs:[edge,...next.pairs]});
      if (!remaining) break;
    }
    take(visit(rest.slice(1)));
    memo.set(key,best);
    return best;
  }
  return visit(names);
}

function planEdaChannels(plan,blocks,resources,direct) {
  const belt=plan.equipment("belt")[0],half=(belt?.speed || 0)*240;
  for (const g of resources.values()) g.internal=Math.min(g.produced,g.consumed);
  for (const b of blocks) {
    const r=scenarioRowPlan(plan,b.id).recipes.get(b.id);
    const inputs=r.streams.filter(s=>s.input && !s.fluid);
    const eligible=requiredBeltInputs(plan,r,Math.ceil(b.machines/b.rows));
    const mandatory=eligible.length>=2;
    const separate=new Map(inputs.map(s=>[s.name,belt?channelHands(plan,belt,[s],b.rows>1):null]));
    const edges=[];
    for (const names of b.sharedPairs) {
      if (mandatory && !names.every(n=>eligible.includes(n))) continue;
      if (!names.every(n=>separate.get(n))) continue;
      const hands=channelHands(plan,belt,names.map(n=>inputs.find(s=>s.name===n)),b.rows>1);
      const saved=separate.get(names[0])+separate.get(names[1])-hands;
      if (!hands || !mandatory && saved<0) continue;
      const access=names.reduce((sum,n)=>sum+(resources.get(n).internal>flowTolerance?0:1),0);
      edges.push({names,hands,saved,access});
    }
    const directInputs=direct.filter(d=>d.to===b.id).map(d=>d.name);
    const match=matchInputChannels(edges.filter(e=>e.names.every(n=>!directInputs.includes(n))),mandatory);
    // В обычном варианте (без прямой руки) освободившийся вход тоже можно объединить.
    const normal=directInputs.length?matchInputChannels(edges,mandatory):match;
    const ordered=[...new Set([...match.pairs,...normal.pairs].map(e=>e.names))];
    b.sharedPairs=ordered.concat(b.sharedPairs.filter(pair=>!ordered.includes(pair)));
    const lengths=Array.from({length:b.rows},(_,i)=>Math.floor(b.machines/b.rows)+(i<b.machines%b.rows?1:0));
    const adjacent=[];
    for (let i=1;i<b.rows;i++) {
      const ports=b.ports.filter(p=>p.fluid || p.tracks===1 &&
        Math.max(lengths[i-1],lengths[i])*p.perMachine<=half+flowTolerance);
      if (ports.length) adjacent.push({rows:[i-1,i],ports:ports.map(({name,input})=>({name,input}))});
    }
    const mixed=new Set(normal.pairs.flatMap(e=>e.names));
    const joinable=adjacent.filter(a=>a.ports.some(p=>!p.input || !mixed.has(p.name)));
    // У ряда два края. Если пригодна лишь одна линия, её можно использовать
    // на каждой второй границе. Реальную ёмкость проверяет joinColumns.
    const savings=joinable.some(a=>a.ports.filter(p=>!p.input || !mixed.has(p.name)).length>=2)
      ?joinable.length:Math.ceil(joinable.length/2);
    const tracks=b.ports.reduce((sum,p)=>sum+p.tracks,0)-normal.pairs.length;
    b.channels={lengths,directInputs,pairs:normal.pairs,directPairs:match.pairs,
      savedHands:normal.saved*b.machines,tracks,adjacent};
    b.width=b.rows*(r.machine.size.w+tracks+(b.ports.some(p=>!p.fluid)?2:0))-savings;
  }
}

// Рекомендованное разбиение первым проходит те же проверки геометрии,
// что и обычный перебор. Входы имеют фактическую нагрузку одной машины.
function* plannedInputGroups(inputs,capacity,slots,preferred=[]) {
  const used=new Set(),groups=[];
  for (const {names} of preferred) {
    const mixed=inputs.filter(s=>names.includes(s.name)).sort((a,b)=>a.name<b.name?-1:1);
    if (mixed.length!==2 || mixed.some(s=>s.rate>capacity || used.has(s))) continue;
    mixed.forEach(s=>used.add(s));
    groups.push({...mixed[0],mixed,rate:mixed[0].rate+mixed[1].rate});
  }
  const key=list=>JSON.stringify(list.map(s=>s.mixed?.map(m=>m.name) || s.name));
  let first;
  if (groups.length && inputs.length-groups.length<=slots) {
    const ordered=groups.concat(inputs.filter(s=>!used.has(s)));
    first=key(ordered);
    yield ordered;
  }
  for (const list of inputGroups(inputs,capacity,slots))
    if (!first || first!==key(list)) yield list;
}

// Первая ориентация сводит левый край ряда с его отражением. Во второй
// в центр попадает противоположный край. Пробуем только реальные стыки.
function* edaSharedColumns({plan,previous,network}) {
  const blocks=new Map(network.blocks.map(b=>[b.id,b]));
  const result=[];
  let changed=false;
  for (const {id,scene:row} of previous) {
    const b=blocks.get(id);
    const build=reverse=>buildOrientedBlock(plan,id,row.direction,0,row,reverse);
    const candidates=[];
    let conflict;
    for (const reverse of [false,true]) {
      if (reverse && !b.channels.adjacent.length) continue;
      try {
        const scene=build(reverse);
        if (scene.errors.length) continue;
        const shared=scene.lines.filter(l=>l.columns.length>1);
        if (reverse && !shared.length) continue;
        candidates.push({scene,reverse,metrics:scenarioMetrics(scene,plan),shared:shared.length,
          outputs:shared.filter(l=>!l.input).length});
      } catch (e) {
        if (!(e instanceof RowGeometryConflict)) throw e;
        conflict=e;
      }
    }
    if (!candidates.length) {
      if (conflict) throw conflict;
      return;
    }
    candidates.sort((a,b)=>compareScenarioMetrics(a.metrics,b.metrics,plan) ||
      b.shared-a.shared || b.outputs-a.outputs);
    changed ||= candidates[0].reverse;
    result.push({id,scene:candidates[0].scene});
  }
  if (changed) yield result;
}

// core/eda/cellSynthesis.js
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

// core/eda/edaMultiRow.js
// Независимые дорожки вдоль ряда. Внешняя дорожка на двух соседних
// строках заходит к руке и возвращается. Внутренние проходят под ней.
function edaSidePaths(machines,side,taps,streams,reach) {
  const edge=machines[0].x+(side<0?0:machines[0].w-1);
  const x=i=>edge+side*(2+i);
  const bottom=Math.max(...machines.map(m=>m.y+m.h)),top=Math.min(...machines.map(m=>m.y))-3;
  const occupied=new Set(),paths=[];
  for (let i=taps.length-1;i>=0;i--) {
    const path=[],dy=taps[i],input=streams[i].input;
    const rows=new Set(machines.map(m=>m.y+dy));
    const add=(j,y,direction,tap=false)=>path.push({x:x(j),y,direction,tap});
    for (let y=bottom;y>=top;y--) {
      if (i && rows.has(y)) {
        for(let j=i;j>0;j--) add(j,y,side>0?12:4);
        add(0,y,0,true);
      } else if (i && rows.has(y+1)) {
        for(let j=0;j<i;j++) add(j,y,side>0?4:12);
        add(i,y,0);
      } else add(i,y,0,rows.has(y));
    }
    // У выхода лента начинается у первой выкладки. У входа —
    // заканчивается у последнего забора, иначе появляется тупик.
    if (input) path.length=path.findLastIndex(p=>p.tap)+1;
    else path.splice(0,path.findIndex(p=>p.tap));
    const key=p=>routeKey(p.x,p.y);
    const joined=[];
    for (let k=0;k<path.length;k++) {
      const p=path[k];
      if (!occupied.has(key(p))) {joined.push(p);continue}
      const start=joined.at(-1);
      if (!start || start.type || start.direction!==0 ||
          joined.length>1 && joined.at(-2).x!==start.x) return;
      // У двух разных тоннелей должно быть по своему устью.
      let end=k;
      while (end<path.length && (occupied.has(key(path[end])) ||
          end+1<path.length && occupied.has(key(path[end+1])))) end++;
      const finish=path[end];
      if (!finish || finish.direction!==0 || finish.x!==start.x || start.y-finish.y>reach ||
          path.slice(k,end).some(q=>q.tap || q.x!==start.x)) return;
      start.type="input";start.pair=[finish.x,finish.y];
      finish.type="output";finish.pair=[start.x,start.y];
      joined.push(finish);
      k=end;
    }
    for (const p of joined) occupied.add(key(p));
    paths[i]=joined;
  }
  return paths;
}

function edaSideTaps(machines,side,streams,tiles,reach) {
  const {x,w,h}=machines[0],armX=side<0?x-1:x+w;
  const free=[];
  for (let y=0;y<h;y++)
    if (machines.every(m=>!tiles.has(routeKey(armX,m.y+y)))) free.push(y);
  const taps=[];
  function choose() {
    if (taps.length===streams.length)
      return edaSidePaths(machines,side,taps,streams,reach);
    for (const y of free) {
      if (taps.includes(y)) continue;
      taps.push(y);
      const result=choose();
      if (result) return result;
      taps.pop();
    }
  }
  return choose();
}

function edaAddSide(row,plan,side,paths,streams,belt,tunnel,loader) {
  const add=(...args)=>appendProductTrack(row,...args);
  const laneLimit=belt.speed*240;
  for (const [i,path] of paths.entries()) {
    const stream=streams[i],{input,name,rate}=stream,total=rate*row.count;
    if (total>Math.min(input?2*laneLimit:laneLimit,plan.entities[loader].speed*480)+flowTolerance) return false;
    const options=plan.equipment("inserter").filter(arm=>arm.pickup_position?.[0]===0 && arm.pickup_position[1]===-1 &&
      arm.insert_position?.[0]===0 && Math.round(arm.insert_position[1])===1 && (input || arm.filter_count>0));
    const profile=options.map(arm=>{
      const samples=["east","west"].map(dir=>measuredInserterRate(plan,arm,belt,stream,dir));
      if (samples.some(s=>!s || s.rate+flowTolerance<rate)) return;
      return {arm,measured:samples[side>0?1:0],mirrorMeasured:samples[side>0?0:1]};
    }).find(Boolean);
    if (!profile) return false;
    const {arm,measured,mirrorMeasured}=profile;
    const full={left:total/2,right:total/2},lanes=input?{...full}:emptyLanes();
    for (const {x,y,direction,tap,type,pair} of path) {
      const tile=add(type?tunnel:belt.name,type?"beltTunnel":"belt",x,y,
        {resource:name,direction,laneLimit,lanes:{...lanes},widgetBelt:true,...(type?{type,pair}:{})});
      if (!tap) continue;
      const sign=input?side:-side;
      const hand=add(arm.name,"arm",x-side,y,{resource:name,input,rate,measured,mirrorMeasured,direction:sign>0?4:12,
        pickup:[x-side+sign,y],drop:[x-side-sign*arm.insert_position[1],y]});
      if (input) {
        hand.pickupRates={left:rate/2,right:rate/2};
        for(const lane of beltSides) lanes[lane]-=rate/2;
      } else {
        hand.itemFilter=name;
        hand.dropLane=farLane(hand,tile);
        lanes[hand.dropLane]+=rate;
        tile.lanes={...lanes};
      }
    }
    const {x,y}=input?path[0]:path.at(-1);
    row.ports.push({x,y,input,name,loader});
    row.lines.push({input,name,rate:total,laneLimit,lanes:input?full:{...lanes}});
  }
  return true;
}

function* edaMultiRows(plan,id,limit=2) {
  if (!plan.eda || !scenarioEnabled(plan,"side-belts-widget")) return;
  const local=scenarioRowPlan(plan,id),r=local.recipes.get(id);
  const solids=r.streams.filter(s=>!s.fluid),fluids=r.streams.filter(s=>s.fluid);
  if (solids.length<3 || solids.length>6 || solids.filter(s=>!s.input).length<3 ||
      solids.some(s=>s.input && solids.some(t=>!t.input && t.name===s.name))) return;
  const belt=local.equipment("belt")[0];
  const member=kind=>belt?.family?.find(name=>plan.entities[name]?.category===kind);
  const loader=member("loader-1x1"),tunnel=member("underground-belt");
  if (!loader || !tunnel) return;
  const reach=plan.entities[tunnel].max_distance;
  const count=Math.ceil(r.machines/r.lanes);
  const groups=[solids.slice(0,Math.ceil(solids.length/2)),solids.slice(Math.ceil(solids.length/2))];
  const bare=rowWithStreams({...local,edaBeltCorridors:{"-1":1+groups[0].length,1:1+groups[1].length}},id,fluids);
  const candidates=[];
  for (const direction of (fluids.length?[0,4,8,12]:[0])) for(let gap=0;gap<=3;gap++) {
    let row;
    try {row=buildColumnAtClearance(bare,id,gap,direction,count)}
    catch(error){if(error instanceof RowGeometryConflict)continue;throw error}
    const tiles=indexTiles(row.entities),machines=row.entities.filter(e=>e.kind==="machine");
    const start=row.ports.length;
    let ok=true;
    for (const [index,group] of groups.entries()) {
      const side=index?1:-1;
      const paths=edaSideTaps(machines,side,group,tiles,reach);
      if (!paths || !edaAddSide(row,local,side,paths,group,belt,tunnel,loader)) {ok=false;break}
    }
    if (!ok) continue;
    attachTestEndpoints(local,row.ports.slice(start),(...args)=>appendProductTrack(row,...args));
    turnInserterBeltEnds(row);
    setInserterResearchWarning(row);
    row.warnings.push("Скорость рук у подземной ленты и поворотов оценена по прямому участку.");
    row.cellSynthesis=true;
    row.sideCorridors=true;
    finishProductRow(local,row,"cell");
    if (!row.errors.length) {
      candidates.push({row,metrics:scenarioMetrics(row,local)});
      break;
    }
  }
  candidates.sort((a,b)=>compareScenarioMetrics(a.metrics,b.metrics,plan));
  for (const {row} of candidates.slice(0,limit)) yield row;
}

// У зеркальных рядов одинаковые выходы могут оказаться в разных концах
// блока. Отводим им соседние места на периметре, оставляя место под
// поперечные обходы. Канал предметов учитывает свободный проход труб.
function* edaOutputChannels(plan,layout) {
  if (layout.blocks.length!==1 || layout.reservations?.length || layout.backbone ||
      layout.ports.some(p=>portOutward(p)!==(p.input?8:0))) return;
  const outputs=layout.ports.filter(p=>!p.input && !p.fluid);
  const inputs=layout.ports.filter(p=>p.input && !p.fluid);
  const fluids=new Set(layout.ports.filter(p=>p.fluid).map(p=>p.name));
  const banks=new Map();
  for (const p of outputs) {
    if (!banks.has(p.name)) banks.set(p.name,[]);
    banks.get(p.name).push(p.x);
  }
  if (banks.size<3 || !fluids.size || outputs.length<=banks.size ||
      inputs.some(p=>banks.has(p.name)) || !layout.entities.some(e=>e.widgetBelt)) return;
  const bounds=blockBounds(layout.entities),margin=Math.max(...Array.from(banks.values(),xs=>xs.length));
  const bottom=bounds.bottom+inputs.length+4;
  for (const extra of [0,fluids.size]) for (const sign of [1,-1]) {
    const positions=new Map();
    let offset=0;
    for (const [name,xs] of banks) {
      const center=Math.round((Math.min(...xs)+Math.max(...xs)-xs.length+1)/2);
      positions.set(name,center+sign*offset);
      offset+=xs.length+2;
    }
    const top=bounds.top-outputs.length-2-extra;
    const channel={positions,top,bottom,left:bounds.left-margin,right:bounds.right+margin};
    try {
      const result=routePackedFactory(plan,layout,false,undefined,{channel,margin:0});
      if (result.errors.length) continue;
      result.edaRouting={gap:0,iteration:0,history:0};
      workingStages.set(result,layout);
      yield result;
      return;
    } catch(error) {
      if (!(error instanceof FactoryRouteConflict)) throw error;
    }
  }
}

// core/eda/edaCycleRow.js
// Когда вход и выход совпадают, их нельзя схлопывать по имени предмета.
// Оставляем по две независимых дорожки с каждой стороны. Для оставшегося
// ресурса раздвигаем соседние машины и выводим ветки поперёк ряда.
function* edaCycleRows(plan,id,limit=2) {
  if (!plan.eda || !scenarioEnabled(plan,"side-belts-widget")) return;
  const local=scenarioRowPlan(plan,id),recipe=local.recipes.get(id);
  const belt=plan.equipment("belt")[0],count=Math.ceil(recipe.machines/recipe.lanes);
  const inputs=recipe.streams.filter(s=>s.input && !s.fluid);
  const outputs=recipe.streams.filter(s=>!s.input && !s.fluid);
  const fluids=recipe.streams.filter(s=>s.fluid);
  const recycled=s=>outputs.some(t=>s.name===t.name);
  if (!belt || !inputs.some(recycled) || count<2 || recipe.machine.size.h!==3 ||
      count*recipe.lanes!==recipe.machines || fluids.length>1 || outputs.length+fluids.length!==3) return;
  const widgetSideBelts=local.widgets?.sideBelts || pairedSideTracks;
  const under=belt.family?.find(n=>plan.entities[n]?.category==="underground-belt");
  const reach=plan.entities[under]?.max_distance;
  const gap=fluids.length?1:3;
  if (!(reach>=widgetSideBelts.pitch-1+gap) || !fluids.length && count%2) return;
  const capacity=scenarioEnabled(plan,"shared-belt")?belt.speed*240/count:0;
  const groups=inputGroups(inputs,capacity,2);
  const required=Math.floor(requiredBeltInputs(local,recipe,count).length/2);
  const ends=fluids.length?fluids:outputs.slice().sort((a,b)=>Number(inputs.some(s=>s.name===a.name))-Number(inputs.some(s=>s.name===b.name)));
  let remaining=limit;
  for (const streams of groups) {
    if (streams.filter(s=>s.mixed).length<required) continue;
    if (streams.length!==2 && !(fluids.length && streams.length===1 && streams[0].mixed)) continue;
    const sideInputs=streams.map(s=>{
      if (!s.mixed) return s;
      const mixed=s.mixed.slice().sort((a,b)=>Number(recycled(a))-Number(recycled(b)));
      return {...mixed[0],mixed,rate:s.rate};
    });
    for (const end of ends) {
      const branch=rowWithStreams({...local,widgetSideBelts},id,sideInputs.concat(outputs.filter(s=>s!==end)));
      let template;
      try {template=buildOrientedColumn(branch,id,0,count)}
      catch (error) {if (error instanceof RowGeometryConflict) continue;throw error}
      for (let row of scenarioVariants([template],32)) {
        if (row.errors.length) continue;
        const pairs=sideInputs.filter(s=>s.mixed);
        for (const input of pairs) {
          const port=row.ports.find(p=>p.input && p.name===input.name);
          if (!port) {row=null;break}
          row=attachMixedInputs(row,local,count,input,{},input!==pairs.at(-1));
          if (!row || row.errors.length) break;
        }
        if (!row || row.errors.length) continue;
        const expanded=expandCycleRow(row,gap,!!fluids.length);
        for (const side of [-1,1]) {
          const scene=copyScenarioData(expanded);
          const success=end.fluid?cycleFluidTrunk(scene,local,id,end,side):
            cycleProductTrunk(scene,local,end,side,belt,under,reach);
          if (!success) continue;
          let valid=true;
          for (const arm of scene.entities.filter(e=>e.kind==="arm")) {
            const prototype={...plan.entities[arm.name],name:arm.name};
            if (!arm.input) {
              if (!(prototype.filter_count>0)) valid=false;
              arm.itemFilter=arm.resource;
            }
            if (arm.pickupItems) {
              const input=sideInputs.find(s=>s.mixed && s.name===arm.pickupItems.left);
              const west=arm.pickup[0]>arm.x;
              arm.measured=mixedPickupRate(local,prototype,belt,input.mixed,west?"west":"east");
              arm.mirrorMeasured=mixedPickupRate(local,prototype,belt,input.mixed,west?"east":"west");
            }
            if (!arm.measured || !arm.mirrorMeasured ||
                Math.min(arm.measured.rate,arm.mirrorMeasured.rate)+flowTolerance<arm.rate) valid=false;
          }
          if (!valid) continue;
          const bounds=blockBounds(scene.entities);
          Object.assign(scene,{width:bounds.width,height:bounds.height,cycleRow:true,sharedBelt:undefined,
            ingredientPairs:sideInputs.filter(s=>s.mixed).map(s=>s.mixed.map(t=>t.name))});
          scene.warnings.push("Скорость рук у подземной ленты оценена по прямому участку.");
          setInserterResearchWarning(scene);
          scene.errors=validateScene(scene,plan);
          if (scene.errors.length) continue;
          yield scene;
          if (!--remaining) return;
        }
      }
    }
  }
}

// Двигаем целые горизонтальные сечения, сохраняя ссылки устьев. На каждом
// разрезе между машинами достраиваем только сквозные наземные дорожки.
function expandCycleRow(row,gap,every) {
  const machines=row.entities.filter(e=>e.kind==="machine").sort((a,b)=>a.y-b.y);
  const cuts=machines.slice(1).filter((m,i)=>every || i%2===0).map(m=>m.y);
  const offset=y=>gap*cuts.filter(c=>c<=y).length;
  const shift=({y})=>y+offset(y);
  const entities=[];
  const tiles=indexTiles(row.entities);
  for (const e of row.entities) {
    const n={...e,y:shift(e),position:{...e.position,y:shift(e.position)}};
    if (e.pair) n.pair=[e.pair[0],e.pair[1]+offset(e.pair[1])];
    for (const key of ["pickup","drop"]) if (e[key]) n[key]=[e[key][0],e[key][1]+offset(e.y)];
    entities.push(n);
    if (!cuts.includes(e.y) || e.kind!=="belt" || e.direction!==0) continue;
    const next=tiles.get(routeKey(e.x,e.y-1));
    if (next?.kind!=="belt" || next.resource!==e.resource) continue;
    const arms=row.entities.filter(a=>a.kind==="arm" && a.input && tileKey(a.pickup)===routeKey(e.x,e.y));
    const lanes={...e.lanes};
    for (const arm of arms) for (const side of beltSides) lanes[side]-=arm.pickupRates[side];
    for(let d=1;d<=gap;d++) entities.push({...n,y:n.y-d,position:{x:n.x,y:n.y-d},lanes:{...lanes}});
  }
  return {...row,entities,ports:row.ports.map(p=>({...p,y:shift(p)}))};
}

function cycleFluidTrunk(scene,plan,id,fluid,side) {
  const bare=rowWithStreams(plan,id,[fluid]);
  const model=buildOrientedColumn(bare,id,scene.direction,1).entities.find(e=>e.kind==="machine");
  const socket=model.fluidPorts?.[0];
  if (!socket || ![0,8].includes(socket.face)) return false;
  const under=plan.equipment("underground_pipe")[0],pipe=plan.equipment("pipe")[0];
  const bounds=blockBounds(scene.entities),x=side<0?bounds.left-2:bounds.right+2;
  const a=socket.x+side,b=x-side;
  if (!under || !pipe || Math.abs(b-a)>pipeReach(under)) return false;
  const add=(name,kind,x,y,props)=>appendProductTrack(scene,name,kind,x,y,{resource:fluid.name,...props});
  const taps=[];
  for (const machine of scene.entities.filter(e=>e.kind==="machine")) {
    const y=machine.y+socket.y-model.y;
    machine.fluidPorts=[{...socket,y}];
    add(pipe.name,"pipe",socket.x,y,{socketFace:socket.face});
    add(under.name,"underground",a,y,{direction:side>0?12:4,pair:[b,y]});
    add(under.name,"underground",b,y,{direction:side>0?4:12,pair:[a,y]});
    taps.push(y);
  }
  const {input,name}=fluid,y=input?bounds.bottom-1:bounds.top+1;
  for(let j=Math.min(y,...taps);j<=Math.max(y,...taps);j++) add(pipe.name,"pipe",x,j);
  const port={x,y,name,input,fluid:true};
  scene.ports.push(port);
  scene.lines.push({name,input,fluid:true,rate:scene.count*fluid.rate});
  attachTestEndpoints(plan,[port],(...args)=>appendProductTrack(scene,...args));
  return true;
}

function cycleProductTrunk(scene,plan,output,side,belt,under,reach) {
  const hands=plan.equipment("inserter").filter(a=>a.filter_count>0 &&
    !a.pickup_position[0] && !a.insert_position[0] && a.pickup_position[1]===-1 &&
    Math.round(a.insert_position[1])===1);
  const candidates=hands.map(arm=>({arm,rates:["east","west"].map(d=>measuredInserterRate(plan,arm,belt,output,d))}));
  const choice=candidates.find(o=>o.rates.every(s=>s && s.rate+flowTolerance>=output.rate));
  if (!choice) return false;
  const {arm,rates}=choice,{name,rate}=output;
  const bounds=blockBounds(scene.entities),x=side<0?bounds.left-2:bounds.right+2;
  const machines=scene.entities.filter(e=>e.kind==="machine").sort((a,b)=>b.y-a.y);
  const laneLimit=belt.speed*240,direction=side<0?12:4;
  const add=(x,y,lanes,props={})=>appendProductTrack(scene,props.type?under:belt.name,props.type?"beltTunnel":"belt",x,y,
    {resource:name,lanes:{...lanes},laneLimit,direction,...props});
  const trunk=emptyLanes(),y=bounds.top+2;
  for (let i=0;i<machines.length;i+=2) {
    const m=machines[i],py=m.y-2,px=m.x+Math.floor(m.w/2);
    const a=px+side,b=x-side;
    if (Math.abs(b-a)>reach || !machines[i+1]) return false;
    const lanes=emptyLanes();
    for (const sign of [1,-1]) {
      const armY=py+sign;
      const hand=appendProductTrack(scene,arm.name,"arm",px,armY,{input:false,resource:name,rate,
        direction:sign>0?8:0,pickup:[px,armY+sign],drop:[px,armY-sign*arm.insert_position[1]],
        measured:rates[0],mirrorMeasured:rates[1],endOutput:true});
      hand.dropLane=farLane(hand,{x:px,y:py,direction});
      lanes[hand.dropLane]+=rate;
    }
    add(px,py,lanes);
    add(a,py,lanes,{type:"input",pair:[b,py]});
    add(b,py,lanes,{type:"output",pair:[a,py]});
    const sideLoad=side<0?"right":"left";
    if (!i) Object.assign(trunk,lanes);
    else trunk[sideLoad]+=2*rate;
    // В месте слияния нельзя обрезать сквозную ленту при снятии стенда.
    const next=machines[i+2]?machines[i+2].y-2:y-1;
    for (let j=py;j>next;j--) add(x,j,trunk,{direction:0,...(i && j===py?{sideLoad}:{})});
  }
  const port={x,y,name,input:false,loader:scene.ports[0].loader};
  scene.ports.push(port);
  scene.lines.push({name,input:false,rate:rate*scene.count,lanes:trunk,laneLimit});
  attachTestEndpoints(plan,[port],(...args)=>appendProductTrack(scene,...args));
  return true;
}

// core/eda/edaHighRate.js
// Делим поток между параллельными лентами пропорционально числу
// манипуляторов. Одна непрерывная сторона принимает до h рук. У пары
// дорожек доступные места ограничены геометрией виджета и устьями.
function* highRateAssignments(streams,belt,loader,plan,arm,count,h,room=4) {
  if (!streams.length) {yield [];return}
  const [stream,...rest]=streams;
  const profile=side=>measuredInserterRate(plan,arm,belt,stream,side)?.rate || 0;
  const speed=Math.min(profile("west"),profile("east"));
  if (!speed) return;
  const capacity=Math.min(belt.speed*(stream.input?480:240),loader.speed*480);
  const required=Math.max(1,Math.ceil(stream.rate/speed-1e-10));
  if (required>2*h) return;
  // У каждой линии должна остаться хотя бы одна рука. Дополнительную
  // пробуем только когда иначе не хватает пропускной способности ленты.
  const minTracks=Math.max(1,Math.ceil(count*stream.rate/capacity-1e-10));
  const hands=Math.max(required,minTracks);
  function* split(left,parts,bound) {
    if (!parts) {if (!left) yield [];return}
    for (let n=Math.min(bound,left-parts+1);n>=Math.ceil(left/parts);n--) {
      const rate=stream.rate*n/hands;
      if (rate*count>capacity+flowTolerance) continue;
      for (const tail of split(left-n,parts-1,n)) yield [{...stream,rate,hands:n},...tail];
    }
  }
  for(let tracks=minTracks;tracks<=Math.min(hands,room-rest.length);tracks++) {
    for(const group of split(hands,tracks,h))
      for (const tail of highRateAssignments(rest,belt,loader,plan,arm,count,h,room-tracks))
        yield [...group,...tail];
  }
}

function highRateSlot(plan,belt,slot,h) {
  const {arm,stream,side,widget,widgetTrack}=slot;
  const measured=measuredInserterRate(plan,arm,belt,stream,side>0?"west":"east");
  const mirrorMeasured=measuredInserterRate(plan,arm,belt,stream,side>0?"east":"west");
  const hand=stream.rate/stream.hands;
  if (!measured || !mirrorMeasured || hand>Math.min(measured.rate,mirrorMeasured.rate)+flowTolerance) return;
  if (!widget) {
    const rows=Array.from({length:h},(_,i)=>i).sort((a,b)=>Math.abs(a-(h-1)/2)-Math.abs(b-(h-1)/2));
    return {...slot,measured,mirrorMeasured,rows:rows.slice(0,stream.hands)};
  }
  const path=widget.paths[widgetTrack];
  // Поворот доступен для забора с ленты, но не для выкладки поперёк
  // ленты. Приоритет у стандартного места захвата и прямых участков.
  const widgetTaps=[0,1].map(half=>path.filter((p,i)=>p.dx===0 &&
      Math.floor(p.dy/h)===half && (p.direction===0 || stream.input && path[i-1]?.direction===0))
    .sort((a,b)=>Number(b.dy===widget.taps[widgetTrack][half])-Number(a.dy===widget.taps[widgetTrack][half]) ||
      Number(a.direction!==0)-Number(b.direction!==0))
    .slice(0,stream.hands).map(p=>p.dy));
  if (widgetTaps.some(t=>t.length!==stream.hands)) return;
  return {...slot,measured,mirrorMeasured,widgetTaps};
}

function buildShortHighRateRow(plan,id,count) {
  const next=edaHighRateRows(plan,id,1,count).next();
  if (next.done) throw new RowGeometryConflict("Нет подключения параллельных лент укороченного ряда: "+id);
  return next.value;
}

function* edaHighRateRows(plan,id,limit=2,requestedCount) {
  if (!plan.eda || !scenarioEnabled(plan,"side-belts-widget")) return;
  const local=scenarioRowPlan(plan,id),r=local.recipes.get(id),{w,h}=r.machine.size;
  const count=requestedCount ?? Math.ceil(r.machines/r.lanes);
  const widget=plan.widgets?.sideBelts || pairedSideTracks;
  if (widget.pitch!==2*h || !r.streams.length || r.streams.length>4 ||
      r.streams.some(s=>s.fluid) || r.streams.filter(s=>!s.input).length!==1) return;
  const first=key=>local.equipment(key)[0],belt=first("belt");
  const name=belt?.family?.find(n=>plan.entities[n]?.category==="loader-1x1");
  if (!name) return;
  const loader=[name,plan.entities[name]],keys=new Set();
  for (const arm of plan.equipment("inserter")) {
    for (const streams of highRateAssignments(r.streams,belt,loader[1],local,arm,count,h)) {
      for (const assignment of widgetSideAssignments(streams,w,h,[arm],widget)) {
        const slots=assignment.map(slot=>highRateSlot(local,belt,slot,h));
        if (slots.some(s=>!s)) continue;
        let row;
        try {
          row=assembleAssignedColumn({plan:local,recipe:id,recipeData:r,w,h,first,belt,loader,speed:belt.speed*480,
            count,desired:count,direction:0,clearance:0,fluidLines:[],dirs:routeDirs,tile:n=>Math.floor(n+.5)},slots);
        } catch (error) {
          if (error instanceof RowGeometryConflict) continue;
          throw error;
        }
        if (row.errors.length) continue;
        const key=layoutKey(row);
        if (keys.has(key)) continue;
        keys.add(key);
        row.highRate=true;
        row.warnings.push("Скорость рук на поворотах и подземных лентах оценена по прямому участку.");
        yield row;
        if (keys.size>=limit) return;
      }
    }
  }
}

// core/eda/edaRouting.js
// При плотной подаче в зеркальные ряды две ленты каждого ресурса
// должны начинаться рядом. Ищем положение групп одновременно с путями.
function* edaInputChannels(plan,layout) {
  if (layout.blocks.length!==1 || layout.reservations?.length || layout.backbone ||
      layout.ports.some(p=>p.fluid || portOutward(p)!==(p.input?8:0))) return;
  const inputs=layout.ports.filter(p=>p.input),outputs=layout.ports.filter(p=>!p.input);
  const names=new Set(inputs.map(p=>p.name));
  if (!names.size || inputs.length===names.size || outputs.some(p=>names.has(p.name)) ||
      inputs.some(p=>inputs.filter(q=>q.name===p.name).length>2)) return;
  // В тесном канале оставляем ряд для входных разделителей. Общий
  // торцевой выход освобождает место без переноса машин или рук.
  const joined=joinEdaEndOutputs(plan,layout,outputs);
  if (joined) yield* fitEdaChannel(plan,joined,inputs,true);
  yield* fitEdaChannel(plan,layout,inputs,false);
}

function* fitEdaChannel(plan,layout,inputs,joined) {
  const bounds=blockBounds(layout.entities);
  const machines=layout.entities.reduce((sum,e)=>sum+(e.kind==="machine"?e.w*e.h:0),0);
  const top=bounds.top-(joined?2:3),maxBottom=top+Math.floor(machines*20/bounds.width)-1-Number(joined);
  const depth=Math.min(inputs.length+2,maxBottom-bounds.bottom-2);
  if (depth<2 || inputs.length>bounds.width) return;
  const belt=plan.equipment("belt")[0],tiles=indexTiles(layout.entities);
  const underBelt=belt.family?.find(n=>plan.entities[n]?.category==="underground-belt");
  const requests=inputs.map(p=>({name:p.name,finish:{x:p.x,y:p.y+1}}));
  // Сначала совмещаем хотя бы один ввод группы с его портом. После
  // установки окончаний повторяем проверку с реальными препятствиями.
  for (let h=depth;h>=Math.max(2,depth-2);h--) {
    const channel={positions:new Map(),top,bottom:bounds.bottom+2+h,left:bounds.left,right:bounds.right};
    if (!routeEdaChannel(requests,channel,{belt,plan,tiles,underBelt,tunnels:new Set()})) continue;
    try {
      const result=routePackedFactory(plan,layout,false,undefined,{channel,margin:0});
      if (result.errors.length) continue;
      result.edaRouting={gap:0,iteration:depth-h,history:0};
      workingStages.set(result,layout);
      yield result;
      return;
    } catch(e) {
      if (!(e instanceof FactoryRouteConflict)) throw e;
    }
  }
}

// Канал пересекает параллельные вертикали на одном поперечном участке.
// Поиск выбирает уровень поворота и типы переходов совместно для всех
// линий. Захватываются тайлы устьев и подземные отрезки по каждой оси.
function routeEdaChannel(queue,channel,context) {
  const {belt,underBelt,plan,tiles,tunnels,add}=context;
  const reach=plan.entities[underBelt]?.max_distance || 0;
  function options(edge) {
    const a=edge.start,b=edge.finish,result=[];
    if (a.y<b.y) return result;
    const dx=Math.sign(b.x-a.x);
    const row=(x,y,d)=>({x,y,direction:d});
    for (let turn=a.y;turn>=b.y;turn--) {
      const parts=[[],[],[]];
      for (let y=a.y;y>turn;y--) parts[0].push(row(a.x,y,0));
      for (let x=a.x;x!==b.x;x+=dx) parts[1].push(row(x,turn,dx>0?4:12));
      for (let y=turn;y>=b.y;y--) parts[2].push(row(b.x,y,0));
      if (!dx) parts.splice(0,3,parts.flat());
      const variants=parts.map((path,i)=>{
        const choices=[path];
        const first=i===0?0:1,last=path.length-1;
        if (last-first>=2 && reach>=2) {
          const span=Math.min(last-first,reach);
          for(let j=first;j+span<=last;j++){
            const a=path[j],b=path[j+span];
            choices.unshift([...path.slice(0,j),{...a,pair:[b.x,b.y],type:"input"},
              {...b,pair:[a.x,a.y],type:"output"},...path.slice(j+span+1)]);
          }
          if (last-first>reach+2) for (let j=first+2;j<=first+reach && j+3<=last;j++) {
            if (last-j-1>reach) continue;
            const a=path[first],b=path[j],c=path[j+1],d=path[last];
            choices.unshift([...path.slice(0,first),{...a,pair:[b.x,b.y],type:"input"},
              {...b,pair:[a.x,a.y],type:"output"},{...c,pair:[d.x,d.y],type:"input"},
              {...d,pair:[c.x,c.y],type:"output"}]);
          }
        }
        return choices;
      });
      function join(i,path) {
        if (i<variants.length) {
          for (const part of variants[i]) join(i+1,path.concat(part));
          return;
        }
        const keys=[];
        for (const p of path) {
          const k=routeKey(p.x,p.y);
          if (tiles.has(k) || p.x<channel.left || p.x>channel.right) return;
          keys.push(k);
          if (p.type!=="input") continue;
          const [dx,dy]=routeDirs[p.direction/4];
          for (let x=p.x,y=p.y;;x+=dx,y+=dy) {
            const key=[underBelt,!!dx,x,y].join();
            if (tunnels.has(key)) return;
            keys.push(key);
            if (x===p.pair[0] && y===p.pair[1]) break;
          }
        }
        result.push({path,keys});
      }
      join(0,[]);
      if (!dx) break;
    }
    return result;
  }
  const taken=new Set(),chosen=new Map();
  if (!add) {
    const inputs=queue.filter(e=>!e.from);
    const banks=new Map();
    for (const e of inputs) {
      if (!banks.has(e.name)) banks.set(e.name,[]);
      banks.get(e.name).push(e);
    }
    // Наименьший из свободных проходов определяет, какой ввод
    // распределять следующим. Для ускорения сравниваем маски занятости.
    const bits=new Map();
    const mask=key=>{
      if (!bits.has(key)) bits.set(key,1n<<BigInt(bits.size));
      return bits.get(key);
    };
    const goals=inputs.reduce((v,e)=>v|mask(routeKey(e.finish.x,e.finish.y)),0n);
    const positions=[];
    for (const [name,bank] of banks) {
      bank.sort((a,b)=>a.finish.x-b.finish.x);
      const list=[];
      for(let x=channel.left;x+bank.length-1<=channel.right;x++) {
        const shift=Math.min(...bank.map((e,i)=>Math.abs(e.finish.x-x-i)));
        if (shift) continue;
        const sets=bank.map((e,i)=>{
          const own=mask(routeKey(e.finish.x,e.finish.y));
          const start={x:x+i,y:channel.bottom-2};
          const choices=[];
          for (const o of options({start,finish:e.finish})) {
            const occupied=o.keys.reduce((m,k)=>m|mask(k),0n);
            if ((occupied&goals)!==own) continue;
            choices.push(occupied);
          }
          return choices;
        });
        function pair(i,occupied) {
          if (i===sets.length) {
            list.push({x,occupied});
            return;
          }
          for (const used of sets[i]) if (!(used&occupied)) pair(i+1,occupied|used);
        }
        pair(0,0n);
      }
      positions.push({name,list});
    }
    let steps=20000;
    function assign(todo) {
      if (!todo.length) return true;
      const [b,...rest]=todo.sort((a,b)=>a.list.length-b.list.length);
      for (const branch of b.list) {
        if (--steps<0) return false;
        const next=[];
        for (const q of rest) {
          const list=q.list.filter(o=>!(o.occupied&branch.occupied));
          if (!list.length) break;
          next.push({name:q.name,list});
        }
        if (next.length===rest.length && assign(next)) {
          channel.positions.set(b.name,branch.x);
          return true;
        }
      }
      return false;
    }
    if (!assign(positions)) return false;
    return true;
  }
  let budget=3000;
  function search(todo) {
    if (!todo.length) return true;
    if (--budget<=0) return false;
    const [next,...rest]=todo.sort((a,b)=>a.options.length-b.options.length);
    for (const o of next.options) {
      for (const k of o.keys) taken.add(k);
      const reduced=rest.map(r=>({edge:r.edge,options:r.options.filter(v=>!v.keys.some(k=>taken.has(k)))}));
      if (reduced.every(r=>r.options.length) && search(reduced)) {
        chosen.set(next.edge,o);
        return true;
      }
      for (const k of o.keys) taken.delete(k);
      if (budget<=0) break;
    }
    return false;
  }
  if (!search(queue.map(edge=>({edge,options:options(edge)}))))
    throw new FactoryRouteConflict("Нет совместной разводки параллельных портов.",[]);
  for (const [edge,{path}] of chosen) {
    edge.path=path.map(p=>[p.x,p.y]);
    for (const {x,y,...segment} of path)
      add(segment.pair?underBelt:belt.name,segment.pair?"beltTunnel":"belt",x,y,
        {...segment,resource:edge.name,lanes:edge.lanes,laneLimit:belt.speed*240});
  }
}

// core/eda/globalRouting.js
// Границы прямоугольников сжимаем в сетку. Ширина прохода измеряется
// поперёк движения. Обе стороны одной границы расходуют общую ёмкость.
function globalChannelPlan(blocks,requests,bounds,rounds=15) {
  const {left,right,top,bottom}=bounds;
  const coordinates=(axis,size,min,max)=>[...new Set([min,max+1,...blocks.flatMap(b=>
    [b[axis],b[axis]+b[size]]).filter(n=>n>min && n<=max)])].sort((a,b)=>a-b);
  const xs=coordinates("x","w",left,right),ys=coordinates("y","h",top,bottom);
  const grid=[],links=[];
  const empty=()=>({paths:requests.map(()=>[]),overflow:0,unrouted:requests.length,iterations:0,cut:null});
  if (!requests.length || (xs.length-1)*(ys.length-1)>4096) return empty();
  function connect(a,b,axis,lo,hi,length) {
    if (!b) return;
    const link={axis,lo,hi,length,capacity:Math.max(1,hi-lo),load:0,history:0};
    links.push(link);
    a.edges.push({to:b,link});
    b.edges.push({to:a,link});
  }
  for (let j=0;j<ys.length-1;j++) {
    const row=[];
    grid.push(row);
    for (let i=0;i<xs.length-1;i++) {
      const x=xs[i],y=ys[j];
      if (blocks.some(b=>x>=b.x && x<b.x+b.w && y>=b.y && y<b.y+b.h)) continue;
      const cell={rect:{left:x,right:xs[i+1]-1,top:y,bottom:ys[j+1]-1},edges:[]};
      row[i]=cell;
      // Удвоенное расстояние между центрами соседних ячеек.
      connect(cell,row[i-1],"y",y,ys[j+1]-1,xs[i+1]-xs[i-1]);
      connect(cell,grid[j-1]?.[i],"x",x,xs[i+1]-1,ys[j+1]-ys[j-1]);
    }
  }
  function locate({x,y}) {
    if (x<left || x>right || y<top || y>bottom) return;
    return grid[ys.findIndex(v=>v>y)-1][xs.findIndex(v=>v>x)-1];
  }
  const nets=requests.map(({start,finish,width=1})=>{
    const source=locate(start),target=locate(finish);
    // Внутри одной длинной ячейки нет пересечения границы, но встречные
    // ленты всё равно занимают её поперечное сечение.
    let local;
    if (source && source===target && (start.x!==finish.x || start.y!==finish.y)) {
      const horizontal=Math.abs(start.x-finish.x)>=Math.abs(start.y-finish.y);
      const axis=horizontal?"y":"x",r=source.rect;
      if (!source[axis]) {
        const lo=horizontal?r.top:r.left,hi=horizontal?r.bottom:r.right;
        source[axis]={axis,lo,hi,capacity:Math.max(1,hi-lo),load:0,history:0};
        links.push(source[axis]);
      }
      local=source[axis];
    }
    return {source,target,width,local,used:[],path:[]};
  });
  // Очередь Дейкстры. Порядок обхода и выбора при равных ценах фиксирован.
  function route(net) {
    const {source,target,width}=net;
    if (!source || !target) return;
    if (source===target) {
      net.path=[source.rect];
      if (net.local) {net.used=[net.local];net.local.load+=width}
      return;
    }
    const dist=new Map([[source,0]]),prev=new Map(),heap=[{cell:source,cost:0}];
    while (heap.length) {
      const {cell,cost}=heap[0],last=heap.pop();
      if (cell===target) break;
      if (heap.length) {
        let i=0;
        while (2*i+1<heap.length) {
          let k=2*i+1;
          if (heap[k+1]?.cost<heap[k].cost) k++;
          if (last.cost<=heap[k].cost) break;
          heap[i]=heap[k];i=k;
        }
        heap[i]=last;
      }
      if (cost!==dist.get(cell)) continue;
      for (const {to,link} of cell.edges) {
        const excess=Math.max(0,link.load+width-link.capacity);
        const next=cost+link.length*(1+link.history)*(1+4*excess);
        if ((dist.get(to)??Infinity)<=next) continue;
        prev.set(to,{cell,link});dist.set(to,next);
        let i=heap.length;
        while (i && heap[(i-1)>>1].cost>next) {
          heap[i]=heap[(i-1)>>1];i=(i-1)>>1;
        }
        heap[i]={cell:to,cost:next};
      }
    }
    net.used=[];net.path=[];
    if (!prev.has(target)) return;
    for (let v=target;v!==source;) {
      const {cell,link}=prev.get(v);
      net.used.push(link);link.load+=width;
      net.path.push(v.rect);v=cell;
    }
    net.path.push(source.rect);net.path.reverse();
  }
  let best;
  for (let i=1;i<=Math.max(1,rounds);i++) {
    for (const net of nets) {
      for (const link of net.used) link.load-=net.width;
      route(net);
    }
    let overflow=0,cut=null;
    for (const link of links) {
      const deficit=link.load-link.capacity;
      if (deficit<=0) continue;
      link.history+=deficit;overflow+=deficit;
      if (cut && cut.delta>=deficit+2) continue;
      const {axis,hi}=link,at=hi+1,size=axis==="x"?"w":"h";
      if (blocks.some(b=>b[axis]>=at) && blocks.some(b=>b[axis]+b[size]<=at) &&
          !blocks.some(b=>b[axis]<at && b[axis]+b[size]>at))
        cut={axis,at,delta:deficit+2};
    }
    if (!best || overflow<best.overflow)
      best={paths:nets.map(n=>n.path),unrouted:nets.filter(n=>!n.path.length).length,overflow,cut};
    best.iterations=i;
    if (!overflow || nets.every(n=>n.source===n.target)) break;
  }
  return best;
}

// Разрез не проходит через блок. Все зависимые координаты сдвигаются
// штатным переносом блока, маяки после изменения геометрии строятся заново.
function elasticLayout(plan,scene,cut) {
  if (!cut || scene.backbone || scene.reservations?.length || scene.packingOptions?.direct ||
      scene.entities.some(e=>e.direct) || cut.axis==="x" && scene.packingOptions?.alignRows) return;
  const {axis,at,delta}=cut,size=axis==="x"?"w":"h";
  if (!["x","y"].includes(axis) || !Number.isSafeInteger(at) || !Number.isSafeInteger(delta) || delta<=0 ||
      !scene.blocks.some(b=>b[axis]>=at) || !scene.blocks.some(b=>b[axis]<at) ||
      scene.blocks.some(b=>b[axis]<at && b[axis]+b[size]>at)) return;
  const blocks=[],entities=[],ports=[],lines=[];
  for (const entry of workingBlocks(scene)) {
    const {id,level,bounds:b}=entry;
    const x=b.left+(axis==="x" && b.left>=at?delta:0);
    const y=b.top+(axis==="y" && b.top>=at?delta:0);
    const moved=translateBlock(entry,x,y);
    blocks.push({id,level,x,y,w:b.width,h:b.height});
    entities.push(...moved.entities);ports.push(...moved.ports);
    lines.push(...entry.scene.lines.map(l=>({...l})));
  }
  if (ports.length!==scene.ports.length || lines.length!==scene.lines.length ||
      entities.length!==scene.entities.filter(e=>e.kind!=="beacon").length || validateAreaLimit({entities})) return;
  const beacons=placeBeacons(plan,entities);
  if (!beacons) return;
  entities.push(...beacons);
  if (validateAreaLimit({entities})) return;
  const {width,height}=blockBounds(entities);
  return {...scene,blocks,entities,ports,lines,width,height,beacons:beacons.length};
}

// Рабочая точка короткой подводки бывает внутри габаритов блока.
// Если у всей группы нет прохода, уточняем границу по машинам.
// Не смешиваем нагрузки двух разных графов. Это только подсказка
// для поиска, все реальные препятствия и пары проверяются на сетке.
function channelGuides(layout,requests,bounds,rounds) {
  const graph=globalChannelPlan(layout.blocks,requests,bounds,rounds);
  if (!graph.unrouted || graph.unrouted<requests.length || !graph.iterations) return graph;
  const envelopes=layout.blocks.map(block=>{
    const machines=layout.entities.filter(e=>e.block===block.id && e.kind==="machine");
    if (!machines.length) return block;
    const b=blockBounds(machines);
    return {...block,x:b.left,y:b.top,w:b.width,h:b.height};
  });
  const extra=globalChannelPlan(envelopes,requests,bounds,rounds);
  // Адрес разреза уточняем по целому блоку, включая его обвязку.
  if (extra.cut) {
    const {axis,at}=extra.cut;
    const coords=layout.blocks.filter((_,i)=>envelopes[i][axis]>=at).map(b=>b[axis]);
    extra.cut=coords.length?{...extra.cut,at:Math.min(...coords)}:null;
  }
  return extra;
}

// В очереди уже по одному ребру на физическую ленту после развилок.
// Сначала короткие связи широких групп, затем одиночные линии.
function routeGlobalBelts(queue,state,context,bounds) {
  const counts=new Map(),distance=e=>Math.abs(e.start.x-e.finish.x)+Math.abs(e.start.y-e.finish.y);
  for (const edge of queue) counts.set(edge.name,(counts.get(edge.name)||0)+1);
  queue.sort((a,b)=>counts.get(b.name)-counts.get(a.name) || distance(a)-distance(b));
  const graph=channelGuides(context.layout,queue,bounds);
  const guides=new Map(queue.map((edge,i)=>[edge,graph.paths[i]]));
  state.cut=graph.cut;
  Object.assign(state.stats,{iterations:graph.iterations,overflow:graph.overflow,unrouted:graph.unrouted});
  const add=context.add;
  context.owners=new WeakMap();
  function draw(edge) {
    const guide=guides.get(edge);
    context.blockers=new Map();
    context.add=(...args)=>{
      const entity=add(...args);
      context.owners.set(entity,edge);
      return entity;
    };
    if (guide.length) {
      // Один тайл по краю оставляет место для поворота. Если оценка
      // оказалась слишком узкой, повторяем поиск на всей доступной сетке.
      context.corridor=(x,y)=>guide.some(r=>x>=r.left-1 && x<=r.right+1 && y>=r.top-1 && y<=r.bottom+1);
      try {
        traceRoute(edge,bounds,context);
        state.stats.guided++;
        return;
      } catch (error) {
        if (!(error instanceof FactoryRouteConflict)) throw error;
      } finally {
        context.corridor=undefined;
      }
    }
    state.stats.unrestricted++;
    traceRoute(edge,bounds,context);
  }
  for (const edge of queue) {
    state.obstacle=edge.finish;
    try {draw(edge)}
    catch (error) {
      if (!(error instanceof FactoryRouteConflict) || state.stats.repairs>=2) throw error;
      const blockers=[...context.blockers].sort((a,b)=>b[1]-a[1]).slice(0,2).map(([e])=>e);
      if (!blockers.length) throw error;
      state.stats.repairs++;
      context.removeRoutes(new Set(blockers));
      for (const e of blockers) {
        for (const p of [e.start,e.finish]) context.reserved.add(routeKey(p.x,p.y));
        delete e.path;
      }
      // При повторном отказе целиком отбрасывается пробная сцена.
      draw(edge);
      for (const e of blockers) {
        state.obstacle=e.finish;
        draw(e);
      }
    }
  }
  context.add=add;
  state.obstacle=undefined;
}

// Если не поместился поворот или разделитель, ищем ближайшую границу
// блоков. Фиксированные оси, занятые разрезы и лимит проверяет elasticLayout.
function microExpansion(plan,layout,point) {
  if (!point) return;
  const choices=[];
  for (const axis of ["x","y"]) {
    for (const at of new Set(layout.blocks.map(b=>b[axis]))) {
      const before=layout.blocks.filter(b=>b[axis]<at);
      if (!before.length) continue;
      const lo=Math.max(...before.map(b=>b[axis]+(axis==="x"?b.w:b.h)));
      if (lo>at) continue;
      choices.push({axis,at,delta:2,distance:Math.max(0,lo-point[axis],point[axis]-at)});
    }
  }
  for (const cut of choices.sort((a,b)=>a.distance-b.distance)) {
    const moved=elasticLayout(plan,layout,cut);
    if (moved) return {moved,cut};
  }
}

function* globalFactoryRoutes({plan,previous,network,limit}) {
  let layout=workingLayout(previous,plan),last;
  const cuts=[];
  // Явно выбранную компоновку автоматически не раздвигаем.
  const passes=network?Math.min(4,limit+1):0;
  for (let pass=0;pass<=passes;pass++) {
    const state={global:true,margin:1,stats:{guided:0,unrestricted:0,repairs:0}};
    try {
      const result=routePackedFactory(plan,layout,false,undefined,state);
      if (result.errors.length) throw new FactoryRouteConflict(result.errors[0],[]);
      result.edaRouting={...state.stats,cuts,expansions:cuts.length};
      workingStages.set(result,layout);
      yield result;
      return;
    } catch (error) {
      if (!(error instanceof FactoryRouteConflict) || error.fixedPorts) throw error;
      last=error;
    }
    if (pass===passes) break;
    const expanded=elasticLayout(plan,layout,state.cut);
    const next=expanded?{moved:expanded,cut:state.cut}:microExpansion(plan,layout,state.obstacle);
    if (!next) break;
    const {axis,at,delta}=next.cut;
    cuts.push({axis,at,delta});
    layout=next.moved;
  }
  throw last;
}

// core/eda/edaTerminals.js
// Две торцевые руки одного блока могут выкладывать к середине ряда.
// Обе ленты загружают общий выход сбоку, каждая на свою полосу.
function joinEdaEndOutputs(plan,layout,outputs) {
  if (outputs.length!==2 || outputs[0].name!==outputs[1].name ||
      outputs[0].loader!==outputs[1].loader || !scenarioEnabled(plan,"lane-shift")) return;
  const {name,loader,block}=outputs[0],y=blockBounds(layout.entities).top;
  if (outputs.some(p=>p.y!==y || p.block!==block)) return;
  const belt=plan.equipment("belt")[0],limit=Math.min(belt.speed,plan.entities[loader].speed)*240;
  const arms=layout.entities.filter(e=>e.endOutput && e.resource===name && e.block===block).sort((a,b)=>a.x-b.x);
  if (arms.length!==2 || arms[1].x-arms[0].x<2 ||
      arms.some(a=>a.rate>limit+flowTolerance || !a.drop || tileKey(a.drop)!==routeKey(a.x,y))) return;
  const old=layout.entities.filter(e=>e.kind==="belt" && e.block===block && e.resource===name);
  if (old.length!==4 || old.some(e=>e.y!==y)) return;
  const mid=Math.floor((arms[0].x+arms[1].x)/2);
  const scene={...layout,entities:layout.entities.filter(e=>!old.includes(e) && !arms.includes(e)),
    lines:layout.lines.filter((_,i)=>layout.ports[i].input),ports:layout.ports.filter(p=>p.input)};
  const lanes=emptyLanes();
  for (const arm of arms) {
    const dx=Math.sign(mid-arm.x),direction=dx>0?4:12;
    const dropLane=farLane(arm,{x:arm.x,y,direction});
    scene.entities.push({...arm,dropLane});
    lanes[dx>0?"left":"right"]=arm.rate;
    for (let x=arm.x;x!==mid;x+=dx)
      appendProductTrack(scene,belt.name,"belt",x,y,{block,resource:name,direction,
        laneLimit:limit,lanes:{...emptyLanes(),[dropLane]:arm.rate}});
  }
  appendProductTrack(scene,belt.name,"belt",mid,y,{block,resource:name,direction:0,lanes,laneLimit:limit});
  const columns=outputs.flatMap(p=>p.columns);
  scene.ports.push({block,x:mid,y,input:false,name,loader,columns});
  scene.lines.push({block,input:false,name,rate:lanes.left+lanes.right,lanes,laneLimit:limit,columns});
  if (!validateScene(scene,plan).length) return scene;
}

// Колонки идут от блоков к периметру. Для ввода готовые пути читаются
// в обратном порядке. Разделитель переносит поток только в той же полосе.
function packEdaBelts(columns,limit,allowShift=false) {
  const load=column=>column.parts.reduce((sum,p)=>{
    for (const side of beltSides) sum[side]+=p.lanes[side];
    return sum;
  },emptyLanes());
  const total=load({parts:columns.flatMap(c=>c.parts)});
  const needed=()=>Math.max(...beltSides.map(side=>Math.ceil((total[side]-flowTolerance)/limit)));
  const minimum=Math.ceil((total.left+total.right-flowTolerance)/(2*limit));
  if (minimum>=columns.length) return [];
  const rows=[];
  // Если руки нескольких рядов выкладывают на одну сторону, подаём
  // соседнюю ленту сбоку на свободную полосу. Прямой вход сохраняется.
  if (allowShift && needed()>minimum) {
    const from=total.left>total.right?"left":"right",to=from==="left"?"right":"left";
    for (let i=0;i+1<columns.length && needed()>minimum;i++) {
      const a=columns[from==="left"?i+1:i],b=columns[from==="left"?i:i+1];
      const rate=load(a);
      if (rate[to] || !rate[from] || load(b)[to]+rate[from]>limit+flowTolerance ||
          total[to]+rate[from]>minimum*limit+flowTolerance) continue;
      total[from]-=rate[from];total[to]+=rate[from];
      (rows[0]??=[]).push({x:a.x,turn:to==="right"?12:4});
      for (const p of b.parts) p.path.push([b.x,0]);
      for (const p of a.parts) {
        p.path.push([a.x,0],[b.x,0]);
        p.originalSide=from;
        p.lanes={...emptyLanes(),[to]:p.lanes[from]};
        b.parts.push(p);
      }
      a.parts=[];
      a.depth=b.depth=1;
      i++;
    }
  }
  const count=needed();
  if (count>=columns.length) return rows;
  function transfer(a,b) {
    const used=load(b),stay=[],move=[];
    for (const part of a.parts) {
      const left=emptyLanes(),taken=emptyLanes();
      for (const side of beltSides) {
        const room=Math.max(0,limit-used[side]),rate=part.lanes[side];
        taken[side]=rate<=room+flowTolerance?rate:room;
        left[side]=rate-taken[side];
        used[side]+=taken[side];
      }
      if (left.left+left.right>0) stay.push({...part,lanes:left});
      if (taken.left+taken.right>0) move.push({...part,lanes:taken});
    }
    if (!move.length) return;
    const row=Math.max(a.depth,b.depth);
    (rows[row]??=[]).push({x:Math.min(a.x,b.x)});
    for (const c of [a,b]) {
      for (const p of c.parts) for (let i=c.depth;i<=row;i++) p.path.push([c.x,i]);
      c.depth=row+1;
    }
    for (const p of move) p.path=[...p.path,[b.x,row]];
    a.parts=stay;
    b.parts.push(...move);
  }
  // Встречные каскады с краёв не мешают друг другу. При нескольких
  // загрузчиках заполняем их по очереди, деля пограничную ветвь при нужде.
  const center=Math.floor(columns.length/2);
  const fits=group=>Object.values(load({parts:group.flatMap(c=>c.parts)})).every(v=>v<=limit+flowTolerance);
  if (count===1 || count===2 && fits(columns.slice(0,center)) && fits(columns.slice(center))) {
    for (let i=0;i<center-1;i++) transfer(columns[i],columns[i+1]);
    for (let i=columns.length-1;i>center;i--) transfer(columns[i],columns[i-1]);
    if (count===1) transfer(columns[center-1],columns[center]);
  } else {
    for (let j=0;j<count;j++)
      for (let i=columns.length-1;i>j;i--) transfer(columns[i],columns[i-1]);
  }
  return rows;
}

function consolidateEdaSide(plan,scene,input) {
  const kind=input?"source":"sink",step=input?1:-1,side=input?"bottom":"top";
  const anchor=input?"startAnchor":"finishAnchor",end=input?"start":"finish";
  const belt=plan.equipment("belt")[0];
  const splitter=belt?.family?.find(n=>plan.entities[n]?.category==="splitter");
  const size=plan.entities[splitter]?.size;
  if (size?.w!==2 || size.h!==1) return scene;
  const terminals=scene.entities.filter(e=>e.kind===kind).sort((a,b)=>a.x-b.x);
  const edge=terminals[0]?.y;
  const tiles=indexTiles(scene.entities),columns=new Map(),banks=[];
  for (const terminal of terminals) {
    if (terminal.fluid) continue;
    const x=terminal.x,loader=tiles.get(routeKey(x,edge-step));
    const column={x,terminal,loader,parts:[],depth:0};
    columns.set(x,column);
    const last=banks.at(-1)?.at(-1);
    if (!last || last.x+1!==x || last.terminal.resource!==terminal.resource ||
        last.loader.name!==loader.name) banks.push([]);
    banks.at(-1).push(column);
  }
  if (!banks.some(bank=>bank.length>1)) return scene;
  const routes=[],fluids=[];
  for (const original of scene.routes) {
    if (input?original.from:original.to) {routes.push(original);continue}
    const route=routeAnchors(original);
    if (route.fluid) fluids.push(route);
    else columns.get(route[anchor].x).parts.push({route,lanes:route.lanes,path:[]});
  }
  const rows=[];
  for (const bank of banks) {
    if (bank.length<2) continue;
    const limit=240*Math.min(belt.speed,plan.entities[bank[0].loader.name].speed);
    const shift=!input && scenarioEnabled(plan,"lane-shift");
    for (const [i,parts] of packEdaBelts(bank,limit,shift).entries())
      (rows[i]??=[]).push(...parts);
  }
  if (!rows.length) return scene;
  const depth=rows.length,outer=edge+step*depth,y=i=>edge+step*(i-1);
  const removed=new Set([...terminals,...Array.from(columns.values(),c=>c.loader)]);
  const entities=scene.entities.filter(e=>!removed.has(e));
  const add=(name,kind,x,y,props)=>{
    const w=props.w || 1;
    entities.push({kind,name,x,y,w,h:1,position:{x:x+(w-1)/2,y},routed:true,...props});
  };
  const tracks=new Map(),turns=new Map();
  for (const [i,row] of rows.entries()) for (const {x,turn} of row) {
    if (turn) {turns.set(routeKey(x,i),turn);continue}
    add(splitter,"splitter",x,y(i),{w:2,direction:0,resource:columns.get(x).terminal.resource});
    for (const col of [x,x+1]) tracks.set(routeKey(col,i),null);
  }
  function extend(route,path,x,lanes) {
    if (input) path.reverse();
    const [u,v]=input?path[0]:path.at(-1);
    routes.push({...route,[anchor]:{x,y:outer-(lanes?step:0)},[end]:{x:u,y:v},
      path:input?path.concat(route.path):route.path.concat(path),
      ...(lanes?{lanes,rate:lanes.left+lanes.right}:{})});
  }
  for (const {x,depth:start,parts,terminal,loader} of columns.values()) {
    if (!parts.length) continue;
    attachTestEndpoints(plan,[{x,y:outer-step*2,input,name:terminal.resource,loader:loader.name}],add);
    for (const {route,path,lanes,originalSide} of parts) {
      const initial=originalSide?{...emptyLanes(),[originalSide]:lanes.left+lanes.right}:lanes;
      for (let i=start;i<depth;i++) path.push([x,i]);
      for (const [col,i] of path) {
        const key=routeKey(col,i);
        if (tracks.get(key)===null) continue;
        if (!tracks.has(key)) tracks.set(key,emptyLanes());
        const load=turns.has(key)?initial:lanes;
        for (const side of beltSides) tracks.get(key)[side]+=load[side];
      }
      extend(route,path.map(([col,i])=>[col,y(i)]),x,initial);
    }
  }
  for (const [key,lanes] of tracks) if (lanes) {
    const [x,i]=key.split(",").map(Number);
    add(belt.name,"belt",x,y(i),{direction:turns.get(key) || 0,lanes,laneLimit:belt.speed*240,resource:columns.get(x).terminal.resource});
  }
  // Общую трубу продлеваем один раз, независимо от числа её потребителей.
  for (const {x,resource,fluid} of terminals) if (fluid) {
    for (let i=0;i<depth;i++) add(plan.equipment("pipe")[0].name,"pipe",x,edge+i*step,{resource});
    attachTestEndpoints(plan,[{x,y:outer-step,input,name:resource,fluid}],add);
  }
  for (const route of fluids) {
    const {x}=route[anchor];
    extend(route,Array.from({length:depth},(_,i)=>[x,edge+i*step]),x);
  }
  const trial={...scene,entities,routes,height:scene.height+depth,perimeter:{...scene.perimeter,[side]:outer}};
  if (validateScene(trial,plan).length) return scene;
  const compact=compactFactoryScene(trial,plan).scene;
  return validateAreaLimit(compact)?scene:compact;
}

function consolidateEdaTerminals(plan,scene) {
  for (const input of [true,false]) scene=consolidateEdaSide(plan,scene,input);
  return scene;
}

// core/layout/doubleMix.js
// «Две ленты в две смешанные». Начало координат — левый выход.
// Нулевой вход питает нижний разделитель, первый проходит под узлом.
// Один и тот же шаблон используется при чтении каталога и при сборке без него.
const doubleMixParts=[
  // dx, dy, тип, направление, вход, конец подземного участка
  [0,2,"belt",0,0], [0,1,"splitter",0,0],
  [1,2,"beltTunnel",0,1,"input"], [1,-2,"beltTunnel",0,1,"output"],
  [1,-3,"belt",12,1], [0,-3,"belt",8,1], [0,-2,"belt",8,1], [0,-1,"splitter",8,1],
  [0,0,"belt",12], [1,0,"belt",4]
];

function matchesDoubleMix(entities) {
  if (entities.length!==doubleMixParts.length) return false;
  const names={belt:"transport-belt",beltTunnel:"underground-belt",splitter:"splitter"};
  const entry=entities.find(e=>e.type==="input" && e.name.endsWith(names.beltTunnel));
  if (!entry) return false;
  const prefix=entry.name.slice(0,-names.beltTunnel.length);
  const x=entry.position.x-1,y=entry.position.y-2;
  return doubleMixParts.every(([dx,dy,kind,direction,,type])=>entities.some(e=>
    e.name===prefix+names[kind] && e.position.x===x+dx+(kind==="splitter"?0.5:0) &&
    e.position.y===y+dy && (e.direction ?? 0)===direction && e.type===type &&
    !e.filter && !e.input_priority && !e.output_priority));
}

// Обе половины разделителя загружают одну и ту же сторону в мировых
// координатах. На встречных по ориентации выходах это разные полосы.
function mixedSplitterSide(fork,belt) {
  if (fork?.kind!=="splitter" || !fork.doubleMix || !belt.laneItems || !belt.doubleMix ||
      fork.direction%8===belt.direction%8) return;
  const [dx,dy]=routeDirs[belt.direction/4] || [0,0];
  const cross=(fork.x-belt.x)*(-dy)+(fork.y-belt.y)*dx;
  if (Math.abs(cross)===1) return cross<0?"left":"right";
}

function doubleMixFeeds(scene) {
  const tiles=indexTiles(scene.entities),feeds=[];
  for (const join of scene.entities) {
    if (!join.laneItems || join.direction!==0 || join.kind!=="belt") continue;
    const ports=beltSides.map((side,i)=>scene.ports.find(p=>p.input && !p.fluid &&
      p.x===join.x+2*i-1 && p.y===join.y && p.name===join.laneItems[side] &&
      tiles.get(routeKey(p.x,p.y))?.sideLoad===side));
    if (ports.every(Boolean)) feeds.push({join,ports});
  }
  return feeds.sort((a,b)=>a.join.x-b.join.x);
}

function* doubleMixBlocks(plan,scene) {
  const feeds=doubleMixFeeds(scene);
  if (feeds.length<2) return;
  const belt=plan.equipment("belt")[0];
  const part=category=>belt.family?.find(n=>plan.entities[n]?.category===category);
  const names={belt:belt.name,beltTunnel:part("underground-belt"),splitter:part("splitter")};
  const fork=plan.entities[names.splitter],under=plan.entities[names.beltTunnel];
  if (!(under?.max_distance>=4 && under.speed>=belt.speed && fork?.speed>=belt.speed &&
      fork.size?.w===2 && fork.size.h===1)) return;
  for (let i=1;i<feeds.length;i++) {
    const pair=feeds.slice(i-1,i+1),[left,right]=pair.map(f=>f.join);
    if (right.x-left.x<3 || left.laneItems.left===left.laneItems.right ||
        left.laneItems.left!==right.laneItems.right || left.laneItems.right!==right.laneItems.left) continue;
    const removed=new Set(pair.flatMap(f=>f.ports));
    const inputs=pair[0].ports.map((p,index)=>{
      const q=pair[1].ports[1-index];
      const a=scene.lines[scene.ports.indexOf(p)],b=scene.lines[scene.ports.indexOf(q)];
      const columns=[...new Set([...(p.columns || []),...(q.columns || [])])].sort((a,b)=>a-b);
      const lanes={left:a.lanes.left+b.lanes.left,right:a.lanes.right+b.lanes.right};
      return {port:{...p,columns},line:{...a,columns,lanes,rate:a.rate+b.rate}};
    });
    if (inputs.some(({port,line})=>beltSides.some(s=>line.lanes[s]>
        Math.min(line.laneLimit,plan.entities[port.loader]?.speed*240)+flowTolerance))) continue;
    const keep=scene.ports.map(p=>!removed.has(p));
    const ports=scene.ports.filter((p,j)=>keep[j]),lines=scene.lines.filter((l,j)=>keep[j]);
    const tracks=scene.entities.filter(e=>!isTerminal(e) && e.kind!=="loader" &&
      !(e.sideLoad && [...removed].some(p=>p.x===e.x && p.y===e.y)));
    const occupied=indexTiles(tracks);
    // Сначала ближайший свободный ряд, при равной длине — ближе к середине.
    const xs=Array.from({length:right.x-left.x-2},(_,j)=>left.x+1+j);
    const offset=x=>Math.abs(2*x+1-left.x-right.x);
    xs.sort((a,b)=>offset(a)-offset(b) || a-b);
    const bottom=blockBounds(tracks).bottom+4;
    for (let y=Math.max(left.y,right.y);y<=bottom;y++) for (const x of xs) {
      const added=[];
      for (const [dx,dy,kind,direction,input,type] of doubleMixParts) {
        const w=kind==="splitter"?2:1,line=inputs[input]?.line;
        const flow=line?{resource:line.name,lanes:line.lanes,laneLimit:line.laneLimit}:[left,right][dx];
        added.push({...flow,name:names[kind],kind,x:x+dx,y:y+dy,w,h:1,direction,doubleMix:true,
          position:{x:x+dx+(w-1)/2,y:y+dy},...(dy===2?{blockJunction:true}:{}),
          ...(type?{type,pair:[x+dx,y-dy]}:{})});
      }
      for (const join of [left,right]) {
        const step=join===left?1:-1;
        for (let ty=join.y+1;ty<=y;ty++)
          added.push({...join,y:ty,position:{x:join.x,y:ty}});
        for (let tx=join.x+step;tx!==(join===left?x:x+1);tx+=step)
          added.push({...join,x:tx,y,direction:step===1?12:4,position:{x:tx,y}});
      }
      if (added.some(e=>occupied.has(routeKey(e.x,e.y)) || e.w===2 && occupied.has(routeKey(e.x+1,e.y)))) continue;
      const nextPorts=ports.concat(inputs.map(({port},j)=>({...port,x:x+j,y:y+2})));
      attachTestEndpoints(plan,nextPorts,(name,kind,x,y,props)=>
        added.push({name,kind,x,y,w:1,h:1,position:{x,y},...props}));
      yield {...scene,entities:tracks.concat(added),ports:nextPorts,lines:lines.concat(inputs.map(a=>a.line)),
        doubleMix:plan.widgets?.doubleMix?.name || "Две ленты в две смешанные"};
    }
  }
}

// core/layout/compactBlock.js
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

// core/eda/edaSearch.js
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

// core/search/scenarioSearch.js
// Копия сохраняет общие ссылки внутри сцены, в том числе концы проводов.
function copyScenarioData(value,seen=new Map()) {
  if (!value || typeof value!=="object") return value;
  if (seen.has(value)) return seen.get(value);
  const isMap=Object.prototype.toString.call(value)==="[object Map]";
  const copy=Array.isArray(value)?[]:isMap?new Map():{};
  seen.set(value,copy);
  if (isMap) {
    for (const [key,entry] of value) copy.set(key,copyScenarioData(entry,seen));
  } else {
    for (const [key,entry] of Object.entries(value)) copy[key]=copyScenarioData(entry,seen);
  }
  return copy;
}

function* scenarioVariants(initial,limit) {
  for (const first of initial) yield first;
  for (const first of initial) {
    const extra=layoutContinuations.get(first);
    if (!extra) continue;
    for (let i=1;i<limit;i++) {
      const next=extra.next();
      if (next.done) break;
      yield next.value;
    }
  }
}

function scenarioSelection(registry,selection,finalStep) {
  const required={...selection},rejected=[];
  const choice=(step,id)=>{
    const scenario=registry[step].find(s=>s.id===id);
    if (!scenario) throw Error("Неизвестный сценарий шага "+step+": "+id);
    return {step:+step,id,title:scenario.title,parameters:scenario.defaults || {},variant:0};
  };
  for (let step=finalStep;step>=1;step--) {
    if (!required[step]) continue;
    const current=choice(step,required[step]);
    const scenario=registry[step].find(s=>s.id===current.id);
    for (const [earlier,id] of Object.entries(scenario.requires || {})) {
      const prerequisite=choice(earlier,id);
      if (required[earlier] && required[earlier]!==id) {
        const conflict=choice(earlier,required[earlier]);
        rejected.push({choices:[conflict,current],stages:[],errors:[
          "Для сценария «"+current.title+"» (шаг "+step+") нужен сценарий «"+prerequisite.title+
          "» на шаге "+earlier+". Выбран сценарий «"+conflict.title+"»."
        ]});
      } else required[earlier]=id;
    }
  }
  return {required,rejected};
}

function scenarioStageInfo(stage,plan) {
  const scenes=Array.isArray(stage)?stage.map(entry=>entry.scene):[stage];
  const metrics=scenarioMetrics({entities:[]},plan);
  let unmeasured=0;
  for (const scene of scenes) {
    for (const [key,value] of Object.entries(scenarioMetrics(scene,plan))) metrics[key]=(metrics[key] ?? 0)+value;
    unmeasured+=scene.entities.filter(e=>e.kind==="arm" && !e.measured).length;
  }
  return {metrics,unmeasured,estimate:metrics.area+metrics.routeLength};
}

function compareScenarioArms(a,b) {
  return a.metrics.longInserters-b.metrics.longInserters || a.unmeasured-b.unmeasured;
}

function scenarioPhysicalKey(scene) {
  const positions=new Map();
  const entities=scene.entities.map(e=>{
    positions.set(e,JSON.stringify([e.x,e.y]));
    return JSON.stringify([e.x,e.y,e.w,e.h,e.kind,e.name,e.direction || 0,
      e.recipe,!!e.mirror,e.modules,e.mode,e.type,e.input_priority,e.output_priority,
      e.itemFilter,e.infinity_settings,e.pickup,e.drop,e.pair],(_,value)=>
      value && typeof value==="object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]))
        : value);
  });
  const wires=(scene.wires || []).map(wire=>JSON.stringify(wire.map(e=>positions.get(e)).sort()));
  return JSON.stringify([entities.sort(),wires.sort()]);
}

function chooseScenarioBranches(entries,step,limit,plan) {
  for (const entry of entries) entry.info ??= scenarioStageInfo(entry.stages.at(-1),plan);
  const id=entry=>entry.choices.at(-1).id;
  const priority=entry=>step===1 && limit===1 && !customPriorities(plan) && id(entry)==="shared-belt"?0:1;
  entries.sort((a,b)=>priority(a)-priority(b) || compareScenarioMetrics(a.info.metrics,b.info.metrics,plan) || a.info.estimate-b.info.estimate ||
    compareScenarioArms(a.info,b.info));
  const chosen=new Set();
  function chooseDistinct(candidates,group) {
    const groups=new Set();
    for (const entry of candidates) {
      const key=group(entry);
      if (groups.has(key)) continue;
      groups.add(key);
      chosen.add(entry);
      if (chosen.size===limit) return true;
    }
  }
  if (chooseDistinct(entries,id)) return [...chosen];
  if (step===3 || step===4) {
    // Пробуем базовое размещение каждого исходного ряда, включая его варианты.
    const base=entries.filter(entry=>entry.choices[2].id==="base");
    if (chooseDistinct(base,entry=>entry.choices[0])) return [...chosen];
  } else if (chooseDistinct(entries,entry=>JSON.stringify([id(entry),entry.choices.at(-2)?.id]))) {
    return [...chosen];
  }
  return [...new Set([...chosen,...entries])].slice(0,limit);
}

function createScenarioSearch(plan,registry=factoryScenarios) {
  const active=registry===factoryScenarios?Object.fromEntries(Object.entries(registry)
    .map(([step,list])=>[step,list.filter(s=>scenarioEnabled(plan,s.id))])):registry;
  const armsFirst=(plan.policy?.priorities?.[0] ?? "manipulators")==="manipulators";
  const standardOrder=!customPriorities(plan);
  let network;
  const localCache=new WeakMap();
  const compactBlocks=new Map();
  const root={children:new Map(),choices:[],stages:[]};
  const finalStep=plan.equipment("pole").length?5:4;
  const shared=entry=>entry.choices[1]?.id==="shared-columns";

  function candidates(parent,scenario,choice,perScenario,count,planning) {
    const {step,id,parameters}=choice;
    const key=JSON.stringify([step,id,parameters,perScenario,!!planning]);
    let cache=parent.children.get(key);
    if (!cache) {
      cache={entries:[],done:false};
      parent.children.set(key,cache);
    }
    try {
      if (!cache.done && !cache.iterator) {
        const branchPlan=copyScenarioData(plan);
        if (registry===factoryScenarios && step===5 && (parent.scene?.entities.filter(e=>e.kind==="machine").length>=6 ||
            plan.eda && parent.scene?.entities.filter(e=>e.kind==="arm").length>=20))
          branchPlan.gridBudget=1000*perScenario;
        if (planning) {
          if (plan.eda && step===2 && plan.policy.compactBlocks)
            branchPlan.blockCache=compactBlocks;
          branchPlan.fluidSearchBudget=50000*perScenario;
          branchPlan.beaconSearchBudget=25000*perScenario;
          branchPlan.assignmentBudget=5000*perScenario;
          branchPlan.gapBudget=4*perScenario;
          // В большой сети один недоступный порт может израсходовать всё
          // время обходом пустого периметра. Счётчик общий для попыток
          // одной ветви, не зависит от скорости компьютера.
          if (plan.eda && step===4 && (planning.blocks.length>8 || id==="global-routing"))
            branchPlan.routingBudget={remaining:(planning.blocks.length>8?10000:25000)*perScenario};
        }
        branchPlan.equipment=key=>copyScenarioData(plan.equipment(key));
        const context={plan:branchPlan,previous:copyScenarioData(parent.stages.at(-1)),
          parameters:copyScenarioData(parameters),limit:perScenario,
          network:planning && shared(parent)?{...planning,placement:planning.sharedPlacement}:planning};
        if (registry===factoryScenarios && step===3 && id==="align-rows") {
          const blocks=parent.choices[1];
          context.beaconGap=blocks.id==="beacon-gap";
          if (blocks.id==="base" || blocks.id==="manual" || context.beaconGap) {
            const pinned=new Map(blocks.parameters.blocks);
            context.rows=copyScenarioData(parent.stages[0].filter(b=>!pinned.has(b.id)));
            if (context.beaconGap && plan.eda && plan.policy.compactBlocks)
              branchPlan.blockCache=compactBlocks;
          }
        }
        if (planning && step===1 && id==="alternating") {
          const base=registry[1].find(s=>s.id==="base");
          const [regular]=candidates(parent,base,{...choice,id:"base",title:base.title},perScenario,1,planning);
          if (regular && !regular.errors.length) context.regularRows=copyScenarioData(regular.stages[0]);
        }
        if (scenario.applies && !scenario.applies(context)) cache.done=true;
        else if (planning && step===1 && id==="shared-belt")
          cache.iterator=networkRows(branchPlan,planning,perScenario)[Symbol.iterator]();
        else cache.iterator=scenario.build(context)[Symbol.iterator]();
      }
      while (!cache.done && cache.entries.length<count) {
        const {value,done}=cache.iterator.next();
        if (done) {cache.done=true;break}
        const current={...choice,variant:cache.entries.length,
          parameters:{...parameters,...scenario.parametersFor?.(value)}};
        let snapshot=copyScenarioData(value);
        if (step===2 && registry===factoryScenarios && plan.eda && plan.policy.compactBlocks &&
            snapshot.some(b=>b.scene.compactBlock)) {
          current.parameters.compactBlocks=true;
          const mixed=snapshot.find(b=>b.scene.doubleMix);
          if (mixed) current.parameters.widget=mixed.scene.doubleMix;
        }
        const rows=Array.isArray(snapshot);
        const scenes=rows?snapshot.map(entry=>entry.scene):[snapshot];
        const errors=[...new Set(scenes.flatMap(s=>[...(s.errors || []),...validateScene(s,plan)]))];
        if (plan.eda && step===4 && registry===factoryScenarios && !errors.length)
          snapshot=consolidateEdaTerminals(plan,snapshot);
        const previous=scenario.previousStage?.(value);
        const stages=previous?[...parent.stages.slice(0,-1),copyScenarioData(previous)]:parent.stages;
        const choices=[...parent.choices,current];
        const replacements=alignedRows.get(value);
        if (replacements) {
          stages[0]=stages[0].map(b=>replacements.has(b.id)?{id:b.id,scene:copyScenarioData(replacements.get(b.id))}:b);
          const parameters={...choices[1].parameters};
          delete parameters.widget;
          const mixed=previous.find(b=>b.scene.doubleMix);
          if (mixed) parameters.widget=mixed.scene.doubleMix;
          choices[1]={...choices[1],parameters};
        }
        cache.entries.push({choices,stages:[...stages,snapshot],
          scene:rows?undefined:snapshot,errors,children:new Map()});
      }
    } catch(error) {
      cache.done=true;
      cache.entries.push({choices:[...parent.choices,{...choice,variant:cache.entries.length}],
        stages:parent.stages,errors:[error.message]});
    }
    if (cache.done || cache.entries.length===perScenario) delete cache.iterator;
    if (cache.entries.length===perScenario) cache.done=true;
    return cache.entries.slice(0,count);
  }

  function checkFinal(scene,info,removed=[]) {
    scene={...scene,scenarioFinal:true};
    const errors=validateFinalScene(scene,plan);
    if (plan.eda && !errors.length) errors.push(...verifyExportScene(scene,plan));
    return {scene,info,removed,errors};
  }

  function run({selection={},parameters={},limit=8,perScenario=2,minStep=finalStep}={},onProgress,onLayout) {
    if (![limit,perScenario].every(n=>Number.isInteger(n) && n>0))
      throw Error("Лимиты поиска должны быть положительными целыми числами.");
    if (registry===factoryScenarios) for (const id of Object.values(selection))
      if (!scenarioEnabled(plan,id)) throw Error("Сценарий отключён в профиле: "+id);
    const {required,rejected}=scenarioSelection(active,selection,finalStep);
    const compatible=!rejected.length;
    const lastStep=Math.min(finalStep,minStep);
    const makeChoice=(step,scenario)=>({step,id:scenario.id,title:scenario.title,
      parameters:{...scenario.defaults,...parameters[step]?.[scenario.id]},variant:0});
    const finalScenes=new Map();
    const complete=lastStep===finalStep;
    const automatic=complete && registry===factoryScenarios &&
      Object.keys(required).every(k=>!required[k] || k==="2" && required[k]==="manual" ||
        k==="4" && active[4].some(s=>s.recovery && s.id===required[k]));
    const planning=automatic?(network ??= planFactoryNetwork(plan)):undefined;
    const strategiesFor=plan.eda?edaStrategies:networkStrategies;
    const accepted=[],seenPhysical=new Set();
    function originalCheck(entry) {
      const info=entry.info ??= scenarioStageInfo(entry.stages.at(-1),plan);
      return complete?(entry.final ??= checkFinal(entry.scene,info)):
        {scene:entry.scene,info,removed:[],errors:[]};
    }
    function makeResult(entry,{scene,info,removed,errors}) {
      return {choices:entry.choices,stages:entry.stages,scene,metrics:info.metrics,errors,removed};
    }
    function compactedCheck(entry) {
      if (entry.compacted===undefined) {
        const {scene,removed}=compactFactoryScene(entry.scene,plan);
        entry.compacted=removed.length?checkFinal(scene,scenarioStageInfo(scene,plan),removed):null;
      }
      return entry.compacted;
    }
    function preview(entry) {
      if (!onLayout || accepted.length) return;
      const original=originalCheck(entry);
      const check=original.errors.length?compactedCheck(entry):original;
      if (check && !check.errors.length) add({entry,result:makeResult(entry,check),check},false);
    }
    let parents=compatible?[root]:[],control=root,baseline;
    // У нескольких широких групп под маяками плотнейший блок может
    // перекрыть все места разделителей. Сохраняем одну ветвь с проходами
    // до трассировки, даже если её площадь проиграла при отборе на шаге 2.
    const wideMethod=required[4] || "port-access";
    const wide=plan.eda && planning?.blocks.length>1 && !required[2] &&
      planning.blocks.some(b=>b.beacon && b.rows>=4 && b.rows%2===0) &&
      ["port-access","global-routing"].includes(wideMethod) &&
      ["beacon-gap","network",wideMethod].every((id,i)=>active[i+2].some(s=>s.id===id));
    let spacious,spacedBlocks;
    // Сначала проходим один путь до конца. Общий поиск использует те же кэшированные этапы.
    if ((onLayout || wide) && compatible && complete) {
      let parent=root;
      // Замыкание возврата в пределах собственного ряда не требует
      // предварительного перебора поворотов и расширения всех проходов.
      const recirculation=plan.eda && planning?.blocks.length>1 && planning.blocks.some(b=>
        b.ports.some(p=>p.input && !p.fluid && b.ports.some(q=>!q.input && p.name===q.name)));
      for (let step=1;step<=finalStep;step++) {
        const preferred=step===4 && registry===factoryScenarios?"flexible":"base";
        const options=planning && !required[step]?strategiesFor(planning,step,active[step]):null;
        const shortcut=recirculation && (step===3 || step===4) &&
          options?.find(s=>s.id===(step===3?"base":"negotiate"));
        const passage=wide && active[step].find(s=>s.id===({2:"beacon-gap",3:"network",4:wideMethod})[step]);
        const scenario=passage || shortcut || (options?options[0]:active[step].find(s=>s.id===(required[step] || preferred)));
        if (!scenario) break;
        const [entry]=candidates(parent,scenario,makeChoice(step,scenario),perScenario,1,planning);
        if (!entry || entry.errors.length) break;
        parent=entry;
        if (wide && step===2) spacedBlocks=parent;
        if (wide && step===3) {
          spacious=parent;
          spacious.info ??= scenarioStageInfo(spacious.scene,plan);
          if (!onLayout) break;
        }
        if (step===finalStep) preview(entry);
      }
    }
    for (let step=1;step<=lastStep;step++) {
      onProgress?.(step,finalStep);
      const scenarios=active[step],selected=required[step],base=scenarios.find(s=>s.id==="base");
      const next=[],seen=new Set(),failures=new Map();
      function reject(entry) {
        if (failures.has(entry)) return failures.get(entry);
        const {choices,stages,scene,errors}=entry;
        const failure={choices,stages,scene,errors};
        if (step===finalStep && scene?.entities.every(e=>[e.x,e.y,e.w,e.h].every(Number.isInteger)))
          failure.metrics=scenarioMetrics(scene,plan);
        failures.set(entry,failure);
        rejected.push(failure);
        return failure;
      }
      const strategies=planning && !selected?strategiesFor(planning,step,scenarios):
        scenarios.filter(s=>!selected || s.id===selected);
      // Смена центральной линии меняет доступ к портам всей фабрики.
      // Для неё оставляем отдельную короткую ветвь, иначе удачный локальный
      // стык может вытеснить единственное проходимое размещение.
      const extra=planning && plan.eda && step>=2;
      const extraLimit=Math.min(limit,perScenario);
      function* schedule() {
        if (step===4 && spacious)
          yield {parent:spacious,scenario:scenarios.find(s=>s.id===wideMethod),variants:1};
        if (planning && step===3) {
          yield* networkPlacements(parents.filter(p=>!shared(p)),strategies,limit,perScenario);
          if (extra) yield* networkPlacements(parents.filter(shared),strategies,extraLimit,1);
          // Проверяем обычные ряды и проходы под маяки независимо.
          // Они не расходуют бюджет поворотов и прямой передачи.
          const scenario=scenarios.find(s=>s.id==="align-rows");
          if (scenario && matchingRowPairs(plan).length) {
            const bases=parents.filter(p=>["base","manual"].includes(p.choices[1].id));
            const parent=bases.find(p=>["base","synthesis"].includes(p.choices[0].id)) || bases[0];
            if (parent) yield {parent,scenario,variants:perScenario};
            const spaced=spacedBlocks || parents.find(p=>p.choices[1].id==="beacon-gap");
            if (spaced) yield {parent:spaced,scenario,variants:perScenario};
          }
        } else {
          for (const parent of parents) for (const scenario of strategies)
            if (!extra || step!==2 || scenario.id!=="shared-columns") yield {parent,scenario,variants:perScenario};
          if (extra && step===4 && !selected) {
            // Успешная обычная компоновка не должна отменять проверку
            // проходов у совмещённых рядов. Сохраняем оси при перепаковке.
            for (const parent of parents.filter(p=>p.scene.packingOptions?.alignRows)) {
              if (solved.has(parent)) continue;
              for (const scenario of scenarios.filter(s=>s.recovery)) {
                const before=next.length;
                yield {parent,scenario,variants:1};
                // Геометрия графа ещё не проверена с опорами. Сохраняем
                // прежний способ разводки до итогового сравнения вариантов.
                if (next.length>before && scenario.id!=="global-routing") break;
              }
            }
          }
          if (extra && step===4 && !selected && !next.length) {
            // Каждый запасной способ получает шанс на тех же основаниях.
            // Первую успешно разведённую схему сохраняем до проверки питания.
            for (const scenario of scenarios.filter(s=>s.recovery)) {
              if (scenario.id==="grid-junctions" && (next.length || planning.blocks.length<3)) continue;
              const before=next.length;
              const pool=scenario.id==="grid-junctions"?parents.filter(p=>p.choices[2].id==="base"):parents;
              for (const parent of pool) {
                if (parent.scene.packingOptions?.alignRows) continue;
                yield {parent,scenario,variants:1};
                if (next.length>before) break;
              }
            }
          }
          if (extra && step===2) {
            const scenario=strategies.find(s=>s.id==="shared-columns");
            if (scenario) for (const parent of parents) yield {parent,scenario,variants:1};
          }
        }
      }
      const solved=new Set();
      let fewestArms=Infinity;
      for (const {parent,scenario,variants} of schedule()) {
          if (planning && step>=4 && solved.has(parent) && !scenario.recovery) continue;
          // Трассировка и опоры не меняют число рук. Если уже есть
          // несколько подключённых вариантов, не повторяем дорогую
          // разводку на заведомо худших ветвях. Базу проверяем отдельно.
          if (armsFirst && planning && step===4 && next.length>=2 &&
              parent.info.metrics.manipulators>fewestArms) continue;
          if (planning && step===4 && scenario.id==="base" && next.length>=2 &&
              !parent.scene.packingOptions?.turn && !parent.scene.packingOptions?.alignRows) continue;
          if (planning && scenario.id==="alternating" && required[2]==="manual" &&
              parameters[2]?.manual?.blocks?.length===plan.recipes.size) continue;
          const choice=makeChoice(step,scenario);
          const generated=candidates(parent,scenario,choice,perScenario,variants,planning);
          if (!generated.length && selected===scenario.id)
            reject({choices:[...parent.choices,choice],stages:parent.stages,errors:["Сценарий неприменим."]});
          for (const entry of generated) {
            if (entry.errors.length) {reject(entry);continue}
            solved.add(parent);
            if (planning && step===4)
              fewestArms=Math.min(fewestArms,parent.info.metrics.manipulators);
            const sceneKey=JSON.stringify(entry.stages.at(-1));
            const geometry=planning && step===2?sceneKey:
              planning && step===3?scenarioPhysicalKey(entry.scene)+JSON.stringify([entry.scene.ports,entry.scene.lines,
                entry.scene.reservations,entry.scene.backbone,!!entry.scene.packingOptions?.placement,
                entry.scene.packingOptions?.alignRows]):
              step===3 && entry.scene.packingOptions?.pairedLines?sceneKey:
              JSON.stringify(entry.choices.map(c=>c.id))+sceneKey;
            if (seen.has(geometry)) continue;
            seen.add(geometry);
            if (step===finalStep) {
              finalScenes.set(entry,sceneKey);
              preview(entry);
            }
            next.push(entry);
          }
      }
      if (control && base) {
        const choice=makeChoice(step,base);
        const [entry]=candidates(control,base,choice,perScenario,1,planning);
        const reference=entry || {choices:[...control.choices,choice],stages:control.stages,
          errors:["Базовый сценарий неприменим."]};
        if (reference.errors.length) {baseline=reject(reference);control=undefined}
        else control=reference;
      } else control=undefined;
      parents=step===finalStep?next:extra?
        [...chooseScenarioBranches(next.filter(e=>!shared(e)),step,limit,plan),
         ...chooseScenarioBranches(next.filter(shared),step,extraLimit,plan)]:
        chooseScenarioBranches(next,step,limit,plan);
      if (planning && step===3) {
        // Увеличенный шаг дороже до трассировки, но иногда только он
        // оставляет место для развилок. Пробуем и его до сравнения трасс.
        for (const entry of next) if (entry.scene.packingOptions?.alignRows &&
            (entry.choices[1].id==="beacon-gap" || entry.scene.packingOptions.throughBelts) &&
            !parents.includes(entry)) parents.push(entry);
      }
    }
    const results=[];
    const matches=entry=>entry.choices.every(c=>!required[c.step] || required[c.step]===c.id);
    if (complete) onProgress?.(finalStep+1,finalStep);
    const working=new Set(parents);
    const completed=new Set(parents);
    if (control) completed.add(control);
    const checkedScenes=new Set();
    if (lastStep>=1) for (const entry of completed) {
      if (complete && entry!==control) {
        // Совпадение всех данных сцены позволяет пропустить повторную проверку полос.
        const sceneKey=finalScenes.get(entry);
        if (checkedScenes.has(sceneKey)) continue;
        checkedScenes.add(sceneKey);
      }
      const append=check=>{
        const result=makeResult(entry,check);
        if (check.errors.length) rejected.push(result);
        else {
          results.push({entry,result,info:check.info,check});
        }
        return result;
      };
      const original=originalCheck(entry);
      const result=append(original);
      if (entry===control) baseline=result;
      if (complete && original.errors.length && working.has(entry)) {
        const compacted=compactedCheck(entry);
        if (compacted) append(compacted);
      }
    }
    const compare=(a,b)=>complete
      ?compareScenarioMetrics(a.result.metrics,b.result.metrics,plan)
      :compareScenarioMetrics(a.info.metrics,b.info.metrics,plan) || a.info.estimate-b.info.estimate || compareScenarioArms(a.info,b.info);
    const ranked=compatible?results.filter(({entry})=>matches(entry)).sort(compare):[];
    // Уточняем лучшую свободную расстановку после трассировки. Ручное
    // размещение, обязательные коридоры и контрольный вариант не меняем.
    if (complete && registry===factoryScenarios && !required[3]) {
      const seeds=ranked.filter(({entry,result})=>working.has(entry) && result.choices[3]?.id==="flexible" &&
        (!armsFirst || result.metrics.manipulators===ranked[0].result.metrics.manipulators) &&
        result.stages[2]?.blocks?.length>1 && !result.stages[2].backbone && !result.stages[2].reservations?.length);
      // У общей линии между рядами другие доступные сдвиги. Если лучший
      // кандидат неподвижен, пробуем противоположный способ с тем же
      // числом рук и подключений, прежде чем отказаться от уплотнения.
      const alternate=plan.eda && planning && seeds.find(s=>
        shared(s.entry)!==shared(seeds[0].entry) &&
        (!standardOrder || s.result.metrics.externalPorts===seeds[0].result.metrics.externalPorts));
      for (const seed of [seeds[0],alternate].filter(Boolean)) {
        const budget=Math.min(16,Math.max(2,limit));
        const cache=seed.check.refinements ??= new Map();
        if (!cache.has(budget)) cache.set(budget,optimizePlacement({...plan,gridBudget:1000*perScenario},seed.result,budget));
        const improved=cache.get(budget);
        if (improved && (!plan.eda || !verifyExportScene(improved.scene,plan).length)) {
          ranked.push({entry:seed.entry,result:improved,check:{}});
          ranked.sort(compare);
          break;
        }
      }
    }
    function add(candidate,optimize=true) {
      if (complete) {
        if ((optimize || plan.eda) && registry===factoryScenarios && candidate.result!==baseline && candidate.result.scene.routes?.length) {
          const {result}=candidate;
          let changes=optimize?localCache.get(result.scene):undefined;
          if (changes===undefined) {
            const trial=improveLocalLogistics(plan,result,optimize?12:0);
            changes=trial===result?null:{scene:trial.scene,beforeLogistics:result.scene,metrics:trial.metrics};
            if (optimize) localCache.set(result.scene,changes);
          }
          if (changes && (!plan.eda || !verifyExportScene(changes.scene,plan).length))
            candidate={...candidate,result:{...result,...changes},check:{}};
        }
        const physical=candidate.check.physical ??= scenarioPhysicalKey(candidate.result.scene);
        if (seenPhysical.has(physical)) return;
        seenPhysical.add(physical);
      }
      accepted.push(candidate);
      onLayout?.(copyScenarioData(candidate.result));
    }
    const initialCount=accepted.length;
    for (const candidate of ranked) {
      if (working.has(candidate.entry) && candidate.result!==baseline) add(candidate);
      if (accepted.length===limit+initialCount) break;
    }
    const comparison=ranked.find(({result})=>result===baseline);
    if (comparison) add(comparison);
    if (!onLayout) accepted.sort(compare);
    return copyScenarioData({accepted:accepted.map(({result})=>result),rejected,baseline,
      ...(planning?{network:planning}:{})});
  }
  return {run,finalStep};
}

// core/validation/exportCheck.js
function verifyExportScene(scene,plan) {
  try {
    return verifyExportDocument(encodeBlueprintDocument(scene,plan,"Проверка"),plan,scene);
  } catch (error) {
    return ["Ошибка подготовки экспорта: "+error.message];
  }
}

// Сверяем именно поля, которые прочитает игра. Проверка применима и
// к документу после распаковки строки, где нет ссылок на объекты сцены.
function verifyExportDocument(document,plan,scene) {
  const blueprint=document?.blueprint, entities=blueprint?.entities;
  if (!Array.isArray(entities) || !entities.length) return ["В экспорте отсутствуют сущности."];
  const errors=new Set(), numbers=new Map(), expected=new Map();
  const fail=message=>errors.add("Экспорт: "+message);
  for (const [i,e] of scene.entities.entries()) expected.set(e,i+1);
  if (entities.length!==expected.size) fail("число сущностей отличается от сцены.");
  for (const e of entities) {
    const id=e?.entity_number;
    if (!Number.isInteger(id) || !scene.entities[id-1] || numbers.has(id) ||
        !Number.isFinite(e.position?.x) || !Number.isFinite(e.position?.y))
      return ["Экспорт: неверный номер или координаты сущности "+id+"."];
    numbers.set(id,e);
    const original=scene.entities[id-1], label=e.name+" №"+id;
    if (original.name!==e.name || e.position.x!==original.x+original.w/2 ||
        e.position.y!==original.y+original.h/2) fail("изменены имя или положение "+label);
    if ((e.direction??0)!==(original.direction??0) || !!e.mirror!==!!original.mirror)
      fail("изменены направление или отражение "+label);
    const machine=original.kind==="machine";
    if (e.recipe!==(machine?original.recipe:undefined) ||
        (machine && plan.recipes.get(e.recipe)?.equipment.machine!==e.name))
      fail("изменён рецепт или машина "+label);
    const modules=machine?plan.recipes.get(original.recipe)?.equipment.modules:
      original.kind==="beacon"?original.modules:undefined;
    if (!exportedModulesMatch(e.items,modules,machine?4:1)) fail("неверные модули "+label);
    const mode=original.kind==="loader"?original.mode:original.kind==="beltTunnel"?original.type:undefined;
    if (mode!==e.type) fail("изменён тип подключения "+label);
    if (original.kind==="splitter" && (e.input_priority!==original.input_priority ||
        e.output_priority!==original.output_priority || !exportedFilterMatches(e.filter,original.itemFilter)))
      fail("неверный приоритет или фильтр разделителя "+label);
    if (original.kind==="arm" && (!!e.use_filters!==!!original.itemFilter ||
        (e.filters?.length??0)!==Number(!!original.itemFilter) ||
        !exportedFilterMatches(e.filters?.[0],original.itemFilter) ||
        (original.itemFilter && e.filters?.[0]?.index!==1)))
      fail("неверный фильтр манипулятора "+label);
    if (JSON.stringify(original.infinity_settings)!==JSON.stringify(e.infinity_settings))
      fail("изменены настройки внешнего порта "+label);
  }

  const wireKey=(a,b)=>Math.min(a,b)+":"+Math.max(a,b);
  const wires=new Set((scene.wires||[]).map(([a,b])=>wireKey(expected.get(a),expected.get(b))));
  for (const wire of blueprint.wires||[]) {
    if (!Array.isArray(wire) || wire.length!==4 || wire[1]!==5 || wire[3]!==5 ||
        !numbers.has(wire[0]) || !numbers.has(wire[2]) || !wires.delete(wireKey(wire[0],wire[2])))
      fail("неверное соединение проводов.");
  }
  if (wires.size) fail("потеряны провода.");
  verifyExportFluids(entities,plan,fail);
  return [...errors];
}

function exportedFilterMatches(filter,expected) {
  return expected?filter?.name===expected && filter.quality==="normal" && filter.comparator==="=":filter==null;
}

function exportedModulesMatch(groups,slots,inventory) {
  const pending=new Map();
  (slots||[]).forEach((name,i)=>{if (name) pending.set(i,name)});
  if (groups!==undefined && !Array.isArray(groups)) return false;
  for (const group of groups||[]) {
    const positions=group?.items?.in_inventory;
    if (!Array.isArray(positions) || !positions.length || group.id?.quality!=="normal") return false;
    for (const p of positions) {
      if (p.inventory!==inventory || p.count!==1 || pending.get(p.stack)!==group.id.name ||
          !pending.delete(p.stack)) return false;
    }
  }
  return pending.size===0;
}

// Связность восстанавливается без scene.fluidPorts, resource, pair и routes.
// Координаты ниже — центры сущностей из документа Factorio, включая полтайла.
function verifyExportFluids(entities,plan,fail) {
  const pipes=new Map(), key=(x,y)=>x+","+y;
  const headings=[[0,-1],[1,0],[0,1],[-1,0]];
  const physicalFace=(e,d)=>((e.mirror?16-d:d)+(e.direction||0))%16;
  for (const e of entities) {
    const prototype=plan.entities[e.name], terminal=e.name==="infinity-pipe";
    if (!terminal && !["pipe","pipe-to-ground"].includes(prototype?.category)) continue;
    const node={e,faces:new Set(),links:[],ports:[]};
    if (terminal) {
      node.faces=new Set([0,4,8,12]);
      node.ports.push({name:e.infinity_settings?.name,input:e.infinity_settings?.mode==="at-most"});
    } else for (const box of prototype.fluid_boxes||[]) for (const p of box.pipe_connections||[]) {
      const direction=physicalFace(e,p.direction);
      if (p.connection_type==="underground") node.tunnel={direction,reach:p.max_underground_distance};
      else node.faces.add(direction);
    }
    pipes.set(key(e.position.x,e.position.y),node);
  }
  for (const pipe of pipes.values()) {
    const {x,y}=pipe.e.position;
    for (const [i,[dx,dy]] of headings.entries()) {
      const neighbor=pipes.get(key(x+dx,y+dy));
      if (pipe.faces.has(i*4) && neighbor?.faces.has((i*4+8)%16)) pipe.links.push(neighbor);
      if (pipe.tunnel?.direction!==i*4) continue;
      for (let k=1;k<=pipe.tunnel.reach;k++) {
        const candidate=pipes.get(key(x+k*dx,y+k*dy));
        if (candidate?.tunnel?.direction===(i*4+8)%16) {pipe.partner=candidate;break}
      }
    }
  }
  for (const pipe of pipes.values()) if (pipe.tunnel) {
    if (pipe.partner?.partner!==pipe) fail("нет подземной пары у трубы №"+pipe.e.entity_number);
    else pipe.links.push(pipe.partner);
  }
  for (const e of entities) if (e.recipe && plan.recipes.has(e.recipe)) {
    const recipe=plan.recipes.get(e.recipe), definition=plan.recipeDefinitions?.[e.recipe];
    const boxes=plan.entities[e.name]?.fluid_boxes||[], taken=new Set();
    for (const input of [true,false]) {
      const role=input?"input":"output";
      const ordered=(input?definition?.ingredients:definition?.results)||[];
      const streams=recipe.streams.filter(s=>s.fluid && s.input===input);
      const byName=name=>ordered.findIndex(entry=>entry.name===name);
      streams.sort((a,b)=>byName(a.name)-byName(b.name));
      const available=boxes.filter(b=>!b.production_type || [role,"input-output"].includes(b.production_type));
      const index=s=>ordered[byName(s.name)]?.fluidbox_index??s.boxIndex;
      const reserved=new Set(streams.map(index).filter(n=>n!=null));
      for (const s of streams) {
        const number=index(s);
        const connections=b=>(b.pipe_connections||[]).filter(p=>
          !p.flow_direction || [role,"input-output"].includes(p.flow_direction));
        const box=available.find((b,i)=>!taken.has(b) && (!b.filter || b.filter===s.name) &&
          (number==null?!reserved.has(i+1):i+1===number) && connections(b).length);
        if (!box) {fail("не определена жидкостная камера "+s.name+" у "+e.recipe);continue}
        taken.add(box);
        let found=false;
        for (const p of connections(box)) {
          const angle=e.direction||0;
          const offset=p.position ?? p.positions?.[angle/4];
          if (!Array.isArray(offset) || offset.length!==2 || !offset.every(Number.isFinite)) continue;
          let [dx,dy]=offset;
          if (p.position) for (let i=0;i<angle;i+=4) [dx,dy]=[-dy,dx];
          // После поворота локальная ось отражения может быть горизонтальной.
          if (e.mirror) {
            if (angle%8) dy=-dy;
            else dx=-dx;
          }
          const d=physicalFace(e,p.direction), step=headings[d/4];
          if (!step) continue;
          const pipe=pipes.get(key(e.position.x+dx+step[0],e.position.y+dy+step[1]));
          if (!pipe?.faces.has((d+8)%16)) continue;
          pipe.ports.push({name:s.name,input});
          found=true;
        }
        if (!found) fail("нет подключения "+s.name+" у "+e.recipe+" №"+e.entity_number+
          " ("+(input?"вход":"выход")+" "+(available.indexOf(box)+1)+").");
      }
    }
  }
  const visited=new Set();
  for (const start of pipes.values()) {
    if (visited.has(start)) continue;
    const names=new Set(), roles=new Set(), queue=[start];
    visited.add(start);
    for (const node of queue) {
      for (const p of node.ports) {names.add(p.name);roles.add(p.input)}
      for (const child of node.links) if (!visited.has(child)) {visited.add(child);queue.push(child)}
    }
    if (names.size>1) fail("смешиваются жидкости "+[...names].join(", ")+".");
    if (roles.size!==2) fail("у сети труб №"+start.e.entity_number+" нет источника или потребителя.");
  }
}

// core/validation/exporter.js
// Координаты сцены отсчитываются от центра первого тайла (0,0).
// В чертеже Factorio центр этого же тайла находится в (0.5,0.5).
function blueprintDocument(scene,plan,label) {
  const final=scene.scenarioFinal || scene.stage===5 || (scene.stage===4 && !plan.equipment("pole").length);
  const errors=new Set(final?validateFinalScene(scene,plan):[...scene.errors,...validateScene(scene,plan)]);
  if (!scene.entities.length) errors.add("Сцена не содержит сущностей.");
  const machines=new Map();
  for (const e of scene.entities) {
    if (![e.x,e.y,e.w,e.h].every(Number.isInteger) || e.w<1 || e.h<1)
      errors.add("Некорректная геометрия: "+e.name);
    if (e.kind==="machine") machines.set(e.recipe,(machines.get(e.recipe) || 0)+1);
  }
  if (scene.stage>=3) for (const [recipe,r] of plan.recipes) {
    if (machines.get(recipe)!==Math.ceil(r.machines)) errors.add("Неполный блок рецепта: "+recipe);
  }
  if (errors.size) throw Error([...errors].join("\n"));

  const document=encodeBlueprintDocument(scene,plan,label);
  if (plan.eda) {
    const issues=verifyExportDocument(document,plan,scene);
    if (issues.length) throw Error(issues.join("\n"));
  }
  return document;
}

// Поиск уже проверил сцену. Отдельная сериализация позволяет сверить
// документ перед выдачей без рекурсивного вызова валидатора.
function encodeBlueprintDocument(scene,plan,label) {
  const numbers=new Map();
  const entities=scene.entities.map((e,i)=>{
    numbers.set(e,i+1);
    const out={entity_number:i+1,name:e.name,position:{x:e.x+e.w/2,y:e.y+e.h/2}};
    if (e.direction) out.direction=e.direction;
    if (e.kind==="machine") {
      out.recipe=e.recipe;
      if (e.mirror) out.mirror=true;
    }
    const modules=e.kind==="beacon"?e.modules:e.kind==="machine"?plan.recipes.get(e.recipe)?.equipment?.modules:null;
    if (modules?.length) {
      if (modules.length>plan.entities[e.name]?.module_slots)
        throw Error("Недостаточно слотов для модулей: "+e.name);
      const groups=new Map();
      for (const [stack,name] of modules.entries()) {
        if (name===null) continue;
        if (!groups.has(name)) groups.set(name,[]);
        groups.get(name).push({inventory:e.kind==="beacon"?1:4,stack,count:1});
      }
      if (groups.size)
        out.items=Array.from(groups,([name,in_inventory])=>({id:{name,quality:"normal"},items:{in_inventory}}));
    }
    if (e.kind==="arm" && e.itemFilter) {
      out.use_filters=true;
      out.filters=[{index:1,name:e.itemFilter,quality:"normal",comparator:"="}];
    }
    if (e.kind==="loader") out.type=e.mode;
    if (e.kind==="beltTunnel") out.type=e.type;
    if (e.kind==="splitter") {
      if (e.itemFilter) out.filter={name:e.itemFilter,quality:"normal",comparator:"="};
      if (e.input_priority) out.input_priority=e.input_priority;
      if (e.output_priority) out.output_priority=e.output_priority;
    }
    if (e.infinity_settings) out.infinity_settings=e.infinity_settings;
    if (e.kind==="lamp") out.always_on=true;
    return out;
  });
  const [major,minor,patch]=String(plan.factorioVersion || "2.0").split(".").map(Number);
  if (major!==2 || ![0,1].includes(minor) || (patch!==undefined && !Number.isInteger(patch)))
    throw Error("Неподдерживаемая версия Factorio: "+plan.factorioVersion);
  const blueprint={item:"blueprint",label,version:major*2**48+minor*2**32+(patch || 0)*2**16,entities};
  if (scene.wires?.length) blueprint.wires=scene.wires.map(([a,b])=>[numbers.get(a),5,numbers.get(b),5]);
  return {blueprint};
}

async function factorioString(scene,plan,label) {
  const json=JSON.stringify(blueprintDocument(scene,plan,label));
  const compressed=new Blob([json]).stream().pipeThrough(new CompressionStream("deflate"));
  const bytes=new Uint8Array(await new Response(compressed).arrayBuffer());
  const chunks=[];
  for (let i=0;i<bytes.length;i+=8192) chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
  return "0"+btoa(chunks.join(""));
}

  return {
    indexTiles, routeKey, routeDirs, isFluidTrack, hasSurfaceConnection,
    edaCycleRows, edaHighRateRows, edaMultiRows, compactRecipeBlock,
    defaultPriorities, customPriorities, productRows, scenarioProfiles, scenarioPolicy, scenarioEnabled, synthesizeCellRows, verifyExportScene, validateFinalScene,
    analyzeLogistics, routeShape, RowGeometryConflict, alignedPortColumnVariants, blockBounds, buildOrientedBlock,
    buildOrientedColumn, canAlignSolidPorts, compareScenarioMetrics, createScenarioSearch, factorioString,
    factoryScenarios, layoutContinuations, layoutKey, pairedBeaconBlock, parsePlan, planFactoryNetwork,
    readWidgetCatalog, recipeBlockVariants, scenarioRowPlan, rotateRecipeBlock, scenarioMetrics,
    sharedBeltRowVariants, singleColumnVariants, widgetSideColumnVariants
  };
}
