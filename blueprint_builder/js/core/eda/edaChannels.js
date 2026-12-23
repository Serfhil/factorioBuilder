"use strict";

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
