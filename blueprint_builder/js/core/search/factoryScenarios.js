"use strict";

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

