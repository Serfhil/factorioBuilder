"use strict";

function swapBeltLanes(lanes) {
  return {left:lanes.right,right:lanes.left};
}

// x — смещение начала локальных координат. При отражении меняются также
// дробные точки рук, направления устьев и концы подземных пар.
function columnGeometry(template,index,x,mirrored,keepEndpoints=false) {
  const locate=v=>x+(mirrored?-v:v);
  const point=([px,py])=>[locate(px),py];
  const entities=[];
  for (const original of template.entities) {
    if (!keepEndpoints && ["loader","source","sink"].includes(original.kind)) continue;
    const e={...original,column:index,x:locate(original.x+(mirrored?original.w-1:0))};
    // После объединения линий последний тайл может оказаться посреди общей ленты.
    if (!keepEndpoints && e.endFeedDirection!==undefined) {
      e.direction=e.endFeedDirection;
      delete e.endFeedDirection;
    }
    e.position={x:e.x+(e.w-1)/2,y:e.y+(e.h-1)/2};
    if (mirrored && e.direction!==undefined) e.direction=(16-e.direction)%16;
    if (mirrored && e.endFeedDirection!==undefined) e.endFeedDirection=(16-e.endFeedDirection)%16;
    if (mirrored && e.socketFace!==undefined) e.socketFace=(16-e.socketFace)%16;
    if (e.kind==="machine") e.mirror=mirrored!==!!original.mirror;
    if (e.pickup) e.pickup=point(original.pickup);
    if (e.drop) e.drop=point(original.drop);
    if (e.pair) e.pair=point(original.pair);
    if (e.fluidPorts) e.fluidPorts=e.fluidPorts.map(p=>({...p,x:locate(p.x),face:mirrored?(16-p.face)%16:p.face}));
    if (mirrored && e.output_priority) e.output_priority=e.output_priority==="left"?"right":"left";
    if (mirrored && e.lanes) e.lanes=swapBeltLanes(e.lanes);
    if (mirrored && e.laneItems) e.laneItems=swapBeltLanes(e.laneItems);
    if (mirrored && e.pickupRates) e.pickupRates=swapBeltLanes(e.pickupRates);
    if (mirrored && e.pickupItems) e.pickupItems=swapBeltLanes(e.pickupItems);
    if (mirrored && e.sideLoad) e.sideLoad=e.sideLoad==="left"?"right":"left";
    if (e.laneItems && e.kind==="belt") e.mixId=index;
    if (mirrored && e.kind==="arm" && !e.direct) e.measured=e.mirrorMeasured;
    if (mirrored && e.dropLane) e.dropLane=e.dropLane==="left"?"right":"left";
    entities.push(e);
  }
  const ports=template.ports.map(p=>({...p,x:locate(p.x),columns:[index]}));
  const lines=template.lines.map(l=>{
    const line={...l,columns:[index]};
    if (mirrored && line.lanes) line.lanes=swapBeltLanes(line.lanes);
    return line;
  });
  return {entities,ports,lines};
}

function positionColumn(template,index,x,high,low,plan,reverse=false) {
  const mirrored=(index%2===1)!==reverse;
  const {entities,ports,lines}=columnGeometry(template,index,x,mirrored);
  for (const [i,port] of ports.entries()) {
    const line=lines[i];
    const sign=port.input?1:-1;
    const endpointY=port.input?low:high;
    const lastY=endpointY-sign*(port.fluid?1:2);
    const end=entities.find(e=>e.x===port.x && e.y===port.y && e.resource===port.name);
    for (let y=port.y; y!==lastY;) {
      y+=sign;
      if (port.fluid) {
        entities.push({name:plan.equipment("pipe")[0].name,kind:"pipe",column:index,x:port.x,y,
          position:{x:port.x,y},w:1,h:1,resource:port.name});
      } else {
        const segment={...end,y,position:{x:port.x,y},lanes:{...line.lanes}};
        if (segment.sideLoad) {
          segment.direction=0;
          delete segment.sideLoad;
        }
        entities.push(segment);
      }
    }
    port.y=lastY;
  }
  attachTestEndpoints(plan,ports,(name,kind,px,y,props)=>{
    entities.push({name,kind,x:px,y,w:1,h:1,position:{x:px,y},column:index,...props});
  });
  return {entities,lines,ports};
}

function joinColumns(block,column,plan) {
  const portKey=p=>[p.x,p.input].join();
  const trackKey=(x,name)=>[x,name].join();
  const byTrack=new Map(block.ports.map((p,i)=>[portKey(p),i]));
  const shared=new Map(),sharedTracks=new Set();
  for (const [j,p] of column.ports.entries()) {
    const i=byTrack.get(portKey(p));
    if (i===undefined) continue;
    const q=block.ports[i],a=block.lines[i],b=column.lines[j];
    if (p.name!==q.name || p.input!==q.input || p.y!==q.y || p.fluid!==q.fluid || p.loader!==q.loader) return null;
    if (a.lanes && (a.lanes.left+b.lanes.left>a.laneLimit+1e-8 ||
        a.lanes.right+b.lanes.right>a.laneLimit+1e-8 ||
        a.rate+b.rate>plan.entities[p.loader].speed*480+1e-8)) return null;
    shared.set(j,i);
    sharedTracks.add(trackKey(p.x,p.name));
  }
  const tiles=indexTiles(block.entities);
  const additions=[],replacements=new Map();
  const fluid=e=>e && (e.kind==="pipe" || e.kind==="underground" || e.fluid);
  const hasFace=(e,d)=>e.kind!=="underground" || e.direction===d;
  for (const e of column.entities) {
    const old=tiles.get([e.x,e.y].join());
    if (old) {
      const samePair=e.kind==="underground" && old.direction===e.direction &&
        old.pair?.[0]===e.pair[0] && old.pair?.[1]===e.pair[1];
      if (!sharedTracks.has(trackKey(e.x,e.resource)) || e.laneItems || old.laneItems || e.sideLoad || old.sideLoad ||
          e.widgetBelt || old.widgetBelt ||
          (!samePair && !["belt","pipe","loader","source","sink"].includes(e.kind)) ||
          old.kind!==e.kind || old.name!==e.name || old.resource!==e.resource) return null;
      const joined={...old,columns:[...(old.columns || [old.column]),e.column]};
      if (e.socketFace!==undefined) {
        if (old.socketFace!==undefined && old.socketFace!==e.socketFace) joined.sharedSocket=true;
        joined.socketFace=e.socketFace;
      }
      if (e.lanes) {
        const lanes={left:e.lanes.left+old.lanes.left,right:e.lanes.right+old.lanes.right};
        if (Math.max(lanes.left,lanes.right)>e.laneLimit+1e-8) return null;
        joined.lanes=lanes;
      }
      replacements.set(old,joined);
    } else {
      if (e.w>1 || e.h>1) {
        for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++)
          if (tiles.has([x,y].join())) return null;
      }
      additions.push(e);
    }
    if (!fluid(e)) continue;
    for (const [dx,dy,d] of [[1,0,4],[-1,0,12],[0,1,8],[0,-1,0]]) {
      const n=tiles.get([e.x+dx,e.y+dy].join());
      if (fluid(n) && hasFace(e,d) && hasFace(n,(d+8)%16) &&
        (e.resource!==n.resource || (!sharedTracks.has(trackKey(e.x,e.resource)) &&
          !sharedTracks.has(trackKey(n.x,n.resource))))) return null;
    }
  }
  const ports=[...block.ports],lines=[...block.lines];
  for (const [j,p] of column.ports.entries()) {
    const i=shared.get(j),b=column.lines[j];
    if (i===undefined) {ports.push(p);lines.push(b);continue}
    const a=lines[i],columns=[...a.columns,...b.columns];
    ports[i]={...ports[i],columns};
    lines[i]={...a,columns,rate:a.rate+b.rate};
    if (a.lanes) lines[i].lanes={left:a.lanes.left+b.lanes.left,right:a.lanes.right+b.lanes.right};
  }
  const entities=block.entities.map(e=>replacements.get(e) || e).concat(additions);
  if (ports.some(p=>p.fluid) && pipeNetworkError(entities,pipeReach(plan.equipment("underground_pipe")[0]))) return null;
  return {entities,ports,lines};
}

function buildRecipeBlock(plan,recipe) {
  return recipeBlockVariants(plan,recipe)[0];
}

function recipeBlockVariants(plan,recipe) {
  return orientationVariants(plan,recipe,d=>buildOrientedBlock(plan,recipe,d));
}

function buildOrientedBlock(plan,recipe,direction,columnGap=0,preferredRow,reverse=false) {
  // Массив задаёт расстояния осей от правого ряда. У каждого ряда
  // остаются собственные руки, порты, отражение и проверка стыка.
  const offsets=Array.isArray(columnGap)?columnGap:null;
  const r=plan.recipes.get(recipe),total=Math.ceil(r.machines),n=Math.min(total,r.lanes);
  const base=Math.floor(total/n),extra=total%n;
  const flags={};
  if (preferredRow?.separateOutputs) flags.separateOutputs=true;
  if (preferredRow?.alternateFluid) flags.alternateFluid=true;
  if (preferredRow?.alignedSolidPorts) flags.alignedSolidPorts=true;
  if (preferredRow?.widgetSideBelts) flags.widgetSideBelts=preferredRow.widgetSideBelts;
  const rowPlan=scenarioRowPlan(plan,recipe,flags);
  const buildRow=(dir,count)=>preferredRow?.highRate ? buildShortHighRateRow(plan,recipe,count) :
    preferredRow?.productMode==="mixed-output" ?
    sortedOutputs(rowPlan,recipe,dir,count) : preferredRow?.sharedBelt &&
      requiredBeltInputs(rowPlan,rowPlan.recipes.get(recipe),count).length<4 ?
    buildSharedBeltColumn(rowPlan,recipe,dir,count,preferredRow.sharedBelt) :
    buildOrientedColumn(rowPlan,recipe,dir,count);
  const requested=base+(extra>0?1:0);
  const first=preferredRow?.count===requested?preferredRow:buildRow(direction,requested);
  const shorter=extra ? buildRow(first.direction,base) : first;
  function assemble(first,shorter) {
    const templates=Array.from({length:n},(_,i)=>i<extra?first:shorter);
    const a=blockBounds(first.entities),b=blockBounds(shorter.entities);
    const high=Math.min(a.top,b.top),low=Math.max(a.bottom,b.bottom);
    let block=positionColumn(first,0,0,high,low,plan,reverse);
    const under=first.ports.some(p=>p.fluid) ? plan.equipment("underground_pipe")[0] : null;
    for (let i=1;i<n;i++) {
      const template=templates[i],original=blockBounds(template.entities);
      const mirrored=(i%2===1)!==reverse;
      const localRight=mirrored?-original.left:original.right;
      // Первая колонка справа: выход базового ряда смотрит в общий коридор пары.
      let x;
      if (offsets) {
        const origin=block.entities.find(e=>e.kind==="machine").position.x;
        const center=template.entities.find(e=>e.kind==="machine").position.x;
        x=origin-offsets[i]-(mirrored?-center:center);
      } else {
        const gap=typeof columnGap==="function"?columnGap(i):columnGap;
        x=blockBounds(block.entities).left-localRight-gap;
      }
      const isolatedX=offsets?x:x-2;
      let next;
      do {
        const column=positionColumn(template,i,x,high,low,plan,reverse);
        next=joinColumns(block,column,plan);
        if (!next && under) {
          const left=tunnelStraightPipes(column.entities,under,undefined,2);
          const right=tunnelStraightPipes(block.entities,under,undefined,2);
          if (left!==column.entities) next=joinColumns(block,{...column,entities:left},plan);
          if (!next && right!==block.entities) next=joinColumns({...block,entities:right},column,plan);
          if (!next && left!==column.entities && right!==block.entities)
            next=joinColumns({...block,entities:right},{...column,entities:left},plan);
        }
        x--;
      } while (!next && x>=isolatedX);
      if (!next) throw new RowGeometryConflict("Нарушена связность при размещении колонки "+(i+1)+".");
      block=next;
    }
    if (under) block.entities=tunnelStraightPipes(block.entities,under);
    const bounds=blockBounds(block.entities);
    const count=templates.reduce((sum,s)=>sum+s.count,0);
    const warnings=[...new Set(templates.flatMap(s=>s.warnings))];
    if (n<r.lanes) warnings.push("Пустых колонок по плану: "+(r.lanes-n)+".");
    const scene={...block,width:bounds.width,height:bounds.height,count,columns:n,sharedBelt:first.sharedBelt,
      alignedSolidPorts:first.alignedSolidPorts,
      widgetSideBelts:first.widgetSideBelts,
      fixedColumnGap:!!offsets || typeof columnGap==="function",
      direction:first.direction,warnings,errors:[]};
    turnInserterBeltEnds(scene);
    scene.errors=validateScene(scene,plan);
    if (count<total) scene.errors.push("План требует "+total+" машин, пропускная способность заданных колонок допускает "+count+".");
    // Общий выход блока снова свёл бы потоки разных рядов к одному
    // порту. В этой ветви оставляем отдельные линии до трассировки фабрики.
    if (offsets) return scene;
    return compactRecipeBlock(plan,recipe,compactPipeColumns(scene,plan));
  }
  let invalid,conflict;
  const more=layoutContinuations.get(first), moreShort=extra && layoutContinuations.get(shorter);
  const candidates=(function*(){
    const shortRows=[shorter];
    function* attempt(a,b) {
      try {
        const scene=assemble(a,b);
        if (!scene.errors.length) yield scene;
        else invalid ??=scene;
      } catch(error) {
        if (!(error instanceof RowGeometryConflict)) throw error;
        conflict=error;
      }
    }
    yield* attempt(first,shorter);
    if (moreShort) for (const short of moreShort) {
      shortRows.push(short);
      yield* attempt(first,short);
    }
    if (more) for (const next of more) {
      if (extra) for (const short of shortRows) yield* attempt(next,short);
      else yield* attempt(next,next);
    }
  })();
  const result=candidates.next();
  if (result.done) {if (invalid) return invalid;throw conflict}
  if (more || moreShort) layoutContinuations.set(result.value,candidates);
  return result.value;
}
