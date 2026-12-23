"use strict";

// «Две ленты в две смешанные». Начало координат — левый выход.
// Нулевой вход питает нижний разделитель, первый проходит под узлом.
// Один и тот же шаблон используется при чтении каталога и при сборке без него.
const doubleMixParts=[
  // dx, dy, тип, направление, вход, конец подземного участка
  [0,2,"belt",0,0], [0,1,"splitter",0,0],
  [1,2,"beltTunnel",0,1,"input"], [1,-2,"beltTunnel",0,1,"output"],
  [1,-3,"belt",12,1], [0,-3,"belt",8,1], [0,-2,"belt",8,1], [0,-1,"splitter",8,1],
  [0,0,"belt",12], [1,0,"belt",4]
];

function matchesDoubleMix(entities) {
  if (entities.length!==doubleMixParts.length) return false;
  const names={belt:"transport-belt",beltTunnel:"underground-belt",splitter:"splitter"};
  const entry=entities.find(e=>e.type==="input" && e.name.endsWith(names.beltTunnel));
  if (!entry) return false;
  const prefix=entry.name.slice(0,-names.beltTunnel.length);
  const x=entry.position.x-1,y=entry.position.y-2;
  return doubleMixParts.every(([dx,dy,kind,direction,,type])=>entities.some(e=>
    e.name===prefix+names[kind] && e.position.x===x+dx+(kind==="splitter"?0.5:0) &&
    e.position.y===y+dy && (e.direction ?? 0)===direction && e.type===type &&
    !e.filter && !e.input_priority && !e.output_priority));
}

// Обе половины разделителя загружают одну и ту же сторону в мировых
// координатах. На встречных по ориентации выходах это разные полосы.
function mixedSplitterSide(fork,belt) {
  if (fork?.kind!=="splitter" || !fork.doubleMix || !belt.laneItems || !belt.doubleMix ||
      fork.direction%8===belt.direction%8) return;
  const [dx,dy]=routeDirs[belt.direction/4] || [0,0];
  const cross=(fork.x-belt.x)*(-dy)+(fork.y-belt.y)*dx;
  if (Math.abs(cross)===1) return cross<0?"left":"right";
}

function doubleMixFeeds(scene) {
  const tiles=indexTiles(scene.entities),feeds=[];
  for (const join of scene.entities) {
    if (!join.laneItems || join.direction!==0 || join.kind!=="belt") continue;
    const ports=beltSides.map((side,i)=>scene.ports.find(p=>p.input && !p.fluid &&
      p.x===join.x+2*i-1 && p.y===join.y && p.name===join.laneItems[side] &&
      tiles.get(routeKey(p.x,p.y))?.sideLoad===side));
    if (ports.every(Boolean)) feeds.push({join,ports});
  }
  return feeds.sort((a,b)=>a.join.x-b.join.x);
}

function* doubleMixBlocks(plan,scene) {
  const feeds=doubleMixFeeds(scene);
  if (feeds.length<2) return;
  const belt=plan.equipment("belt")[0];
  const part=category=>belt.family?.find(n=>plan.entities[n]?.category===category);
  const names={belt:belt.name,beltTunnel:part("underground-belt"),splitter:part("splitter")};
  const fork=plan.entities[names.splitter],under=plan.entities[names.beltTunnel];
  if (!(under?.max_distance>=4 && under.speed>=belt.speed && fork?.speed>=belt.speed &&
      fork.size?.w===2 && fork.size.h===1)) return;
  for (let i=1;i<feeds.length;i++) {
    const pair=feeds.slice(i-1,i+1),[left,right]=pair.map(f=>f.join);
    if (right.x-left.x<3 || left.laneItems.left===left.laneItems.right ||
        left.laneItems.left!==right.laneItems.right || left.laneItems.right!==right.laneItems.left) continue;
    const removed=new Set(pair.flatMap(f=>f.ports));
    const inputs=pair[0].ports.map((p,index)=>{
      const q=pair[1].ports[1-index];
      const a=scene.lines[scene.ports.indexOf(p)],b=scene.lines[scene.ports.indexOf(q)];
      const columns=[...new Set([...(p.columns || []),...(q.columns || [])])].sort((a,b)=>a-b);
      const lanes={left:a.lanes.left+b.lanes.left,right:a.lanes.right+b.lanes.right};
      return {port:{...p,columns},line:{...a,columns,lanes,rate:a.rate+b.rate}};
    });
    if (inputs.some(({port,line})=>beltSides.some(s=>line.lanes[s]>
        Math.min(line.laneLimit,plan.entities[port.loader]?.speed*240)+flowTolerance))) continue;
    const keep=scene.ports.map(p=>!removed.has(p));
    const ports=scene.ports.filter((p,j)=>keep[j]),lines=scene.lines.filter((l,j)=>keep[j]);
    const tracks=scene.entities.filter(e=>!isTerminal(e) && e.kind!=="loader" &&
      !(e.sideLoad && [...removed].some(p=>p.x===e.x && p.y===e.y)));
    const occupied=indexTiles(tracks);
    // Сначала ближайший свободный ряд, при равной длине — ближе к середине.
    const xs=Array.from({length:right.x-left.x-2},(_,j)=>left.x+1+j);
    const offset=x=>Math.abs(2*x+1-left.x-right.x);
    xs.sort((a,b)=>offset(a)-offset(b) || a-b);
    const bottom=blockBounds(tracks).bottom+4;
    for (let y=Math.max(left.y,right.y);y<=bottom;y++) for (const x of xs) {
      const added=[];
      for (const [dx,dy,kind,direction,input,type] of doubleMixParts) {
        const w=kind==="splitter"?2:1,line=inputs[input]?.line;
        const flow=line?{resource:line.name,lanes:line.lanes,laneLimit:line.laneLimit}:[left,right][dx];
        added.push({...flow,name:names[kind],kind,x:x+dx,y:y+dy,w,h:1,direction,doubleMix:true,
          position:{x:x+dx+(w-1)/2,y:y+dy},...(dy===2?{blockJunction:true}:{}),
          ...(type?{type,pair:[x+dx,y-dy]}:{})});
      }
      for (const join of [left,right]) {
        const step=join===left?1:-1;
        for (let ty=join.y+1;ty<=y;ty++)
          added.push({...join,y:ty,position:{x:join.x,y:ty}});
        for (let tx=join.x+step;tx!==(join===left?x:x+1);tx+=step)
          added.push({...join,x:tx,y,direction:step===1?12:4,position:{x:tx,y}});
      }
      if (added.some(e=>occupied.has(routeKey(e.x,e.y)) || e.w===2 && occupied.has(routeKey(e.x+1,e.y)))) continue;
      const nextPorts=ports.concat(inputs.map(({port},j)=>({...port,x:x+j,y:y+2})));
      attachTestEndpoints(plan,nextPorts,(name,kind,x,y,props)=>
        added.push({name,kind,x,y,w:1,h:1,position:{x,y},...props}));
      yield {...scene,entities:tracks.concat(added),ports:nextPorts,lines:lines.concat(inputs.map(a=>a.line)),
        doubleMix:plan.widgets?.doubleMix?.name || "Две ленты в две смешанные"};
    }
  }
}
