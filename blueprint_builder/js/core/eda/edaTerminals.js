"use strict";

// Две торцевые руки одного блока могут выкладывать к середине ряда.
// Обе ленты загружают общий выход сбоку, каждая на свою полосу.
function joinEdaEndOutputs(plan,layout,outputs) {
  if (outputs.length!==2 || outputs[0].name!==outputs[1].name ||
      outputs[0].loader!==outputs[1].loader || !scenarioEnabled(plan,"lane-shift")) return;
  const {name,loader,block}=outputs[0],y=blockBounds(layout.entities).top;
  if (outputs.some(p=>p.y!==y || p.block!==block)) return;
  const belt=plan.equipment("belt")[0],limit=Math.min(belt.speed,plan.entities[loader].speed)*240;
  const arms=layout.entities.filter(e=>e.endOutput && e.resource===name && e.block===block).sort((a,b)=>a.x-b.x);
  if (arms.length!==2 || arms[1].x-arms[0].x<2 ||
      arms.some(a=>a.rate>limit+flowTolerance || !a.drop || tileKey(a.drop)!==routeKey(a.x,y))) return;
  const old=layout.entities.filter(e=>e.kind==="belt" && e.block===block && e.resource===name);
  if (old.length!==4 || old.some(e=>e.y!==y)) return;
  const mid=Math.floor((arms[0].x+arms[1].x)/2);
  const scene={...layout,entities:layout.entities.filter(e=>!old.includes(e) && !arms.includes(e)),
    lines:layout.lines.filter((_,i)=>layout.ports[i].input),ports:layout.ports.filter(p=>p.input)};
  const lanes=emptyLanes();
  for (const arm of arms) {
    const dx=Math.sign(mid-arm.x),direction=dx>0?4:12;
    const dropLane=farLane(arm,{x:arm.x,y,direction});
    scene.entities.push({...arm,dropLane});
    lanes[dx>0?"left":"right"]=arm.rate;
    for (let x=arm.x;x!==mid;x+=dx)
      appendProductTrack(scene,belt.name,"belt",x,y,{block,resource:name,direction,
        laneLimit:limit,lanes:{...emptyLanes(),[dropLane]:arm.rate}});
  }
  appendProductTrack(scene,belt.name,"belt",mid,y,{block,resource:name,direction:0,lanes,laneLimit:limit});
  const columns=outputs.flatMap(p=>p.columns);
  scene.ports.push({block,x:mid,y,input:false,name,loader,columns});
  scene.lines.push({block,input:false,name,rate:lanes.left+lanes.right,lanes,laneLimit:limit,columns});
  if (!validateScene(scene,plan).length) return scene;
}

// Колонки идут от блоков к периметру. Для ввода готовые пути читаются
// в обратном порядке. Разделитель переносит поток только в той же полосе.
function packEdaBelts(columns,limit,allowShift=false) {
  const load=column=>column.parts.reduce((sum,p)=>{
    for (const side of beltSides) sum[side]+=p.lanes[side];
    return sum;
  },emptyLanes());
  const total=load({parts:columns.flatMap(c=>c.parts)});
  const needed=()=>Math.max(...beltSides.map(side=>Math.ceil((total[side]-flowTolerance)/limit)));
  const minimum=Math.ceil((total.left+total.right-flowTolerance)/(2*limit));
  if (minimum>=columns.length) return [];
  const rows=[];
  // Если руки нескольких рядов выкладывают на одну сторону, подаём
  // соседнюю ленту сбоку на свободную полосу. Прямой вход сохраняется.
  if (allowShift && needed()>minimum) {
    const from=total.left>total.right?"left":"right",to=from==="left"?"right":"left";
    for (let i=0;i+1<columns.length && needed()>minimum;i++) {
      const a=columns[from==="left"?i+1:i],b=columns[from==="left"?i:i+1];
      const rate=load(a);
      if (rate[to] || !rate[from] || load(b)[to]+rate[from]>limit+flowTolerance ||
          total[to]+rate[from]>minimum*limit+flowTolerance) continue;
      total[from]-=rate[from];total[to]+=rate[from];
      (rows[0]??=[]).push({x:a.x,turn:to==="right"?12:4});
      for (const p of b.parts) p.path.push([b.x,0]);
      for (const p of a.parts) {
        p.path.push([a.x,0],[b.x,0]);
        p.originalSide=from;
        p.lanes={...emptyLanes(),[to]:p.lanes[from]};
        b.parts.push(p);
      }
      a.parts=[];
      a.depth=b.depth=1;
      i++;
    }
  }
  const count=needed();
  if (count>=columns.length) return rows;
  function transfer(a,b) {
    const used=load(b),stay=[],move=[];
    for (const part of a.parts) {
      const left=emptyLanes(),taken=emptyLanes();
      for (const side of beltSides) {
        const room=Math.max(0,limit-used[side]),rate=part.lanes[side];
        taken[side]=rate<=room+flowTolerance?rate:room;
        left[side]=rate-taken[side];
        used[side]+=taken[side];
      }
      if (left.left+left.right>0) stay.push({...part,lanes:left});
      if (taken.left+taken.right>0) move.push({...part,lanes:taken});
    }
    if (!move.length) return;
    const row=Math.max(a.depth,b.depth);
    (rows[row]??=[]).push({x:Math.min(a.x,b.x)});
    for (const c of [a,b]) {
      for (const p of c.parts) for (let i=c.depth;i<=row;i++) p.path.push([c.x,i]);
      c.depth=row+1;
    }
    for (const p of move) p.path=[...p.path,[b.x,row]];
    a.parts=stay;
    b.parts.push(...move);
  }
  // Встречные каскады с краёв не мешают друг другу. При нескольких
  // загрузчиках заполняем их по очереди, деля пограничную ветвь при нужде.
  const center=Math.floor(columns.length/2);
  const fits=group=>Object.values(load({parts:group.flatMap(c=>c.parts)})).every(v=>v<=limit+flowTolerance);
  if (count===1 || count===2 && fits(columns.slice(0,center)) && fits(columns.slice(center))) {
    for (let i=0;i<center-1;i++) transfer(columns[i],columns[i+1]);
    for (let i=columns.length-1;i>center;i--) transfer(columns[i],columns[i-1]);
    if (count===1) transfer(columns[center-1],columns[center]);
  } else {
    for (let j=0;j<count;j++)
      for (let i=columns.length-1;i>j;i--) transfer(columns[i],columns[i-1]);
  }
  return rows;
}

function consolidateEdaSide(plan,scene,input) {
  const kind=input?"source":"sink",step=input?1:-1,side=input?"bottom":"top";
  const anchor=input?"startAnchor":"finishAnchor",end=input?"start":"finish";
  const belt=plan.equipment("belt")[0];
  const splitter=belt?.family?.find(n=>plan.entities[n]?.category==="splitter");
  const size=plan.entities[splitter]?.size;
  if (size?.w!==2 || size.h!==1) return scene;
  const terminals=scene.entities.filter(e=>e.kind===kind).sort((a,b)=>a.x-b.x);
  const edge=terminals[0]?.y;
  const tiles=indexTiles(scene.entities),columns=new Map(),banks=[];
  for (const terminal of terminals) {
    if (terminal.fluid) continue;
    const x=terminal.x,loader=tiles.get(routeKey(x,edge-step));
    const column={x,terminal,loader,parts:[],depth:0};
    columns.set(x,column);
    const last=banks.at(-1)?.at(-1);
    if (!last || last.x+1!==x || last.terminal.resource!==terminal.resource ||
        last.loader.name!==loader.name) banks.push([]);
    banks.at(-1).push(column);
  }
  if (!banks.some(bank=>bank.length>1)) return scene;
  const routes=[],fluids=[];
  for (const original of scene.routes) {
    if (input?original.from:original.to) {routes.push(original);continue}
    const route=routeAnchors(original);
    if (route.fluid) fluids.push(route);
    else columns.get(route[anchor].x).parts.push({route,lanes:route.lanes,path:[]});
  }
  const rows=[];
  for (const bank of banks) {
    if (bank.length<2) continue;
    const limit=240*Math.min(belt.speed,plan.entities[bank[0].loader.name].speed);
    const shift=!input && scenarioEnabled(plan,"lane-shift");
    for (const [i,parts] of packEdaBelts(bank,limit,shift).entries())
      (rows[i]??=[]).push(...parts);
  }
  if (!rows.length) return scene;
  const depth=rows.length,outer=edge+step*depth,y=i=>edge+step*(i-1);
  const removed=new Set([...terminals,...Array.from(columns.values(),c=>c.loader)]);
  const entities=scene.entities.filter(e=>!removed.has(e));
  const add=(name,kind,x,y,props)=>{
    const w=props.w || 1;
    entities.push({kind,name,x,y,w,h:1,position:{x:x+(w-1)/2,y},routed:true,...props});
  };
  const tracks=new Map(),turns=new Map();
  for (const [i,row] of rows.entries()) for (const {x,turn} of row) {
    if (turn) {turns.set(routeKey(x,i),turn);continue}
    add(splitter,"splitter",x,y(i),{w:2,direction:0,resource:columns.get(x).terminal.resource});
    for (const col of [x,x+1]) tracks.set(routeKey(col,i),null);
  }
  function extend(route,path,x,lanes) {
    if (input) path.reverse();
    const [u,v]=input?path[0]:path.at(-1);
    routes.push({...route,[anchor]:{x,y:outer-(lanes?step:0)},[end]:{x:u,y:v},
      path:input?path.concat(route.path):route.path.concat(path),
      ...(lanes?{lanes,rate:lanes.left+lanes.right}:{})});
  }
  for (const {x,depth:start,parts,terminal,loader} of columns.values()) {
    if (!parts.length) continue;
    attachTestEndpoints(plan,[{x,y:outer-step*2,input,name:terminal.resource,loader:loader.name}],add);
    for (const {route,path,lanes,originalSide} of parts) {
      const initial=originalSide?{...emptyLanes(),[originalSide]:lanes.left+lanes.right}:lanes;
      for (let i=start;i<depth;i++) path.push([x,i]);
      for (const [col,i] of path) {
        const key=routeKey(col,i);
        if (tracks.get(key)===null) continue;
        if (!tracks.has(key)) tracks.set(key,emptyLanes());
        const load=turns.has(key)?initial:lanes;
        for (const side of beltSides) tracks.get(key)[side]+=load[side];
      }
      extend(route,path.map(([col,i])=>[col,y(i)]),x,initial);
    }
  }
  for (const [key,lanes] of tracks) if (lanes) {
    const [x,i]=key.split(",").map(Number);
    add(belt.name,"belt",x,y(i),{direction:turns.get(key) || 0,lanes,laneLimit:belt.speed*240,resource:columns.get(x).terminal.resource});
  }
  // Общую трубу продлеваем один раз, независимо от числа её потребителей.
  for (const {x,resource,fluid} of terminals) if (fluid) {
    for (let i=0;i<depth;i++) add(plan.equipment("pipe")[0].name,"pipe",x,edge+i*step,{resource});
    attachTestEndpoints(plan,[{x,y:outer-step,input,name:resource,fluid}],add);
  }
  for (const route of fluids) {
    const {x}=route[anchor];
    extend(route,Array.from({length:depth},(_,i)=>[x,edge+i*step]),x);
  }
  const trial={...scene,entities,routes,height:scene.height+depth,perimeter:{...scene.perimeter,[side]:outer}};
  if (validateScene(trial,plan).length) return scene;
  const compact=compactFactoryScene(trial,plan).scene;
  return validateAreaLimit(compact)?scene:compact;
}

function consolidateEdaTerminals(plan,scene) {
  for (const input of [true,false]) scene=consolidateEdaSide(plan,scene,input);
  return scene;
}
