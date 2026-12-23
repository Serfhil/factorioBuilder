"use strict";

// Ищем прямые отрезки по фактическим наземным соединениям. Устье
// имеет один наземный выход; второй конец пары ищется строго по оси.
function tunnelStraightPipes(entities, prototype, sockets=new Map(), minimum=4, protectedTiles) {
  const reach=pipeReach(prototype);
  if (!(reach>=1)) return entities;
  const tiles=indexTiles(entities.filter(isFluidTrack));
  const changes=new Map();
  const axes=new Map();
  for (const e of tiles.values()) {
    if (e.kind!=="pipe" || e.sharedSocket || protectedTiles?.has(routeKey(e.x,e.y))) continue;
    const faces=[];
    const socket=sockets.get(routeKey(e.x,e.y));
    const machineFace=e.socketFace ?? (socket?.name===e.resource ? socket.face : undefined);
    if (machineFace!==undefined) faces.push(machineFace);
    for (const [i,[dx,dy]] of routeDirs.entries()) {
      const n=tiles.get(routeKey(e.x+dx,e.y+dy));
      if (n?.resource===e.resource && hasSurfaceConnection(e,n,4*i))
        faces.push(4*i);
    }
    if (faces.length===2 && (faces[0]+8)%16===faces[1]) axes.set(e,faces[0]%8);
  }
  for (const [e,axis] of axes) {
    const dx=axis===4?1:0, dy=1-dx;
    const prev=tiles.get(routeKey(e.x-dx,e.y-dy));
    if (prev?.resource===e.resource && axes.get(prev)===axis) continue;
    const run=[];
    let next=e;
    while (next?.resource===e.resource && axes.get(next)===axis) {
      run.push(next);
      next=tiles.get(routeKey(e.x+dx*run.length,e.y+dy*run.length));
    }
    for (let i=0;i+minimum<=run.length;) {
      const length=Math.min(reach+1,run.length-i);
      if (length<minimum) break;
      const start=run[i], end=run[i+length-1];
      for (const [mouth,partner,direction] of [[start,end,dx?12:0],[end,start,dx?4:8]]) {
        const converted={...mouth,name:prototype.name,kind:"underground",direction,pair:[partner.x,partner.y]};
        changes.set(mouth,converted);
      }
      for(let j=i+1;j<i+length-1;j++) changes.set(run[j],null);
      i+=length;
    }
  }
  if (!changes.size) return entities;
  const result=entities.flatMap(e=>changes.has(e)?(changes.get(e) || []):[e]);
  // Если новое устье перехватило чужую подземную пару, сохраняем исходную трассу.
  return buildConnectivity(result,{pipeLimit:reach}).brokenPairs.size ? entities : result;
}
function pipeNetworkError(entities,reach,ports=[],network=buildConnectivity(entities,{pipeLimit:reach})) {
  const fluid=entities.filter(isFluidTrack);
  const {tiles,links,brokenPairs}=network;
  const starts=fluid.filter(isTerminal);
  for (const p of ports.filter(p=>p.fluid)) {
    const end=tiles.get(routeKey(p.x,p.y));
    if (!isFluidTrack(end) || end.resource!==p.name) return "Разрыв у порта блока: "+p.name;
    starts.push(end);
  }
  for (const e of fluid) {
    if (brokenPairs.has(e))
      return "Разрыв подземной пары: "+e.resource+" ("+e.x+", "+e.y+")";
    if (e.kind==="underground" && e.socketFace!==undefined && e.socketFace!==e.direction)
      return "Разрыв у порта машины: "+e.resource;
    for (const next of links.get(e)) if (isFluidTrack(next) && next.resource!==e.resource)
      return "Смешение жидкостей: "+next.resource+" / "+e.resource;
  }
  const seen=reachableLogistics(starts,links,isFluidTrack);
  return seen.size===fluid.length ? null : "Участок трубы изолирован от внешнего порта.";
}
// Короткая пара оправдана, если она позволяет сдвинуть соседнюю линию
// и действительно удалить столбец. Сравниваем уже проверенные ряды.
function compactFluidRow(scene,plan) {
  const ordinary=compactPipeColumns(scene,plan);
  if (scene.errors?.length || !scene.ports.some(p=>p.fluid)) return ordinary;
  const under=plan.equipment("underground_pipe")[0];
  const entities=tunnelStraightPipes(scene.entities,under,undefined,3);
  if (entities===scene.entities) return ordinary;
  const narrow=compactPipeColumns({...scene,entities},plan);
  return blockBounds(narrow.entities).width<blockBounds(ordinary.entities).width &&
    !validateScene(narrow,plan).length?narrow:ordinary;
}

// Сжимаем только столбцы сквозных горизонтальных труб. Сохраняем
// порт машины, тройник или устье даже тогда, когда столбец почти пуст.
function compactPipeColumns(scene,plan) {
  if (!scene.ports.some(p=>p.fluid) || scene.errors?.length) return scene;
  const pipe=plan.equipment("pipe")[0].name;
  function rewire(entities,ports,bounds,moved=new Set()) {
    const terminals=entities.filter(e=>e.fluid);
    for (const a of terminals) {
      const b=terminals.find(e=>e.x===a.x+1 && e.y===a.y && e.resource!==a.resource);
      if (!b) continue;
      for (const [e,dx] of [[a,-1],[b,1]]) {
        const sign=e.kind==="source"?1:-1;
        const y=e.y-sign,x=e.x+dx;
        if (x<bounds.left || x>bounds.right) continue;
        const index=ports.findIndex(p=>p.fluid && p.x===e.x && p.y===y && p.name===e.resource);
        if (index<0 || moved.has(index)) continue;
        const at=(px,py)=>entities.find(n=>px>=n.x && px<n.x+n.w && py>=n.y && py<n.y+n.h);
        if (at(x,y) || at(x,e.y)) continue;
        const end=at(e.x,y);
        if (!end || end.resource!==e.resource || end.socketFace!==undefined) continue;
        const edits=new Map();
        const ordinary=(px,py)=>({name:pipe,kind:"pipe",x:px,y:py,w:1,h:1,
          position:{x:px,y:py},resource:e.resource,column:e.column});
        if (end.kind==="underground") {
          if (end.direction!==(sign===1?8:0)) continue;
          const partner=at(...end.pair);
          const py=y-sign;
          if (!partner || partner.kind!=="underground" || partner.x!==e.x || !partner.pair ||
              partner.pair[0]!==e.x || partner.pair[1]!==y) continue;
          if (partner.y===py) {
            edits.set(partner,{...ordinary(partner.x,py),socketFace:partner.socketFace});
          } else {
            if (at(e.x,py)) continue;
            edits.set(partner,{...partner,pair:[e.x,py]});
          }
        } else if (end.kind!=="pipe") continue;
        edits.set(end,ordinary(e.x,y));
        edits.set(e,{...e,x,position:{x,y:e.y}});
        const next=entities.map(n=>edits.get(n) || n);
        if (end.kind==="underground" && end.pair[1]!==y-sign)
          next.push({...end,y:y-sign,position:{x:e.x,y:y-sign}});
        next.push(ordinary(x,y));
        const nextPorts=ports.map((p,i)=>i===index?{...p,x}:p);
        const result=rewire(next,nextPorts,bounds,new Set([...moved,index]));
        if (result) return result;
      }
      return null;
    }
    const trial={...scene,entities,ports};
    return validateScene(trial,plan).length ? null : trial;
  }
  let x=blockBounds(scene.entities).left;
  while (x<blockBounds(scene.entities).right) {
    const strip=scene.entities.filter(e=>e.x<=x && x<e.x+e.w);
    if (!strip.length || strip.some(e=>e.kind!=="pipe" || e.socketFace!==undefined || e.sharedSocket) ||
        scene.ports.some(p=>p.x===x)) {x++;continue}
    const tiles=indexTiles(scene.entities);
    function connects(e,dx,dy,face) {
      const x=e.x+dx,y=e.y+dy,n=tiles.get(routeKey(x,y));
      return n && n.x===x && n.y===y && n.resource===e.resource &&
        (n.fluid || n.kind==="pipe" || (n.kind==="underground" && n.direction===face));
    }
    if (!strip.every(e=>connects(e,-1,0,4) && connects(e,1,0,12) &&
        !connects(e,0,-1,8) && !connects(e,0,1,0))) {x++;continue}
    const shift=px=>px>x?px-1:px;
    const entities=scene.entities.filter(e=>e.x!==x).map(e=>{
      const n={...e,x:shift(e.x),position:{...e.position,x:shift(e.position.x)}};
      for (const field of ["pair","pickup","drop"]) if (e[field]) n[field]=[shift(e[field][0]),e[field][1]];
      if (e.fluidPorts) n.fluidPorts=e.fluidPorts.map(p=>({...p,x:shift(p.x)}));
      return n;
    });
    const ports=scene.ports.map(p=>({...p,x:shift(p.x)}));
    const bounds=blockBounds(entities);
    const result=rewire(entities,ports,bounds);
    if (result) scene={...result,width:bounds.width,height:bounds.height};
    else x++;
  }
  return scene;
}
