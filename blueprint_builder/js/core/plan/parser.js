"use strict";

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
