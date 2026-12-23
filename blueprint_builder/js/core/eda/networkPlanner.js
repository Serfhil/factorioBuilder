"use strict";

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
