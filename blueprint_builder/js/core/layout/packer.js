"use strict";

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
