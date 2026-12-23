"use strict";

// Делим поток между параллельными лентами пропорционально числу
// манипуляторов. Одна непрерывная сторона принимает до h рук. У пары
// дорожек доступные места ограничены геометрией виджета и устьями.
function* highRateAssignments(streams,belt,loader,plan,arm,count,h,room=4) {
  if (!streams.length) {yield [];return}
  const [stream,...rest]=streams;
  const profile=side=>measuredInserterRate(plan,arm,belt,stream,side)?.rate || 0;
  const speed=Math.min(profile("west"),profile("east"));
  if (!speed) return;
  const capacity=Math.min(belt.speed*(stream.input?480:240),loader.speed*480);
  const required=Math.max(1,Math.ceil(stream.rate/speed-1e-10));
  if (required>2*h) return;
  // У каждой линии должна остаться хотя бы одна рука. Дополнительную
  // пробуем только когда иначе не хватает пропускной способности ленты.
  const minTracks=Math.max(1,Math.ceil(count*stream.rate/capacity-1e-10));
  const hands=Math.max(required,minTracks);
  function* split(left,parts,bound) {
    if (!parts) {if (!left) yield [];return}
    for (let n=Math.min(bound,left-parts+1);n>=Math.ceil(left/parts);n--) {
      const rate=stream.rate*n/hands;
      if (rate*count>capacity+flowTolerance) continue;
      for (const tail of split(left-n,parts-1,n)) yield [{...stream,rate,hands:n},...tail];
    }
  }
  for(let tracks=minTracks;tracks<=Math.min(hands,room-rest.length);tracks++) {
    for(const group of split(hands,tracks,h))
      for (const tail of highRateAssignments(rest,belt,loader,plan,arm,count,h,room-tracks))
        yield [...group,...tail];
  }
}

function highRateSlot(plan,belt,slot,h) {
  const {arm,stream,side,widget,widgetTrack}=slot;
  const measured=measuredInserterRate(plan,arm,belt,stream,side>0?"west":"east");
  const mirrorMeasured=measuredInserterRate(plan,arm,belt,stream,side>0?"east":"west");
  const hand=stream.rate/stream.hands;
  if (!measured || !mirrorMeasured || hand>Math.min(measured.rate,mirrorMeasured.rate)+flowTolerance) return;
  if (!widget) {
    const rows=Array.from({length:h},(_,i)=>i).sort((a,b)=>Math.abs(a-(h-1)/2)-Math.abs(b-(h-1)/2));
    return {...slot,measured,mirrorMeasured,rows:rows.slice(0,stream.hands)};
  }
  const path=widget.paths[widgetTrack];
  // Поворот доступен для забора с ленты, но не для выкладки поперёк
  // ленты. Приоритет у стандартного места захвата и прямых участков.
  const widgetTaps=[0,1].map(half=>path.filter((p,i)=>p.dx===0 &&
      Math.floor(p.dy/h)===half && (p.direction===0 || stream.input && path[i-1]?.direction===0))
    .sort((a,b)=>Number(b.dy===widget.taps[widgetTrack][half])-Number(a.dy===widget.taps[widgetTrack][half]) ||
      Number(a.direction!==0)-Number(b.direction!==0))
    .slice(0,stream.hands).map(p=>p.dy));
  if (widgetTaps.some(t=>t.length!==stream.hands)) return;
  return {...slot,measured,mirrorMeasured,widgetTaps};
}

function buildShortHighRateRow(plan,id,count) {
  const next=edaHighRateRows(plan,id,1,count).next();
  if (next.done) throw new RowGeometryConflict("Нет подключения параллельных лент укороченного ряда: "+id);
  return next.value;
}

function* edaHighRateRows(plan,id,limit=2,requestedCount) {
  if (!plan.eda || !scenarioEnabled(plan,"side-belts-widget")) return;
  const local=scenarioRowPlan(plan,id),r=local.recipes.get(id),{w,h}=r.machine.size;
  const count=requestedCount ?? Math.ceil(r.machines/r.lanes);
  const widget=plan.widgets?.sideBelts || pairedSideTracks;
  if (widget.pitch!==2*h || !r.streams.length || r.streams.length>4 ||
      r.streams.some(s=>s.fluid) || r.streams.filter(s=>!s.input).length!==1) return;
  const first=key=>local.equipment(key)[0],belt=first("belt");
  const name=belt?.family?.find(n=>plan.entities[n]?.category==="loader-1x1");
  if (!name) return;
  const loader=[name,plan.entities[name]],keys=new Set();
  for (const arm of plan.equipment("inserter")) {
    for (const streams of highRateAssignments(r.streams,belt,loader[1],local,arm,count,h)) {
      for (const assignment of widgetSideAssignments(streams,w,h,[arm],widget)) {
        const slots=assignment.map(slot=>highRateSlot(local,belt,slot,h));
        if (slots.some(s=>!s)) continue;
        let row;
        try {
          row=assembleAssignedColumn({plan:local,recipe:id,recipeData:r,w,h,first,belt,loader,speed:belt.speed*480,
            count,desired:count,direction:0,clearance:0,fluidLines:[],dirs:routeDirs,tile:n=>Math.floor(n+.5)},slots);
        } catch (error) {
          if (error instanceof RowGeometryConflict) continue;
          throw error;
        }
        if (row.errors.length) continue;
        const key=layoutKey(row);
        if (keys.has(key)) continue;
        keys.add(key);
        row.highRate=true;
        row.warnings.push("Скорость рук на поворотах и подземных лентах оценена по прямому участку.");
        yield row;
        if (keys.size>=limit) return;
      }
    }
  }
}
