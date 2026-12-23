"use strict";

// Границы прямоугольников сжимаем в сетку. Ширина прохода измеряется
// поперёк движения. Обе стороны одной границы расходуют общую ёмкость.
function globalChannelPlan(blocks,requests,bounds,rounds=15) {
  const {left,right,top,bottom}=bounds;
  const coordinates=(axis,size,min,max)=>[...new Set([min,max+1,...blocks.flatMap(b=>
    [b[axis],b[axis]+b[size]]).filter(n=>n>min && n<=max)])].sort((a,b)=>a-b);
  const xs=coordinates("x","w",left,right),ys=coordinates("y","h",top,bottom);
  const grid=[],links=[];
  const empty=()=>({paths:requests.map(()=>[]),overflow:0,unrouted:requests.length,iterations:0,cut:null});
  if (!requests.length || (xs.length-1)*(ys.length-1)>4096) return empty();
  function connect(a,b,axis,lo,hi,length) {
    if (!b) return;
    const link={axis,lo,hi,length,capacity:Math.max(1,hi-lo),load:0,history:0};
    links.push(link);
    a.edges.push({to:b,link});
    b.edges.push({to:a,link});
  }
  for (let j=0;j<ys.length-1;j++) {
    const row=[];
    grid.push(row);
    for (let i=0;i<xs.length-1;i++) {
      const x=xs[i],y=ys[j];
      if (blocks.some(b=>x>=b.x && x<b.x+b.w && y>=b.y && y<b.y+b.h)) continue;
      const cell={rect:{left:x,right:xs[i+1]-1,top:y,bottom:ys[j+1]-1},edges:[]};
      row[i]=cell;
      // Удвоенное расстояние между центрами соседних ячеек.
      connect(cell,row[i-1],"y",y,ys[j+1]-1,xs[i+1]-xs[i-1]);
      connect(cell,grid[j-1]?.[i],"x",x,xs[i+1]-1,ys[j+1]-ys[j-1]);
    }
  }
  function locate({x,y}) {
    if (x<left || x>right || y<top || y>bottom) return;
    return grid[ys.findIndex(v=>v>y)-1][xs.findIndex(v=>v>x)-1];
  }
  const nets=requests.map(({start,finish,width=1})=>{
    const source=locate(start),target=locate(finish);
    // Внутри одной длинной ячейки нет пересечения границы, но встречные
    // ленты всё равно занимают её поперечное сечение.
    let local;
    if (source && source===target && (start.x!==finish.x || start.y!==finish.y)) {
      const horizontal=Math.abs(start.x-finish.x)>=Math.abs(start.y-finish.y);
      const axis=horizontal?"y":"x",r=source.rect;
      if (!source[axis]) {
        const lo=horizontal?r.top:r.left,hi=horizontal?r.bottom:r.right;
        source[axis]={axis,lo,hi,capacity:Math.max(1,hi-lo),load:0,history:0};
        links.push(source[axis]);
      }
      local=source[axis];
    }
    return {source,target,width,local,used:[],path:[]};
  });
  // Очередь Дейкстры. Порядок обхода и выбора при равных ценах фиксирован.
  function route(net) {
    const {source,target,width}=net;
    if (!source || !target) return;
    if (source===target) {
      net.path=[source.rect];
      if (net.local) {net.used=[net.local];net.local.load+=width}
      return;
    }
    const dist=new Map([[source,0]]),prev=new Map(),heap=[{cell:source,cost:0}];
    while (heap.length) {
      const {cell,cost}=heap[0],last=heap.pop();
      if (cell===target) break;
      if (heap.length) {
        let i=0;
        while (2*i+1<heap.length) {
          let k=2*i+1;
          if (heap[k+1]?.cost<heap[k].cost) k++;
          if (last.cost<=heap[k].cost) break;
          heap[i]=heap[k];i=k;
        }
        heap[i]=last;
      }
      if (cost!==dist.get(cell)) continue;
      for (const {to,link} of cell.edges) {
        const excess=Math.max(0,link.load+width-link.capacity);
        const next=cost+link.length*(1+link.history)*(1+4*excess);
        if ((dist.get(to)??Infinity)<=next) continue;
        prev.set(to,{cell,link});dist.set(to,next);
        let i=heap.length;
        while (i && heap[(i-1)>>1].cost>next) {
          heap[i]=heap[(i-1)>>1];i=(i-1)>>1;
        }
        heap[i]={cell:to,cost:next};
      }
    }
    net.used=[];net.path=[];
    if (!prev.has(target)) return;
    for (let v=target;v!==source;) {
      const {cell,link}=prev.get(v);
      net.used.push(link);link.load+=width;
      net.path.push(v.rect);v=cell;
    }
    net.path.push(source.rect);net.path.reverse();
  }
  let best;
  for (let i=1;i<=Math.max(1,rounds);i++) {
    for (const net of nets) {
      for (const link of net.used) link.load-=net.width;
      route(net);
    }
    let overflow=0,cut=null;
    for (const link of links) {
      const deficit=link.load-link.capacity;
      if (deficit<=0) continue;
      link.history+=deficit;overflow+=deficit;
      if (cut && cut.delta>=deficit+2) continue;
      const {axis,hi}=link,at=hi+1,size=axis==="x"?"w":"h";
      if (blocks.some(b=>b[axis]>=at) && blocks.some(b=>b[axis]+b[size]<=at) &&
          !blocks.some(b=>b[axis]<at && b[axis]+b[size]>at))
        cut={axis,at,delta:deficit+2};
    }
    if (!best || overflow<best.overflow)
      best={paths:nets.map(n=>n.path),unrouted:nets.filter(n=>!n.path.length).length,overflow,cut};
    best.iterations=i;
    if (!overflow || nets.every(n=>n.source===n.target)) break;
  }
  return best;
}

// Разрез не проходит через блок. Все зависимые координаты сдвигаются
// штатным переносом блока, маяки после изменения геометрии строятся заново.
function elasticLayout(plan,scene,cut) {
  if (!cut || scene.backbone || scene.reservations?.length || scene.packingOptions?.direct ||
      scene.entities.some(e=>e.direct) || cut.axis==="x" && scene.packingOptions?.alignRows) return;
  const {axis,at,delta}=cut,size=axis==="x"?"w":"h";
  if (!["x","y"].includes(axis) || !Number.isSafeInteger(at) || !Number.isSafeInteger(delta) || delta<=0 ||
      !scene.blocks.some(b=>b[axis]>=at) || !scene.blocks.some(b=>b[axis]<at) ||
      scene.blocks.some(b=>b[axis]<at && b[axis]+b[size]>at)) return;
  const blocks=[],entities=[],ports=[],lines=[];
  for (const entry of workingBlocks(scene)) {
    const {id,level,bounds:b}=entry;
    const x=b.left+(axis==="x" && b.left>=at?delta:0);
    const y=b.top+(axis==="y" && b.top>=at?delta:0);
    const moved=translateBlock(entry,x,y);
    blocks.push({id,level,x,y,w:b.width,h:b.height});
    entities.push(...moved.entities);ports.push(...moved.ports);
    lines.push(...entry.scene.lines.map(l=>({...l})));
  }
  if (ports.length!==scene.ports.length || lines.length!==scene.lines.length ||
      entities.length!==scene.entities.filter(e=>e.kind!=="beacon").length || validateAreaLimit({entities})) return;
  const beacons=placeBeacons(plan,entities);
  if (!beacons) return;
  entities.push(...beacons);
  if (validateAreaLimit({entities})) return;
  const {width,height}=blockBounds(entities);
  return {...scene,blocks,entities,ports,lines,width,height,beacons:beacons.length};
}

// Рабочая точка короткой подводки бывает внутри габаритов блока.
// Если у всей группы нет прохода, уточняем границу по машинам.
// Не смешиваем нагрузки двух разных графов. Это только подсказка
// для поиска, все реальные препятствия и пары проверяются на сетке.
function channelGuides(layout,requests,bounds,rounds) {
  const graph=globalChannelPlan(layout.blocks,requests,bounds,rounds);
  if (!graph.unrouted || graph.unrouted<requests.length || !graph.iterations) return graph;
  const envelopes=layout.blocks.map(block=>{
    const machines=layout.entities.filter(e=>e.block===block.id && e.kind==="machine");
    if (!machines.length) return block;
    const b=blockBounds(machines);
    return {...block,x:b.left,y:b.top,w:b.width,h:b.height};
  });
  const extra=globalChannelPlan(envelopes,requests,bounds,rounds);
  // Адрес разреза уточняем по целому блоку, включая его обвязку.
  if (extra.cut) {
    const {axis,at}=extra.cut;
    const coords=layout.blocks.filter((_,i)=>envelopes[i][axis]>=at).map(b=>b[axis]);
    extra.cut=coords.length?{...extra.cut,at:Math.min(...coords)}:null;
  }
  return extra;
}

// В очереди уже по одному ребру на физическую ленту после развилок.
// Сначала короткие связи широких групп, затем одиночные линии.
function routeGlobalBelts(queue,state,context,bounds) {
  const counts=new Map(),distance=e=>Math.abs(e.start.x-e.finish.x)+Math.abs(e.start.y-e.finish.y);
  for (const edge of queue) counts.set(edge.name,(counts.get(edge.name)||0)+1);
  queue.sort((a,b)=>counts.get(b.name)-counts.get(a.name) || distance(a)-distance(b));
  const graph=channelGuides(context.layout,queue,bounds);
  const guides=new Map(queue.map((edge,i)=>[edge,graph.paths[i]]));
  state.cut=graph.cut;
  Object.assign(state.stats,{iterations:graph.iterations,overflow:graph.overflow,unrouted:graph.unrouted});
  const add=context.add;
  context.owners=new WeakMap();
  function draw(edge) {
    const guide=guides.get(edge);
    context.blockers=new Map();
    context.add=(...args)=>{
      const entity=add(...args);
      context.owners.set(entity,edge);
      return entity;
    };
    if (guide.length) {
      // Один тайл по краю оставляет место для поворота. Если оценка
      // оказалась слишком узкой, повторяем поиск на всей доступной сетке.
      context.corridor=(x,y)=>guide.some(r=>x>=r.left-1 && x<=r.right+1 && y>=r.top-1 && y<=r.bottom+1);
      try {
        traceRoute(edge,bounds,context);
        state.stats.guided++;
        return;
      } catch (error) {
        if (!(error instanceof FactoryRouteConflict)) throw error;
      } finally {
        context.corridor=undefined;
      }
    }
    state.stats.unrestricted++;
    traceRoute(edge,bounds,context);
  }
  for (const edge of queue) {
    state.obstacle=edge.finish;
    try {draw(edge)}
    catch (error) {
      if (!(error instanceof FactoryRouteConflict) || state.stats.repairs>=2) throw error;
      const blockers=[...context.blockers].sort((a,b)=>b[1]-a[1]).slice(0,2).map(([e])=>e);
      if (!blockers.length) throw error;
      state.stats.repairs++;
      context.removeRoutes(new Set(blockers));
      for (const e of blockers) {
        for (const p of [e.start,e.finish]) context.reserved.add(routeKey(p.x,p.y));
        delete e.path;
      }
      // При повторном отказе целиком отбрасывается пробная сцена.
      draw(edge);
      for (const e of blockers) {
        state.obstacle=e.finish;
        draw(e);
      }
    }
  }
  context.add=add;
  state.obstacle=undefined;
}

// Если не поместился поворот или разделитель, ищем ближайшую границу
// блоков. Фиксированные оси, занятые разрезы и лимит проверяет elasticLayout.
function microExpansion(plan,layout,point) {
  if (!point) return;
  const choices=[];
  for (const axis of ["x","y"]) {
    for (const at of new Set(layout.blocks.map(b=>b[axis]))) {
      const before=layout.blocks.filter(b=>b[axis]<at);
      if (!before.length) continue;
      const lo=Math.max(...before.map(b=>b[axis]+(axis==="x"?b.w:b.h)));
      if (lo>at) continue;
      choices.push({axis,at,delta:2,distance:Math.max(0,lo-point[axis],point[axis]-at)});
    }
  }
  for (const cut of choices.sort((a,b)=>a.distance-b.distance)) {
    const moved=elasticLayout(plan,layout,cut);
    if (moved) return {moved,cut};
  }
}

function* globalFactoryRoutes({plan,previous,network,limit}) {
  let layout=workingLayout(previous,plan),last;
  const cuts=[];
  // Явно выбранную компоновку автоматически не раздвигаем.
  const passes=network?Math.min(4,limit+1):0;
  for (let pass=0;pass<=passes;pass++) {
    const state={global:true,margin:1,stats:{guided:0,unrestricted:0,repairs:0}};
    try {
      const result=routePackedFactory(plan,layout,false,undefined,state);
      if (result.errors.length) throw new FactoryRouteConflict(result.errors[0],[]);
      result.edaRouting={...state.stats,cuts,expansions:cuts.length};
      workingStages.set(result,layout);
      yield result;
      return;
    } catch (error) {
      if (!(error instanceof FactoryRouteConflict) || error.fixedPorts) throw error;
      last=error;
    }
    if (pass===passes) break;
    const expanded=elasticLayout(plan,layout,state.cut);
    const next=expanded?{moved:expanded,cut:state.cut}:microExpansion(plan,layout,state.obstacle);
    if (!next) break;
    const {axis,at,delta}=next.cut;
    cuts.push({axis,at,delta});
    layout=next.moved;
  }
  throw last;
}
