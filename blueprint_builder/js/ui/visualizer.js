"use strict";
const core=createBuilderCore();
const useEda=new URL(location.href).searchParams.get("engine")==="2";
const parseForEngine=(raw,settings)=>core.parsePlan(raw,{...settings,eda:useEda});
const {RowGeometryConflict,alignedPortColumnVariants,blockBounds,buildOrientedBlock,buildOrientedColumn,
  canAlignSolidPorts,factorioString,factoryScenarios,layoutContinuations,layoutKey,pairedBeaconBlock,
  recipeBlockVariants,rotateRecipeBlock,scenarioMetrics,scenarioRowPlan,sharedBeltRowVariants,
  singleColumnVariants,widgetSideColumnVariants}=core;
const byId = id => document.getElementById(id);
byId("engineName").textContent=useEda?"Чертежная 2":"Чертежная 1";
document.title=byId("engineName").textContent+" · SE Planner";
let variants=[],plan,scene,ticket=0;
let rawPlan,rejectedPlan;
let preferences={policy:core.scenarioPolicy({eda:useEda}),research:null,zones:true,...searchDefaults,scenarios:[]};
preferences.scenarios=searchStages({eda:useEda,policy:preferences.policy},5);
let assemblySearch,assemblyResult,assemblyIndex=0,assemblyTicket=0,assemblyPending=false,assemblyExtended=false;
let widgetCatalog={};
const blockChoices=new Map();
const quantity = new Intl.NumberFormat("ru-RU",{maximumFractionDigits:3});
const recipeLabels=new Map();
const fallbackItemNames={steam:"Пар",water:"Вода",coal:"Уголь"};

for (const {label,color} of inserterPalette.values()) {
  const entry=document.createElement("span");
  entry.style.setProperty("--arm-color",color);
  entry.textContent=label;
  byId("inserterLegend").append(entry);
}

function localizedName(entry,language) {
  const name=entry?.name;
  return typeof name==="string" ? name.trim() : name?.[language]?.trim();
}

function itemLabel(id) {
  const item=plan.items[id];
  return localizedName(item,"ru") || (Object.hasOwn(fallbackItemNames,id) && fallbackItemNames[id]) ||
    localizedName(item,"en") || id;
}

function buildRecipeLabels() {
  recipeLabels.clear();
  const labels=new Map(),occurrences=new Map();
  for (const recipe of plan.recipes.values()) {
    const id=recipe.recipe,definition=rawPlan.meta.recipes?.[id];
    const products=recipe.streams.filter(stream=>!stream.input).map(stream=>stream.name);
    const preferred=typeof definition?.main==="string" && definition.main.trim();
    const label=localizedName(definition,"ru") || (preferred && itemLabel(preferred)) ||
      products.map(itemLabel).join(", ") || localizedName(definition,"en") || preferred || id;
    labels.set(id,label);
    occurrences.set(label,(occurrences.get(label) || 0)+1);
  }
  for (const [id,label] of labels) recipeLabels.set(id,occurrences.get(label)>1 ? label+" ("+id+")" : label);
}

// JSON плана даёт только ключ в локальном атласе. Адреса файлов берём из индекса.
const atlasFolder=new URL(location.protocol==="file:" && !location.pathname.includes("/blueprint-builder/")?
  "../planner/app/public/atlas/":"../atlas/",location.href);
const iconSheets=new Map();

function recipeIcon(id) {
  const icon=document.createElement("span");
  icon.className="recipeIcon";
  icon.setAttribute("aria-hidden","true");
  const recipe=plan.recipes.get(id),definition=rawPlan.meta.recipes?.[id];
  const output=definition?.main || recipe.streams.find(stream=>!stream.input)?.name;
  const keys=[definition?.icon,"recipe/"+id,rawPlan.meta.items?.[output]?.icon,"item/"+output,"fluid/"+output];
  const {map,cols,sheets}=recipeAtlas;
  const key=keys.find(k=>typeof k==="string" && Object.hasOwn(map,k));
  if (!key) return icon;
  const index=map[key],perSheet=cols*cols,sheet=sheets[Math.floor(index/perSheet)];
  if (!iconSheets.has(sheet)) {
    const image=new Image();
    image.src=new URL(sheet,atlasFolder).href;
    iconSheets.set(sheet,image.decode().then(()=>image.src,()=>null));
  }
  iconSheets.get(sheet).then(src=>{
    if (!src) return;
    const size=24,offset=index%perSheet;
    icon.style.backgroundSize=cols*size+"px auto";
    icon.style.backgroundPosition=-(offset%cols)*size+"px "+(-Math.floor(offset/cols)*size)+"px";
    icon.style.backgroundImage='url("'+src+'")';
    icon.classList.add("loaded");
  });
  return icon;
}

function recipeLabel(id) {
  return recipeLabels.get(id) || itemLabel(id);
}

function renderStartupHints() {
  const hints=plan?.startupHints || [];
  byId("startupHints").hidden=!hints.length;
  byId("startupList").replaceChildren(...hints.map(hint=>{
    const item=document.createElement("li");
    item.textContent=hint;
    return item;
  }));
}

function status(text,error=false){byId("status").textContent=text;byId("status").className=error?"error":""}
let routingSearch=new Map(),seenLayouts=new Map(),angleSelections=new Map();
const recipeViews=new Map();
let activeRecipeView;
let searchTicket=0, variantIndex=-1;
function neighborVariant(step) {
  for (let i=variantIndex+step;i>=0 && i<variants.length;i+=step) {
    if (variants[i].direction===scene.direction) return i;
  }
  return -1;
}
function updateVariantControls(message="") {
  const sameAngle=variants.filter(s=>s.direction===scene.direction);
  const current=sameAngle.indexOf(scene)+1;
  const canSearch=routingSearch.has(scene.direction);
  byId("previousVariant").disabled=neighborVariant(-1)<0;
  byId("nextVariant").disabled=neighborVariant(1)<0 && !canSearch;
  byId("variantStatus").textContent=message ||
    "Раскладка "+current+(canSearch ? "" : " из "+sameAngle.length);
}
function registerVariant(s) {
  if (useEda && plan.policy.compactBlocks && !s.rotatedFrom && byId("stage").value==="column")
    s=core.compactRecipeBlock(plan,selectedRecipe,s);
  const key=variantKey(s);
  const existing=seenLayouts.get(key);
  if (existing!==undefined) {
    const old=variants[existing];
    if (core.customPriorities(plan) ? core.compareScenarioMetrics(scenarioMetrics(s,plan),scenarioMetrics(old,plan),plan)<0 :
        s.width*s.height<old.width*old.height ||
        (s.width*s.height===old.width*old.height && s.entities.length<old.entities.length)) {
      variants[existing]=s;
    }
    return false;
  }
  seenLayouts.set(key,variants.length);
  variants.push(s);
  return true;
}
function variantKey(s) {
  return JSON.stringify([s.direction,layoutKey(s),s.localChoice?.id]);
}
let exportTicket=0;
function resetExport() {
  exportTicket++;
  byId("exportPanel").hidden=true;
  byId("exchange").value="";
  byId("copyExchange").disabled=true;
  byId("compare").disabled=byId("export").disabled=!scene || !!scene.errors.length ||
    (selectedRecipe===undefined && (!scene.scenarioFinal || scene!==assemblyResult?.accepted[assemblyIndex]?.scene));
  byId("compare").title=byId("compare").disabled?"Выберите доступную для экспорта раскладку":"Сравнить чертежи";
}
function clearVariants() {
  byId("analyze").hidden=byId("analysis").hidden=true;
  searchTicket++;
  activeRecipeView=undefined;
  routingSearch=new Map();seenLayouts=new Map();angleSelections=new Map();
  byId("variantControls").hidden=true;
  scene=null;variants=[];variantIndex=-1;resetExport();
  updateCanvasHover();
  byId("angleControls").hidden=true;
  byId("advantages").hidden=true;
  byId("sceneDetails").hidden=true;
  byId("flows").replaceChildren();
  renderAppliedScenarios([]);
}
let selectedRecipe;
function localChoice(step,id="base",parameters={}) {
  return {step,id,title:factoryScenarios[step].find(s=>s.id===id).title,parameters};
}

function scenarioLabel(choice) {
  const {parameters,variant}=choice,title=scenarioTitle(choice.step,choice,plan);
  const params=Object.entries(parameters).filter(([key,value])=>parameterTitles[key] && typeof value==="number");
  const pairs=parameters.ingredientPairs || (parameters.ingredients?[parameters.ingredients]:[]);
  const ingredients=pairs.map(pair=>pair.map(itemLabel).join(" + ")).join(", ");
  const block=parameters.recipe && " · "+(parameters.recipe==="all"?"все блоки":recipeLabel(parameters.recipe));
  const manual=parameters.blocks?.map(([id,scene])=>recipeLabel(id)+(scene.localChoice?" · "+scenarioLabel(scene.localChoice):""));
  return title+(parameters.compactBlocks?" · Минимум сундуков (эксперимент)":"")+
    (variant?" №"+(variant+1):"")+(block || "")+
    params.map(([key,value])=>" ("+parameterTitles[key]+" "+value+")").join("")+
    (ingredients?" · "+ingredients:"")+(parameters.widget?" · "+parameters.widget:"")+
    (manual?.length?" · "+manual.join(", "):"")+
    (parameters.moves || []).map(m=>" · "+(m.local?"Сдвиг ":"Размещение ")+recipeLabel(m.id)+
      " ("+m.x+", "+m.y+")"+(m.turn?" с поворотом на "+m.turn+"°":"")).join("");
}

function describeChoice(node,choice) {
  const hint=scenarioHint(choice.step,choice.id,scenarioTitle(choice.step,choice,plan)!==choice.title);
  describeScenario(node,hint+(choice.parameters?.compactBlocks?" "+scenarioHelp.compactBlocks:""));
}

function renderAppliedScenarios(choices,removed=[],network,blocks) {
  const list=byId("appliedScenarioList");
  list.replaceChildren();
  byId("appliedScenarios").hidden=!choices.length;
  function append(title,label,choice) {
    const step=document.createElement("dt"),scenario=document.createElement("dd");
    step.textContent=title;scenario.textContent=label;
    if (choice) describeChoice(scenario,choice);
    list.append(step,scenario);
  }
  if (Array.isArray(network?.resources) && Array.isArray(network.blocks)) {
    const groups=network.resources.filter(g=>g && typeof g.name==="string");
    const belts=field=>groups.reduce((sum,g)=>sum+(Number.isFinite(g[field])?g[field]:0),0);
    append(useEda?"Сеть потоков":"Планировщик 0.2",network.blocks.length+" блоков · "+groups.length+" ресурсов");
    append("Минимум лент по потоку","Вход "+belts("inputBelts")+" · выход "+belts("outputBelts")+
      ". Расчёт по отдельным ресурсам до проверки геометрии и сторон загрузки.");
    const fluids=groups.filter(g=>g.fluid);
    if (fluids.length) append("Жидкостные сети",fluids.map(g=>itemLabel(g.name)).join(", "));
    if (useEda) {
      const pairs=network.blocks.flatMap(b=>Array.isArray(b?.channels?.pairs)?b.channels.pairs:[])
        .filter(p=>Array.isArray(p?.names) && p.names.length===2 && p.names.every(n=>typeof n==="string"));
      if (pairs.length) append("Пары до размещения",pairs.map(p=>p.names.map(itemLabel).join(" + ")).join(" · ")+
        ". Совместимость по нагрузке. Окончательный выбор зависит от расположения портов.");
      const internal=groups.filter(g=>Number.isFinite(g.internal) && g.internal>0);
      if (internal.length) append("Внутреннее потребление",internal.map(g=>itemLabel(g.name)+" "+
        Number(g.internal.toPrecision(4))+"/с").join(" · "));
      if (Array.isArray(blocks) && choices.length>=2) {
        const common=new Set();
        for (const block of blocks) if (Array.isArray(block?.scene?.lines))
          for (const line of block.scene.lines)
            if (typeof line?.name==="string" && line.columns?.length>1) common.add(itemLabel(line.name));
        if (common.size) append("Общие линии на шаге 2",[...common].join(", "));
      }
    }
  }
  for (const choice of choices) append(choice.step+" · "+stageTitles[choice.step-1],scenarioLabel(choice),choice);
  if (removed.length) append("Уплотнение","Сокращено полос: "+removed.length);
}

function renderAdvantages(current,choices) {
  byId("advantages").querySelector("strong").textContent="Преимущества";
  byId("advantages").hidden=!current;
  if (!current) return;
  if (choices.length<2) {
    byId("advantagesText").textContent="Найден один рабочий вариант. Сравнить его пока не с чем.";
    return;
  }
  const minima=[],shared=[];
  for (const key of preferences.policy.priorities) {
    const [,title,unit]=metricLabels[key];
    const value=current[key],values=choices.map(metrics=>metrics[key]);
    if (!Number.isFinite(value) || values.some(other=>!Number.isFinite(other) || other<value)) continue;
    const equal=values.filter(other=>other===value).length;
    (equal>1?shared:minima).push(title+" "+quantity.format(value)+unit);
  }
  const labels=[];
  if (minima.length) labels.push("Минимум — "+minima.join(" · "));
  if (shared.length) labels.push("Общий минимум — "+shared.join(" · "));
  byId("advantagesText").textContent=labels.length ? labels.join(" · ")
    : "Минимумов среди "+choices.length+" найденных вариантов нет.";
}

function refreshAssemblyChoices() {
  const index=assemblyIndex;
  const {accepted}=assemblyResult,run=accepted[index];
  const step={factory:3,routed:4,powered:5}[byId("assemblyStage").value];
  const final=step===assemblySearch.finalStep;
  const sceneFor=candidate=>final?candidate?.scene:candidate?.stages[step-1];
  const metricsFor=candidate=>final?candidate.metrics:scenarioMetrics(sceneFor(candidate),plan);
  byId("variantControls").hidden=accepted.length<2;
  byId("previousVariant").disabled=index<1;
  byId("nextVariant").disabled=index>=accepted.length-1;
  byId("variantStatus").textContent=run?"Раскладка "+(index+1)+" из "+accepted.length:"";
  if (scene && scene===run?.beforeLogistics) return;
  const candidates=accepted.filter((candidate,index)=>
    sceneFor(candidate) && accepted.findIndex(other=>sceneFor(other)===sceneFor(candidate))===index);
  renderAdvantages(scene && metricsFor(run),candidates.map(metricsFor));
}

function showAssemblyRun(index,before=false,keepView=false) {
  const previousScene=scene;
  assemblyIndex=index;byId("flows").replaceChildren();
  const {accepted}=assemblyResult,run=accepted[index];
  const step={factory:3,routed:4,powered:5}[byId("assemblyStage").value];
  const final=step===assemblySearch.finalStep;
  scene=final?(before?run.beforeLogistics:run?.scene):run?.stages[step-1];
  // Показываем достигнутый этап только как диагностику. Не добавляем
  // частичное размещение в выдачу, сравнение метрик или экспорт.
  const failure=useEda && !run ? assemblyResult.rejected.reduce((best,r)=>
    r.errors?.length && (!best || r.stages.length>best.stages.length)?r:best,null):null;
  byId("assemblyStage").disabled=!!failure;
  showAnalysis(run,final,before,keepView);
  refreshAssemblyChoices();
  const draft=failure?.stages[2];
  if (Array.isArray(draft?.entities) && draft.entities.length && Array.isArray(draft.errors)) {
    scene=draft;
    byId("assemblyStage").value="factory";
  }
  if (before) {
    byId("advantages").querySelector("strong").textContent="До оптимизации";
    byId("advantages").hidden=false;
    byId("advantagesText").textContent="Для экспорта выбери «После».";
  }
  renderAppliedScenarios(run?.choices.filter(c=>c.step<=Math.min(step,run.stages.length)) || (scene?failure?.choices.slice(0,3):[]) || [],
    final?run?.removed:[],assemblyResult.network,run?.stages[1]);
  if (previousScene!==scene || byId("exportPanel").hidden) resetExport();
  byId("sceneDetails").hidden=!scene;
  byId("listHeading").textContent="Блоки и маршруты";
  for (const b of scene?.blocks || []) {
    const li=document.createElement("li");li.textContent=recipeLabel(b.id)+" · "+b.w+" × "+b.h;
    byId("flows").append(li);
  }
  for (const r of scene?.routes || []) {
    const li=document.createElement("li");
    li.textContent=(r.from?recipeLabel(r.from):"Периметр")+" → "+(r.to?recipeLabel(r.to):"Периметр")+" · "+itemLabel(r.name)+" · "+quantity.format(r.rate)+" ед/с";
    byId("flows").append(li);
  }
  byId("extendedOffer").hidden=!!accepted.length || assemblyResult.extended;
  byId("gridOffer").hidden=byId("extendedOffer").hidden || !canTryGrid();
  byId("retryAssembly").hidden=!!accepted.length;
  if (failure) {
    const last=failure.choices.at(-1)?.step;
    status([assemblyResult.extended?"Расширенный поиск завершён без готовой фабрики.":"Рабочей раскладки пока нет.",
      (stageTitles[last-1] || "Проверка")+" · "+failure.errors[0],
      ...(scene?["Показано размещение блоков без готовых трасс. Экспорт фабрики отключён."]:[])].join("\n"),true);
  } else if (scene) {
    const {width,height}=blockBounds(scene.entities);
    status(["Размер "+width+" × "+height+" тайлов",
      ...(useEda && final && !before?["Раскладка и экспорт проверены по данным плана."]:[]),
      ...new Set(scene.warnings || [])].join("\n"));
  } else status(assemblyResult.extended ?
    "В пределах расширенного поиска рабочей раскладки не найдено." :
    "Рабочей раскладки пока нет.",true);
  if (keepView) {updateIssueSelection();updateCanvasHover();draw()}
  else fit();
}

byId("analyze").onclick=()=>{
  const button=byId("analyze");
  button.setAttribute("aria-pressed",button.getAttribute("aria-pressed")!=="true");
  showAssemblyRun(assemblyIndex);
};
byId("beforeRoutes").onclick=()=>showAssemblyRun(assemblyIndex,true,true);
byId("afterRoutes").onclick=()=>showAssemblyRun(assemblyIndex,false,true);

function finishAssemblyProgress() {
  assemblyPending=false;
  byId("assemblyWork").hidden=true;
}

function invalidateAssemblyRequest() {
  assemblyTicket++;
  if (assemblyPending) assemblySearch.cancel();
  finishAssemblyProgress();
}

function clearAssemblyResult() {
  if (byId("assemblyStage").disabled && assemblySearch)
    byId("assemblyStage").value=assemblySearch.finalStep===5?"powered":"routed";
  byId("assemblyStage").disabled=false;
  assemblyResult=undefined;assemblyIndex=0;
  byId("failedRuns").hidden=true;
  byId("failedList").replaceChildren();
  byId("extendedOffer").hidden=true;
}

function setAssemblyResult(result) {
  assemblyResult=result;
  const {rejected,baseline}=result;
  byId("failedRuns").hidden=!rejected.length;
  byId("failedRuns").open=false;
  byId("failedSummary").textContent="Отклонённые варианты ("+rejected.length+")";
  byId("failedList").replaceChildren(...rejected.map(r=>{
    const li=document.createElement("li");
    if (r===baseline) li.append("Базовый прогон · ");
    for (const [index,choice] of r.choices.entries()) {
      if (index) li.append(" → ");
      const label=document.createElement("span");
      label.textContent=choice.step+" · "+scenarioLabel(choice);
      describeChoice(label,choice);
      li.append(label);
    }
    li.append(" · "+r.errors.join(" · "));
    return li;
  }));
}

function showAssemblyFailure(message,error) {
  invalidateAssemblyRequest();
  clearAssemblyResult();
  clearVariants();
  byId("retryAssembly").hidden=false;
  status(message,error);draw();
}

async function recalculateAssembly(extended=false) {
  if (!assemblySearch || selectedRecipe!==undefined) return;
  invalidateAssemblyRequest();
  const current=assemblyTicket,progress=byId("assemblyProgress");
  clearAssemblyResult();clearVariants();
  assemblyPending=true;
  assemblyExtended=extended;
  progress.max=assemblySearch.finalStep+1;progress.value=0;
  byId("assemblyWork").hidden=false;
  byId("cancelAssembly").textContent="Отменить";
  byId("retryAssembly").hidden=true;
  status(extended?"Подготавливаю расширенный поиск…":"Подготавливаю поиск раскладки…");draw();
  try {
    const result=await assemblySearch.run(searchOptions(preferences,blockChoices,extended),(step,total)=>{
      if (current!==assemblyTicket) return;
      progress.max=total+1;progress.value=step-1;
      if (assemblyResult) return;
      status(step>total?"Проверяю итоговые раскладки…":
        (extended?"Расширенный поиск · ":"")+"Этап "+step+" из "+total+" · "+stageTitles[step-1]);
    },layout=>{
      if (current!==assemblyTicket) return;
      if (!assemblyResult) {
        assemblyResult={accepted:[layout],rejected:[],extended};
        showAssemblyRun(0);
        byId("cancelAssembly").textContent="Остановить поиск остальных";
      } else {
        assemblyResult.accepted.push(layout);
        refreshAssemblyChoices();
      }
    });
    if (current!==assemblyTicket) return;
    // Предпросмотр приходит первым. По завершении показываем лучший вариант,
    // сохраняя явно выбранную пользователем другую раскладку.
    const selected=(assemblyIndex>0 || !byId("exportPanel").hidden) && assemblyResult?.accepted[assemblyIndex];
    result.accepted.sort((a,b)=>core.compareScenarioMetrics(a.metrics,b.metrics,plan));
    setAssemblyResult({...result,extended});
    showAssemblyRun(selected?Math.max(0,result.accepted.indexOf(selected)):0);
  } catch(error) {
    if (current!==assemblyTicket) return;
    const aborted=error.name==="AbortError";
    if (assemblyResult?.accepted.length) {
      status("Дальнейший поиск остановлен. "+error.message,!aborted);
      byId("retryAssembly").hidden=false;
      return;
    }
    showAssemblyFailure(aborted?"Поиск отменён.":error.message,!aborted);
  } finally {
    if (current===assemblyTicket) finishAssemblyProgress();
  }
}

function rememberRecipeView() {
  if (activeRecipeView!==undefined && scene) {
    recipeViews.set(activeRecipeView,{variants,variantIndex,angleSelections,routingSearch,seenLayouts});
  }
}

function show(id,restoredSearch) {
  const overview=id===undefined;
  if (!overview) {
    invalidateAssemblyRequest();
    byId("retryAssembly").hidden=true;
  }
  rememberRecipeView();
  clearVariants();
  selectedRecipe=id;
  byId("title").textContent=overview?"Весь чертёж":recipeLabel(id);
  byId("extendedOffer").hidden=true;
  byId("overview").setAttribute("aria-pressed",overview);
  byId("stage").hidden=overview;
  byId("assemblyStage").hidden=!overview;
  byId("failedRuns").hidden=!overview || !assemblyResult?.rejected.length;
  for(const b of byId("recipes").querySelectorAll("button"))b.setAttribute("aria-pressed",b.value===id);
  try {
    if (overview) {
      if (assemblyResult) showAssemblyRun(assemblyIndex);
      else if (assemblyPending) draw();
      else if (restoredSearch && !restoredSearch.pending) {
        byId("retryAssembly").hidden=false;
        status(restoredSearch.status,restoredSearch.error);
        draw();
      } else recalculateAssembly(restoredSearch?.extended);
      return;
    }
    byId("listHeading").textContent="Входы и выходы";
    const stage=byId("stage").value;
    activeRecipeView=JSON.stringify([id,stage]);
    const view=recipeViews.get(activeRecipeView);
    if (view) {
      ({variants,angleSelections,routingSearch,seenLayouts}=view);
      showVariant(view.variantIndex,false);
      return;
    }
    const valid=initialRecipeVariants(id,stage==="block");
    for (const candidate of valid) {
      registerVariant(candidate);
      if (layoutContinuations.has(candidate)) {
        routingSearch.set(candidate.direction,{iterator:layoutContinuations.get(candidate),consumed:0,remaining:0});
      }
    }
    if (useEda && plan.policy.compactBlocks || core.customPriorities(plan)) {
      variants.sort((a,b)=>core.compareScenarioMetrics(scenarioMetrics(a,plan),scenarioMetrics(b,plan),plan));
      seenLayouts=new Map(variants.map((v,i)=>[variantKey(v),i]));
    }
    showVariant(0,false);
  } catch(e) {status(e.message,true);fit()}
}

function initialRecipeVariants(id,isBlock) {
  const r=plan.recipes.get(id);
  const initial=[];
  const rowPlan=scenarioRowPlan(plan,id),count=Math.ceil(r.machines/r.lanes);
  if (useEda) {
    const local={...plan,assignmentBudget:10000,fluidSearchBudget:100000};
    for (const generate of [core.synthesizeCellRows,core.edaCycleRows,core.edaMultiRows,core.edaHighRateRows]) {
      for (const row of generate(local,id,2)) {
        try {
          const candidate=isBlock?buildOrientedBlock(plan,id,row.direction,0,row):row;
          candidate.localChoice={step:1,id:"synthesis",title:"Синтез подключений",parameters:{}};
          initial.push(candidate);
        } catch (error) {
          if (!(error instanceof RowGeometryConflict)) throw error;
        }
      }
    }
  }
  for (const mode of ["end-output","mixed-output"]) {
    if (!core.scenarioEnabled(plan,mode)) continue;
    for (const row of core.productRows(rowPlan,id,mode)) {
      try {
        const candidate=isBlock?buildOrientedBlock(plan,id,row.direction,0,row):row;
        candidate.localChoice=localChoice(1,mode,{ingredientPairs:row.ingredientPairs});
        initial.push(candidate);
      } catch (error) {
        if (!(error instanceof RowGeometryConflict)) throw error;
      }
    }
  }
  if (core.scenarioEnabled(plan,"shared-belt")) for (const row of sharedBeltRowVariants(rowPlan,id,count)) {
    try {
      const scene=isBlock?buildOrientedBlock(plan,id,row.direction,0,row):row;
      scene.localChoice=localChoice(1,"shared-belt",{ingredients:row.sharedBelt.ingredients});
      initial.push(scene);
    } catch (error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
    }
  }
  if (core.scenarioEnabled(plan,"side-belts-widget")) for (const row of widgetSideColumnVariants(plan,id)) {
    try {
      const candidate=isBlock?buildOrientedBlock(plan,id,row.direction,0,row):row;
      candidate.localChoice=localChoice(1,"side-belts-widget",{widget:row.widgetSideBelts.name});
      initial.push(candidate);
    } catch (error) {
      if (!(error instanceof RowGeometryConflict)) throw error;
    }
  }
  let baseScenes=[];
  try {baseScenes=isBlock?recipeBlockVariants(plan,id):singleColumnVariants(plan,id)}
  catch (error) {if (!(error instanceof RowGeometryConflict) || !initial.some(s=>!s.errors.length)) throw error}
  initial.push(...baseScenes);
  if (core.scenarioEnabled(plan,"aligned-ports") && canAlignSolidPorts(plan,id)) {
    for (const row of alignedPortColumnVariants(scenarioRowPlan(plan,id),id)) {
      try {
        const candidate=isBlock?buildOrientedBlock(plan,id,row.direction,0,row):row;
        candidate.localChoice=localChoice(1,"aligned-ports");
        initial.push(candidate);
      } catch (error) {
        if (!(error instanceof RowGeometryConflict)) throw error;
      }
    }
  }
  if (isBlock && core.scenarioEnabled(plan,"beacon-gap") && Math.min(Math.ceil(r.machines),r.lanes)%2===0) {
    const localPlan=scenarioRowPlan(plan,id);
    const gap=factoryScenarios[2].find(s=>s.id==="beacon-gap").defaults.gap;
    for (const base of baseScenes) {
      try {
        const row=buildOrientedColumn(localPlan,id,base.direction,Math.ceil(r.machines/r.lanes));
        const block=pairedBeaconBlock(plan,id,row,gap);
        block.localChoice=localChoice(2,"beacon-gap",{gap});
        initial.push(block);
      } catch (error) {
        if (!(error instanceof RowGeometryConflict)) throw error;
      }
    }
  }
  const valid=initial.filter(s=>!s.errors.length);
  if (!valid.length) throw Error(initial.flatMap(s=>s.errors).join("\n"));
  return valid;
}
function showVariant(index,save=true) {
    searchTicket++;
    variantIndex=index;
    scene=variants[index];
    resetExport();
    if (!scene) return;
    const isBlock=byId("stage").value==="block";
    const applied=Array.from({length:isBlock?2:1},(_,i)=>
      scene.localChoice?.step===i+1?scene.localChoice:
        i===0 && scene.entities.some(e=>e.laneShiftJoin)?localChoice(1,"lane-shift"):localChoice(i+1));
    if (scene.compactBlock) {
      const last=applied.at(-1);
      applied[applied.length-1]={...last,parameters:{...last.parameters,compactBlocks:true,
        ...(scene.doubleMix?{widget:scene.doubleMix}:{})}};
    }
    renderAppliedScenarios(applied);
    angleSelections.set(scene.direction,index);
    byId("angleControls").hidden=false;
    byId("angleValue").value=scene.direction*22.5+"°";
    byId("variantControls").hidden=false;
    byId("sceneDetails").hidden=false;
    updateVariantControls();
    const comparable=variants.filter(candidate=>!candidate.rotatedFrom);
    renderAdvantages(scenarioMetrics(scene,plan),comparable.map(candidate=>scenarioMetrics(candidate,plan)));
    if (save && isBlock && blockChoices.get(selectedRecipe)!==scene) {
      blockChoices.set(selectedRecipe,scene);
      clearAssemblyResult();
    }
    byId("flows").replaceChildren();
    for(const s of scene.lines){
      const li=document.createElement("li");
      li.textContent=(s.input?"Вход · ":"Выход · ")+itemLabel(s.name)+" · "+quantity.format(s.rate)+" ед/с";
      if(s.columns) li.append(" · "+(s.columns.length>1?"общая линия колонок ":"колонка ")+s.columns.map(i=>i+1).join(", "));
      if(s.lanes){const loads=document.createElement("div");loads.textContent=laneText(s);li.append(loads)}
      byId("flows").append(li);
    }
    const bounds=blockBounds(scene.entities);
    const count=scene.columns?"Колонок: "+scene.columns+" · машин: "+scene.count:"Машин в ряду: "+scene.count;
    status([count+" · "+bounds.width+" × "+bounds.height+" тайлов",...scene.errors,...scene.warnings].join("\n"),scene.errors.length>0);
  fit();
}

function turnLayout(step) {
  if (!scene || selectedRecipe===undefined) return;
  const target=(scene.direction+step+16)%16;
  const previous=angleSelections.get(target) ?? variants.findIndex(candidate=>candidate.direction===target);
  if (previous>=0) {
    showVariant(previous);
    return;
  }
  const original=scene.rotatedFrom || scene;
  try {
    const rotated=rotateRecipeBlock(original,plan,((target-original.direction+16)%16)*22.5);
    rotated.direction=target;
    rotated.rotatedFrom=original;
    registerVariant(rotated);
    showVariant(seenLayouts.get(variantKey(rotated)));
  } catch (error) {
    status("Не удалось повернуть раскладку. "+error.message,true);
  }
}

function resetPlanSearch(nextPlan,raw=rawPlan) {
  const nextSearch=createSearchClient({raw,eda:useEda,widgets:nextPlan.widgets,policy:nextPlan.policy,
    research:nextPlan.inserterResearchLevel},nextPlan.equipment("pole").length?5:4);
  invalidateAssemblyRequest();
  assemblySearch?.dispose();
  plan=nextPlan;assemblySearch=nextSearch;
  activeRecipeView=undefined;
  recipeViews.clear();
  blockChoices.clear();
  clearAssemblyResult();
}

function clearLoadedPlan() {
  byId("engineStatus").textContent="";
  invalidateAssemblyRequest();
  assemblySearch?.dispose();
  rawPlan=plan=selectedRecipe=assemblySearch=undefined;
  recipeViews.clear();
  byId("exportProject").disabled=true;
  blockChoices.clear();clearAssemblyResult();clearVariants();
  recipeLabels.clear();renderStartupHints();
  byId("overview").disabled=true;byId("overview").setAttribute("aria-pressed",false);
  byId("title").textContent="Блок рецепта";byId("recipes").replaceChildren();byId("recipeCount").textContent="";
  byId("assemblyStage").hidden=true;
  byId("stage").hidden=false;byId("retryAssembly").hidden=true;
}

async function loadPlan(readText) {
  const current=++ticket;
  byId("projectStatus").textContent="";
  rejectedPlan=undefined;
  clearLoadedPlan();status("Загружаю план…");draw();
  try{
    const data=await readText();if(current!==ticket)return;
    const raw=JSON.parse(data.replace(/^\uFEFF/,""));
    let nextPlan;
    try {nextPlan=parseForEngine(raw,preferences.policy)}
    catch (error) {
      if (raw?.recipes && /Количество маяков|космическую поверхность/.test(error.message)) {
        rejectedPlan=raw;
        error.message+=" Откройте «Настройки → Профиль» для смены профиля. План сохранён до повторной проверки.";
      }
      throw error;
    }
    nextPlan.widgets=widgetCatalog;
    nextPlan.inserterResearchLevel ??= preferences.research ?? undefined;
    const first=installPlan(nextPlan,raw);
    show(useEda?undefined:first);
  }catch(e){
    if(current!==ticket)return;
    clearLoadedPlan();status(e.message,true);draw();
  }
}

function installPlan(nextPlan,raw) {
  resetPlanSearch(nextPlan,raw);
  byId("engineStatus").textContent=useEda?
    ["Синтез подключений · Активные рецепты — "+nextPlan.recipes.size,...(nextPlan.edaNotes || [])].join(" · "):"";
  rawPlan=raw;
  rejectedPlan=undefined;
  preferences={...preferences,policy:nextPlan.policy,research:nextPlan.inserterResearchLevel ?? null,
    scenarios:searchStages(nextPlan,assemblySearch.finalStep,preferences.scenarios)};
  buildRecipeLabels();renderStartupHints();
  byId("assemblyStage").querySelector('[value="powered"]').disabled=assemblySearch.finalStep<5;
  const list=byId("recipes");list.replaceChildren();
  byId("recipeCount").textContent=plan.recipes.size;
  const ordered=[...plan.recipes.values()].sort((a,b)=>a.level-b.level);
  const groups=new Map();
  for(const r of ordered){
    if (!groups.has(r.level)) groups.set(r.level,[]);
    groups.get(r.level).push(r.recipe);
  }
  for (const [level,ids] of groups) {
    const heading=document.createElement("h3");
    const last=ordered.at(-1).level;
    heading.textContent=level===last?"Конечная продукция":
      level===0?"Первичная обработка":"Промежуточные продукты"+(last>2?" · "+level:"");
    const group=document.createElement("div");
    group.append(heading);
    for (const id of ids) {
      const button=document.createElement("button");
      button.append(recipeIcon(id),recipeLabel(id));button.value=id;
      button.onclick=()=>{byId("stage").value="block";show(id)};
      group.append(button);
    }
    list.append(group);
  }
  byId("overview").disabled=false;
  byId("exportProject").disabled=false;
  byId("stage").value="block";
  byId("assemblyStage").value=assemblySearch.finalStep<5?"routed":"powered";
  return ordered[0].recipe;
}

byId("file").onchange=event=>{
  const file=event.target.files[0];
  if (file) {event.target.value="";void loadPlan(()=>file.text())}
};

function loadPlannerExport() {
  const url=new URL(location.href);
  const exportUrl=new URLSearchParams(url.hash.slice(1)).get("plan");
  if (!exportUrl?.startsWith("blob:"+url.origin+"/")) return;
  url.hash="";
  history.replaceState(null,"",url);
  void loadPlan(async ()=>{
    try {
      const response=await fetch(exportUrl);
      if (!response.ok) throw new Error();
      return await response.text();
    } catch {
      throw new Error("Не удалось получить план. Снова нажмите «Чертежная» в планировщике.");
    } finally {
      URL.revokeObjectURL(exportUrl);
    }
  });
}
function applySettings(next,widgets,recalculate) {
  const impact=settingsImpact(preferences,next,widgets!==widgetCatalog);
  const raw=rawPlan ?? rejectedPlan;
  // Сначала проверяем совместимость. При ошибке старый план и поиск остаются доступны.
  const parsed=raw && impact==="plan"?parseForEngine(raw,next.policy):undefined;
  const id=selectedRecipe,stage=byId("stage").value,assembly=byId("assemblyStage").value;
  const loaded=!!plan;
  preferences=next;
  widgetCatalog=widgets;
  if (parsed) {
    parsed.widgets=widgets;
    parsed.inserterResearchLevel=next.research ?? (!loaded?parsed.inserterResearchLevel:undefined);
    const first=installPlan(parsed,raw);
    if (loaded) {
      byId("stage").value=stage;
      byId("assemblyStage").value=assembly;
    }
    show(loaded?id:useEda?undefined:first);
  } else if (plan && (impact==="search" || recalculate)) {
    invalidateAssemblyRequest();
    clearAssemblyResult();
    if (id===undefined) recalculateAssembly();
    else draw();
  } else draw();
}

installSettingsMenu(()=>({
  settings:preferences,widgets:widgetCatalog,loaded:!!plan,
  overview:!!plan && selectedRecipe===undefined,finalStep:assemblySearch?.finalStep ?? 5
}),applySettings);

installProjectActions();
installSceneView();

byId("previousVariant").onclick=()=>{
  if (selectedRecipe===undefined) {if (assemblyResult && assemblyIndex>0) showAssemblyRun(assemblyIndex-1);return}
  const previous=neighborVariant(-1);
  if (previous>=0) showVariant(previous);
};
byId("nextVariant").onclick=async()=>{
  if (selectedRecipe===undefined) {if (assemblyIndex<(assemblyResult?.accepted.length ?? 0)-1) showAssemblyRun(assemblyIndex+1);return}
  const known=neighborVariant(1);
  if (known>=0) {showVariant(known);return}
  const direction=scene.direction,cursor=routingSearch.get(direction);
  if (!cursor) return;
  const current=++searchTicket;
  byId("nextVariant").disabled=true;
  byId("variantStatus").textContent="Ищу раскладку…";
  try {
    if (!cursor.iterator) {
      const source=initialRecipeVariants(selectedRecipe,byId("stage").value==="block")
        .findLast(candidate=>candidate.direction===direction && layoutContinuations.has(candidate));
      cursor.iterator=layoutContinuations.get(source);
    }
    let yieldAt=0;
    while (current===searchTicket) {
      if (performance.now()>=yieldAt) {
        await new Promise(requestAnimationFrame);
        if (current!==searchTicket) return;
        yieldAt=performance.now()+12;
      }
      const next=cursor.iterator?.next();
      if (!next || next.done) {
        routingSearch.delete(direction);
        showVariant(variantIndex);
        return;
      }
      if (cursor.remaining) {
        cursor.remaining--;
        continue;
      }
      cursor.consumed++;
      const s=next.value;
      if (s.errors.length) continue;
      const bounds=blockBounds(s.entities);
      s.width=bounds.width;s.height=bounds.height;
      if (!registerVariant(s)) continue;
      showVariant(variants.length-1);
      return;
    }
  } catch(error) {
    routingSearch.delete(direction);
    updateVariantControls("Поиск остановлен");
    status(error.message,true);
  }
};
byId("turnLeft").onclick=()=>turnLayout(-4);
byId("turnRight").onclick=()=>turnLayout(4);
byId("stage").onchange=()=>{if(selectedRecipe!==undefined)show(selectedRecipe)};
byId("cancelAssembly").onclick=()=>{
  if (assemblyResult?.accepted.length) {
    invalidateAssemblyRequest();
    byId("retryAssembly").hidden=false;
    status("Поиск остановлен. Готовые раскладки сохранены.");
  } else showAssemblyFailure("Поиск отменён.",false);
  byId("retryAssembly").focus();
};
byId("retryAssembly").onclick=()=>recalculateAssembly();
byId("extendSearch").onclick=()=>recalculateAssembly(true);
function canTryGrid() {
  return useEda && plan?.recipes.size>1 && !blockChoices.size &&
    preferences.scenarios.every(s=>!s.selected) && core.scenarioEnabled(plan,"grid-junctions");
}
byId("tryGrid").onclick=()=>{
  if (!canTryGrid() || assemblyPending || selectedRecipe!==undefined) return;
  applySettings({...preferences,scenarioLimit:"2",scenarioVariants:"6",
    scenarios:preferences.scenarios.map(s=>s.step===4?{...s,selected:"grid-junctions"}:s)},widgetCatalog,true);
};
byId("assemblyStage").onchange=()=>{if(plan)show()};
byId("overview").onclick=()=>{byId("assemblyStage").value=byId("assemblyStage").querySelector('[value="powered"]').disabled?"routed":"powered";show()};
byId("export").onclick=async()=>{
  if (byId("export").disabled || !scene) return;
  const current=++exportTicket,panel=byId("exportPanel"),field=byId("exchange"),message=byId("exportStatus");
  panel.hidden=false;field.value="";byId("copyExchange").disabled=true;
  message.textContent="Проверяю и кодирую чертёж…";
  try {
    const value=await factorioString(scene,plan,byId("title").textContent);
    if (current!==exportTicket) return;
    field.value=value;byId("copyExchange").disabled=false;
    message.textContent="Строка готова для импорта.";
    field.focus();field.select();
  } catch(error) {if (current===exportTicket) message.textContent=error.message}
};
byId("copyExchange").onclick=async()=>{
  const current=exportTicket,field=byId("exchange");
  field.focus();field.select();
  try {
    await navigator.clipboard.writeText(field.value);
    if (current===exportTicket) byId("exportStatus").textContent="Скопировано.";
  } catch {
    if (current===exportTicket) byId("exportStatus").textContent="Строка выделена. Нажмите Ctrl+C для копирования.";
  }
};

installComparison(async () => {
  if (!scene || byId("export").disabled) throw Error("Выберите готовую раскладку.");
  const title = byId("title").textContent;
  const view = {
    title, recipe: selectedRecipe ?? null,
    stage: selectedRecipe === undefined ? "factory" : byId("stage").value,
    variant: byId("variantStatus").textContent,
    rotationDegrees: selectedRecipe === undefined ? null : scene.direction * 22.5,
  };
  // Capture the UI and the selected layout before the first asynchronous operation.
  const project = JSON.stringify(projectSnapshot());
  const value = byId("exchange").value || await factorioString(scene, plan, title);
  return { project, value, view };
});

loadPlannerExport();
