"use strict";

// Для теста блока у каждого порта есть своё окончание. При сборке фабрики
// оставляем рабочую часть, включая все точки захвата, повороты и развилки.
function workingLayout(layout,plan) {
  const tiles=indexTiles(layout.entities),protectedKeys=new Set(),removed=new Set();
  for (const e of layout.entities) {
    for (const point of [e.pickup,e.drop]) if (point) protectedKeys.add(tileKey(point));
    for (const p of e.fluidPorts || []) protectedKeys.add(routeKey(p.x,p.y));
    if (isTerminal(e) || e.kind==="loader") removed.add(e);
  }
  const ports=layout.ports.map(original=>{
    const port={...original},[dx,dy]=routeDirs[portOutward(port)/4];
    const direction=port.input?oppositeDirection(portOutward(port)):portOutward(port);
    const straight=e=>e && e.block===port.block && e.resource===port.name &&
      (port.fluid?e.kind==="pipe" && e.socketFace===undefined && !e.sharedSocket:
        e.kind==="belt" && e.direction===direction && !e.laneItems && !e.sideLoad);
    for (;;) {
      const {x,y}=port,key=routeKey(x,y),e=tiles.get(key),next=tiles.get(routeKey(x-dx,y-dy));
      if (!straight(e) || protectedKeys.has(key) || !straight(next)) break;
      if (port.fluid && [-1,1].some(sign=>isFluidTrack(tiles.get(routeKey(x+sign*dy,y+sign*dx))))) break;
      removed.add(e);
      port.x-=dx;port.y-=dy;
    }
    return port;
  });
  const entities=layout.entities.filter(e=>!removed.has(e)).map(e=>({...e}));
  const {width,height}=blockBounds(entities);
  const result={...layout,entities,ports,lines:layout.lines.map(l=>({...l})),width,height,workingPorts:true};
  result.blocks=workingBlocks(result).map(({id,level,bounds:b})=>({id,level,x:b.left,y:b.top,w:b.width,h:b.height}));
  return result;
}

// У каждого потока остаётся свой путь для проверки расхода, но физические
// участки сети могут принадлежать нескольким путям в любом направлении.
function fluidGroups(edges) {
  const groups=new Map();
  for (const e of edges) if (e.fluid) {
    if (!groups.has(e.name)) groups.set(e.name,[]);
    groups.get(e.name).push(e);
  }
  return [...groups.values()];
}

function connectFluidGroup(plan,group,entities,add,canPlace,perimeter,tunnelSpace) {
  const name=group[0].name,pipe=plan.equipment("pipe")[0];
  const bounds=blockBounds(entities),under=plan.equipment("underground_pipe")[0];
  const reach=pipeReach(under) || 0;
  const fail=()=>{throw new FactoryRouteConflict("Не удалось соединить трубы "+name,
    group.flatMap(e=>[e.from?.block,e.to?.block]).filter(Boolean))};
  const key=e=>routeKey(e.x,e.y);
  const anchors=new Set(group.flatMap(e=>[key(e.startAnchor),key(e.finishAnchor)]));
  const root=group.find(e=>!e.from)?.startAnchor || group[0].startAnchor;
  for (let attempt=0;attempt<anchors.size;attempt++) {
    const {links,tiles,brokenPairs}=buildConnectivity(entities,{prototypes:plan.entities});
    const accepts=e=>isFluidTrack(e) && e.resource===name;
    if (brokenPairs.size || [...anchors].some(k=>!accepts(tiles.get(k)))) fail();
    function parents(source) {
      const tree=new Map([[source,null]]);
      for (const e of tree.keys()) for (const n of links.get(e))
        if (accepts(n) && !tree.has(n)) tree.set(n,e);
      return tree;
    }
    const source=tiles.get(key(root)),tree=parents(source);
    const targets=[...anchors].map(k=>tiles.get(k)).filter(e=>!tree.has(e));
    if (!targets.length) {
      const paths=new Map([[source,tree]]);
      for (const edge of group) {
        const a=tiles.get(key(edge.startAnchor)),b=tiles.get(key(edge.finishAnchor));
        if (!paths.has(a)) paths.set(a,parents(a));
        const prev=paths.get(a),path=[];
        for (let e=prev.get(b);e && e!==a;e=prev.get(e)) path.push([e.x,e.y]);
        edge.path=path.reverse();
        edge.start=path.length?{x:path[0][0],y:path[0][1]}:{...edge.finishAnchor};
        edge.finish=path.length?{x:path.at(-1)[0],y:path.at(-1)[1]}:{...edge.startAnchor};
      }
      return;
    }
    const goal=reachableLogistics(targets,links,accepts);
    const queue=[],seen=new Set(),tunnels=new Set();
    for (const e of tree.keys()) queue.push({x:e.x,y:e.y});
    for (const e of entities) if (e.kind==="underground" && e.pair) {
      const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
      const length=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);
      for (let j=0;j<=length;j++) tunnels.add([!!dx,e.x+j*dx,e.y+j*dy].join());
    }
    const open=(x,y)=>x>=bounds.left-group.length-1 && x<=bounds.right+group.length+1 && y>perimeter.top && y<perimeter.bottom &&
      !tiles.has(routeKey(x,y)) && canPlace(x,y,name);
    let end=tunnelSpace && channelPipePath(queue,goal,tiles,tunnels,open,tunnelSpace,reach);
    search:for (const node of end?[]:queue) {
      for (const [i,[dx,dy]] of routeDirs.entries()) {
        if (node.jump!==undefined && node.jump!==i) continue;
        const origin=tiles.get(routeKey(node.x,node.y));
        if (origin?.kind==="underground" && origin.direction!==4*i) continue;
        const x=node.x+dx,y=node.y+dy,at=tiles.get(routeKey(x,y));
        if (goal.has(at) && (at.kind!=="underground" || at.direction===oppositeDirection(i*4))) {
          end=node;break search;
        }
        if (!open(x,y) || seen.has(routeKey(x,y))) continue;
        let ancestor=node;
        while (ancestor && (ancestor.x!==x || ancestor.y!==y)) ancestor=ancestor.prev;
        if (ancestor) continue;
        seen.add(routeKey(x,y));
        const next={x,y,prev:node};
        queue.push(next);
        // Обход пересечения. За устьем обязательно продолжение по прямой.
        if (open(x+dx,y+dy) || !reach || tunnels.has([!!dx,x,y].join()) ||
            tunnels.has([!!dx,x+dx,y+dy].join())) continue;
        for (let span=2;span<=reach;span++) {
          const bx=x+dx*span,by=y+dy*span;
          if (tunnels.has([!!dx,bx,by].join())) break;
          if (!open(bx,by) || !open(bx+dx,by+dy)) continue;
          let prior=node;
          while (prior && (prior.x!==bx || prior.y!==by)) prior=prior.prev;
          if (prior) continue;
          const token=[bx,by,i].join();
          if (!seen.has(token)) {
            seen.add(token);queue.push({x:bx,y:by,prev:next,jump:i});
          }
        }
      }
    }
    if (!end?.prev) fail();
    for (let node=end;node.prev;node=node.prev) {
      if (node.jump===undefined) add(pipe.name,"pipe",node.x,node.y,{resource:name});
      else {
        const a=node.prev,b=node;
        add(under.name,"underground",a.x,a.y,{resource:name,direction:oppositeDirection(node.jump*4),pair:[b.x,b.y]});
        add(under.name,"underground",b.x,b.y,{resource:name,direction:node.jump*4,pair:[a.x,a.y]});
        node=a;
      }
    }
  }
  fail();
}

// Пара потребителей разных блоков может разделить ввод, если и лента,
// и погрузчик выдерживают сумму на каждой полосе отдельно.
function pairedBeltInputs(plan,edges) {
  const pairs=[],taken=new Set(),belt=plan.equipment("belt")[0];
  const candidates=edges.filter(e=>!e.from && !e.fluid && e.to.edges.length===1)
    .sort((a,b)=>b.finish.y-a.finish.y);
  for (const a of candidates) {
    if (taken.has(a)) continue;
    const limit=Math.min(belt.speed,plan.entities[a.to.loader]?.speed)*240;
    const distance=b=>Math.abs(a.finish.x-b.finish.x)+Math.abs(a.finish.y-b.finish.y);
    const b=candidates.filter(b=>!taken.has(b) && b.name===a.name && b.to.block!==a.to.block &&
      b.to.loader===a.to.loader && beltSides.every(side=>a.lanes[side]+b.lanes[side]<=limit+flowTolerance))
      .sort((a,b)=>distance(a)-distance(b))[0];
    if (!b) continue;
    taken.add(a);taken.add(b);pairs.push([a,b]);
  }
  return pairs;
}

// Группы формируются до прокладки трасс. Для каждого порта используем
// ближайшую открытую группу с запасом на обеих полосах.
function networkBeltInputs(plan,edges) {
  const groups=[],belt=plan.equipment("belt")[0];
  const byX=(a,b)=>a.finish.x-b.finish.x || b.finish.y-a.finish.y;
  for (const e of edges.filter(e=>!e.from && !e.fluid && e.to.edges.length===1).sort(byX)) {
    const limit=Math.min(belt.speed,plan.entities[e.to.loader]?.speed)*240;
    let group=groups.findLast(g=>g.name===e.name && g.loader===e.to.loader &&
      beltSides.every(side=>g[side]+e.lanes[side]<=limit+flowTolerance));
    if (!group) {
      group={name:e.name,loader:e.to.loader,left:0,right:0,branches:[]};
      groups.push(group);
    }
    group.branches.push(e);
    for (const side of beltSides) group[side]+=e.lanes[side];
  }
  return groups.filter(g=>g.branches.length>1).map(g=>g.branches);
}

// Лестница из n−1 разделителей. У каждой ветви остаётся собственный путь
// от общего погрузчика для независимой проверки полос и связности.
function placeNetworkInputs(plan,banks,bottom,splitter,free,add,reserve,spacing=0,positions) {
  const y=bottom-2;
  const occupied=[];
  for (const [index,bank] of banks.entries()) {
    const n=bank.length,first=bank[0];
    const center=Math.round(bank.reduce((sum,e,i)=>sum+e.finish.x-i,0)/n);
    const fits=x=>occupied.every(o=>x+n+spacing<=o.left || o.right+spacing<=x) &&
      free(x,y+1) && free(x,y+2) && bank.every((_,i)=>
      free(x+i,y-i) && (i===0 || free(x+i,y-i+1)) && (i===n-1 || free(x+i,y-i-1)));
    let x=positions?.[index] ?? center;
    if (positions && !fits(x)) throw new FactoryRouteConflict("Нет места для переноса ввода: "+first.name,[]);
    for (let d=1;!fits(x);d++) x=center+(d%2?-(d+1)/2:d/2);
    if (spacing) occupied.push({left:x,right:x+n});
    attachTestEndpoints(plan,[{...first.to,x,y,connected:false}],add);
    const prefix=[];
    for (const [i,e] of bank.entries()) {
      const last=i===n-1;
      if (!last) {
        add(splitter,"splitter",x+i,y-i,{w:2,h:1,resource:e.name,direction:0});
        prefix.push([x+i,y-i]);
      }
      e.start={x:x+i,y:y-i-(last?0:1)};
      e.startAnchor={x,y:y+1};
      e.inlet=prefix.slice();
      reserve(e.start.x,e.start.y);
      if (!last) prefix.push([x+i+1,y-i]);
    }
  }
}

// Считаем движение назад относительно последнего разделителя ветви.
// Переход между половинами самого разделителя в длину обхода не входит.
function inputBacktrack(bank,tiles) {
  let distance=0;
  for (const edge of bank) {
    const fork=tiles.get(tileKey(edge.inlet.at(-1)));
    const [dx,dy]=routeDirs[fork.direction/4];
    let {x,y}=edge.start;
    for (const [u,v] of edge.path) {
      distance+=Math.max(0,(x-u)*dx+(y-v)*dy);
      x=u;y=v;
    }
  }
  return distance;
}

function placeFactoryEnds(plan,external,pairs,groups,perimeter,splitter,free,isolated,add,reserve,reserved,spread=false,channel,blockRouting) {
  const partners=new Map(pairs);
  if (pairs.length) {
    const size=plan.entities[splitter]?.size;
    if (size?.w!==2 || size.h!==1) throw new FactoryRouteConflict("Для общей подачи требуется разделитель 2 × 1.",[]);
  }
  for (const input of [true,false]) {
    const step=input?1:-1,side=input?"bottom":"top",end=input?"start":"finish";
    const anchor=e=>input?e.finish:e.start;
    const banks=new Map();
    for (const e of [...external,...partners.keys()]) if (input?!e.from:!e.to) {
      // У сквозной ленты каждого ряда собственное окончание на её оси.
      const key=blockRouting?.through===e.name?e:e.name;
      if (!banks.has(key)) banks.set(key,[]);
      banks.get(key).push(e);
    }
    const lines=[...banks.values()].reduce((sum,g)=>sum+g.length,0);
    // Для крупных групп оставляем больше места под повороты и пересечения.
    // Лишние прямые участки уберёт финальное уплотнение.
    const clearance=lines>4?Math.min(lines,10):2;
    // Сохраняем порядок портов внутри группы, чтобы не перекрещивать ленты.
    for (const bank of banks.values()) {
      bank.sort((a,b)=>Number(partners.has(a))-Number(partners.has(b)) || anchor(a).x-anchor(b).x);
      const count=bank.filter(e=>partners.has(e)).length;
      if (count || bank.some((e,i)=>anchor(e).x!==anchor(bank[0]).x+i))
        for (const e of bank) perimeter[side]=step*Math.max(step*perimeter[side],step*anchor(e).y+Math.max(clearance,bank.length)+2*count);
    }
    const fluids=groups.map(g=>g.filter(e=>input?!e.from:!e.to)).filter(g=>g.length);
    for (const g of fluids) for (const e of g) {
      const p=e.from || e.to;
      perimeter[side]=step*Math.max(step*perimeter[side],step*p.y+2);
    }
    if (channel) perimeter[side]=channel[side];
    const y=perimeter[side]-step*2;
    for (const bank of [...banks.values()].sort((a,b)=>b.length-a.length)) {
      const center=channel?.positions.get(bank[0].name) ?? Math.round(bank.reduce((v,e,i)=>v+anchor(e).x-i,0)/bank.length);
      const direct=(e,x)=>!partners.has(e) && anchor(e).x===x && anchor(e).y===y+step &&
        portOutward(e.from || e.to)===(input?8:0);
      const fork=(x,i)=>i===0 && bank.length===2?{row:y,branch:x-1}:{row:y-2*(bank.length-i-1),branch:x+1};
      const gaps=channel || blockRouting?[]:spread?[1,2]:[1];
      const fits=left=>(bank.length===1 || gaps.every(d=>free(left-d,y+step) &&
        free(left+bank.length-1+d,y+step))) && bank.every((e,i)=>{
        const x=left+i;
        if (!free(x,y+2*step) || (!direct(e,x) && (!free(x,y+step) || !free(x,y)))) return false;
        if (!partners.has(e)) return true;
        const {row,branch}=fork(x,i);
        for (let j=y;j>=row-1;j--) if (!free(x,j)) return false;
        return free(branch,row) && free(branch,row-1);
      });
      let left=center;
      for (let d=1;!fits(left);d++) left=center+(spread?-1:1)*(d%2?-(d+1)/2:d/2);
      for (const [i,e] of bank.entries()) {
        const x=left+i,p=e.from || e.to;
        if (direct(e,x)) reserved.delete(routeKey(x,y+step));
        attachTestEndpoints(plan,[{...p,x,y,connected:false}],add);
        e[end]={x,y};
        e[end+"Anchor"]={x,y:y+step};
        const other=partners.get(e);
        if (other) {
          const {row,branch}=fork(x,i),inlet=[];
          for (let j=y;j>row;j--) {
            const lanes={left:e.lanes.left+other.lanes.left,right:e.lanes.right+other.lanes.right};
            const belt=plan.equipment("belt")[0];
            add(belt.name,"belt",x,j,{resource:e.name,direction:0,lanes,laneLimit:belt.speed*240});
            inlet.push([x,j]);
          }
          add(splitter,"splitter",Math.min(x,branch),row,{w:2,h:1,resource:e.name,direction:0});
          for (const [edge,bx] of [[e,x],[other,branch]]) {
            edge.start={x:bx,y:row-1};
            edge.startAnchor={x,y:y+1};
            edge.inlet=[...inlet,[x,row]];
            if (bx!==x) edge.inlet.push([bx,row]);
            reserve(bx,row-1,edge.to);
          }
        } else if (direct(e,x)) e.path=[];
        else reserve(x,y,p);
      }
    }
    for (const g of fluids) {
      const p=g.map(e=>e.from || e.to).sort((a,b)=>step*(b.y-a.y))[0];
      const row=perimeter[side];
      let x=p.x;
      for (let d=1;![row,row-step].every(j=>free(x,j) && free(x-1,j) && free(x+1,j) && isolated(x,j,p.name));d++)
        x=p.x+(d%2?-(d+1)/2:d/2);
      attachTestEndpoints(plan,[{...p,x,y:row-step,connected:false}],add);
      for (const e of g) e[end+"Anchor"]={x,y:row};
    }
  }
}

// Меняем направление только у цельного прямого участка. Геометрия виджетов,
// боковые загрузки и тоннели требуют собственного способа прокладки.
function reverseWorkingBelt(scene,index) {
  const p=scene.ports[index],line=scene.lines[index];
  if (p.fluid) return false;
  const out=portOutward(p),[dx,dy]=routeDirs[out/4],tiles=indexTiles(scene.entities);
  const original=p.input?oppositeDirection(out):out;
  const path=[];
  for (let x=p.x,y=p.y;;x-=dx,y-=dy) {
    const e=tiles.get(routeKey(x,y));
    if (e?.block!==p.block || e?.resource!==p.name || !e) break;
    if (e.kind!=="belt" || e.widgetBelt || e.laneItems || e.sideLoad ||
        (e.endFeedDirection ?? e.direction)!==original) return false;
    path.push(e);
    if (e.endFeedDirection!==undefined) break;
  }
  if (path.length<2) return false;
  const end=path.at(-1);
  if (tiles.has(routeKey(end.x-dx,end.y-dy))) return false;
  const arms=scene.entities.filter(e=>e.kind==="arm" && !e.direct && e.block===p.block &&
    e.resource===p.name && e.input===p.input);
  const taps=new Map();
  for (const arm of arms) {
    const belt=tiles.get(tileKey(p.input?arm.pickup:arm.drop));
    if (!path.includes(belt)) continue;
    if (!taps.has(belt)) taps.set(belt,[]);
    taps.get(belt).push(arm);
  }
  if (!sameFlowRate([...taps.values()].flat().reduce((s,a)=>s+a.rate,0),line.rate)) return false;
  p.x=end.x;p.y=end.y;p.outward=oppositeDirection(out);
  const lanes=p.input?{...line.lanes}:emptyLanes();
  for (const belt of path.reverse()) {
    delete belt.endFeedDirection;
    belt.direction=oppositeDirection(original);
    if (p.input) belt.lanes={...lanes};
    for (const arm of taps.get(belt) || []) {
      const far=farLane(arm,belt);
      if (p.input) {
        const near=far==="left"?"right":"left",take=Math.min(arm.rate,lanes[near]);
        arm.pickupRates={[near]:take,[far]:arm.rate-take};
        lanes[near]-=take;lanes[far]-=arm.rate-take;
      } else {
        arm.dropLane=far;lanes[far]+=arm.rate;
      }
    }
    if (!p.input) belt.lanes={...lanes};
  }
  if (!p.input) line.lanes=lanes;
  else turnInserterBeltEnds(scene);
  return true;
}

function orientWorkingPorts(scene) {
  const tiles=indexTiles(scene.entities);
  for (const [i,p] of scene.ports.entries()) {
    const peers=scene.ports.filter(q=>q.block!==p.block && q.name===p.name &&
      (q.input!==p.input || p.fluid && p.input));
    if (!peers.length) continue;
    const distance=(x,y)=>Math.min(...peers.map(q=>Math.abs(x-q.x)+Math.abs(y-q.y)));
    const cost=(port,d)=>{
      const [dx,dy]=routeDirs[d/4],x=port.x+dx,y=port.y+dy;
      return tiles.has(routeKey(x,y))?Infinity:distance(x,y);
    };
    const old=portOutward(p);
    if (p.fluid) {
      const e=tiles.get(routeKey(p.x,p.y));
      if (e.kind==="pipe") p.outward=[old,0,4,8,12].sort((a,b)=>cost(p,a)-cost(p,b))[0];
    } else {
      const [dx,dy]=routeDirs[old/4];
      if (cost(p,old)>distance(p.x-dx,p.y-dy)) reverseWorkingBelt(scene,i);
    }
  }
  return scene;
}

function workingBlocks(scene) {
  return scene.blocks.map(({id,level})=>{
    const entities=scene.entities.filter(e=>e.block===id && e.kind!=="beacon");
    return {id,level,bounds:blockBounds(entities),scene:{entities,
      ports:scene.ports.filter(p=>p.block===id),lines:scene.lines.filter(l=>l.block===id)}};
  });
}

function repackWorkingLayout(plan,scene,gap) {
  const entries=workingBlocks(scene);
  let packed;
  if (scene.packingOptions?.direct) {
    // Оба конца прямой передачи остаются в одной жёсткой группе.
    const tiles=indexTiles(scene.entities),paired=new Set();
    for (const e of scene.entities.filter(e=>e.direct))
      for (const point of [e.pickup,e.drop]) paired.add(tiles.get(tileKey(point)).block);
    const fixed=entries.filter(e=>paired.has(e.id)),other=entries.filter(e=>!paired.has(e.id));
    if (!other.length) return;
    const shift=Math.min(...other.map(e=>e.bounds.top))-Math.max(...fixed.map(e=>e.bounds.bottom))-1-gap;
    if (shift<=0) return;
    packed={blocks:[],ports:[],entities:[],lines:[]};
    for (const e of entries) {
      const {left:x,top,width:w,height:h}=e.bounds,y=top-(paired.has(e.id)?0:shift);
      const moved=translateBlock(e,x,y);
      packed.blocks.push({id:e.id,level:e.level,x,y,w,h});
      packed.ports.push(...moved.ports);packed.entities.push(...moved.entities);packed.lines.push(...e.scene.lines);
    }
  } else {
    packed=packBlocks(entries,new Map(entries.map(e=>[e.id,gap])),{alignPorts:true,commonInputs:true,
      placement:scene.packingOptions?.placement,alignRows:scene.packingOptions?.alignRows});
    if (!packed) return;
  }
  const beacons=placeBeacons(plan,packed.entities,packed.reservations);
  if (!beacons) return;
  packed.entities.push(...beacons);
  const {width,height}=blockBounds(packed.entities);
  return {...scene,...packed,width,height,beacons:beacons.length};
}

const workingStages=new WeakMap();

function* flexibleFactoryRoutes(plan,layout) {
  const working=workingLayout(layout,plan);
  const hasCommon=working.ports.some((p,i)=>p.input && !p.fluid &&
    working.ports.slice(i+1).some(q=>q.input && !q.fluid && q.name===p.name && q.block!==p.block));
  const canMove=!layout.reservations?.length && !layout.backbone && layout.blocks.length>1;
  let conflict,found=false;
  // Сначала пробуем разместить рабочие части вплотную к коридору между
  // рядами. Затем проверяем исходную расстановку без стендовых окончаний.
  const layouts=[];
  if (canMove) {
    const packed=repackWorkingLayout(plan,working,2);
    if (packed) layouts.push(orientWorkingPorts({...packed,lines:packed.lines.map(l=>({...l}))}));
  }
  layouts.push(working);
  const grouped=layout.packingOptions?.placement && working.ports.some((p,i)=>p.input && !p.fluid &&
    working.ports.slice(i+1).some(q=>q.input && q.name===p.name));
  for (const shareBelts of grouped?["network",false]:hasCommon?[false,true]:[false]) {
    for (const candidate of layouts) {
      let result;
      for (const alternate of shareBelts==="network"?[false,true,"spread"]:[false,true]) {
        try {
          const routed=routePackedFactory(plan,{...candidate,shareBelts},alternate);
          if (routed.errors.length) {conflict=new FactoryRouteConflict(routed.errors[0],[]);continue}
          result=routed;
          break;
        } catch(error) {
          if (!(error instanceof FactoryRouteConflict)) throw error;
          conflict=error;
        }
      }
      if (!result) continue;
      found=true;
      workingStages.set(result,candidate);
      yield result;
      if (hasCommon || grouped) break;
    }
  }
  if (!found && conflict) throw conflict;
}
