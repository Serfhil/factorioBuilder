"use strict";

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

