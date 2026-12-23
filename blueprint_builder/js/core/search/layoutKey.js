"use strict";

// Сравнение для каталога не меняет физические координаты самой сцены.
// Ось можно сжать в месте, где нет ничего, кроме сквозных прямых линий.
function layoutKey(scene) {
  const horizontal=new Set(), vertical=new Set(), tiles=new Map(), transfers=new Set();
  const tile=n=>Math.floor(n+.5);
  for (const e of scene.entities) {
    tiles.set([e.x,e.y].join(),e);
    for (const point of [e.pickup,e.drop]) if (point)
      transfers.add(point.map(tile).join());
  }
  const dirs=[[0,-1],[1,0],[0,1],[-1,0]];
  // В графе жидкости туннель — такое же прямое ребро, как ряд труб.
  // Его длина и место перехода под землю не образуют нового маршрута.
  const graph=new Map(), landmarks=new Set(), faces=new Map();
  for (const e of scene.entities) {
    let straightX=false,straightY=false;
    if (e.kind==="pipe" || e.kind==="underground" || e.fluid) {
      const neighbors=[];
      let mask=0;
      for (const [i,[dx,dy]] of dirs.entries()) {
        if (e.kind==="underground" && e.direction!==4*i) continue;
        const n=tiles.get([e.x+dx,e.y+dy].join());
        if (n && n.resource===e.resource && (n.kind==="pipe" || n.fluid ||
            (n.kind==="underground" && n.direction===(4*i+8)%16))) {
          mask|=1<<i;
          neighbors.push(n);
        }
      }
      if (e.pair) {
        const n=tiles.get(e.pair.join());
        if (n) {neighbors.push(n);mask|=1<<((e.direction/4+2)%4)}
      }
      graph.set(e,neighbors);
      faces.set(e,mask);
      if (!e.fluid && e.socketFace===undefined && !e.sharedSocket &&
          neighbors.length===2 && (mask===5 || mask===10)) continue;
      landmarks.add(e);
    } else if (e.kind==="belt" && !transfers.has([e.x,e.y].join())) {
      const [dx,dy]=dirs[e.direction/4];
      const continues=sign=>{
        const n=tiles.get([e.x+dx*sign,e.y+dy*sign].join());
        return n && (n.kind==="belt" || n.kind==="loader") &&
          n.resource===e.resource && n.direction===e.direction && (n.kind==="loader" || n.name===e.name);
      };
      if (continues(-1) && continues(1)) {straightX=dx!==0;straightY=dy!==0}
    }
    if (!straightX) for (let x=e.x;x<e.x+e.w;x++) horizontal.add(x);
    if (!straightY) for (let y=e.y;y<e.y+e.h;y++) vertical.add(y);
  }
  const ranks=set=>new Map([...set].sort((a,b)=>a-b).map((v,i)=>[v,i]));
  const xs=ranks(horizontal),ys=ranks(vertical);
  const point=p=>p && [xs.get(tile(p[0])),ys.get(tile(p[1]))];
  const records=[];
  const location=e=>[xs.get(e.x),ys.get(e.y)];
  function otherEnd(start,neighbor) {
    let prev=start,next=neighbor;
    while (!landmarks.has(next)) {
      const edges=graph.get(next);
      const onward=edges[0]===prev?edges[1]:edges[0];
      prev=next;
      next=onward;
    }
    return location(next);
  }
  for (const e of scene.entities) {
    if (graph.has(e)) {
      if (!landmarks.has(e)) continue;
      const links=graph.get(e).map(n=>otherEnd(e,n)).sort();
      records.push(JSON.stringify([location(e),e.fluid?e.kind:"fluid-node",e.resource,
        e.socketFace,!!e.sharedSocket,faces.get(e),links]));
      continue;
    }
    if (!xs.has(e.x) || !ys.has(e.y)) continue;
    records.push(JSON.stringify([location(e),e.kind,e.name,e.w,e.h,e.direction,
      e.resource,e.recipe,!!e.mirror,point(e.pickup),point(e.drop),e.dropLane,e.laneItems,e.pickupItems,e.sideLoad,e.itemFilter,e.output_priority]));
  }
  return JSON.stringify([scene.direction,records.sort()]);
}
