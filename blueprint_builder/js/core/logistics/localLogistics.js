"use strict";

// Сценарий отдельных каналов задаёт вертикальный стык без явного якоря.
function routeAnchors(r) {
  if (r.startAnchor && r.finishAnchor) return r;
  return {...r,startAnchor:r.startAnchor || {x:r.start.x,y:r.start.y+1},
    finishAnchor:r.finishAnchor || {x:r.finish.x,y:r.finish.y-1}};
}

function routeShape(r) {
  const {startAnchor:a,finishAnchor:b}=routeAnchors(r);
  const points=[[a.x,a.y],...r.path,[b.x,b.y]];
  let length=0,turns=0,last;
  for(let i=1;i<points.length;i++) {
    const dx=points[i][0]-points[i-1][0],dy=points[i][1]-points[i-1][1];
    const dir=routeDirs.findIndex(([x,y])=>x===Math.sign(dx) && y===Math.sign(dy));
    if (last!==undefined && last!==dir) turns++;
    last=dir;
    length+=Math.abs(dx)+Math.abs(dy);
  }
  const excess=length-Math.abs(a.x-b.x)-Math.abs(a.y-b.y);
  return {points,length,turns,excess};
}

function analyzeLogistics(scene) {
  const issues=[],branches=new Map(),supplies=new Map();
  const tiles=indexTiles(scene.entities);
  for (const [i,route] of (scene.routes || []).entries()) {
    if (!route.path?.length && !route.fluid) continue;
    const r=routeAnchors(route);
    const {points,turns,excess}=routeShape(r);
    const origin=tiles.get(routeKey(r.startAnchor.x,r.startAnchor.y));
    if (origin?.kind==="splitter" && !origin.output_priority && r.from && r.to) {
      if (!branches.has(origin)) branches.set(origin,[]);
      branches.get(origin).push(i);
    }
    if (r.fluid && !r.from) {
      if (!supplies.has(r.name)) supplies.set(r.name,new Map());
      supplies.get(r.name).set(origin,points[0]);
    }
    if (r.path.length && (excess>0 || turns>2)) issues.push({kind:excess?"detour":"turns",name:r.name,
      indices:[i],paths:[points],excess,turns});
  }
  issues.sort((a,b)=>b.excess-a.excess || b.turns-a.turns);
  for (const indices of branches.values()) {
    if (indices.length!==2) continue;
    const [a,b]=indices.map(i=>routeAnchors(scene.routes[i]));
    const axis=a.startAnchor.x===b.startAnchor.x?"y":"x";
    if ((a.startAnchor[axis]-b.startAnchor[axis])*(a.finishAnchor[axis]-b.finishAnchor[axis])<0)
      issues.unshift({kind:"cross",name:a.name,indices,paths:[routeShape(a).points,routeShape(b).points]});
  }
  for(const [name,ports] of supplies) if (ports.size>1)
    issues.push({kind:"supply",name,paths:Array.from(ports.values(),point=>[point])});
  // У верхнего блока над концом магистрали может оставаться свободное место.
  if (scene.backbone && scene.blocks?.length>1) {
    const [top,...rest]=scene.blocks.slice().sort((a,b)=>a.y-b.y);
    const left=Math.min(...rest.map(b=>b.x)),right=Math.max(...rest.map(b=>b.x+b.w));
    const overhang=Math.max(0,left-top.x,top.x+top.w-right);
    if (top.y+top.h<=rest[0].y && overhang && top.w<=right-left) {
      const x=top.x,y=top.y,r=x+top.w-1,b=y+top.h-1;
      issues.push({kind:"width",name:top.id,overhang,paths:[[[x,y],[r,y],[r,b],[x,b],[x,y]]]});
    }
  }
  return issues;
}

// Остальные трассы, электросеть и порты служат неподвижными препятствиями.
function retryLocalRoutes(scene,plan,issue,reverseOrder) {
  const routes=scene.routes.slice(),old=indexTiles(scene.entities),removed=new Set();
  const edges=issue.indices.map(i=>routes[i]={...routeAnchors(routes[i])});
  for (const r of edges) for (const pt of r.path) {
    const e=old.get(pt.join());
    if (!e?.routed || e.block || !["pipe","underground","belt","beltTunnel"].includes(e.kind) ||
        e.resource!==r.name || e.sideLoad || e.laneItems) return;
    removed.add(e);
  }
  // Не затрагиваем участки общей сети, по которым идут и другие потоки.
  for (const r of routes) if (!edges.includes(r) && r.path.some(pt=>removed.has(old.get(pt.join())))) return;
  if (issue.kind==="cross") {
    const [a,b]=edges;
    [a.start,b.start]=[b.start,a.start];
    [a.startAnchor,b.startAnchor]=[b.startAnchor,a.startAnchor];
  }
  const entities=scene.entities.filter(e=>!removed.has(e)),tiles=indexTiles(entities);
  const tunnels=new Set(),reserved=new Set();
  function indexTunnel(e) {
    if (!e.pair) return;
    const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
    const length=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);
    for (let i=0;i<=length;i++) tunnels.add([e.name,!!dx,e.x+i*dx,e.y+i*dy].join());
  }
  entities.forEach(indexTunnel);
  for (const r of edges) {
    const direction=(a,b)=>routeDirs.findIndex(([dx,dy])=>a.x+dx===b.x && a.y+dy===b.y);
    r.startDir=direction(r.startAnchor,r.start);
    r.finishDir=direction(r.finish,r.finishAnchor);
    if (r.startDir<0 || r.finishDir<0) return;
    for(const p of [r.start,r.finish]) reserved.add(routeKey(p.x,p.y));
  }
  const add=(name,kind,x,y,props)=>{
    const e={name,kind,x,y,w:1,h:1,position:{x,y},routed:true,...props};
    tiles.set(routeKey(x,y),e);entities.push(e);indexTunnel(e);
  };
  const free=(x,y)=>!tiles.has(routeKey(x,y)) && !reserved.has(routeKey(x,y)) &&
    !overlapsReservation({x,y,w:1,h:1},scene.reservations);
  const isolated=(x,y,name,face)=>routeDirs.every(([dx,dy],d)=>{
    if (face!==undefined && face!==d) return true;
    const n=tiles.get(routeKey(x+dx,y+dy));
    return !n || n.resource===name || !(n.fluid || n.kind==="pipe" ||
      n.kind==="underground" && n.direction===4*((d+2)%4));
  });
  const belt=plan.equipment("belt")[0],pipe=plan.equipment("pipe")[0];
  const underBelt=belt?.family?.find(n=>plan.entities[n]?.category==="underground-belt");
  const underPipe=plan.equipment("underground_pipe")[0];
  const context={plan,layout:scene,belt,pipe,underBelt,underPipe,tiles,tunnels,reserved,free,isolated,add,local:true};
  const bounds=blockBounds(scene.entities);
  if (reverseOrder) edges.reverse();
  try {
    for (const r of edges) {
      traceRoute(r,bounds,context);
      delete r.startDir;delete r.finishDir;
    }
  } catch(error) {
    if (error instanceof FactoryRouteConflict) return;
    throw error;
  }
  return {...scene,entities,routes};
}

function logisticsQuality(scene) {
  let turns=0;
  for(const r of scene.routes) turns+=routeShape(r).turns;
  return {turns,pipes:scene.entities.filter(e=>e.kind==="pipe" || e.kind==="underground").length};
}

// После стыковки блоков часть коротких обходов уже не нужна. Сохраняем
// их, если занят промежуток или наземная труба создаст боковое соединение.
function surfaceShortPipes(entities,pipe) {
  const tiles=indexTiles(entities),edits=new Map(),extra=[];
  for (const e of entities) {
    if (e.kind!=="underground" || !e.pair) continue;
    const [x,y]=e.pair,other=tiles.get(routeKey(x,y)),distance=x-e.x+y-e.y;
    if (distance<1 || distance>2 || other?.kind!=="underground" ||
        other.pair?.[0]!==e.x || other.pair?.[1]!==e.y) continue;
    const dx=Math.sign(x-e.x),dy=Math.sign(y-e.y);
    const span=[e,other];
    if (distance===2) {
      const x=e.x+dx,y=e.y+dy;
      if (tiles.has(routeKey(x,y))) continue;
      span.push({x,y,w:1,h:1,position:{x,y},resource:e.resource,routed:e.routed,block:e.block,column:e.column});
    }
    const plain=span.map(({pair,direction,type,...p})=>({...p,kind:"pipe",name:pipe.name}));
    if (plain.some(p=>routeDirs.some(([sx,sy],k)=>!(sx*dx+sy*dy) &&
        hasSurfaceConnection(p,tiles.get(routeKey(p.x+sx,p.y+sy)),4*k)))) continue;
    for (const [i,p] of plain.entries()) {
      tiles.set(routeKey(p.x,p.y),p);
      if (i===2) extra.push(p);
      else edits.set(span[i],p);
    }
  }
  return edits.size?entities.map(e=>edits.get(e) || e).concat(extra):entities;
}

function finishPipeRuns(plan,scene) {
  const pipe=plan.equipment("pipe")[0],under=plan.equipment("underground_pipe")[0];
  if (!pipe || !under || !scene.routes.some(r=>r.fluid)) return scene;
  const keep=new Set();
  for (const p of scene.ports || []) if (p.fluid) keep.add(routeKey(p.x,p.y));
  for (const r of scene.routes) if (r.fluid) {
    const {startAnchor:a,finishAnchor:b}=routeAnchors(r);
    for (const p of [r.start,r.finish,a,b]) keep.add(routeKey(p.x,p.y));
  }
  const surface=surfaceShortPipes(scene.entities,pipe);
  const entities=tunnelStraightPipes(surface,under,undefined,4,keep);
  if (entities===scene.entities) return scene;
  const tiles=indexTiles(entities);
  const routes=scene.routes.map(r=>{
    if (!r.fluid) return r;
    const points=routeShape(r).points,path=[];
    for (const p of points) {
      if (!tiles.has(routeKey(...p))) continue;
      const last=path.at(-1);
      if (last && tiles.get(routeKey(...last)).kind==="pipe" &&
          Math.abs(p[0]-last[0])+Math.abs(p[1]-last[1])===2)
        path.push([(p[0]+last[0])/2,(p[1]+last[1])/2]);
      path.push(p);
    }
    return {...r,path:path.slice(1,-1)};
  });
  const trial={...scene,entities,routes};
  if (compareScenarioMetrics(scenarioMetrics(trial,plan),scenarioMetrics(scene,plan),plan)>0 ||
      validateFinalScene(trial,plan).length || verifyExportScene(trial,plan).length) return scene;
  return trial;
}

function improveLocalLogistics(plan,original,budget) {
  let scene=original.scene,metrics=original.metrics;
  const before=logisticsQuality(scene),tried=new Set();
  let quality=before,changes=0;
  for(let attempt=0;attempt<budget;attempt++) {
    const issue=analyzeLogistics(scene).find(i=>i.indices && !tried.has(i.indices.join()));
    if (!issue) break;
    tried.add(issue.indices.join());
    for (const reverse of issue.kind==="cross"?[false,true]:[false]) {
      const trial=retryLocalRoutes(scene,plan,issue,reverse);
      if (!trial) continue;
      const next=scenarioMetrics(trial,plan),order=compareScenarioMetrics(next,metrics,plan);
      if (order>0) continue;
      const q=logisticsQuality(trial);
      if (!order && (q.turns>quality.turns || q.turns===quality.turns && q.pipes>=quality.pipes)) continue;
      if (validateFinalScene(trial,plan).length) continue;
      scene=trial;metrics=next;quality=q;changes++;
      break;
    }
  }
  if (plan.eda) {
    const trial=finishPipeRuns(plan,scene);
    if (trial!==scene) {
      scene=trial;
      metrics=scenarioMetrics(scene,plan);
      quality=logisticsQuality(scene);
      changes++;
    }
  }
  if (!changes) return original;
  // Предпросмотр сохраняет точную исходную геометрию с той же электросетью.
  const logistics={changes,turns:before.turns-quality.turns,pipes:before.pipes-quality.pipes,
    belts:original.metrics.beltLength-metrics.beltLength};
  return {...original,beforeLogistics:original.scene,scene:{...scene,logistics},metrics};
}
