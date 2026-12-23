"use strict";

// Каждое ребро несёт долю реального потока выходной магистрали.
function allocateRoutes(ports,balance=false,localFirst=false,portAccess=false,alignRows) {
  const edges=[];
  function connect(from,to,rate) {
    const line=from?.line || to.line;
    const lanes=line.lanes && {left:rate*line.lanes.left/line.rate,right:rate*line.lanes.right/line.rate};
    const edge={from,to,rate,lanes,name:line.name,fluid:!!(from || to).fluid};
    edges.push(edge);
    for (const port of [from,to].filter(Boolean)) {
      port.remaining-=rate;
      port.edges.push(edge);
    }
  }
  // Сначала замыкаем обратные линии, затем распределяем остаток другим блокам.
  const outputLevels=new Set(ports.filter(p=>!p.input).map(p=>JSON.stringify([p.name,p.level])));
  const returns=p=>outputLevels.has(JSON.stringify([p.name,p.level]));
  // У равных потоков на двух отдельных рядах сначала проверяем
  // собственную пару. Общие линии и возвраты распределяем как обычно.
  for (const {from,to} of alignRows || []) {
    const outputs=ports.filter(p=>p.block===from && !p.input && !p.fluid && p.columns?.length===1);
    for (const input of ports) {
      if (input.block!==to || !input.input || input.fluid || input.columns?.length!==1 ||
          input.remaining<=flowTolerance || returns(input)) continue;
      const source=outputs.find(p=>p.name===input.name && p.columns[0]===input.columns[0] &&
        sameFlowRate(p.remaining,input.remaining));
      if (source) connect(source,input,input.remaining);
    }
  }
  // Обрабатываем параллельные ряды вместе. Если полностью наполнить первый
  // вход до обхода остальных, он может забрать возврат соседнего ряда.
  if (localFirst) {
    const links=[];
    for (const to of ports.filter(p=>p.input && !p.fluid)) {
      for (const from of ports.filter(p=>!p.input && p.name===to.name && !p.fluid)) {
        const local=from.block===to.block;
        const rank=local && from.columns?.some(i=>to.columns?.includes(i))?0:local?1:from.level===to.level?2:3;
        links.push({from,to,rank,distance:Math.abs(from.x-to.x)+Math.abs(from.y-to.y)});
      }
    }
    links.sort((a,b)=>a.rank-b.rank || a.distance-b.distance);
    for (const {from,to} of links) {
      const amount=Math.min(from.remaining,to.remaining);
      if (amount>flowTolerance) connect(from,to,amount);
    }
  }
  // У заполненных лент с одинаковой загрузкой полос сохраняем связи 1:1.
  // Если сначала раздать этот выход мелким потребителям, на обоих концах
  // понадобятся лишние разделители, которым некуда выйти у плотного блока.
  if (portAccess && balance && !localFirst) {
    const inputs=ports.filter(p=>p.input && !p.fluid);
    const cycles=new Set(inputs.filter(returns).map(p=>p.name));
    for (const to of inputs) {
      if (cycles.has(to.name) || to.remaining<=flowTolerance) continue;
      const sources=ports.filter(p=>!p.input && !p.fluid && p.name===to.name);
      if (sources.some(p=>!p.line.lanes || !sameFlowRate(p.line.lanes.left,p.line.lanes.right))) continue;
      const distance=p=>Math.abs(p.x-to.x)+Math.abs(p.y-to.y);
      const source=sources.filter(p=>sameFlowRate(p.remaining,to.remaining)).sort((a,b)=>distance(a)-distance(b))[0];
      if (source) connect(source,to,to.remaining);
    }
  }
  for (const to of ports.filter(p=>p.input).sort((a,b)=>Number(returns(b))-Number(returns(a)))) {
    const distance=p=>Math.abs(p.x-to.x)+Math.abs(p.y-to.y);
    const sources=ports.filter(p=>!p.input && p.name===to.name && !!p.fluid===!!to.fluid)
      .sort((a,b)=>Number(b.level===to.level)-Number(a.level===to.level) ||
        (to.preferExact?Number(sameFlowRate(b.remaining,to.remaining))-Number(sameFlowRate(a.remaining,to.remaining)):0) ||
        distance(a)-distance(b));
    if (balance && !to.fluid) {
      // Делим между потребителями фактическое соотношение левой и правой
      // полос. Односторонние выходы противоположных рядов работают парой.
      const share=p=>p.line.lanes.left/p.line.rate;
      const available=sources.reduce((v,p)=>v+p.remaining,0);
      const fraction=sources.reduce((v,p)=>v+share(p)*p.remaining,0)/available;
      while (to.remaining>1e-8) {
        const live=sources.filter(p=>p.remaining>1e-8);
        const equal=live.find(p=>Math.abs(share(p)-fraction)<1e-8);
        if (equal) {connect(equal,to,Math.min(equal.remaining,to.remaining));continue}
        const low=live.find(p=>share(p)<fraction),high=live.find(p=>share(p)>fraction);
        if (!low || !high) break;
        const f=(fraction-share(low))/(share(high)-share(low));
        const amount=Math.min(to.remaining,low.remaining/(1-f),high.remaining/f);
        connect(low,to,amount*(1-f));connect(high,to,amount*f);
      }
    }
    for (const from of sources) {
      const amount=Math.min(from.remaining,to.remaining);
      if (amount>1e-8) connect(from,to,amount);
    }
  }
  for (const p of ports) if (p.remaining>1e-8)
    connect(p.input?null:p,p.input?p:null,p.remaining);
  return edges;
}

class FactoryRouteConflict extends Error {
  constructor(message,blocks) {
    super(message);
    this.blocks=blocks;
  }
}

// Сначала сохраняем укладку шага 3. Если стыку тесно, пробуем освободить
// место у затронутого блока и заново проверяем глобальное покрытие маяков.
function routeFactory(plan,layout) {
  let conflict;
  try {return routePackedFactory(plan,layout)} catch (error) {
    if (!(error instanceof FactoryRouteConflict)) throw error;
    // Меняем порядок на исходной геометрии до расширения зазоров.
    if (layout.ports.length>1) {
      try {return routePackedFactory(plan,layout,true)}
      catch (retry) {if (!(retry instanceof FactoryRouteConflict)) throw retry}
    }
    if (layout.packingOptions?.direct || error.fixedPorts) throw error;
    conflict=error;
  }
  const entries=layout.blocks.map(({id,level})=>{
    const entities=layout.entities.filter(e=>e.block===id && e.kind!=="beacon");
    return {id,level,bounds:blockBounds(entities),scene:{entities,
      ports:layout.ports.filter(p=>p.block===id),lines:layout.lines.filter(l=>l.block===id)}};
  });
  // При нескольких выходных магистралях одного ресурса узлы разведения
  // могут упереться друг в друга независимо от зазора между блоками.
  if (!layout.packingOptions?.alignRows && !layout.backbone && !layout.reservations?.length &&
      layout.ports.every(p=>p.outward===undefined) &&
      layout.ports.some((port,i)=>!port.input && !port.fluid && layout.ports.slice(0,i).some(other=>
      !other.input && other.block===port.block && other.name===port.name &&
      other.columns?.some(col=>port.columns?.includes(col))))) {
    const routed=routeThroughChannels(plan,layout);
    if (routed.errors.length) routed.errors.unshift(conflict.message);
    return routed;
  }
  const shifted=layout.entities.some(e=>e.laneShiftStub);
  const affected=entries.filter(e=>conflict.blocks.includes(e.id));
  const maxGap=layout.ports.length;
  // На сотнях портов каждая повторная расстановка заново подбирает маяки
  // и трассы. Проверяем небольшой, разнесённый диапазон зазоров.
  const gaps=maxGap>128 || (maxGap>32 && layout.entities.some(e=>e.widgetBelt))?[1,4,16]:
    plan.gapBudget && maxGap>plan.gapBudget?[1,2,4,plan.gapBudget,maxGap]:
      Array.from({length:maxGap},(_,i)=>i+1);
  for (const gap of gaps) {
    for (const group of [...affected.map(e=>[e]),entries]) {
      const packed=packBlocks(entries,new Map(group.map(e=>[e.id,gap])),layout.packingOptions);
      if (!packed) continue;
      const beacons=placeBeacons(plan,packed.entities,packed.reservations);
      if (!beacons) continue;
      packed.entities.push(...beacons);
      const candidate={...layout,...packed,beacons:beacons.length};
      for (const order of shifted && group===entries?["spread",false]:[false]) {
        try {return routePackedFactory(plan,candidate,order)} catch (error) {
          if (!(error instanceof FactoryRouteConflict)) throw error;
        }
      }
    }
  }
  throw conflict;
}

function traceRoute(edge,limits,context) {
  const {plan,layout,underPipe,underBelt,pipe,belt,tiles,tunnels,free,isolated,reserved,add,local}=context;
  const {start,finish,fluid,name,lanes,startDir=0,finishDir=0}=edge;
  const underground=fluid?underPipe?.name:underBelt;
  const reach=fluid?pipeReach(underPipe):plan.entities[underBelt]?.max_distance;
  const props={resource:name,...(lanes?{lanes,laneLimit:belt.speed*240}:{})};
  const bus=edge.from && edge.to && layout.backbone;
  // В пределах поиска одной ленты препятствия неподвижны. Разные
  // направления и длины тоннелей часто запрашивают один и тот же тайл.
  const width=limits.right-limits.left+1;
  const tileId=(x,y)=>(y-limits.top)*width+x-limits.left;
  const open=new Map(),blocked=new Map();
  function clear(x,y,face) {
    if (x<limits.left || x>limits.right || y<limits.top || y>limits.bottom) return false;
    if (context.corridor && !context.corridor(x,y)) return false;
    if (fluid) return available(x,y,face);
    const k=tileId(x,y);
    if (!open.has(k)) open.set(k,available(x,y));
    return open.get(k);
  }
  function occupied(x,y,horizontal) {
    const access=context.approaches?.get(routeKey(x,y));
    if (access && access.edge!==edge && access.edge.name===name && access.horizontal===horizontal) return true;
    if (!tunnels.size) return false;
    const k=tileId(x,y)*2+Number(horizontal);
    if (!blocked.has(k)) blocked.set(k,tunnels.has([underground,horizontal,x,y].join()));
    return blocked.get(k);
  }
  function available(x,y,face) {
    if (context.blockers) {
      const owner=context.owners.get(tiles.get(routeKey(x,y)));
      if (owner) context.blockers.set(owner,(context.blockers.get(owner)||0)+1);
    }
    if (!free(x,y) || x<limits.left || x>limits.right || y<limits.top || y>limits.bottom) return false;
    if (context.access) {
      const owner=context.access.get(routeKey(x,y));
      if (owner && owner!==edge) return false;
    }
    if (!fluid) {
      for (const [d,[dx,dy]] of routeDirs.entries()) {
        const feeder=tiles.get(routeKey(x-dx,y-dy));
        if (feeder?.block && (feeder.kind==="belt" || feeder.kind==="beltTunnel" && feeder.type==="output") && feeder.direction===4*d &&
            !(x===start.x && y===start.y && feeder.resource===name)) return false;
      }
    }
    if (fluid && !isolated(x,y,name,face)) return false;
    return true;
  }
  reserved.delete(routeKey(start.x,start.y));reserved.delete(routeKey(finish.x,finish.y));
  // Боковой подход к финишу возможен по земле. Из тоннеля лента
  // выходит только прямо. Не обходим весь периметр ради закрытого конца.
  if (!fluid && (start.x!==finish.x || start.y!==finish.y)) {
    const reachable=routeDirs.some(([dx,dy],d)=>{
      if (d===(finishDir+2)%4) return false;
      if (clear(finish.x-dx,finish.y-dy)) return true;
      if (d!==finishDir || !underground) return false;
      for (let i=0;i<=reach;i++) {
        const x=finish.x-dx*i,y=finish.y-dy*i;
        if (tunnels.has([underground,!!dx,x,y].join())) break;
        if (i>=2 && clear(x,y)) return true;
      }
      return false;
    });
    if (!reachable) throw new FactoryRouteConflict("Не найдена трасса "+name+
      " ("+[start.x,start.y]+") → ("+[finish.x,finish.y]+"). Нет подхода к концу трассы.",[edge.from?.block,edge.to?.block]);
  }
  // Поиск с манхэттенской эвристикой. Вход и выход тоннеля всегда на одной прямой.
  const buckets=new Map(),best=new Map();
  const stateKey=n=>(tileId(n.x,n.y)*4+n.dir)*2+Number(n.locked);
  let min=Infinity,pending=0;
  function push(n) {
    const key=stateKey(n);
    if ((best.get(key)??Infinity)<=n.cost) return;
    best.set(key,n.cost);
    const score=n.cost+(context.remote?3:fluid?2:1)*(Math.abs(n.x-finish.x)+Math.abs(n.y-finish.y));
    if (!buckets.has(score)) buckets.set(score,[]);
    buckets.get(score).push(n);min=Math.min(min,score);pending++;
  }
  if (clear(start.x,start.y) && clear(finish.x,finish.y)) push({...start,dir:startDir,locked:false,cost:0});
  let end;
  while (pending) {
    const list=buckets.get(min);
    if (!list?.length) {min++;continue}
    const n=list.pop();pending--;
    if (best.get(stateKey(n))!==n.cost) continue;
    if (plan.routingBudget && --plan.routingBudget.remaining<0)
      throw Error("Исчерпан бюджет трассировки ветви для "+name+" ("+[start.x,start.y]+") → ("+[finish.x,finish.y]+").");
    if (n.x===finish.x && n.y===finish.y && n.dir!==(finishDir+2)%4 && (!n.locked || n.dir===finishDir)) {end=n;break}
    for (const [d,[dx,dy]] of routeDirs.entries()) {
      if (d===(n.dir+2)%4 || (n.locked && d!==n.dir)) continue;
      for (let span=1;span<=Math.max(1,reach || 0);span++) {
        if (span>1 && (d!==n.dir || n.locked || !underground)) break;
        const x=n.x+span*dx,y=n.y+span*dy;
        if (x<limits.left || x>limits.right || y<limits.top || y>limits.bottom) break;
        if (context.corridor && !context.corridor(x,y)) break;
        if (span>1 && (occupied(x,y,!!dx) ||
            span===2 && (occupied(n.x+dx,n.y+dy,!!dx) || occupied(n.x,n.y,!!dx)))) break;
        if (!clear(x,y,local && span>1?d:undefined)) continue;
        let prior=n;
        while (prior && (prior.x!==x || prior.y!==y)) prior=prior.prev;
        if (prior) continue;
        const outside=bus && dy && (x<bus.x || x>=bus.x+bus.w);
        const cost=n.cost+(context.remote?span+Number(span===1):fluid?2*span+Number(span===1):span+Number(span>1))+(outside?span:0)
          +(local?2*Number(d!==n.dir)+2*Number(x===finish.x && y===finish.y && d!==finishDir):0)
          +(context.history?.get(routeKey(x,y)) || 0);
        push({x,y,dir:d,locked:span>1,cost,prev:n});
      }
    }
  }
  if (!end) throw new FactoryRouteConflict("Не найдена трасса "+name+" ("+[start.x,start.y]+") → ("+[finish.x,finish.y]+").",[edge.from?.block,edge.to?.block]);
  const path=[];
  for (let n=end;n;n=n.prev) path.push(n);
  path.reverse();
  edge.path=path.map(n=>[n.x,n.y]);
  for (let i=0;i<path.length;i++) {
    const n=path[i],next=path[i+1];
    if (n.locked || next?.locked) {
      const other=n.locked?n.prev:next,d=n.locked?n.dir:next.dir;
      add(underground,fluid?"underground":"beltTunnel",n.x,n.y,{...props,
        direction:4*(fluid && !n.locked?(d+2)%4:d),pair:[other.x,other.y],type:n.locked?"output":"input"});
    } else add(fluid?pipe.name:belt.name,fluid?"pipe":"belt",n.x,n.y,{...props,direction:(next?.dir ?? finishDir)*4});
  }
}

function routePackedFactory(plan,layout,alternate=false,channels,negotiation) {
  const inspect=plan.eda && layout.shareBelts==="network" && !channels && !negotiation?.channel;
  const initial=inspect?{}:undefined;
  let best=routePackedOnce(plan,layout,alternate,channels,negotiation,initial);
  if (best.errors.length || !initial?.backtrack?.some(Boolean)) return best;

  // Если выход упёрся в препятствие, пробуем сдвинуть весь ввод в обе
  // стороны в пределах ширины разделителя. Остальные вводы остаются на месте.
  let current=initial,metrics=scenarioMetrics(best,plan);
  for (const [i,amount] of initial.backtrack.entries()) {
    if (!amount || !current.backtrack[i]) continue;
    const center=current.positions[i];
    for (const offset of [-1,1,-2,2]) for (const reverse of [false,true]) {
      const trial={positions:current.positions.slice(),reverse:new Set(current.reverse)};
      if (reverse) trial.reverse.add(i);
      trial.positions[i]=center+offset;
      // Конфликт пробного маршрута не должен менять историю основного поиска.
      const state=negotiation && {...negotiation,history:new Map(negotiation.history)};
      let routed;
      try {
        routed=routePackedOnce(plan,layout,alternate,channels,state,trial);
      } catch (error) {
        if (!(error instanceof FactoryRouteConflict)) throw error;
        continue;
      }
      if (routed.errors.length || trial.backtrack[i] ||
          trial.backtrack.some((n,k)=>n>current.backtrack[k])) continue;
      const score=scenarioMetrics(routed,plan);
      const order=compareScenarioMetrics(score,metrics,plan);
      if (order>0 || !order && !current.backtrack[i]) continue;
      best=routed;metrics=score;current=trial;
    }
  }
  return best;
}

function routePackedOnce(plan,layout,alternate,channels,negotiation,inputs) {
  const entities=layout.entities.filter(e=>!["loader","source","sink"].includes(e.kind)).map(e=>({...e}));
  const tiles=new Map(),reserved=new Set(),tunnels=new Set();
  function index(e) {
    for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++) {
      const key=routeKey(x,y);
      if (tiles.has(key)) throw Error("Пересечение трассы: "+key);
      tiles.set(key,e);
    }
    if (e.pair) {
      const dx=Math.sign(e.pair[0]-e.x),dy=Math.sign(e.pair[1]-e.y);
      for (let i=0;i<=Math.abs(e.pair[0]-e.x)+Math.abs(e.pair[1]-e.y);i++)
        tunnels.add([e.name,!!dx,e.x+i*dx,e.y+i*dy].join());
    }
  }
  entities.forEach(index);
  function add(name,kind,x,y,props={}) {
    const {w=1,h=1}=props;
    const e={name,kind,x,y,w,h,position:{x:x+(w-1)/2,y:y+(h-1)/2},routed:true,...props};
    index(e);entities.push(e);return e;
  }
  const ports=channels?.ports || layout.ports.map((p,i)=>({...p,preferExact:!!layout.packingOptions?.direct,line:{...layout.lines[i]},edges:[],
    remaining:layout.lines[i].rate,level:plan.recipes.get(p.block).level}));
  const edges=channels?.edges || allocateRoutes(ports,!!layout.workingPorts && !layout.packingOptions?.direct,
    negotiation?.localFirst,negotiation?.portAccess,layout.packingOptions?.alignRows);
  const belt=plan.equipment("belt")[0],pipe=plan.equipment("pipe")[0];
  const underPipe=plan.equipment("underground_pipe")[0];
  const family=category=>belt?.family?.find(name=>plan.entities[name]?.category===category);
  const underBelt=family("underground-belt"),splitter=family("splitter");
  const outward=p=>routeDirs[portOutward(p)/4],portLanes=new Map();
  const spareOutlets=new Set();
  const usesWidget=entities.some(e=>e.widgetBelt);
  let activePort;
  const free=(x,y)=>{
    const key=routeKey(x,y),lane=portLanes.get(key);
    return !tiles.has(key) && !reserved.has(key) && !spareOutlets.has(key) && (!lane || lane===activePort) &&
      !overlapsReservation({x,y,w:1,h:1},layout.reservations);
  };
  const reserve=(x,y)=>reserved.add(routeKey(x,y));
  function isolated(x,y,name) {
    return routeDirs.every(([dx,dy],i)=>{
      const n=tiles.get(routeKey(x+dx,y+dy));
      return !n || n.resource===name || !(n.fluid || n.kind==="pipe" ||
        (n.kind==="underground" && n.direction===((i+2)%4)*4));
    });
  }
  for (const p of ports) {
    if (p.fluid || channels) continue;
    const [dx,dy]=outward(p);
    reserve(p.x+dx,p.y+dy,p);
    // У выпуска блока лента перед соседним выходом разделителя
    // создаст боковую загрузку. Труба предметы принять не может.
    const end=tiles.get(routeKey(p.x,p.y));
    if (!p.input && end?.kind==="splitter" && end.blockJunction) {
      const x=2*end.x+end.w-1-p.x,y=2*end.y+end.h-1-p.y;
      spareOutlets.add(routeKey(x+dx,y+dy));
    }
    if (usesWidget && p.edges.length>1) {
      for (let distance=2;distance<=3;distance++)
        portLanes.set(routeKey(p.x+dx*distance,p.y+dy*distance),p);
    }
  }
  // Только пробный проход второй версии меняет порядок подключения.
  // У всех портов по-прежнему зарезервирован первый свободный тайл.
  const trunks=negotiation?.remote?remoteJunctions(ports,{free,reserve,add,splitter}):[];
  const portQueue=negotiation?.remote?ports.filter(p=>p.fluid):negotiation && layout.blocks.length>1 ?
    ports.slice().sort((a,b)=>b.edges.length-a.edges.length):ports;
  for (const p of portQueue) {
    if (p.fluid) {
      for (const edge of p.edges) edge[p.input?"finishAnchor":"startAnchor"]={x:p.x,y:p.y};
      continue;
    }
    if (channels) {
      for (const edge of p.edges) if (!edge.from || !edge.to) {
        const point=edge[p.input?"finish":"start"];
        reserve(point.x,point.y,p);
      }
      continue;
    }
    activePort=p;
    const [dx,dy]=outward(p);
    const direction=(portOutward(p)+(p.input?8:0))%16;
    let {x,y}=p;
    const props={resource:p.name,direction};
    reserved.delete(routeKey(x+dx,y+dy));
    for (const [i,edge] of p.edges.entries()) {
      let branch=[x,y];
      if (i<p.edges.length-1) {
        x+=dx;y+=dy;
        const load={left:0,right:0};
        for (const e of p.edges.slice(i)) {
          load.left+=e.lanes.left;load.right+=e.lanes.right;
        }
        branch=undefined;
        while (free(x,y)) {
          const sides=[[x-Math.abs(dy),y-Math.abs(dx)],[x+Math.abs(dy),y+Math.abs(dx)]];
          if (edge.from && edge.to && edge.from.level===edge.to.level) {
            const other=p.input?edge.from:edge.to;
            sides.sort(([u,v],[a,b])=>Math.abs(a-other.x)+Math.abs(b-other.y)-Math.abs(u-other.x)-Math.abs(v-other.y));
          }
          branch=sides.find(([bx,by])=>{
            if (!free(bx,by) || !free(bx+dx,by+dy) || !free(x+dx,y+dy)) return false;
            // Вторая половина разделителя не должна самопроизвольно
            // подавать предмет в соседний порт или принимать чужой поток.
            if (!negotiation?.localFirst) return true;
            const neighbor=tiles.get(routeKey(bx-dx,by-dy));
            const fork={kind:"splitter",direction};
            return !(p.input?hasSurfaceConnection(fork,neighbor,direction):
              hasSurfaceConnection(neighbor,fork,direction));
          });
          if (branch!==undefined) break;
          add(belt.name,"belt",x,y,{...props,lanes:load,laneLimit:p.line.laneLimit});
          x+=dx;y+=dy;
        }
        if (branch===undefined) {
          if (negotiation?.global) negotiation.obstacle={x,y};
          const conflict=new FactoryRouteConflict("Нет места для разветвления: "+p.name+" ("+x+", "+y+")",[p.block]);
          // При плотно стоящих портах виджета три параллельные полосы
          // зарезервированы самим блоком. Перенос всего блока их не освободит.
          conflict.fixedPorts=usesWidget && [-1,1].every(sign=>
            ports.some(q=>q.block===p.block && portOutward(q)===portOutward(p) &&
              q.x===p.x+sign*dy && q.y===p.y+sign*dx && q.edges.length>1));
          throw conflict;
        }
        if (!splitter) throw Error("Нет разделителя семейства "+belt.name);
        if (negotiation?.localFirst && p.input) reserve(branch[0]-dx,branch[1]-dy);
        const [fx,fy]=routeDirs[direction/4];
        const side=(branch[0]-x)*(-fy)+(branch[1]-y)*fx<0?"left":"right";
        const priority=p.edges.some(e=>!e.from || !e.to) || (edge.from?.level===edge.to?.level) ? {[p.input?"input_priority":"output_priority"]:side} : {};
        const size=plan.entities[splitter].size;
        add(splitter,"splitter",Math.min(x,branch[0]),Math.min(y,branch[1]),
          {...props,...priority,w:dx?size.h:size.w,h:dx?size.w:size.h});
      }
      const end=p.input?"finish":"start";
      edge[end]={x:branch[0]+dx,y:branch[1]+dy};
      edge[end+"Anchor"]={x:branch[0],y:branch[1]};
      edge[end+"Dir"]=direction/4;
      reserve(branch[0]+dx,branch[1]+dy,p);
    }
  }
  portLanes.clear();

  const pad=ports.length+1;
  function limits(bounds) {
    return {left:bounds.left-pad,right:bounds.right+pad,top:bounds.top-pad,bottom:bounds.bottom+pad};
  }

  const bounds=blockBounds(entities.concat(layout.entities));
  const groups=fluidGroups(edges);
  const belts=edges.filter(e=>!e.fluid);
  const network=layout.shareBelts==="network";
  const through=layout.blockRouting?.through;
  const banks=network?networkBeltInputs(plan,through?edges.filter(e=>e.name!==through):edges):[];
  const pairs=layout.shareBelts && !network?pairedBeltInputs(plan,edges):[];
  const paired=new Set([...pairs,...banks].flat());
  const external=belts.filter(e=>(!e.from || !e.to) && !paired.has(e));
  const perimeter={top:bounds.top,bottom:bounds.bottom};
  for (const p of ports) if (p.fluid) {
    perimeter.top=Math.min(perimeter.top,p.y-1);
    perimeter.bottom=Math.max(perimeter.bottom,p.y+1);
  }
  // У обратной связи оба конца могут смотреть наружу за габариты блока.
  for (const e of belts) if (e.from && e.to && e.from.level>=e.to.level) {
    perimeter.top=Math.min(perimeter.top,e.start.y-1,e.finish.y-1);
    perimeter.bottom=Math.max(perimeter.bottom,e.start.y+1,e.finish.y+1);
  }
  for (const e of external) {
    const p=e.from || e.to,anchor=e.start || e.finish,step=p.input?1:-1;
    // Между соседними выходами отражённых рядов нет места для обхода.
    // Оставляем перед погрузчиками прямой участок за пределами машин.
    const adjacent=!p.input && layout.packingOptions?.pairedLines && external.some(other=>
      other!==e && !other.to && other.name===e.name && Math.abs(other.start.x-anchor.x)===1);
    const length=2+(p.outward!==undefined || adjacent?2:0);
    const side=p.input?"bottom":"top";
    perimeter[side]=step*Math.max(step*perimeter[side],step*anchor.y+length-1);
  }
  if (layout.blockRouting) {
    for (const bank of banks) for (const e of bank)
      perimeter.bottom=Math.max(perimeter.bottom,e.finish.y+bank.length+1+layout.blockRouting.gap);
  } else {
    for (const e of paired) perimeter.bottom=Math.max(perimeter.bottom,e.finish.y+6);
    for (const bank of banks) for (const e of bank)
      perimeter.bottom=Math.max(perimeter.bottom,e.finish.y+bank.length+3);
  }
  if (negotiation) {
    perimeter.top-=negotiation.margin;
    perimeter.bottom+=negotiation.margin;
  }
  placeFactoryEnds(plan,external,pairs,groups,perimeter,splitter,free,isolated,add,reserve,reserved,
    alternate==="spread",negotiation?.channel,layout.blockRouting);
  if (banks.length) {
    const size=plan.entities[splitter]?.size;
    if (size?.w!==2 || size.h!==1) throw new FactoryRouteConflict("Для общей подачи требуется разделитель 2 × 1.",[]);
    placeNetworkInputs(plan,banks,perimeter.bottom,splitter,free,add,reserve,layout.blockRouting?.spacing,inputs?.positions);
  }
  const area=limits(blockBounds(entities));
  const distance=e=>Math.abs(e.start.x-e.finish.x)+Math.abs(e.start.y-e.finish.y);
  if (external.some(e=>e.start.x!==e.finish.x)) external.sort((a,b)=>distance(a)-distance(b));
  const queue=[...trunks,...paired,...external.filter(e=>!e.path),...belts.filter(e=>e.from && e.to && !e.path).reverse()];
  if (alternate) queue.reverse();
  // У прижатой к препятствию ветви может быть только один проход.
  // Пробуем занять его первой, не меняя очерёдность остальных ресурсов.
  for (const i of inputs?.reverse || []) {
    const group=banks[i],indices=group.map(e=>queue.indexOf(e)).sort((a,b)=>a-b);
    const reversed=indices.map(j=>queue[j]).reverse();
    indices.forEach((j,k)=>queue[j]=reversed[k]);
  }
  // У плотно стоящих групп оставляем место для поворотов. Вначале
  // соединяем блоки, затем прокладываем внешние ленты от коротких к длинным.
  if (alternate==="spread") {
    const rank=e=>e.from && e.to?-1:distance(e);
    queue.sort((a,b)=>rank(a)-rank(b));
  }
  const context={plan,layout,underPipe,underBelt,pipe,belt,tiles,tunnels,free,isolated,reserved,add};
  if (negotiation?.portAccess) context.remote=true;
  if (layout.blockRouting) context.local=true;
  const routeBounds={...area,top:perimeter.top+1,bottom:perimeter.bottom-1};
  if (through || layout.packingOptions?.throughBelts) for (let i=queue.length-1;i>=0;i--) {
    const edge=queue[i];
    if (edge.name!==through && !layout.packingOptions?.throughBelts?.some(p=>
        p.from===edge.from?.block && p.to===edge.to?.block && p.name===edge.name)) continue;
    if (edge.start.x!==edge.finish.x || edge.start.y<edge.finish.y)
      throw new FactoryRouteConflict("Смещены концы прямой ленты: "+edge.name,[]);
    // Сначала занимаем ось сквозной линии. Остальные трассы могут
    // пересечь её тоннелем, но не сдвинуть её в соседний ряд.
    traceRoute(edge,{...routeBounds,left:edge.start.x,right:edge.start.x},context);
    queue.splice(i,1);
  }
  const stubs=[];
  if (negotiation?.grid) for (const p of ports) if (p.fluid) {
    const anchor=tiles.get(routeKey(p.x,p.y));
    if (anchor.kind!=="underground" && !negotiation.priority.has(p.name)) continue;
    const [dx,dy]=routeDirs[(anchor.kind==="underground"?anchor.direction:portOutward(p))/4];
    if (free(p.x+dx,p.y+dy)) {
      reserve(p.x+dx,p.y+dy);
      stubs.push(routeKey(p.x+dx,p.y+dy));
    }
  }
  if (negotiation?.pipeAccess) {
    for (const group of groups) for (const edge of group)
      for (const p of [edge.startAnchor,edge.finishAnchor]) {
        const dy=p.y===perimeter.bottom?-1:p.y===perimeter.top?1:0;
        if (!dy) continue;
        for (let i=1;i<=negotiation.pipeAccess;i++)
          if (free(p.x,p.y+i*dy)) {
            reserve(p.x,p.y+i*dy);
            stubs.push(routeKey(p.x,p.y+i*dy));
          }
      }
  }
  const routeFluids=()=>{
    for (const group of groups) {
      const tunnelSpace=negotiation?.grid && ((x,y)=>x>=area.left && x<=area.right &&
        y>perimeter.top && y<perimeter.bottom && free(x,y));
      try {connectFluidGroup(plan,group,entities,add,(x,y,name)=>free(x,y) && isolated(x,y,name),perimeter,tunnelSpace)}
      catch (error) {
        if (negotiation) negotiation.failed=group[0].name;
        throw error;
      }
    }
  };
  if (negotiation?.remote) {
    context.remote=true;
    context.access=new Map();
    if (negotiation.guard) context.approaches=new Map();
    const leaveOpen=(edge,point,dir,sign,n)=>{
      const [dx,dy]=routeDirs[dir];
      context.approaches?.set(routeKey(point.x,point.y),{edge,horizontal:!!dx});
      for (let i=1;i<=n;i++) {
        const x=point.x+i*dx*sign,y=point.y+i*dy*sign,key=routeKey(x,y);
        if (!free(x,y) || context.access.has(key)) break;
        context.access.set(key,edge);
      }
    };
    for (const e of queue) {
      leaveOpen(e,e.start,e.startDir || 0,1,e.startDir===undefined?5:2);
      leaveOpen(e,e.finish,e.finishDir || 0,-1,e.finishDir===undefined?5:2);
    }
    const rank=e=>negotiation.priority.get(e.name)||0;
    if (negotiation.grid) groups.sort((a,b)=>rank(b[0])-rank(a[0]));
    queue.sort((a,b)=>rank(b)-rank(a)||distance(a)-distance(b));
    for (const edge of queue) {
      try {traceRoute(edge,routeBounds,context)}
      catch(error) {negotiation.failed=edge.name;throw error}
      for (const [k,e] of context.access) if (edge===e) context.access.delete(k);
      if (context.approaches) for (const p of [edge.start,edge.finish])
        context.approaches.delete(routeKey(p.x,p.y));
    }
  } else if (negotiation?.global) {
    // Снимаем только сущности, добавленные для выбранных трасс. Индексы
    // восстанавливаем из оставшихся объектов, включая подземки блоков.
    context.removeRoutes=removed=>{
      let count=0;
      tiles.clear();tunnels.clear();
      for (const entity of entities) {
        if (removed.has(context.owners.get(entity))) continue;
        entities[count++]=entity;index(entity);
      }
      entities.length=count;
    };
    routeGlobalBelts(queue,negotiation,context,routeBounds);
  } else if (negotiation?.channel) routeEdaChannel(queue,negotiation.channel,context);
  else if (negotiation) negotiateOrder(queue,groups,negotiation,context,routeBounds);
  else for (const e of queue) traceRoute(e,routeBounds,context);
  if (inputs && banks.length) {
    inputs.positions=banks.map(bank=>bank[0].startAnchor.x);
    inputs.backtrack=banks.map(bank=>inputBacktrack(bank,tiles));
  }
  for (const e of paired) e.path=e.inlet.concat(e.path);
  for (const key of stubs) reserved.delete(key);
  spareOutlets.clear();
  routeFluids();
  return finishRoutedFactory(plan,layout,entities,ports,edges,tiles,add,perimeter);
}

function finishRoutedFactory(plan,layout,entities,ports,edges,tiles,add,perimeter) {
  const outputs=new Set(ports.filter(p=>!p.fluid && !p.input).map(p=>routeKey(p.x,p.y)));
  for (const p of ports.filter(p=>p.input && !p.fluid)) {
    const lanes={left:0,right:0};
    for (const edge of p.edges) for (const side of ["left","right"]) lanes[side]+=edge.lanes[side];
    p.line.lanes={...lanes};
    const [dx,dy]=routeDirs[portOutward(p)/4];
    const arms=entities.filter(e=>e.kind==="arm" && e.input && e.block===p.block && e.resource===p.name);
    const seen=new Set();
    for (let x=p.x,y=p.y;;) {
      // На оборотной линии выход того же ресурса может начинаться
      // сразу за последним забором. Его полосы задают руки выгрузки.
      if (outputs.has(routeKey(x,y))) break;
      const segment=tiles.get(routeKey(x,y));
      // Перед внутренним стыком после переноса порта может остаться
      // прямая подводка. До стыка доходит остаток после всех заборов.
      if (segment?.blockJunction && segment.block===p.block && segment.resource===p.name) {
        distributeBlockInput({...p,x,y,line:{...p.line,lanes}},entities,plan);
        break;
      }
      if (!segment || (segment.kind!=="belt" && !segment.widgetBelt) || segment.block!==p.block ||
          segment.resource!==p.name || seen.has(segment)) break;
      seen.add(segment);
      segment.lanes={...lanes};
      for (const a of arms.filter(a=>Math.floor(a.pickup[0]+.5)===x && Math.floor(a.pickup[1]+.5)===y)) {
        assignInputPickup(plan,a,segment,lanes);
      }
      if (segment.widgetBelt && segment.type==="input") [x,y]=segment.pair;
      else if (segment.widgetBelt) {
        const [sx,sy]=routeDirs[segment.direction/4];
        x+=sx;y+=sy;
      } else {x-=dx;y-=dy}
    }
  }
  const power="creative-mod_energy-source",size=plan.entities[power]?.size;
  const actual=blockBounds(entities);
  // Прототип CreativeMod (prototypes/entity.lua, Energy Source) занимает 2 × 2 тайла.
  const footprint=size || {w:2,h:2};
  const corridor=layout.reservations?.find(r=>r.kind==="power");
  let powerX=corridor?.x ?? actual.right-footprint.w+1;
  function fitsPower(x) {
    for (let i=0;i<footprint.w;i++) for (let j=0;j<footprint.h;j++)
    if (tiles.has(routeKey(x+i,actual.top+j))) return false;
    return true;
  }
  while (!fitsPower(powerX)) powerX++;
  if (!layout.blockRouting) add(power,"power",powerX,actual.top,footprint);
  const final=blockBounds(entities);
  const scene={...layout,entities,stage:layout.blockRouting?2:4,width:final.width,height:final.height,
    ports:ports.map(({edges,remaining,line,...p})=>({...p,connected:true})),perimeter,
    lines:ports.map(p=>p.line),routes:edges.map(e=>({name:e.name,rate:e.rate,from:e.from?.block,to:e.to?.block,
      start:e.start,finish:e.finish,startAnchor:e.startAnchor,finishAnchor:e.finishAnchor,
      fromPort:e.from && {x:e.from.x,y:e.from.y},toPort:e.to && {x:e.to.x,y:e.to.y},
      lanes:e.lanes,path:e.path,fluid:e.fluid})),warnings:[...layout.warnings]};
  scene.errors=validateScene(scene,plan);
  if (scene.channelRouting && validateAreaLimit(scene)) {
    const minimum=mandatoryStripArea(scene);
    const machineArea=entities.filter(e=>e.kind==="machine").reduce((sum,e)=>sum+e.w*e.h,0);
    if (machineArea && minimum>20*machineArea)
      scene.errors.push("Разводка по каналам после возможного удаления полос займёт не менее "+minimum+
        " тайлов. Предел для "+machineArea+" тайлов машин — "+20*machineArea+".");
  }
  return scene;
}

// Запасная разводка для блока с параллельными линиями одного продукта.
// Каждой ветви отводится свой вертикальный вывод, каждому межблочному
// соединению — поперечный ряд. На пересечениях ставится подземная пара.
function routeThroughChannels(plan,layout) {
  if (layout.backbone || layout.reservations?.length || layout.ports.some(p=>p.outward!==undefined))
    throw new FactoryRouteConflict("Каналы требуют северных и южных портов без резерва прохода.",[]);
  const ports=layout.ports.map((p,i)=>({...p,line:{...layout.lines[i]},edges:[],
    remaining:layout.lines[i].rate,level:plan.recipes.get(p.block).level}));
  const edges=allocateRoutes(ports,true),entities=[],tiles=new Map(),blocks=[];
  const belt=plan.equipment("belt")[0];
  const member=category=>belt?.family.find(n=>plan.entities[n]?.category===category);
  function put(e) {
    for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++) {
      const key=routeKey(x,y);
      if (tiles.has(key)) throw Error("Пересечение канала: "+key+" ("+tiles.get(key).name+" / "+e.name+")");
      tiles.set(key,e);
    }
    entities.push(e);
  }
  function add(name,kind,x,y,props={}) {
    const {w=1,h=1}=props;
    put({name,kind,x,y,w,h,routed:true,position:{x:x+(w-1)/2,y:y+(h-1)/2},...props});
  }
  function segment(x,y,d,p,lanes) {
    add(belt.name,"belt",x,y,{resource:p.name,direction:d,lanes,laneLimit:belt.speed*240});
  }
  function load(branches) {
    return branches.reduce((l,e)=>({left:l.left+(e.lanes?.left || 0),right:l.right+(e.lanes?.right || 0)}),{left:0,right:0});
  }
  // Между осями вертикалей нужны два тайла для устьев соседних переходов.
  const spacing=3;
  let left=0,ceiling=0;
  for (const b of layout.blocks) {
    const local=ports.filter(p=>p.block===b.id),dx=left-b.x;
    let width=b.w;
    const depth=[];
    for (const input of [false,true]) {
      const bank=local.filter(p=>!p.fluid && p.input===input).sort((a,b)=>a.x-b.x);
      let last=-Infinity;
      for (const p of bank) {
        p.x+=dx;
        p.trunk=Math.max(p.x,last+spacing);
        p.last=p.trunk+(p.edges.length-1)*spacing;
        last=p.last;width=Math.max(width,last-left+1);
      }
      const placed=[];
      for (const p of bank.reverse()) {
        const peers=placed.filter(q=>q.x<=p.last+1);
        p.depth=1+Math.max(0,...peers.map(q=>q.depth+1));
        p.end=p.depth+2*(p.edges.length-1)+1;
        placed.push(p);
      }
      depth[Number(input)]=Math.max(0,...placed.map(p=>p.end));
    }
    const bottom=ceiling-depth[1]-1,top=bottom-b.h+1,dy=top-b.y;
    const original=layout.entities.filter(e=>e.block===b.id && !["source","sink","loader","beacon"].includes(e.kind));
    translateBlock({scene:{entities:original,ports:[]},id:b.id,bounds:{left:b.x,top:b.y}},left,top).entities.forEach(put);
    blocks.push({...b,x:left,y:top});
    for (const p of local) {
      p.y+=dy;
      if (p.fluid) {p.x+=dx;continue}
      const step=p.input?1:-1,base=p.input?bottom:top;
      const row=k=>base+k*step;
      const branches=p.edges,whole=load(branches);
      for (let y=p.y+step;y!==row(p.depth);y+=step) segment(p.x,y,0,p,whole);
      for (let x=p.x;x<=p.trunk;x++) {
        const turning=p.input?x>p.x:x<p.trunk;
        segment(x,row(p.depth),turning?(p.input?12:4):0,p,whole);
      }
      for (const [i,e] of branches.entries()) {
        const k=p.depth+2*i+1,leaf=p.last-spacing*i;
        if (i===branches.length-1) segment(p.trunk,row(k),0,p,load([e]));
        else {
          const name=member("splitter");
          if (!name) throw Error("Нет разделителя семейства "+belt.name);
          const priority=branches.some(e=>!e.from || !e.to) || e.from?.level===e.to?.level?{[p.input?"input_priority":"output_priority"]:"right"}:{};
          add(name,"splitter",p.trunk,row(k),{resource:p.name,direction:0,w:2,...priority});
          segment(p.trunk,row(k+1),0,p,load(branches.slice(i+1)));
          for (let x=p.trunk+1;x<=leaf;x++) {
            const turning=p.input?x>p.trunk+1:x<leaf;
            segment(x,row(k+1),turning?(p.input?12:4):0,p,e.lanes);
          }
          for (let j=k+2;j<=p.end;j++) segment(leaf,row(j),0,p,e.lanes);
        }
        e[p.input?"finish":"start"]={x:leaf,y:row(p.end+1)};
      }
    }
    let y=top-depth[0]-1;
    for (const e of edges.filter(e=>!e.fluid && e.from?.block===b.id && e.to)) {e.cross=y-1;y--}
    ceiling=y-1;left+=width+spacing;
  }
  // Внешние ленты и жидкостные сети подключаем общим маршрутизатором.
  for (const e of edges.filter(e=>e.cross!==undefined)) {
    e.path=[];e.tail=[];
    for (let y=e.start.y;y>=e.cross;y--) {
      segment(e.start.x,y,y===e.cross?4:0,e,e.lanes);e.path.push([e.start.x,y]);
    }

    for (let y=e.cross;y>=e.finish.y;y--) {
      segment(e.finish.x,y,0,e,e.lanes);e.tail.push([e.finish.x,y]);
    }
  }
  for (const e of edges.filter(e=>e.cross!==undefined)) {
    const y=e.cross;
    for (let x=e.start.x+1;x<e.finish.x;x++) {
      if (tiles.has(routeKey(x+1,y)) && x+1<e.finish.x) {
        const name=member("underground-belt");
        const reach=plan.entities[name]?.max_distance;
        if (!(reach>=2)) throw Error("Нет подземного перехода для "+e.name);
        for (const [at,other,first] of [[x,x+2,true],[x+2,x,false]]) {
          add(name,"beltTunnel",at,y,{resource:e.name,pair:[other,y],
            direction:4,type:first?"input":"output",
            lanes:e.lanes,laneLimit:belt.speed*240});
          e.path.push([at,y]);
        }
        x+=2;
      } else {segment(x,y,4,e,e.lanes);e.path.push([x,y])}
    }
    e.path.push(...e.tail);
  }
  const beacons=placeBeacons(plan,entities);
  if (!beacons) throw Error("Нет допустимого покрытия маяками после разводки каналов.");
  beacons.forEach(put);
  const packed={...layout,blocks,entities,beacons:beacons.length,channelRouting:true};
  try {return routePackedFactory(plan,packed,false,{ports,edges})}
  catch (error) {
    if (!(error instanceof FactoryRouteConflict)) throw error;
    for (const e of edges) if (!e.from || !e.to) delete e.path;
    return routePackedFactory(plan,packed,true,{ports,edges});
  }
}
