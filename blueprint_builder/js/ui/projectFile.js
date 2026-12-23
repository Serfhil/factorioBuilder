"use strict";

// Сцены делят объекты между этапами. Провода ссылаются на те же
// экземпляры опор, что и список сущностей.
function encodeProjectLayouts(layouts) {
  const objects=[],ids=new Map();
  function encode(value) {
    if (value===undefined) return ["undefined"];
    if (typeof value==="number" && !Number.isFinite(value)) return ["number",String(value)];
    if (value===null || typeof value!=="object") return value;
    if (ids.has(value)) return ["ref",ids.get(value)];
    const id=objects.length;
    ids.set(value,id);
    objects.push(null);
    if (Array.isArray(value)) objects[id]=["array",Array.from(value,encode)];
    else if (value instanceof Map) objects[id]=["map",[...value].map(([key,entry])=>[encode(key),encode(entry)])];
    else objects[id]=["object",Object.entries(value).map(([key,entry])=>[key,encode(entry)])];
    return ["ref",id];
  }
  return {root:encode(layouts),objects};
}

function decodeProjectLayouts(data) {
  const invalid=()=>new Error("В файле проекта повреждены данные раскладок.");
  if (!Array.isArray(data?.objects)) throw invalid();
  const restored=data.objects.map(node=>{
    if (!Array.isArray(node) || !Array.isArray(node[1])) throw invalid();
    if (node[0]==="array") return [];
    if (node[0]==="map") return new Map();
    if (node[0]==="object") return {};
    throw invalid();
  });
  function decode(value) {
    if (value===null || ["string","boolean","number"].includes(typeof value)) return value;
    if (!Array.isArray(value)) throw invalid();
    const [type,key]=value;
    if (type==="ref" && Number.isInteger(key) && key>=0 && key<restored.length) return restored[key];
    if (type==="undefined") return undefined;
    if (type==="number" && ["Infinity","-Infinity","NaN"].includes(key)) return Number(key);
    throw invalid();
  }
  data.objects.forEach(([type,entries],index)=>{
    const target=restored[index];
    for (const entry of entries) {
      if (type==="array") target.push(decode(entry));
      else {
        if (!Array.isArray(entry) || entry.length!==2) throw invalid();
        const [key,value]=entry;
        if (type==="map") target.set(decode(key),decode(value));
        else {
          if (typeof key!=="string" || Object.hasOwn(target,key)) throw invalid();
          Object.defineProperty(target,key,{value:decode(value),writable:true,enumerable:true,configurable:true});
        }
      }
    }
  });
  return decode(data.root);
}

const projectFormat="blueprint-builder-project";
// Первый флаг v1 относился к старой раскрывающейся панели поиска.
const projectDetails=["sceneDetails","failedRuns"];

function projectSnapshot() {
  rememberRecipeView();
  const views=[...recipeViews].map(([key,{variants,variantIndex,angleSelections,routingSearch}])=>[key,{
    variants,variantIndex,angleSelections,
    routingSearch:[...routingSearch].map(([direction,{consumed}])=>[direction,consumed])
  }]);
  return {
    format:projectFormat,version:1,plan:rawPlan,widgets:widgetCatalog,
    settings:{engine:useEda?2:1,...preferences},
    view:{
      recipe:selectedRecipe ?? null,
      stage:byId("stage").value,assemblyStage:byId("assemblyStage").value,assemblyIndex,
      details:[false,...projectDetails.map(id=>byId(id).open)],
      viewport:{scale,ox,oy},
      search:selectedRecipe===undefined && !assemblyResult ? {
        pending:assemblyPending,extended:assemblyExtended,status:byId("status").textContent,
        error:byId("status").classList.contains("error")
      }:null
    },
    layouts:encodeProjectLayouts({views,blockChoices,assemblyResult})
  };
}

function readProject(data) {
  if (data?.format!==projectFormat) throw Error("Выберите JSON проекта чертёжной.");
  if (data.version!==1) throw Error("Эта версия файла проекта не поддерживается.");
  const invalid=()=>new Error("В файле проекта повреждены настройки или раскладки.");
  const {settings,view,widgets}=data;
  const version=settings?.engine ?? 1;
  if (![1,2].includes(version)) throw invalid();
  if (version!==(useEda?2:1)) throw Error("Откройте этот проект в режиме «Чертежная "+version+"».");
  const nextPlan=parseForEngine(data.plan,settings?.policy),finalStep=nextPlan.equipment("pole").length?5:4;
  const numericInput=(value,max=Number.MAX_SAFE_INTEGER)=>typeof value==="string" &&
    Number.isSafeInteger(Number(value)) && Number(value)>=1 && Number(value)<=max;
  const direction=value=>Number.isInteger(value) && value>=0 && value<16;
  const indexIn=(index,length)=>Number.isInteger(index) && index>=0 && index<length;
  const stage=value=>["block","column"].includes(value);
  if (!settings || !(settings.research===null || indexIn(settings.research,8)) ||
      typeof settings.zones!=="boolean" || !numericInput(settings.scenarioLimit,64) ||
      !numericInput(settings.scenarioVariants,16) || !Array.isArray(settings.scenarios) ||
      !view || !(view.recipe===null || nextPlan.recipes.has(view.recipe)) || !stage(view.stage) ||
      !["factory","routed",...(finalStep===5?["powered"]:[])].includes(view.assemblyStage) ||
      !Array.isArray(view.details) || view.details.length!==projectDetails.length+1 ||
      !view.details.every(value=>typeof value==="boolean") ||
      !view.viewport || ![view.viewport.scale,view.viewport.ox,view.viewport.oy].every(Number.isFinite) ||
      view.viewport.scale<=0 || !widgets || typeof widgets!=="object" || Array.isArray(widgets) ||
      Object.entries(widgets).some(([key,widget])=>!["sharedBelt","sideBelts","laneShift","doubleMix"].includes(key) ||
        key!==widget?.kind || typeof widget.name!=="string")) throw invalid();
  if (settings.scenarios.length!==finalStep) throw invalid();
  for (const [index,entry] of settings.scenarios.entries()) {
    const scenarios=availableMethods(nextPlan,index+1);
    if (entry?.step!==index+1 || !(entry.selected==="" || scenarios.some(s=>s.id===entry.selected)) ||
        !Array.isArray(entry.values) || entry.values.some(value=>!Array.isArray(value) || value.length!==3 ||
          !numericInput(value[2]) || value[1]==="turn" && ![90,180,270].includes(Number(value[2])) ||
          !scenarios.some(s=>s.id===value[0] && Object.hasOwn(s.defaults || {},value[1])))) {
      throw invalid();
    }
  }
  const {views,blockChoices:choices,assemblyResult:result}=decodeProjectLayouts(data.layouts) || {};
  const sceneShape=s=>Array.isArray(s?.entities) && Array.isArray(s.errors) && Array.isArray(s.warnings);
  const recipeScene=s=>sceneShape(s) && direction(s.direction) && Array.isArray(s.lines);
  if (!Array.isArray(views) || !(choices instanceof Map) ||
      [...choices].some(([recipe,candidate])=>!nextPlan.recipes.has(recipe) || !recipeScene(candidate))) throw invalid();
  const restoredViews=new Map();
  for (const entry of views) {
    if (!Array.isArray(entry) || typeof entry[0]!=="string") throw invalid();
    const [key,stored]=entry,parts=JSON.parse(key);
    if (!Array.isArray(parts) || parts.length!==2 || !nextPlan.recipes.has(parts[0]) || !stage(parts[1]) ||
        key!==JSON.stringify(parts) || restoredViews.has(key) ||
        !Array.isArray(stored?.variants) || !stored.variants.every(recipeScene) ||
        !indexIn(stored.variantIndex,stored.variants.length) || !(stored.angleSelections instanceof Map) ||
        [...stored.angleSelections].some(([angle,index])=>!direction(angle) || stored.variants[index]?.direction!==angle) ||
        !Array.isArray(stored.routingSearch) || stored.routingSearch.some(entry=>!Array.isArray(entry) ||
          !direction(entry[0]) || !Number.isSafeInteger(entry[1]) || entry[1]<0)) throw invalid();
    restoredViews.set(key,{...stored,
      seenLayouts:new Map(stored.variants.map((candidate,index)=>[variantKey(candidate),index])),
      routingSearch:new Map(stored.routingSearch.map(([angle,consumed])=>[angle,{consumed,remaining:consumed}]))
    });
  }
  const runShape=run=>Array.isArray(run?.choices) && Array.isArray(run.errors) && Array.isArray(run.stages);
  if (result!==undefined && (!Array.isArray(result?.accepted) || !Array.isArray(result.rejected) ||
      typeof result.extended!=="boolean" || !result.rejected.every(runShape) ||
      !result.accepted.every(run=>runShape(run) && sceneShape(run.scene) && (!run.beforeLogistics || sceneShape(run.beforeLogistics)) && run.metrics &&
        run.stages.slice(2).length===finalStep-2 && run.stages.slice(2).every(sceneShape)))) throw invalid();
  if (!indexIn(view.assemblyIndex,Math.max(1,result?.accepted.length ?? 0)) ||
      (view.recipe===null && !result && (typeof view.search?.pending!=="boolean" ||
        typeof view.search.extended!=="boolean" || typeof view.search.status!=="string" ||
        typeof view.search.error!=="boolean"))) throw invalid();
  nextPlan.widgets=widgets;
  nextPlan.inserterResearchLevel=settings.research ?? undefined;
  if (useEda && result) for (const run of result.accepted) {
    const errors=[...core.validateFinalScene(run.scene,nextPlan),...core.verifyExportScene(run.scene,nextPlan)];
    if (errors.length) throw Error("Сохранённая фабрика не прошла проверку. "+errors[0]);
  }
  return {raw:data.plan,nextPlan,settings,view,restoredViews,choices,result};
}

function restoreProject({raw,nextPlan,settings,view,restoredViews,choices,result}) {
  widgetCatalog=nextPlan.widgets;
  byId("file").value="";
  preferences={zones:settings.zones,scenarioLimit:settings.scenarioLimit,
    scenarioVariants:settings.scenarioVariants,scenarios:settings.scenarios};
  installPlan(nextPlan,raw);
  for (const [key,stored] of restoredViews) recipeViews.set(key,stored);
  for (const [recipe,candidate] of choices) blockChoices.set(recipe,candidate);
  byId("stage").value=view.stage;
  byId("assemblyStage").value=view.assemblyStage;
  assemblyIndex=view.assemblyIndex;
  if (result) setAssemblyResult(result);
  show(view.recipe ?? undefined,view.search);
  projectDetails.forEach((id,index)=>{byId(id).open=view.details[index+1]});
  ({scale,ox,oy}=view.viewport);
  updateCanvasHover();
  draw();
}

function installProjectActions() {
  byId("exportProject").onclick=()=>{
    if (!plan) return;
    try {
      const file=new Blob([JSON.stringify(projectSnapshot())],{type:"application/json"});
      const url=URL.createObjectURL(file),link=document.createElement("a");
      link.href=url;
      link.download=useEda?"blueprint-project-2.json":"blueprint-project.json";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      byId("projectStatus").textContent="Проект экспортирован.";
    } catch (error) {
      byId("projectStatus").textContent="Не удалось экспортировать проект. "+error.message;
    }
  };

  byId("importProject").onclick=()=>byId("projectFile").click();
  let projectImportTicket=0;
  byId("projectFile").onchange=async ({target})=>{
    const [file]=target.files;
    target.value="";
    if (!file) return;
    const current=++projectImportTicket,planTicket=ticket;
    const message=byId("projectStatus");
    let installing=false;
    message.textContent="Читаю проект…";
    try {
      const data=JSON.parse((await file.text()).replace(/^\uFEFF/,""));
      if (current!==projectImportTicket || planTicket!==ticket) return;
      const project=readProject(data);
      installing=true;
      ticket++;
      restoreProject(project);
      message.textContent="Проект импортирован.";
    } catch (error) {
      if (current===projectImportTicket && ticket===planTicket+Number(installing)) {
        const reason=error instanceof SyntaxError?"Некорректный файл JSON.":error.message;
        message.textContent="Не удалось импортировать проект. "+reason;
      }
    }
  };
}
