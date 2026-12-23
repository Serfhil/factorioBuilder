"use strict";

// Независимые дорожки вдоль ряда. Внешняя дорожка на двух соседних
// строках заходит к руке и возвращается. Внутренние проходят под ней.
function edaSidePaths(machines,side,taps,streams,reach) {
  const edge=machines[0].x+(side<0?0:machines[0].w-1);
  const x=i=>edge+side*(2+i);
  const bottom=Math.max(...machines.map(m=>m.y+m.h)),top=Math.min(...machines.map(m=>m.y))-3;
  const occupied=new Set(),paths=[];
  for (let i=taps.length-1;i>=0;i--) {
    const path=[],dy=taps[i],input=streams[i].input;
    const rows=new Set(machines.map(m=>m.y+dy));
    const add=(j,y,direction,tap=false)=>path.push({x:x(j),y,direction,tap});
    for (let y=bottom;y>=top;y--) {
      if (i && rows.has(y)) {
        for(let j=i;j>0;j--) add(j,y,side>0?12:4);
        add(0,y,0,true);
      } else if (i && rows.has(y+1)) {
        for(let j=0;j<i;j++) add(j,y,side>0?4:12);
        add(i,y,0);
      } else add(i,y,0,rows.has(y));
    }
    // У выхода лента начинается у первой выкладки. У входа —
    // заканчивается у последнего забора, иначе появляется тупик.
    if (input) path.length=path.findLastIndex(p=>p.tap)+1;
    else path.splice(0,path.findIndex(p=>p.tap));
    const key=p=>routeKey(p.x,p.y);
    const joined=[];
    for (let k=0;k<path.length;k++) {
      const p=path[k];
      if (!occupied.has(key(p))) {joined.push(p);continue}
      const start=joined.at(-1);
      if (!start || start.type || start.direction!==0 ||
          joined.length>1 && joined.at(-2).x!==start.x) return;
      // У двух разных тоннелей должно быть по своему устью.
      let end=k;
      while (end<path.length && (occupied.has(key(path[end])) ||
          end+1<path.length && occupied.has(key(path[end+1])))) end++;
      const finish=path[end];
      if (!finish || finish.direction!==0 || finish.x!==start.x || start.y-finish.y>reach ||
          path.slice(k,end).some(q=>q.tap || q.x!==start.x)) return;
      start.type="input";start.pair=[finish.x,finish.y];
      finish.type="output";finish.pair=[start.x,start.y];
      joined.push(finish);
      k=end;
    }
    for (const p of joined) occupied.add(key(p));
    paths[i]=joined;
  }
  return paths;
}

function edaSideTaps(machines,side,streams,tiles,reach) {
  const {x,w,h}=machines[0],armX=side<0?x-1:x+w;
  const free=[];
  for (let y=0;y<h;y++)
    if (machines.every(m=>!tiles.has(routeKey(armX,m.y+y)))) free.push(y);
  const taps=[];
  function choose() {
    if (taps.length===streams.length)
      return edaSidePaths(machines,side,taps,streams,reach);
    for (const y of free) {
      if (taps.includes(y)) continue;
      taps.push(y);
      const result=choose();
      if (result) return result;
      taps.pop();
    }
  }
  return choose();
}

function edaAddSide(row,plan,side,paths,streams,belt,tunnel,loader) {
  const add=(...args)=>appendProductTrack(row,...args);
  const laneLimit=belt.speed*240;
  for (const [i,path] of paths.entries()) {
    const stream=streams[i],{input,name,rate}=stream,total=rate*row.count;
    if (total>Math.min(input?2*laneLimit:laneLimit,plan.entities[loader].speed*480)+flowTolerance) return false;
    const options=plan.equipment("inserter").filter(arm=>arm.pickup_position?.[0]===0 && arm.pickup_position[1]===-1 &&
      arm.insert_position?.[0]===0 && Math.round(arm.insert_position[1])===1 && (input || arm.filter_count>0));
    const profile=options.map(arm=>{
      const samples=["east","west"].map(dir=>measuredInserterRate(plan,arm,belt,stream,dir));
      if (samples.some(s=>!s || s.rate+flowTolerance<rate)) return;
      return {arm,measured:samples[side>0?1:0],mirrorMeasured:samples[side>0?0:1]};
    }).find(Boolean);
    if (!profile) return false;
    const {arm,measured,mirrorMeasured}=profile;
    const full={left:total/2,right:total/2},lanes=input?{...full}:emptyLanes();
    for (const {x,y,direction,tap,type,pair} of path) {
      const tile=add(type?tunnel:belt.name,type?"beltTunnel":"belt",x,y,
        {resource:name,direction,laneLimit,lanes:{...lanes},widgetBelt:true,...(type?{type,pair}:{})});
      if (!tap) continue;
      const sign=input?side:-side;
      const hand=add(arm.name,"arm",x-side,y,{resource:name,input,rate,measured,mirrorMeasured,direction:sign>0?4:12,
        pickup:[x-side+sign,y],drop:[x-side-sign*arm.insert_position[1],y]});
      if (input) {
        hand.pickupRates={left:rate/2,right:rate/2};
        for(const lane of beltSides) lanes[lane]-=rate/2;
      } else {
        hand.itemFilter=name;
        hand.dropLane=farLane(hand,tile);
        lanes[hand.dropLane]+=rate;
        tile.lanes={...lanes};
      }
    }
    const {x,y}=input?path[0]:path.at(-1);
    row.ports.push({x,y,input,name,loader});
    row.lines.push({input,name,rate:total,laneLimit,lanes:input?full:{...lanes}});
  }
  return true;
}

function* edaMultiRows(plan,id,limit=2) {
  if (!plan.eda || !scenarioEnabled(plan,"side-belts-widget")) return;
  const local=scenarioRowPlan(plan,id),r=local.recipes.get(id);
  const solids=r.streams.filter(s=>!s.fluid),fluids=r.streams.filter(s=>s.fluid);
  if (solids.length<3 || solids.length>6 || solids.filter(s=>!s.input).length<3 ||
      solids.some(s=>s.input && solids.some(t=>!t.input && t.name===s.name))) return;
  const belt=local.equipment("belt")[0];
  const member=kind=>belt?.family?.find(name=>plan.entities[name]?.category===kind);
  const loader=member("loader-1x1"),tunnel=member("underground-belt");
  if (!loader || !tunnel) return;
  const reach=plan.entities[tunnel].max_distance;
  const count=Math.ceil(r.machines/r.lanes);
  const groups=[solids.slice(0,Math.ceil(solids.length/2)),solids.slice(Math.ceil(solids.length/2))];
  const bare=rowWithStreams({...local,edaBeltCorridors:{"-1":1+groups[0].length,1:1+groups[1].length}},id,fluids);
  const candidates=[];
  for (const direction of (fluids.length?[0,4,8,12]:[0])) for(let gap=0;gap<=3;gap++) {
    let row;
    try {row=buildColumnAtClearance(bare,id,gap,direction,count)}
    catch(error){if(error instanceof RowGeometryConflict)continue;throw error}
    const tiles=indexTiles(row.entities),machines=row.entities.filter(e=>e.kind==="machine");
    const start=row.ports.length;
    let ok=true;
    for (const [index,group] of groups.entries()) {
      const side=index?1:-1;
      const paths=edaSideTaps(machines,side,group,tiles,reach);
      if (!paths || !edaAddSide(row,local,side,paths,group,belt,tunnel,loader)) {ok=false;break}
    }
    if (!ok) continue;
    attachTestEndpoints(local,row.ports.slice(start),(...args)=>appendProductTrack(row,...args));
    turnInserterBeltEnds(row);
    setInserterResearchWarning(row);
    row.warnings.push("Скорость рук у подземной ленты и поворотов оценена по прямому участку.");
    row.cellSynthesis=true;
    row.sideCorridors=true;
    finishProductRow(local,row,"cell");
    if (!row.errors.length) {
      candidates.push({row,metrics:scenarioMetrics(row,local)});
      break;
    }
  }
  candidates.sort((a,b)=>compareScenarioMetrics(a.metrics,b.metrics,plan));
  for (const {row} of candidates.slice(0,limit)) yield row;
}

// У зеркальных рядов одинаковые выходы могут оказаться в разных концах
// блока. Отводим им соседние места на периметре, оставляя место под
// поперечные обходы. Канал предметов учитывает свободный проход труб.
function* edaOutputChannels(plan,layout) {
  if (layout.blocks.length!==1 || layout.reservations?.length || layout.backbone ||
      layout.ports.some(p=>portOutward(p)!==(p.input?8:0))) return;
  const outputs=layout.ports.filter(p=>!p.input && !p.fluid);
  const inputs=layout.ports.filter(p=>p.input && !p.fluid);
  const fluids=new Set(layout.ports.filter(p=>p.fluid).map(p=>p.name));
  const banks=new Map();
  for (const p of outputs) {
    if (!banks.has(p.name)) banks.set(p.name,[]);
    banks.get(p.name).push(p.x);
  }
  if (banks.size<3 || !fluids.size || outputs.length<=banks.size ||
      inputs.some(p=>banks.has(p.name)) || !layout.entities.some(e=>e.widgetBelt)) return;
  const bounds=blockBounds(layout.entities),margin=Math.max(...Array.from(banks.values(),xs=>xs.length));
  const bottom=bounds.bottom+inputs.length+4;
  for (const extra of [0,fluids.size]) for (const sign of [1,-1]) {
    const positions=new Map();
    let offset=0;
    for (const [name,xs] of banks) {
      const center=Math.round((Math.min(...xs)+Math.max(...xs)-xs.length+1)/2);
      positions.set(name,center+sign*offset);
      offset+=xs.length+2;
    }
    const top=bounds.top-outputs.length-2-extra;
    const channel={positions,top,bottom,left:bounds.left-margin,right:bounds.right+margin};
    try {
      const result=routePackedFactory(plan,layout,false,undefined,{channel,margin:0});
      if (result.errors.length) continue;
      result.edaRouting={gap:0,iteration:0,history:0};
      workingStages.set(result,layout);
      yield result;
      return;
    } catch(error) {
      if (!(error instanceof FactoryRouteConflict)) throw error;
    }
  }
}
