"use strict";

// Настройки проекта — обычные данные. Пока диалог открыт, поиск и экспорт
// читают последнюю применённую версию, а поля содержат независимый черновик.
const stageTitles=["Ряд","Блок","Компоновка","Трассы","Электросеть"];

// Ключ base повторяется на каждом шаге. Остальные идентификаторы общие
// для настроек, вариантов автоматического поиска и сохранённых проектов.
const scenarioHelp={
  auto:"Построитель сам подбирает способ для этого этапа из разрешённых в настройках.",
  base1:"Для каждого предмета пробует отдельную ленту, для каждой жидкости — отдельную трубу. При большом потоке добавляет линии.",
  base2:"Распределяет машины рецепта по рядам и зеркально разворачивает соседние ряды, чтобы они могли делить линии.",
  base3:"Расставляет блоки по порядку производства. Сначала поставщики, затем блоки, которым нужна их продукция.",
  base4:"Соединяет порты блоков и выводит внешние линии к границам фабрики. Если линии мешают друг другу, пробует другой порядок прокладки.",
  base5:"Расставляет опоры так, чтобы запитать все машины и соединить их с источником в пределах длины провода.",
  "end-output":"Выводит продукцию с торца ряда. Совместимые ингредиенты подаёт парами по разным сторонам одной ленты.",
  "mixed-output":"Собирает два продукта на общей ленте и разделяет их фильтрами на выходе. Экономит место вдоль ряда.",
  alternating:"Чередует ориентацию машин с жидкостными портами. Проверяет, можно ли так сократить число труб и подземных переходов.",
  "shared-belt":"Подаёт два ингредиента по разным сторонам одного конвейера, если каждому хватает пропускной способности своей стороны.",
  "side-belts-widget":"Подводит две ленты сбоку и проводит одну под землёй. Помогает разместить подачу в тесном ряду.",
  "lane-shift":"Перекладывает часть продукции на вторую сторону ленты, когда одной стороны не хватает для выпуска всего ряда.",
  "aligned-ports":"Размещает подачу и выгрузку на одной оси. Подходит для одиночной машины с одним входом и одним выходом для предметов.",
  "beacon-gap":"Оставляет между рядами каждой пары место для маяков. Ширину зазора можно задать в разделе «Поиск».",
  compactBlocks:"Объединяет совместимые линии одного ресурса, чтобы уменьшить число внешних подключений и сундуков.",
  manual:"Сохраняет выбранные вручную блоки рецептов. Остальные блоки построитель подбирает сам.",
  "align-rows":"Ставит ряды поставщика напротив рядов потребителя. При совпадении потоков ленты между ними можно провести прямо.",
  network:"Учитывает, какие блоки передают друг другу ресурсы и сколько лент им нужно. Помогает сблизить связанные рецепты.",
  direct:"Манипулятор передаёт продукт из одной машины сразу в другую. Подходит для пар машин с равными потоками.",
  "align-links":"При равной площади предпочитает размещение, где связанные входы и выходы блоков ближе друг к другу.",
  rotate:"Поворачивает блок вместе с лентами, трубами и портами. В разделе «Поиск» можно выбрать угол 90°, 180° или 270°.",
  corridor:"Оставляет свободную полосу для линии электропередачи. Она нужна для способа «Опоры в проходе».",
  bus:"Размещает блоки по сторонам общей полосы и старается провести через неё межблочные линии.",
  flexible:"Укорачивает подводки до рабочих участков у машин и пробует объединить внешние входы одного ресурса.",
  "global-routing":"Оценивает, сколько лент поместится между блоками. При заторе пробует переложить мешающие линии или расширить проход.",
  "port-access":"Подбирает места для разделителей у входов и выходов. Полезно, когда к одному порту подходят несколько линий.",
  "remote-junctions":"Выносит развилки из тесной зоны у машин в свободные проходы между блоками.",
  "grid-junctions":"Размещает блоки рядами и оставляет поперечные проходы для развилок. Помогает развести много пересекающихся линий.",
  channels:"Выделяет ветвям отдельные проходы и использует подземные переходы на пересечениях. Требует компоновку «По уровням».",
  "adaptive-grid":"Меняет расстояние между опорами в зависимости от расположения потребителей и дальности проводов.",
  "corridor-power":"Ставит опоры в проходе, оставленном на этапе размещения блоков. Требует базовую трассировку.",
  branches:"Начинает с опоры у источника и по очереди подключает ближайшие опоры к уже запитанной сети.",
  synthesis:"Подбирает для каждого рецепта сочетание входов, выходов и манипуляторов с учётом нагрузки на линии.",
  "shared-columns":"Пробует обслужить два соседних ряда одной линией между ними, если её хватает на оба ряда.",
  congestion:"Сравнивает размещения по длине связей и загрузке проходов, чтобы уменьшить число заторов при прокладке.",
  negotiate:"Даёт заблокированной линии приоритет в следующей попытке и старается обойти участки, где уже возникал конфликт."
};

function scenarioHint(step,id,compact=false) {
  if (id==="base" && +step===1 && compact)
    return "Пробует объединить совместимые входы ряда на одной ленте. Для остальных ингредиентов оставляет отдельные линии.";
  const key=id==="base"?"base"+step:id;
  return Object.hasOwn(scenarioHelp,key)?scenarioHelp[key]:"";
}

function describeScenario(element,text) {
  if (!text) return;
  element.dataset.scenarioHint=text;
  const control=element.querySelector("input") || element;
  control.setAttribute("aria-description",text);
  if (element.tagName==="OPTION" && !CSS.supports("appearance","base-select")) element.title=text;
}

function installScenarioHelp(dialog) {
  const tip=document.createElement("div");
  tip.id="scenarioTip";
  tip.setAttribute("role","tooltip");
  tip.hidden=true;
  if (tip.showPopover) tip.popover="manual";
  let anchor,timer;

  function hide() {
    clearTimeout(timer);
    if (!tip.hidden && tip.hidePopover) tip.hidePopover();
    tip.hidden=true;
    anchor=undefined;
  }
  function show() {
    if (!anchor?.isConnected || !anchor.getClientRects().length) return hide();
    const box=anchor.getBoundingClientRect();
    const parent=dialog.contains(anchor)?dialog:document.body;
    if (tip.parentNode!==parent) parent.append(tip);
    tip.textContent=anchor.dataset.scenarioHint;
    tip.hidden=false;
    if (tip.showPopover) tip.showPopover();
    const gap=10,w=tip.offsetWidth,h=tip.offsetHeight;
    let x=box.left,y=box.bottom+gap;
    if (box.right+gap+w<=innerWidth-gap) {
      x=box.right+gap;y=box.top+(box.height-h)/2;
    } else if (box.left-gap-w>=gap) {
      x=box.left-gap-w;y=box.top+(box.height-h)/2;
    } else if (y+h>innerHeight-gap) y=box.top-h-gap;
    tip.style.left=Math.max(gap,Math.min(x,innerWidth-w-gap))+"px";
    tip.style.top=Math.max(gap,Math.min(y,innerHeight-h-gap))+"px";
  }
  function enter(event) {
    if (event.pointerType==="touch") return;
    const target=event.target.closest("[data-scenario-hint]");
    if (!target || target===anchor) return;
    if (target.tagName==="SELECT" && CSS.supports("selector(:open)") && target.matches(":open")) return;
    hide();
    anchor=target;
    timer=setTimeout(show,260);
  }
  function leave(event) {
    if (anchor && !anchor.contains(event.relatedTarget)) hide();
  }
  document.addEventListener("pointerover",enter);
  document.addEventListener("pointerout",leave);
  document.addEventListener("focusin",event=>{if (event.target.matches(":focus-visible")) enter(event)});
  document.addEventListener("focusout",leave);
  document.addEventListener("scroll",()=>{if (!tip.hidden) hide()},true);
  document.addEventListener("pointerdown",hide,true);
  document.addEventListener("keydown",hide,true);
  dialog.addEventListener("close",hide);
  window.addEventListener("blur",hide);
  window.addEventListener("resize",hide);
}

// Группировка относится только к интерфейсу. Порядок сценариев в ядре
// и порядок параметров, сохранённых в проекте, остаются прежними.
const scenarioSections={
  1:{title:"Ленты и порты ряда",groups:[
    ["Подача ингредиентов",["shared-belt","side-belts-widget"]],
    ["Выгрузка продукции",["end-output","mixed-output","lane-shift"]],
    ["Расположение портов",["aligned-ports","alternating"]]
  ]},
  2:{title:"Сборка блока рецепта",groups:[
    ["Размещение маяков",["beacon-gap"]]
  ]},
  3:{title:"Размещение блоков",groups:[
    ["Ориентация и выравнивание",["align-rows","rotate"]],
    ["Связи между блоками",["network","align-links","direct"]],
    ["Магистрали и проходы",["bus","corridor"]]
  ]},
  4:{title:"Трассы между блоками",groups:[
    ["Подключение портов",["flexible","port-access","remote-junctions"]],
    ["Каналы и проходы",["channels","global-routing","grid-junctions"]]
  ]},
  5:{title:"Электросеть",groups:[
    ["Размещение опор",["adaptive-grid","corridor-power"]],
    ["Соединение опор",["branches"]]
  ]}
};

function scenarioGroups(step,methods) {
  const rest=new Map(methods.map(m=>[m.id,m])),groups=[];
  for (const [title,ids] of scenarioSections[step].groups) {
    const items=ids.map(id=>rest.get(id)).filter(Boolean);
    for (const {id} of items) rest.delete(id);
    if (items.length) groups.push({title,items});
  }
  // Новый способ остаётся доступен до добавления категории.
  if (rest.size) groups.push({title:"Другие способы",items:[...rest.values()]});
  return groups;
}
const parameterTitles={gap:"Зазор",turn:"Угол блока",width:"Ширина прохода",
  congestion:"Загрузка проходов",distance:"Длина связей",iteration:"Повтор",pass:"Зазор",history:"Тайлов с конфликтами",
  guided:"Прокладок по графу",repairs:"Перепрокладок",expansions:"Расширений"};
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
  installScenarioHelp(dialog);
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
  const sections=[];
  for (const [step,methods] of Object.entries(factoryScenarios)) {
    const group=document.createElement("details"),summary=document.createElement("summary");
    const number=document.createElement("span"),count=document.createElement("span");
    group.dataset.step=step;
    number.className="stepNumber";
    number.textContent=step;
    count.className="ruleCount";
    summary.append(number,scenarioSections[step].title,count);
    group.append(summary);
    group.ontoggle=()=>{
      if (!group.open || !group.clientHeight) return;
      const panel=byId("settingsContent");
      group.scrollIntoView({block:group.offsetHeight>panel.clientHeight-24?"start":"nearest"});
    };
    const groups=scenarioGroups(step,methods.filter(m=>!["base","manual"].includes(m.id) &&
      (!m.edaOnly || useEda)));
    function category(title) {
      const fieldset=document.createElement("fieldset"),legend=document.createElement("legend");
      legend.textContent=title;
      fieldset.append(legend);
      group.append(fieldset);
      return fieldset;
    }
    if (useEda && step==="2") {
      const compact=category("Объединение входов и выходов");
      const input=checkbox(compact,"Минимум сундуков (эксперимент)");
      input.id="compactBlocks";
      describeScenario(input.parentNode,scenarioHelp.compactBlocks);
      const hint=document.createElement("small");
      hint.textContent="Объединяет линии одного ресурса. Вместе со сценарием «Два ингредиента на ленте» собирает максимум пар малых потоков.";
      compact.append(hint);
    }
    for (const {title,items} of groups) {
      const part=category(title);
      for (const method of items) {
        const input=checkbox(part,method.title);
        input.value=method.id;
        if (method.hidden) {
          const note=document.createElement("span");
          note.className="automaticOnly";
          note.textContent="Только авто";
          input.parentNode.append(note);
        }
        rules.set(method.id,{input,requires:Object.values(method.requires || {}),hint:scenarioHint(step,method.id)});
      }
    }
    sections.push({count,inputs:[...group.querySelectorAll("input")]});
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
      const auto=new Option("Автоматический выбор","");
      describeScenario(auto,scenarioHelp.auto);
      select.add(auto);
      const methods=availableMethods(context,step);
      const option=m=>{
        const title=scenarioTitle(step,m,context),item=new Option(title,m.id);
        describeScenario(item,scenarioHint(step,m.id,title!==m.title));
        return item;
      };
      const base=methods.find(m=>m.id==="base");
      if (base) select.add(option(base));
      for (const {title,items} of scenarioGroups(step,methods.filter(m=>m!==base))) {
        const group=document.createElement("optgroup");
        group.label=title;
        group.append(...items.map(option));
        select.append(group);
      }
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
        describeScenario(select,select.selectedOptions[0].dataset.scenarioHint);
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
    for (const {input,requires,hint} of rules.values()) {
      const parent=requires.find(id=>rules.has(id) && !rules.get(id).input.checked);
      input.disabled=!!parent;
      const dependency=parent?" Сначала включите «"+rules.get(parent).input.parentNode.textContent+"».":"";
      describeScenario(input.parentNode,hint+dependency);
    }
    for (const {count,inputs} of sections) {
      const enabled=inputs.filter(input=>input.checked && !input.disabled).length;
      count.textContent=enabled+" из "+inputs.length;
      count.setAttribute("aria-label","Включено "+count.textContent);
      count.classList.toggle("partial",enabled<inputs.length);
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
