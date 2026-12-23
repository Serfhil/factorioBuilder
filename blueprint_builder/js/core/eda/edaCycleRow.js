"use strict";

// Когда вход и выход совпадают, их нельзя схлопывать по имени предмета.
// Оставляем по две независимых дорожки с каждой стороны. Для оставшегося
// ресурса раздвигаем соседние машины и выводим ветки поперёк ряда.
function* edaCycleRows(plan,id,limit=2) {
  if (!plan.eda || !scenarioEnabled(plan,"side-belts-widget")) return;
  const local=scenarioRowPlan(plan,id),recipe=local.recipes.get(id);
  const belt=plan.equipment("belt")[0],count=Math.ceil(recipe.machines/recipe.lanes);
  const inputs=recipe.streams.filter(s=>s.input && !s.fluid);
  const outputs=recipe.streams.filter(s=>!s.input && !s.fluid);
  const fluids=recipe.streams.filter(s=>s.fluid);
  const recycled=s=>outputs.some(t=>s.name===t.name);
  if (!belt || !inputs.some(recycled) || count<2 || recipe.machine.size.h!==3 ||
      count*recipe.lanes!==recipe.machines || fluids.length>1 || outputs.length+fluids.length!==3) return;
  const widgetSideBelts=local.widgets?.sideBelts || pairedSideTracks;
  const under=belt.family?.find(n=>plan.entities[n]?.category==="underground-belt");
  const reach=plan.entities[under]?.max_distance;
  const gap=fluids.length?1:3;
  if (!(reach>=widgetSideBelts.pitch-1+gap) || !fluids.length && count%2) return;
  const capacity=scenarioEnabled(plan,"shared-belt")?belt.speed*240/count:0;
  const groups=inputGroups(inputs,capacity,2);
  const required=Math.floor(requiredBeltInputs(local,recipe,count).length/2);
  const ends=fluids.length?fluids:outputs.slice().sort((a,b)=>Number(inputs.some(s=>s.name===a.name))-Number(inputs.some(s=>s.name===b.name)));
  let remaining=limit;
  for (const streams of groups) {
    if (streams.filter(s=>s.mixed).length<required) continue;
    if (streams.length!==2 && !(fluids.length && streams.length===1 && streams[0].mixed)) continue;
    const sideInputs=streams.map(s=>{
      if (!s.mixed) return s;
      const mixed=s.mixed.slice().sort((a,b)=>Number(recycled(a))-Number(recycled(b)));
      return {...mixed[0],mixed,rate:s.rate};
    });
    for (const end of ends) {
      const branch=rowWithStreams({...local,widgetSideBelts},id,sideInputs.concat(outputs.filter(s=>s!==end)));
      let template;
      try {template=buildOrientedColumn(branch,id,0,count)}
      catch (error) {if (error instanceof RowGeometryConflict) continue;throw error}
      for (let row of scenarioVariants([template],32)) {
        if (row.errors.length) continue;
        const pairs=sideInputs.filter(s=>s.mixed);
        for (const input of pairs) {
          const port=row.ports.find(p=>p.input && p.name===input.name);
          if (!port) {row=null;break}
          row=attachMixedInputs(row,local,count,input,{},input!==pairs.at(-1));
          if (!row || row.errors.length) break;
        }
        if (!row || row.errors.length) continue;
        const expanded=expandCycleRow(row,gap,!!fluids.length);
        for (const side of [-1,1]) {
          const scene=copyScenarioData(expanded);
          const success=end.fluid?cycleFluidTrunk(scene,local,id,end,side):
            cycleProductTrunk(scene,local,end,side,belt,under,reach);
          if (!success) continue;
          let valid=true;
          for (const arm of scene.entities.filter(e=>e.kind==="arm")) {
            const prototype={...plan.entities[arm.name],name:arm.name};
            if (!arm.input) {
              if (!(prototype.filter_count>0)) valid=false;
              arm.itemFilter=arm.resource;
            }
            if (arm.pickupItems) {
              const input=sideInputs.find(s=>s.mixed && s.name===arm.pickupItems.left);
              const west=arm.pickup[0]>arm.x;
              arm.measured=mixedPickupRate(local,prototype,belt,input.mixed,west?"west":"east");
              arm.mirrorMeasured=mixedPickupRate(local,prototype,belt,input.mixed,west?"east":"west");
            }
            if (!arm.measured || !arm.mirrorMeasured ||
                Math.min(arm.measured.rate,arm.mirrorMeasured.rate)+flowTolerance<arm.rate) valid=false;
          }
          if (!valid) continue;
          const bounds=blockBounds(scene.entities);
          Object.assign(scene,{width:bounds.width,height:bounds.height,cycleRow:true,sharedBelt:undefined,
            ingredientPairs:sideInputs.filter(s=>s.mixed).map(s=>s.mixed.map(t=>t.name))});
          scene.warnings.push("Скорость рук у подземной ленты оценена по прямому участку.");
          setInserterResearchWarning(scene);
          scene.errors=validateScene(scene,plan);
          if (scene.errors.length) continue;
          yield scene;
          if (!--remaining) return;
        }
      }
    }
  }
}

// Двигаем целые горизонтальные сечения, сохраняя ссылки устьев. На каждом
// разрезе между машинами достраиваем только сквозные наземные дорожки.
function expandCycleRow(row,gap,every) {
  const machines=row.entities.filter(e=>e.kind==="machine").sort((a,b)=>a.y-b.y);
  const cuts=machines.slice(1).filter((m,i)=>every || i%2===0).map(m=>m.y);
  const offset=y=>gap*cuts.filter(c=>c<=y).length;
  const shift=({y})=>y+offset(y);
  const entities=[];
  const tiles=indexTiles(row.entities);
  for (const e of row.entities) {
    const n={...e,y:shift(e),position:{...e.position,y:shift(e.position)}};
    if (e.pair) n.pair=[e.pair[0],e.pair[1]+offset(e.pair[1])];
    for (const key of ["pickup","drop"]) if (e[key]) n[key]=[e[key][0],e[key][1]+offset(e.y)];
    entities.push(n);
    if (!cuts.includes(e.y) || e.kind!=="belt" || e.direction!==0) continue;
    const next=tiles.get(routeKey(e.x,e.y-1));
    if (next?.kind!=="belt" || next.resource!==e.resource) continue;
    const arms=row.entities.filter(a=>a.kind==="arm" && a.input && tileKey(a.pickup)===routeKey(e.x,e.y));
    const lanes={...e.lanes};
    for (const arm of arms) for (const side of beltSides) lanes[side]-=arm.pickupRates[side];
    for(let d=1;d<=gap;d++) entities.push({...n,y:n.y-d,position:{x:n.x,y:n.y-d},lanes:{...lanes}});
  }
  return {...row,entities,ports:row.ports.map(p=>({...p,y:shift(p)}))};
}

function cycleFluidTrunk(scene,plan,id,fluid,side) {
  const bare=rowWithStreams(plan,id,[fluid]);
  const model=buildOrientedColumn(bare,id,scene.direction,1).entities.find(e=>e.kind==="machine");
  const socket=model.fluidPorts?.[0];
  if (!socket || ![0,8].includes(socket.face)) return false;
  const under=plan.equipment("underground_pipe")[0],pipe=plan.equipment("pipe")[0];
  const bounds=blockBounds(scene.entities),x=side<0?bounds.left-2:bounds.right+2;
  const a=socket.x+side,b=x-side;
  if (!under || !pipe || Math.abs(b-a)>pipeReach(under)) return false;
  const add=(name,kind,x,y,props)=>appendProductTrack(scene,name,kind,x,y,{resource:fluid.name,...props});
  const taps=[];
  for (const machine of scene.entities.filter(e=>e.kind==="machine")) {
    const y=machine.y+socket.y-model.y;
    machine.fluidPorts=[{...socket,y}];
    add(pipe.name,"pipe",socket.x,y,{socketFace:socket.face});
    add(under.name,"underground",a,y,{direction:side>0?12:4,pair:[b,y]});
    add(under.name,"underground",b,y,{direction:side>0?4:12,pair:[a,y]});
    taps.push(y);
  }
  const {input,name}=fluid,y=input?bounds.bottom-1:bounds.top+1;
  for(let j=Math.min(y,...taps);j<=Math.max(y,...taps);j++) add(pipe.name,"pipe",x,j);
  const port={x,y,name,input,fluid:true};
  scene.ports.push(port);
  scene.lines.push({name,input,fluid:true,rate:scene.count*fluid.rate});
  attachTestEndpoints(plan,[port],(...args)=>appendProductTrack(scene,...args));
  return true;
}

function cycleProductTrunk(scene,plan,output,side,belt,under,reach) {
  const hands=plan.equipment("inserter").filter(a=>a.filter_count>0 &&
    !a.pickup_position[0] && !a.insert_position[0] && a.pickup_position[1]===-1 &&
    Math.round(a.insert_position[1])===1);
  const candidates=hands.map(arm=>({arm,rates:["east","west"].map(d=>measuredInserterRate(plan,arm,belt,output,d))}));
  const choice=candidates.find(o=>o.rates.every(s=>s && s.rate+flowTolerance>=output.rate));
  if (!choice) return false;
  const {arm,rates}=choice,{name,rate}=output;
  const bounds=blockBounds(scene.entities),x=side<0?bounds.left-2:bounds.right+2;
  const machines=scene.entities.filter(e=>e.kind==="machine").sort((a,b)=>b.y-a.y);
  const laneLimit=belt.speed*240,direction=side<0?12:4;
  const add=(x,y,lanes,props={})=>appendProductTrack(scene,props.type?under:belt.name,props.type?"beltTunnel":"belt",x,y,
    {resource:name,lanes:{...lanes},laneLimit,direction,...props});
  const trunk=emptyLanes(),y=bounds.top+2;
  for (let i=0;i<machines.length;i+=2) {
    const m=machines[i],py=m.y-2,px=m.x+Math.floor(m.w/2);
    const a=px+side,b=x-side;
    if (Math.abs(b-a)>reach || !machines[i+1]) return false;
    const lanes=emptyLanes();
    for (const sign of [1,-1]) {
      const armY=py+sign;
      const hand=appendProductTrack(scene,arm.name,"arm",px,armY,{input:false,resource:name,rate,
        direction:sign>0?8:0,pickup:[px,armY+sign],drop:[px,armY-sign*arm.insert_position[1]],
        measured:rates[0],mirrorMeasured:rates[1],endOutput:true});
      hand.dropLane=farLane(hand,{x:px,y:py,direction});
      lanes[hand.dropLane]+=rate;
    }
    add(px,py,lanes);
    add(a,py,lanes,{type:"input",pair:[b,py]});
    add(b,py,lanes,{type:"output",pair:[a,py]});
    const sideLoad=side<0?"right":"left";
    if (!i) Object.assign(trunk,lanes);
    else trunk[sideLoad]+=2*rate;
    // В месте слияния нельзя обрезать сквозную ленту при снятии стенда.
    const next=machines[i+2]?machines[i+2].y-2:y-1;
    for (let j=py;j>next;j--) add(x,j,trunk,{direction:0,...(i && j===py?{sideLoad}:{})});
  }
  const port={x,y,name,input:false,loader:scene.ports[0].loader};
  scene.ports.push(port);
  scene.lines.push({name,input:false,rate:rate*scene.count,lanes:trunk,laneLimit});
  attachTestEndpoints(plan,[port],(...args)=>appendProductTrack(scene,...args));
  return true;
}
