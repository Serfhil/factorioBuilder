"use strict";

// Настройки проекта — обычные данные. Пока диалог открыт, поиск и экспорт
// читают последнюю применённую версию, а поля содержат независимый черновик.
const stageTitles=["Ряд","Блок","Компоновка","Трассы","Электросеть"];
const parameterTitles={gap:"Зазор",turn:"Угол блока",width:"Ширина прохода",
  congestion:"Загрузка проходов",distance:"Длина связей",iteration:"Повтор",pass:"Зазор",history:"Тайлов с конфликтами"};
const metricLabels={
  manipulators:["Манипуляторы","манипуляторы",""],
  externalPorts:["Внешние входы и выходы","внешние входы и выходы",""],
  area:["Площадь","площадь"," тайл.²"],
  splitters:["Разделители","разделители",""],
  beltLength:["Длина конвейеров","конвейеры"," тайл."],
  turns:["Повороты лент и труб","повороты",""]
};
const searchDefaults={scenarioLimit:"8",scenarioVariants:"2"};

function scenarioTitle(step,choice,context) {
  return step===1 && choice.id==="base" && context?.policy?.compactBlocks && core.scenarioEnabled(context,"shared-belt")?
    "Базовый ряд с объединением входов":choice.title;
}

function availableMethods(context,step) {
  return factoryScenarios[step].filter(s=>!s.hidden && core.scenarioEnabled(context,s.id));
}

function searchStages(context,finalStep,saved=[]) {
  return Array.from({length:finalStep},(_,index)=>{
    const step=index+1,methods=availableMethods(context,step),old=saved[index];
    const selected=methods.some(s=>s.id===old?.selected)?old.selected:"";
    const values=methods.flatMap(({id,defaults})=>Object.entries(defaults || {}).map(([key,value])=>{
      const stored=old?.values.find(([name,param])=>name===id && param===key);
      return [id,key,stored?.[2] ?? String(value)];
    }));
    return {step,selected,values};
  });
}

function searchOptions(settings,blocks,extended) {
  const selection={},parameters={};
  for (const {step,selected,values} of settings.scenarios) {
    if (!selected) continue;
    selection[step]=selected;
    parameters[step]={[selected]:Object.fromEntries(values.filter(([id])=>id===selected)
      .map(([,key,value])=>[key,Number(value)]))};
  }
  if (blocks.size && !selection[2]) {
    selection[2]="manual";
    parameters[2]={manual:{blocks:[...blocks]}};
  }
  const factor=extended?2:1;
  return {selection,parameters,limit:factor*settings.scenarioLimit,perScenario:factor*settings.scenarioVariants};
}

function settingsImpact(old,next,widgetsChanged) {
  if (widgetsChanged || old.research!==next.research || JSON.stringify(old.policy)!==JSON.stringify(next.policy))
    return "plan";
  if (old.scenarioLimit!==next.scenarioLimit || old.scenarioVariants!==next.scenarioVariants ||
      JSON.stringify(old.scenarios)!==JSON.stringify(next.scenarios)) return "search";
  return "view";
}

function installSettingsMenu(getState,apply) {
  const dialog=byId("rulesDialog"),form=byId("rulesForm"),profile=byId("rulesProfile");
  const tabs=[...byId("settingsNav").querySelectorAll("button")];
  const rules=new Map(),fields=new Map();
  let saved,priorities,widgets,widgetTicket=0;

  function activate(id) {
    for (const tab of tabs) {
      const target=tab.getAttribute("aria-controls");
      tab.setAttribute("aria-pressed",target===id);
      byId(target).hidden=target!==id;
    }
    byId("settingsContent").scrollTop=0;
  }
  for (const tab of tabs) tab.onclick=()=>activate(tab.getAttribute("aria-controls"));
  byId("settingsEngine").textContent=byId("engineName").textContent;
  for (const [id,preset] of Object.entries(core.scenarioProfiles)) profile.add(new Option(preset.title,id));

  function showPreset(preset) {
    byId("modRules").disabled=profile.value!=="custom";
    byId("allowSpace").checked=preset.space;
    byId("allowMultiple").checked=preset.multipleBeacons;
  }
  profile.onchange=()=>showPreset(core.scenarioProfiles[profile.value]);

  function checkbox(group,title) {
    const label=document.createElement("label"),input=document.createElement("input");
    input.type="checkbox";
    label.append(input,title);
    group.append(label);
    return input;
  }
  for (const [step,methods] of Object.entries(factoryScenarios)) {
    const group=document.createElement("fieldset"),legend=document.createElement("legend");
    legend.textContent=step+" · "+stageTitles[step-1];
    group.append(legend);
    if (useEda && step==="2") {
      checkbox(group,"Минимум сундуков (эксперимент)").id="compactBlocks";
      const hint=document.createElement("small");
      hint.textContent="Объединяет линии одного ресурса. Вместе со сценарием «Два ингредиента на ленте» собирает максимум пар малых потоков.";
      group.append(hint);
    }
    for (const method of methods) {
      if (["base","manual"].includes(method.id) || method.edaOnly && !useEda) continue;
      const input=checkbox(group,method.title);
      input.value=method.id;
      rules.set(method.id,{input,requires:Object.values(method.requires || {})});
    }
    byId("ruleGroups").append(group);
  }

  function readPolicy() {
    return core.scenarioPolicy({eda:useEda,profile:profile.value,space:byId("allowSpace").checked,
      compactBlocks:useEda && byId("compactBlocks").checked,priorities,
      multipleBeacons:byId("allowMultiple").checked,
      disabled:[...rules.values()].filter(v=>!v.input.checked).map(v=>v.input.value)});
  }

  function readStages() {
    return [...fields].map(([step,{select,inputs}])=>({
      step,selected:select.value,values:inputs.map(({input,id,key})=>[id,key,input.value])
    }));
  }

  function renderSearch(stages) {
    fields.clear();
    byId("scenarioFields").replaceChildren();
    const context={eda:useEda,policy:readPolicy()};
    for (const {step,selected,values} of searchStages(context,saved.finalStep,stages)) {
      const row=document.createElement("label"),select=document.createElement("select"),inputs=[];
      row.className="settingRow";
      row.append(stageTitles[step-1],select);
      select.add(new Option("Автоматический выбор",""));
      for (const method of availableMethods(context,step))
        select.add(new Option(scenarioTitle(step,method,context),method.id));
      select.value=selected;
      byId("scenarioFields").append(row);
      for (const [id,key,value] of values) {
        const field=document.createElement("label"),input=document.createElement("input");
        field.className="settingRow";
        input.type="number";input.value=value;input.min=key==="turn"?90:1;input.required=true;
        if (key==="turn") {input.max=270;input.step=90}
        field.append(parameterTitles[key] || key,input);
        byId("scenarioFields").append(field);
        inputs.push({field,input,id,key});
      }
      function toggleFields() {
        for (const {field,input,id,key} of inputs) {
          if (select.value!==id && !input.validity.valid)
            input.value=factoryScenarios[step].find(s=>s.id===id).defaults[key];
          field.hidden=input.disabled=select.value!==id;
        }
      }
      select.onchange=toggleFields;
      toggleFields();
      fields.set(step,{select,inputs});
    }
  }

  function syncRules(stages) {
    for (const {input,requires} of rules.values()) {
      const parent=requires.find(id=>rules.has(id) && !rules.get(id).input.checked);
      input.disabled=!!parent;
      input.parentNode.title=parent?"Требуется сценарий «"+rules.get(parent).input.parentNode.textContent+"»":"";
    }
    renderSearch(stages);
    updateEffect();
  }
  byId("ruleGroups").onchange=()=>syncRules(readStages());
  byId("rulesReset").onclick=()=>{
    if (useEda) byId("compactBlocks").checked=true;
    for (const {input} of rules.values()) input.checked=true;
    syncRules(readStages());
  };
  byId("searchReset").onclick=()=>{
    for (const [id,value] of Object.entries(searchDefaults)) byId(id).value=value;
    renderSearch([]);
    updateEffect();
  };

  function renderPriorities() {
    const list=byId("priorityList");
    list.replaceChildren();
    priorities.forEach((key,index)=>{
      const row=document.createElement("li"),name=document.createElement("span");
      row.dataset.key=key;
      name.textContent=metricLabels[key][0];
      row.append(name);
      for (const delta of [-1,1]) {
        const button=document.createElement("button"),to=index+delta;
        button.type="button";
        button.textContent=delta<0?"↑":"↓";
        button.setAttribute("aria-label",name.textContent+(delta<0?" выше":" ниже"));
        button.disabled=to<0 || to>=priorities.length;
        button.onclick=()=>{
          [priorities[index],priorities[to]]=[priorities[to],key];
          renderPriorities();
          const buttons=list.children[to].querySelectorAll("button");
          const next=buttons[delta<0?0:1];
          (next.disabled?buttons[delta<0?1:0]:next).focus();
          updateEffect();
        };
        row.append(button);
      }
      list.append(row);
    });
  }
  byId("priorityReset").onclick=()=>{
    priorities=core.defaultPriorities(useEda);
    renderPriorities();
    updateEffect();
  };

  function renderWidgets(errors=[]) {
    const names=Object.values(widgets).map(widget=>widget.name);
    byId("widgetStatus").textContent=[names.length?"Загружено "+names.length+" · "+names.join(", "):
      "Используются встроенные конструкции.",...errors].join(" · ");
  }
  byId("widgetFolder").onchange=async event=>{
    const files=[...event.target.files];
    if (!files.length) return;
    const current=++widgetTicket;
    byId("rulesApply").disabled=byId("recalculate").disabled=true;
    byId("widgetStatus").textContent="Читаю виджеты…";
    try {
      const {catalog,errors}=await core.readWidgetCatalog(files);
      if (current!==widgetTicket) return;
      widgets=catalog;
      renderWidgets(errors);
      updateEffect();
    } finally {
      if (current===widgetTicket) byId("rulesApply").disabled=byId("recalculate").disabled=false;
    }
  };

  function draft() {
    const level=byId("inserterResearch").value;
    return {policy:readPolicy(),research:level===""?null:Number(level),zones:byId("zones").checked,
      scenarioLimit:byId("scenarioLimit").value,scenarioVariants:byId("scenarioVariants").value,
      scenarios:readStages()};
  }
  function updateEffect() {
    byId("rulesError").textContent="";
    const impact=settingsImpact(saved.settings,draft(),widgets!==saved.widgets);
    byId("settingsEffect").textContent=!saved.loaded?"Настройки применятся при загрузке плана.":
      impact==="plan"?"Поиск начнётся заново. Закрепления блоков сбросятся.":
      impact==="search"?"Раскладка фабрики будет пересчитана. Закрепления сохранятся.":"";
  }
  form.onchange=updateEffect;
  form.oninput=event=>{if (event.target.type==="number") updateEffect()};
  byId("rulesButton").onclick=()=>{
    saved=getState();
    const {policy,research,zones,scenarioLimit,scenarioVariants,scenarios}=saved.settings;
    priorities=[...policy.priorities];
    profile.value=policy.profile;
    showPreset(policy);
    if (useEda) byId("compactBlocks").checked=policy.compactBlocks;
    for (const [id,{input}] of rules) input.checked=!policy.disabled.includes(id);
    byId("inserterResearch").value=String(research ?? "");
    byId("zones").checked=zones;
    byId("scenarioLimit").value=scenarioLimit;
    byId("scenarioVariants").value=scenarioVariants;
    byId("recalculate").hidden=!saved.overview;
    byId("rulesApply").disabled=byId("recalculate").disabled=false;
    widgets=saved.widgets;
    byId("widgetFolder").value="";
    renderWidgets();
    renderPriorities();
    syncRules(scenarios);
    activate("profilePanel");
    dialog.showModal();
  };
  byId("rulesCancel").onclick=byId("rulesClose").onclick=()=>dialog.close();
  dialog.onclose=()=>{widgetTicket++};
  byId("recalculate").onclick=()=>submit(true);
  form.onsubmit=event=>{
    event.preventDefault();
    submit(false);
  };
  function submit(recalculate) {
    if (byId("rulesApply").disabled) return;
    const invalid=form.querySelector("input:invalid");
    if (invalid) {
      activate("searchPanel");
      invalid.reportValidity();
      return;
    }
    try {
      apply(draft(),widgets,recalculate);
      dialog.close();
    } catch (error) {byId("rulesError").textContent=error.message}
  }
}
