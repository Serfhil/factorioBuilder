"use strict";

function powerFixture(proto,kind,x,y) {
  const {w,h}=proto.size;
  return {name:proto.name,kind,x,y,w,h,position:{x:x+(w-1)/2,y:y+(h-1)/2}};
}

function poleSupplies(p,e,radius) {
  return Math.abs(p.position.x-e.position.x)<radius+e.w/2 &&
    Math.abs(p.position.y-e.position.y)<radius+e.h/2;
}

function needsGrid(e,plan) {
  const type=plan.entities[e.name]?.energy_source?.type;
  return e.kind==="power" || (type?type==="electric":["machine","arm","beacon","lamp","loader"].includes(e.kind));
}

function electricalWorkspace(entities,scene,plan) {
  const tiles=indexTiles(entities),protectedTiles=new Set(),buried=new Set();
  const key=routeKey;
  const underPipe=plan.equipment("underground_pipe")[0];
  for (const e of entities) {
    for (const point of [e.pickup,e.drop]) if (point)
      protectedTiles.add(tileKey(point));
    if (e.pair) {
      const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
      const length=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);
      for (let i=0;i<=length;i++) buried.add([e.name,!!dx,e.x+i*dx,e.y+i*dy].join());
    }
  }
  for (const p of scene.ports) protectedTiles.add(key(p.x,p.y));
  for (const r of scene.routes) {
    for (const [point,anchor,offset] of [[r.start,r.startAnchor,1],[r.finish,r.finishAnchor,-1]]) {
      protectedTiles.add(key(point.x,point.y));
      protectedTiles.add(anchor?key(anchor.x,anchor.y):key(point.x,point.y+offset));
    }
  }
  function straight(e) {
    if (!e || protectedTiles.has(key(e.x,e.y)) || e.socketFace!==undefined || e.sharedSocket ||
        e.laneItems || e.products || e.sideLoad) return;
    if (e.kind==="pipe") {
      const faces=routeDirs.flatMap(([dx,dy],i)=>{
        const n=tiles.get(key(e.x+dx,e.y+dy));
        return n?.resource===e.resource && (n.fluid || n.kind==="pipe" ||
          (n.kind==="underground" && n.direction===((i+2)%4)*4))?[i]:[];
      });
      if (faces.length===2 && faces[1]-faces[0]===2) return faces[0];
    }
    if (e.kind==="belt") {
      const d=e.direction/4,[dx,dy]=routeDirs[d];
      const before=tiles.get(key(e.x-dx,e.y-dy)),after=tiles.get(key(e.x+dx,e.y+dy));
      if (before?.direction!==e.direction || before.resource!==e.resource || after?.resource!==e.resource) return;
      for (const side of [-1,1]) {
        const n=tiles.get(key(e.x+side*dy,e.y-side*dx));
        if (n && ["belt","splitter","loader","beltTunnel"].includes(n.kind)) {
          const [nx,ny]=routeDirs[n.direction/4];
          if (nx===-side*dy && ny===side*dx) return;
        }
      }
      return d;
    }
  }
  function cutsFor(fixture) {
    const cuts=[],used=new Set();
    const inside=e=>e && e.x>=fixture.x && e.x<fixture.x+fixture.w && e.y>=fixture.y && e.y<fixture.y+fixture.h;
    for (let x=fixture.x;x<fixture.x+fixture.w;x++) for (let y=fixture.y;y<fixture.y+fixture.h;y++) {
      const e=tiles.get(key(x,y));
      if (!e || used.has(e)) continue;
      const d=straight(e);
      if (d===undefined) return null;
      const pipe=e.kind==="pipe",[dx,dy]=routeDirs[d];
      const belt=plan.entities[e.name];
      const name=pipe?underPipe?.name:(belt?.related_underground_belt ||
        belt?.family?.find(n=>plan.entities[n]?.category==="underground-belt"));
      const reach=pipe?pipeReach(underPipe):plan.entities[name]?.max_distance;
      if (!(reach>=2)) return null;
      let ax=x,ay=y;
      while (inside({x:ax,y:ay})) {ax-=dx;ay-=dy}
      const run=[];
      for (let i=0;;i++) {
        const part=tiles.get(key(ax+i*dx,ay+i*dy));
        if (!(i<=reach) || straight(part)!==d || part.name!==e.name || part.resource!==e.resource ||
            used.has(part) || buried.has([name,!!dx,part.x,part.y].join())) return null;
        run.push(part);used.add(part);
        if (i && !inside(part)) break;
      }
      cuts.push({run,d,pipe,name});
    }
    return cuts;
  }
  return {cutsFor};
}

function applyElectricalCuts(entities,routes,cuts) {
  const changed=new Map(),removed=new Set();
  for (const {run,d,pipe,name} of cuts) {
    const a=run[0],b=run.at(-1);
    for (const [part,mate,input] of [[a,b,true],[b,a,false]]) {
      changed.set(part,{...part,name,kind:pipe?"underground":"beltTunnel",
        pair:[mate.x,mate.y],direction:(pipe && input?(d+2)%4:d)*4,...(pipe?{}:{type:input?"input":"output"})});
    }
    for (const e of run.slice(1,-1)) {changed.set(e,null);removed.add(routeKey(e.x,e.y))}
  }
  return {entities:entities.flatMap(e=>changed.has(e)?(changed.get(e) || []):e),
    routes:routes.map(r=>({...r,path:r.path.filter(([x,y])=>!removed.has(routeKey(x,y)))}))};
}

function wireNetwork(poles,reach) {
  const wires=[],seen=new Set(poles.slice(0,1)),queue=[...seen];
  for (const a of queue) for (const b of poles) {
    if (seen.has(b) || Math.hypot(a.position.x-b.position.x,a.position.y-b.position.y)>reach) continue;
    seen.add(b);queue.push(b);wires.push([a,b]);
  }
  return {wires,seen};
}

function powerCandidates(proto,targets,bounds,workspace) {
  const radius=proto.supply_distance,reach=proto.wire_reach;
  if (!(radius>0 && reach>=1 && Number.isFinite(radius) && Number.isFinite(reach)))
    throw Error("В прототипе опоры нужны supply_distance и wire_reach.");
  const candidates=[],cx=(bounds.left+bounds.right)/2,cy=(bounds.top+bounds.bottom)/2;
  for (let x=bounds.left;x<=bounds.right-proto.size.w+1;x++) for (let y=bounds.top;y<=bounds.bottom-proto.size.h+1;y++) {
    const p=powerFixture(proto,"pole",x,y),cuts=workspace.cutsFor(p);
    if (!cuts) continue;
    const covers=targets.map(e=>poleSupplies(p,e,radius));
    candidates.push({p,cuts,covers,center:Math.hypot(p.position.x-cx,p.position.y-cy)});
  }
  candidates.sort((a,b)=>a.cuts.length-b.cuts.length || a.center-b.center);
  return candidates;
}

// Растим связанную сеть от источника. Если до следующего потребителя
// нужна промежуточная опора, ищем кратчайшую цепочку доступных мест.
function adaptivePowerGrid(proto,targets,bounds,workspace) {
  const list=powerCandidates(proto,targets,bounds,workspace);
  const reach=proto.wire_reach;
  const pending=new Set(targets.map((_,i)=>i));
  const source=targets.findIndex(e=>e.kind==="power");
  const chosen=[],used=new Set();
  for (const c of list) c.indices=c.covers.flatMap((yes,i)=>yes?[i]:[]);
  const gain=c=>c.indices.reduce((n,i)=>n+Number(pending.has(i)),0);
  const conflict=(a,b)=>Math.abs(a.p.x-b.p.x)<proto.size.w && Math.abs(a.p.y-b.p.y)<proto.size.h;
  // В каждой волне ищем соседей только в пределах провода. После
  // объединения соседей возвращаем порядок исходного списка кандидатов.
  const buckets=new Map(),connected=new Set();
  const cell=v=>Math.floor(v/reach);
  for (const [i,c] of list.entries()) {
    const key=routeKey(cell(c.p.x),cell(c.p.y));
    if (!buckets.has(key)) buckets.set(key,[]);
    buckets.get(key).push(c);
    c.rank=i;
  }
  function neighbors(c,visit) {
    const x=cell(c.p.x),y=cell(c.p.y);
    for (let i=x-1;i<=x+1;i++) for (let j=y-1;j<=y+1;j++) {
      for (const other of buckets.get(routeKey(i,j)) || []) {
        const dx=c.p.x-other.p.x,dy=c.p.y-other.p.y;
        if (Math.abs(dx)>reach || Math.abs(dy)>reach || conflict(c,other)) continue;
        if (Math.hypot(dx,dy)<=reach) visit(other);
      }
    }
  }
  // В большой сети сотни опор могут достать до одного места. Для
  // однотайловой опоры исключаем уже достигнутые места целыми отрезками.
  const stride=bounds.width+1;
  const dense=proto.size.w===1 && proto.size.h===1 && list.length>1000 &&
    stride*bounds.height<1000000;
  const offset=c=>(c.p.y-bounds.top)*stride+c.p.x-bounds.left;
  const spans=[];
  if (dense) for(let dy=-Math.min(bounds.height,Math.floor(reach));dy<=Math.min(bounds.height,Math.floor(reach));dy++) {
    let dx=Math.min(bounds.width,Math.floor(Math.sqrt(reach*reach-dy*dy)));
    while (dx && Math.hypot(dx,dy)>reach) dx--;
    while (dx<bounds.width && Math.hypot(dx+1,dy)<=reach) dx++;
    spans.push({dy,dx});
  }
  function expandRows(previous) {
    const size=stride*bounds.height,skip=new Int32Array(size+1),slots=new Array(size);
    for (const c of available) if (!previous.has(c)) slots[offset(c)]=c;
    skip[size]=size;
    for (let k=size-1;k>=0;k--) skip[k]=slots[k]?k:skip[k+1];
    function find(k) {
      while (k!==skip[k]) k=skip[k]=skip[skip[k]];
      return k;
    }
    return (parent,visit)=>{
      const x=parent.p.x-bounds.left,y=parent.p.y-bounds.top;
      for(const {dy,dx} of spans) {
        if(y+dy<0 || y+dy>=bounds.height) continue;
        const row=(y+dy)*stride,end=row+Math.min(bounds.width-1,x+dx);
        for(let k=find(row+Math.max(0,x-dx));k<=end;k=skip[k]) {
          visit(slots[k]);
          skip[k]=find(k+1);
        }
      }
    };
  }
  let available=list;
  while (pending.size) {
    const previous=new Map();
    let frontier=available.filter(c=>chosen.length?connected.has(c):source<0 || c.covers[source]);
    for (const c of frontier) previous.set(c,null);
    let best,expand;
    while (frontier.length) {
      for (const c of frontier) if (gain(c) && (!best || gain(c)>gain(best))) best=c;
      if (best) break;
      const next=[];
      expand ??= dense?expandRows(previous):neighbors;
      for (const parent of frontier) expand(parent,c=>{
        if (!c.excluded && !previous.has(c)) {previous.set(c,parent);next.push(c)}
      });
      frontier=next.sort((a,b)=>a.rank-b.rank);
    }
    if (!best) throw Error("Не удалось связать все зоны питания.");
    while (previous.get(best)) best=previous.get(best);
    chosen.push(best);
    for (const cut of best.cuts) for (const e of cut.run) used.add(e);
    for (const i of best.indices) pending.delete(i);
    neighbors(best,c=>connected.add(c));
    available=available.filter(c=>{
      c.excluded=conflict(best,c) || best.cuts.length>0 && c.cuts.some(cut=>cut.run.some(e=>used.has(e)));
      return !c.excluded;
    });
  }
  for (let i=chosen.length-1;i>=0;i--) {
    const rest=chosen.filter((_,j)=>j!==i);
    if (chosen[i].indices.every(t=>rest.some(c=>c.covers[t])) &&
        wireNetwork(rest.map(c=>c.p),reach).seen.size===rest.length) chosen.splice(i,1);
  }
  for (const c of chosen) {delete c.rank;delete c.excluded}
  return chosen;
}

// Все опоры связной сети должны лежать в одной компоненте. Проверяем
// достижимость без учёта конфликтов подземных обходов: это необходимое,
// но не достаточное условие. Исходный порядок кандидатов сохраняется.
function viablePowerNodes(grid,reach) {
  const rest=new Set(grid.map(c=>c.p)),viable=new Set();
  while (rest.size) {
    const {seen}=wireNetwork([...rest],reach);
    const group=grid.filter(c=>seen.has(c.p));
    if (group[0].covers.every((_,i)=>group.some(c=>c.covers[i])))
      for (const c of group) viable.add(c);
    for (const p of seen) rest.delete(p);
  }
  return viable;
}

function choosePowerGrid(proto,targets,bounds,workspace,reservations,budget=Infinity) {
  const radius=proto.supply_distance,reach=proto.wire_reach;
  const candidates=powerCandidates(proto,targets,bounds,workspace);
  const single=candidates.find(c=>c.covers.every(Boolean));
  if (single) return [single];
  // Для каждого смещения сетки ищем наименьшее связное подмножество её узлов.
  const maxPitch=Math.floor(Math.min(radius*2,reach));
  for (let pitch=maxPitch;pitch>=Math.max(proto.size.w,proto.size.h);pitch--) {
    const grids=new Map();
    for (const c of candidates) {
      const id=routeKey((c.p.x-bounds.left)%pitch,(c.p.y-bounds.top)%pitch);
      if (!grids.has(id)) grids.set(id,[]);
      grids.get(id).push(c);
    }
    let best;
    for (const rawGrid of grids.values()) {
      const exact=budget===Infinity;
      // Сортируем до отсечения, чтобы не изменить выбор при равных оценках.
      const allOptions=targets.map((_,i)=>rawGrid.filter(c=>c.covers[i])).sort((a,b)=>a.length-b.length);
      if (!allOptions[0]?.length) continue;
      const viable=exact?viablePowerNodes(rawGrid,reach):null;
      const grid=viable?rawGrid.filter(c=>viable.has(c)):rawGrid;
      if (!grid.length) continue;
      const options=viable?allOptions.map(group=>group.filter(c=>viable.has(c))):allOptions;
      const visited=new Set();
      let ceiling=Infinity;
      function search(chosen,used) {
        if (--budget<0) return;
        if (best && chosen.length>=best.length) return;
        const id=chosen.map(c=>grid.indexOf(c)).sort((a,b)=>a-b).join();
        if (visited.has(id)) return;
        visited.add(id);
        let next=options.find(group=>!group.some(c=>chosen.includes(c)));
        if (!next) {
          const network=wireNetwork(chosen.map(c=>c.p),reach);
          if (network.seen.size===chosen.length) {best=chosen;return}
          if (chosen.length>=ceiling) return;
          next=grid.filter(c=>[...network.seen].some(p=>Math.hypot(p.x-c.p.x,p.y-c.p.y)<=reach));
        }
        if (chosen.length>=ceiling) return;
        for (const c of next) {
          if (chosen.includes(c)) continue;
          const parts=c.cuts.flatMap(cut=>cut.run);
          if (parts.some(p=>used.has(p))) continue;
          search([...chosen,c],new Set([...used,...parts]));
          if (exact && best && best.length<=ceiling) return;
        }
      }
      // При конечном бюджете каждый вызов учитывается в прежнем порядке.
      // Без лимита итеративное углубление сразу отсекает длинные цепочки
      // перемычек. Первая минимальная сеть выбирается тем же обходом.
      if (!exact) search([],new Set());
      else {
        const bound=Math.min(grid.length,best?best.length-1:grid.length);
        for (ceiling=2;ceiling<=bound;ceiling++) {
          visited.clear();
          search([],new Set());
          if (best && best.length<=ceiling) break;
        }
      }
      if (budget<0) {
        if (best) return best;
        throw Error("Исчерпан лимит перебора сеток опор.");
      }
    }
    if (best) return best;
  }
  throw Error("В габаритах чертежа не найдена связная сетка опор для всех потребителей.");
}

function chooseCorridorPowerGrid(proto,targets,bounds,workspace,reservations,budget) {
  return choosePowerGrid(proto,targets,bounds,{cutsFor(p){
    if (!reservations.some(r=>p.x>=r.x && p.x+p.w<=r.x+r.w && p.y>=r.y && p.y+p.h<=r.y+r.h)) return null;
    return workspace.cutsFor(p);
  }},reservations,budget);
}

function nearestPowerWires(poles,reach,source,proto) {
  const root=poles.find(p=>poleSupplies(p,source,proto.supply_distance));
  if (!root) return [];
  const seen=new Set([root]),wires=[];
  while (seen.size<poles.length) {
    let best,distance=Infinity;
    for (const a of seen) for (const b of poles) if (!seen.has(b)) {
      const length=Math.hypot(a.position.x-b.position.x,a.position.y-b.position.y);
      if (length<=reach && length<distance) {best=[a,b];distance=length}
    }
    if (!best) break;
    wires.push(best);seen.add(best[1]);
  }
  return wires;
}

function corridorPowerWires(poles,reach) {
  const ordered=[...poles].sort((a,b)=>a.y-b.y || a.x-b.x);
  return ordered.slice(1).map((p,i)=>[ordered[i],p]);
}

function placeFactoryPower(plan,layout,options={}) {
  const pole=plan.equipment("pole")[0],lamp=plan.equipment("lamp")[0];
  if (!pole) throw Error("Для шага 5 укажите settings.build_defaults.pole и его прототип в meta.entities.");
  const bounds=blockBounds(layout.entities),targets=layout.entities.filter(e=>needsGrid(e,plan));
  const selectGrid=options.selectGrid || (layout.channelRouting?chooseChannelPowerGrid:choosePowerGrid);
  const chosen=selectGrid(pole,targets,bounds,electricalWorkspace(layout.entities,layout,plan),layout.reservations || [],plan.gridBudget);
  const poles=chosen.map(c=>c.p),cuts=chosen.flatMap(c=>c.cuts);
  let {entities,routes}=applyElectricalCuts(layout.entities,layout.routes,cuts);
  entities.push(...poles);
  const warnings=[...layout.warnings];
  let lamps=0,bypasses=cuts.length;
  if (!lamp) warnings.push("Тип лампы отсутствует в settings.build_defaults.lamp.");
  else for (const b of layout.blocks) {
    // Квадратные зоны вдоль длинной стороны блока, лампа вблизи центра каждой.
    const nx=Math.max(1,Math.round(b.w/b.h)),ny=Math.max(1,Math.round(b.h/b.w));
    for (let i=0;i<nx;i++) for (let j=0;j<ny;j++) {
      const left=b.x+Math.floor(b.w*i/nx),right=b.x+Math.floor(b.w*(i+1)/nx)-1;
      const top=b.y+Math.floor(b.h*j/ny),bottom=b.y+Math.floor(b.h*(j+1)/ny)-1;
      const workspace=electricalWorkspace(entities,layout,plan),options=[];
      for (let x=left;x<=right-lamp.size.w+1;x++) for (let y=top;y<=bottom-lamp.size.h+1;y++) {
        const light=powerFixture(lamp,"lamp",x,y);
        if (!poles.some(p=>poleSupplies(p,light,pole.supply_distance))) continue;
        const cuts=workspace.cutsFor(light);
        if (cuts) options.push({light,cuts,distance:Math.hypot(light.position.x-(left+right)/2,light.position.y-(top+bottom)/2)});
      }
      options.sort((a,b)=>a.cuts.length-b.cuts.length || a.distance-b.distance);
      if (!options.length) {warnings.push("Нет безопасного освещаемого места в блоке "+b.id+".");continue}
      const option=options[0];
      if (option.cuts.length) ({entities,routes}=applyElectricalCuts(entities,routes,option.cuts));
      entities.push(option.light);lamps++;bypasses+=option.cuts.length;
    }
  }
  const wires=options.connect?options.connect(poles,pole.wire_reach,targets.find(e=>e.kind==="power"),pole):
    wireNetwork(poles,pole.wire_reach).wires;
  const scene={...layout,entities,routes,wires,stage:5,lamps,bypasses,warnings};
  scene.errors=validateScene(scene,plan);
  return scene;
}

// На больших разнесённых блоках перебираем узлы самой сетки, включая
// промежуточные опоры на свободных участках между группами потребителей.
function chooseChannelPowerGrid(proto,targets,bounds,workspace) {
  const pitch=Math.floor(Math.min(proto.supply_distance,proto.wire_reach));
  if (!(pitch>=Math.max(proto.size.w,proto.size.h))) throw Error("Недостаточная дальность опоры ЛЭП.");
  const source=targets.find(e=>e.kind==="power");
  const offsets=Array.from({length:pitch},(_,i)=>i).sort((a,b)=>Math.abs(a-pitch/2)-Math.abs(b-pitch/2));
  for (const sy of offsets) for (const sx of offsets) {
    const grid=new Map(),candidates=[];
    for (let x=bounds.left+sx;x<=bounds.right-proto.size.w+1;x+=pitch) {
      for (let y=bounds.top+sy;y<=bounds.bottom-proto.size.h+1;y+=pitch) {
        const p=powerFixture(proto,"pole",x,y),cuts=workspace.cutsFor(p);
        if (!cuts) continue;
        const covers=targets.filter(e=>poleSupplies(p,e,proto.supply_distance));
        const c={p,cuts,covers};
        candidates.push(c);grid.set(routeKey(x,y),c);
      }
    }
    const root=candidates.find(c=>c.covers.includes(source));
    if (!root || new Set(candidates.flatMap(c=>c.covers)).size!==targets.length) continue;
    const used=new Set([root]),pending=new Set(targets.filter(e=>!root.covers.includes(e)));
    while (pending.size) {
      const queue=[...used],previous=new Map(queue.map(c=>[c,null]));
      let next;
      for (const c of queue) {
        if (c.covers.some(e=>pending.has(e))) {next=c;break}
        for (const [dx,dy] of routeDirs) {
          const n=grid.get(routeKey(c.p.x+dx*pitch,c.p.y+dy*pitch));
          if (n && !previous.has(n)) {queue.push(n);previous.set(n,c)}
        }
      }
      if (!next) break;
      for (let c=next;c && !used.has(c);c=previous.get(c)) {
        used.add(c);
        for (const e of c.covers) pending.delete(e);
      }
    }
    if (pending.size) continue;
    for (const c of [...used].reverse()) {
      const rest=[...used].filter(n=>n!==c);
      if (new Set(rest.flatMap(n=>n.covers)).size===targets.length &&
          wireNetwork(rest.map(n=>n.p),proto.wire_reach).seen.size===rest.length) used.delete(c);
    }
    return [...used];
  }
  throw Error("Нет связной сетки опор между каналами.");
}
