"use strict";

function validateAreaLimit(scene) {
  const {width,height}=blockBounds(scene.entities);
  const area=width*height;
  const machineArea=scene.entities.reduce((sum,e)=>sum+(e.kind==="machine"?e.w*e.h:0),0);
  const ratio=area/machineArea;
  return area<=20*machineArea?null:
    "Площадь чертежа "+area+" тайлов, площадь машин "+machineArea+" тайлов, отношение "+
    (Number.isFinite(ratio)?ratio.toFixed(4):"∞")+", порог 20.";
}

function mandatoryStrips(scene) {
  const columns=new Set(),rows=new Set();
  const include=({x,y,w=1,h=1})=>{
    for (let i=0;i<w;i++) columns.add(x+i);
    for (let j=0;j<h;j++) rows.add(y+j);
  };
  for (const port of scene.ports || []) include(port);
  for (const e of scene.entities) {
    if (!["belt","pipe"].includes(e.kind) || e.socketFace!==undefined || e.sharedSocket || e.sideLoad)
      include(e);
  }
  return {x:columns,y:rows};
}

function mandatoryStripArea(scene) {
  const {x,y}=mandatoryStrips(scene);
  return x.size*y.size;
}

function tryRemoveFactoryStrip(scene,plan,axis,coordinate,network=buildConnectivity(scene.entities,{prototypes:plan.entities})) {
  const {links,reverse}=network;
  const index=axis==="x"?0:1,size=axis==="x"?"w":"h";
  const strip=scene.entities.filter(e=>e[axis]<=coordinate && e[axis]+e[size]>coordinate);
  const removed=new Set(strip);
  const points=e=>[e.pickup,e.drop].filter(Boolean);
  if ((scene.ports || []).some(p=>p[axis]===coordinate) ||
      scene.entities.some(e=>points(e).some(p=>Math.floor(p[index]+.5)===coordinate) ||
        e.fluidPorts?.some(p=>p[axis]===coordinate)))
    return null;
  const sameFlow=(a,b)=>a.resource===b.resource && ["left","right"].every(side=>
    a.laneItems?.[side]===b.laneItems?.[side] && Math.abs((a.lanes?.[side] || 0)-(b.lanes?.[side] || 0))<=1e-8);
  for (const e of strip) {
    if (!["belt","pipe"].includes(e.kind) || e.socketFace!==undefined || e.sharedSocket || e.sideLoad ||
        e.w!==1 || e.h!==1) return null;
    const next=[...links.get(e)],prev=[...reverse.get(e)];
    const neighbors=[...new Set([...next,...prev])];
    if (neighbors.length!==2 || !neighbors.every(n=>!removed.has(n) && n[axis]!==coordinate &&
        n[index===0?"y":"x"]===e[index===0?"y":"x"] && sameFlow(n,e))) return null;
    if (e.kind==="belt" && (next.length!==1 || prev.length!==1 || prev[0].direction!==e.direction ||
        next[0].direction!==e.direction)) return null;
  }
  const shift=n=>n>coordinate?n-1:n;
  const point=p=>p.map((n,i)=>i===index?shift(n):n);
  const position=p=>({...p,[axis]:shift(p[axis])});
  const moved=new Map();
  for (const e of scene.entities) {
    if (removed.has(e)) continue;
    const n=position(e);
    n.position={...e.position,[axis]:n[axis]+(e[size]-1)/2};
    for (const field of ["pair","pickup","drop"]) if (e[field]) n[field]=point(e[field]);
    if (e.fluidPorts) {
      n.fluidPorts=e.fluidPorts.map(position);
      if (e.fluidPorts.some((p,i)=>p[axis]-e[axis]!==n.fluidPorts[i][axis]-n[axis])) return null;
    }
    moved.set(e,n);
  }
  const routes=scene.routes && [];
  for (const r of scene.routes || []) {
    const anchor=(key,offset)=>r[key+"Anchor"] || {x:r[key].x,y:r[key].y+offset};
    const coordinates=p=>[p.x,p.y];
    const toPosition=([x,y])=>({x,y});
    const chain=[coordinates(anchor("start",1)),...r.path,coordinates(anchor("finish",-1))]
      .filter(p=>p[index]!==coordinate).map(point);
    if (chain.length<2) return null;
    const path=chain.slice(1,-1);
    routes.push({...r,start:path.length?toPosition(path[0]):position(r.start),
      finish:path.length?toPosition(path.at(-1)):position(r.finish),
      startAnchor:toPosition(chain[0]),finishAnchor:toPosition(chain.at(-1)),path,
      ...(r.fromPort?{fromPort:position(r.fromPort)}:{}),...(r.toPort?{toPort:position(r.toPort)}:{})});
  }
  const entities=[...moved.values()];
  const nextLinks=buildConnectivity(entities,{prototypes:plan.entities}).links;
  for (const [original,entity] of moved) {
    const expected=new Set();
    for (const n of links.get(original)) {
      if (!removed.has(n)) expected.add(moved.get(n));
      else for (const exit of links.get(n)) if (exit!==original) expected.add(moved.get(exit));
    }
    const actual=nextLinks.get(entity);
    if (expected.size!==actual.size || [...expected].some(n=>!actual.has(n))) return null;
  }
  const bounds=blockBounds(entities);
  const trial={...scene,entities,routes,ports:scene.ports?.map(position),width:bounds.width,height:bounds.height};
  if (scene.wires) trial.wires=scene.wires.map(([a,b])=>[moved.get(a),moved.get(b)]);
  if (scene.perimeter && axis==="y") trial.perimeter={top:bounds.top,bottom:bounds.bottom};
  const resize=b=>{
    const end=b[axis]+b[size];
    const length=b[size]-Number(b[axis]<=coordinate && coordinate<end);
    return length?{...position(b),[size]:length}:null;
  };
  for (const field of ["blocks","reservations"]) if (scene[field]) trial[field]=scene[field].map(resize).filter(Boolean);
  if (scene.backbone) trial.backbone=resize(scene.backbone);
  return validateScene(trial,plan).length?null:trial;
}

function findRemovableStrips(scene,plan,{first=false}={}) {
  if (!scene.entities.length) return [];
  const bounds=blockBounds(scene.entities),fixed=mandatoryStrips(scene),strips=[];
  // При сборке одного блока нельзя вырезать столбец между осями,
  // согласованными с соседним рецептом. Фабрика сжимается целиком.
  if (plan.preserveRowSpacing) {
    const centers=scene.entities.filter(e=>e.kind==="machine").map(e=>e.position.x);
    const right=Math.max(...centers);
    for (let x=Math.ceil(Math.min(...centers));x<right;x++) fixed.x.add(x);
  }
  let network;
  for (const [axis,min,max] of [["x",bounds.left,bounds.right],["y",bounds.top,bounds.bottom]]) {
    for (let coordinate=min+1;coordinate<max;coordinate++) {
      if (fixed[axis].has(coordinate)) continue;
      network ??= buildConnectivity(scene.entities,{prototypes:plan.entities});
      const trial=tryRemoveFactoryStrip(scene,plan,axis,coordinate,network);
      if (!trial) continue;
      // Проверка размещения записывает beaconCount в машины. Пробные
      // значения не передаём общей сборке, которая ставит маяки заново.
      if (plan.preserveBeaconAccess &&
          !placeBeacons(plan,trial.entities.map(e=>e.kind==="machine"?{...e}:e),trial.reservations)) continue;
      strips.push({axis,coordinate,scene:trial});
      if (first) return strips;
    }
  }
  return strips;
}

function compactFactoryScene(scene,plan) {
  const removed=[];
  for (;;) {
    const [strip]=findRemovableStrips(scene,plan,{first:true});
    if (!strip) return {scene,removed};
    removed.push({axis:strip.axis,coordinate:strip.coordinate});
    scene=strip.scene;
  }
}

function validateFinalScene(scene,plan) {
  const errors=[...(scene.errors || []),...validateScene(scene,plan)];
  const expectedStage=plan.equipment("pole").length?5:4;
  if (scene.stage!==expectedStage) {
    const expected=expectedStage===5?"5 (электроснабжение)":"4 (трассировка)";
    const actual=scene.stage==null?"этап не указан":"указан этап "+scene.stage;
    errors.push("Для готовой фабрики требуется этап "+expected+", "+actual+".");
  }
  if (!scene.entities.length) errors.push("Сцена не содержит сущностей.");
  else {
    const areaError=validateAreaLimit(scene);
    if (areaError) errors.push(areaError);
    const counts=new Map();
    for (const e of scene.entities) if (e.kind==="machine") counts.set(e.recipe,(counts.get(e.recipe) || 0)+1);
    for (const [id,r] of plan.recipes)
      if (counts.get(id)!==Math.ceil(r.machines)) errors.push("Неполный блок рецепта: "+id);
    if (!errors.length) for (const {axis,coordinate} of findRemovableStrips(scene,plan))
      errors.push("Удаляемая полоса "+axis+"="+coordinate+".");
  }
  return [...new Set(errors)];
}

