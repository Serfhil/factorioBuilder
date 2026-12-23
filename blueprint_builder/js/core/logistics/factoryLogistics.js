"use strict";

function validateTerminal(anchor,port,plan,network,used,errors) {
  const {input,name,fluid,loader}=port;
  const direction=input?network.reverse:network.links;
  const kind=input?"source":"sink";
  const terminal=fluid?anchor:[...(direction.get(anchor) || [])].find(e=>e.kind===kind);
  const label=name+" ("+(anchor?anchor.x+", "+anchor.y:"нет стыка")+")";
  if (terminal?.kind!==kind || terminal.resource!==name || used.has(terminal)) {
    errors.add("Нет отдельного внешнего окончания: "+label);
    return;
  }
  used.add(terminal);
  const settings=terminal.infinity_settings;
  if (fluid) {
    if (terminal.name!=="infinity-pipe" || terminal.fluid!==true || settings?.name!==name ||
        settings.percentage!==(input?1:0) || settings.mode!==(input?"at-least":"at-most"))
      errors.add("Неверные настройки бесконечной трубы: "+label);
    return terminal;
  }
  const directionOut=portOutward(port);
  const expectedDirection=input?oppositeDirection(directionOut):directionOut;
  if (anchor.kind!=="loader" || anchor.name!==loader || anchor.resource!==name ||
      anchor.mode!==(input?"output":"input") || anchor.direction!==expectedDirection || used.has(anchor))
    errors.add("Неверный загрузчик: "+label);
  used.add(anchor);
  const filter=settings?.filters?.[0];
  const valid=input?settings?.filters?.length===1 && filter?.index===1 && filter.name===name &&
    filter.count===(plan.items[name]?.stack || 1) && filter.mode==="at-least" && !settings.remove_unfiltered_items:
    settings?.remove_unfiltered_items===true && !settings.filters?.length;
  if (terminal.name!=="infinity-chest" || terminal.fluid || !valid)
    errors.add("Неверные настройки бесконечного сундука: "+label);
  return terminal;
}

function validateTestTerminals(scene,plan,network,errors) {
  const used=new Set();
  for (const port of scene.ports.filter(p=>p && !p.connected)) {
    const at=network.tiles.get(routeKey(port.x,port.y));
    const links=(port.input?network.reverse:network.links).get(at);
    const anchor=[...(links || [])].find(e=>e.kind===(port.fluid?(port.input?"source":"sink"):"loader") &&
      e.resource===port.name);
    validateTerminal(anchor,port,plan,network,used,errors);
  }
  validateUnusedTerminals(scene,used,errors);
}

function validateUnusedTerminals(scene,used,errors) {
  for (const e of scene.entities) {
    if ((isTerminal(e) || e.kind==="loader" || ["infinity-pipe","infinity-chest"].includes(e.name)) && !used.has(e))
      errors.add("Окончание без порта или трассы: "+e.resource+" ("+e.x+", "+e.y+").");
  }
}

function validateFactoryRoutes(scene,plan,tiles,errors,network=buildConnectivity(scene.entities,{tiles,prototypes:plan.entities})) {
  const at=point=>point && tiles.get(tileKey(point));
  const routes=new Map(),loads=new Map();
  for (const route of Array.isArray(scene.routes)?scene.routes:[]) {
    const {start,finish}=route || {};
    const point=p=>p && Number.isInteger(p.x) && Number.isInteger(p.y);
    const a=route?.startAnchor || (point(start) && {x:start.x,y:start.y+1});
    const b=route?.finishAnchor || (point(finish) && {x:finish.x,y:finish.y-1});
    if (!point(start) || !point(finish) || !point(a) || !point(b) || !Array.isArray(route.path) || !route.path.every(p=>
        Array.isArray(p) && p.length===2 && p.every(Number.isInteger))) {
      errors.add("Некорректные координаты трассы: "+route?.name);
      continue;
    }
    const points=[[a.x,a.y],...route.path,[b.x,b.y]];
    let terminalLanes=route.lanes;
    const onRoute=e=>e?.resource===route.name && (route.fluid?isFluidTrack(e):isConveyor(e));
    if (scene.stage>=4 || scene.blockRouting) {
      const limit=route.fluid?Infinity:plan.equipment("belt")[0]?.speed*240;
      const validLanes=route.fluid?!route.lanes:route.lanes && beltSides.every(side=>
        route.lanes[side]>=0 && route.lanes[side]<=limit+flowTolerance) &&
        sameFlowRate(route.lanes.left+route.lanes.right,route.rate);
      if (!(Number.isFinite(route.rate) && route.rate>0) || !validLanes)
        errors.add("Недопустимый поток трассы: "+route.name);
      // До разделителя один участок несёт сумму потоков всех его ветвей.
      if (!route.fluid && route.lanes) for (const [i,point] of route.path.entries()) {
        const e=at(point);
        if (!["belt","beltTunnel"].includes(e?.kind)) continue;
        // При боковой загрузке выпускной ленты обе исходные полосы
        // попадают на ближнюю. Направление определяется фактическим стыком.
        if (plan.eda && !route.to && e.kind==="belt" && network.reverse.get(e).size>1) {
          const prev=at(points[i]);
          if (prev?.kind==="belt" && prev.direction!==e.direction) {
            const [dx,dy]=routeDirs[e.direction/4] || [0,0];
            const side=(prev.x-e.x)*(-dy)+(prev.y-e.y)*dx<0?"left":"right";
            terminalLanes={...emptyLanes(),[side]:route.rate};
          }
        }
        if (!loads.has(e)) loads.set(e,emptyLanes());
        for (const side of beltSides) loads.get(e)[side]+=terminalLanes[side];
      }
    }
    const track=points.map(at);
    const broken=points.findIndex((p,i)=>{
      if (!onRoute(track[i])) return true;
      if (!i || network.connects(points[i-1],p)) return false;
      // Два соседних тайла одного разделителя связаны внутри сущности.
      return track[i].kind!=="splitter" || track[i-1]!==track[i] ||
        Math.abs(points[i-1][0]-p[0])+Math.abs(points[i-1][1]-p[1])!==1;
    });
    if (broken>=0) {
      errors.add("Разрыв трассы "+route.name+" у тайла ("+points[broken]+").");
      continue;
    }
    routes.set(route,{first:track[0],last:track.at(-1),terminalLanes});
  }
  for (const [e,load] of loads) if (beltSides.some(side=>!sameFlowRate(e.lanes?.[side],load[side])))
    errors.add("Поток на участке расходится с полосами трассы: "+e.resource);
  const bounds=blockBounds(scene.entities);
  for (const e of scene.entities) {
    if ((e.kind==="source" && e.y!==bounds.bottom) || (e.kind==="sink" && e.y!==bounds.top))
      errors.add("Окончание вне периметра: "+e.resource);
  }
  return routes;
}


const streamKey=({input,fluid,name},block)=>JSON.stringify([block,!!input,!!fluid,name]);
const portKey=(block,{x,y,input,fluid,name})=>JSON.stringify([block,x,y,!!input,!!fluid,name]);
const emptyLanes=()=>({left:0,right:0});
const addRate=(rates,key,rate)=>rates.set(key,(rates.get(key) || 0)+rate);

function validateFactoryLogistics(scene,plan,network,routes,armTransfers,beltTransfers,errors) {
  const {tiles,links,reverse}=network;
  const at=p=>tiles.get(routeKey(p.x,p.y));
  const ports=new Map(),portRates=new Map(),lineTotals=new Map();
  const used=new Set(),loaderFlows=new Map(),external=new Map(),connections=new Map();
  const fluidTerminals=new Map();
  const lists=Array.isArray(scene.ports) && Array.isArray(scene.lines);
  if (!lists || !scene.ports.length || scene.ports.length!==scene.lines.length)
    errors.add("Не заданы порты и линии фабрики.");
  if (!routes.size) errors.add("Не заданы трассы фабрики.");

  for (const [i,p] of (lists?scene.ports:[]).entries()) {
    const line=scene.lines[i],label=p?.name+" ("+p?.x+", "+p?.y+")";
    const end=p && at(p);
    if (!p || !line || typeof p.input!=="boolean" || p.name!==line.name || p.input!==line.input ||
        p.block!==line.block || !plan.recipes.has(p.block) || !(line.rate>0 && Number.isFinite(line.rate)) ||
        end?.block!==p.block || end?.resource!==p.name ||
        (p.fluid?!isFluidTrack(end) || !!line.lanes:!isConveyor(end) ||
          beltSides.some(side=>!sameFlowRate(end.lanes?.[side],line.lanes?.[side])))) {
      errors.add("Порт не соответствует линии или физическому стыку: "+label);
      continue;
    }
    const key=portKey(p.block,p);
    if (ports.has(key)) {
      errors.add("Повторный порт: "+label);
      continue;
    }
    const matches=e=>p.fluid?isFluidTrack(e) && e.resource===p.name:
      isConveyor(e) && (e.resource===p.name || e.products?.includes(p.name) || beltSides.some(side=>e.laneItems?.[side]===p.name));
    const local=reachableLogistics([end],p.input?links:reverse,e=>e.block===p.block && matches(e));
    const outer=reachableLogistics([end],p.input?reverse:links,matches);
    ports.set(key,{p,line,local,outer});
    portRates.set(key,[]);
    addRate(lineTotals,streamKey(p,p.block),line.rate);
  }

  for (const [route,{first,last,terminalLanes}] of routes) {
    for (const [block,point,anchor,input] of [[route.from,route.fromPort,first,false],[route.to,route.toPort,last,true]]) {
      if (block!==undefined && block!==null) {
        const key=point && portKey(block,{...point,input,name:route.name,fluid:route.fluid});
        const entry=ports.get(key);
        if (!entry?.outer.has(anchor)) errors.add("Нет связи трассы с портом блока: "+route.name+" / "+block);
        else {
          portRates.get(key).push(route);
          // При внешней подпитке или сбросе излишков внешняя ветвь
          // разделителя должна уступать противоположной внутренней.
          // Развилка самого блока распределяет уже принятый поток. Приоритет
          // нужен только при объединении внешней и внутренней трасс.
          if (anchor.kind==="splitter" && !(anchor.blockJunction && anchor===at(point)) && (!route.from || !route.to)) {
            const [dx,dy]=routeDirs[anchor.direction/4] || [0,0];
            const junction=input?route.finishAnchor:route.startAnchor;
            const opposite=(junction?.x-anchor.x-(anchor.w-1)/2)*(-dy)+(junction?.y-anchor.y-(anchor.h-1)/2)*dx<0?"right":"left";
            if (anchor[input?"input_priority":"output_priority"]!==opposite)
              errors.add("Нарушен приоритет внутренней линии: "+route.name);
          }
        }
      } else {
        if (!(input?route.from:route.to)) errors.add("Трасса без блока: "+route.name);
        const recipePoint=input?route.fromPort:route.toPort;
        const recipeBlock=input?route.from:route.to;
        const key=recipePoint && portKey(recipeBlock,{...recipePoint,input:!input,name:route.name,fluid:route.fluid});
        const fluidKey=route.fluid && streamKey({input:!input,fluid:true,name:route.name});
        const shared=fluidKey && fluidTerminals.get(fluidKey);
        if (shared && shared!==anchor) errors.add("Повторное окончание жидкости: "+route.name);
        const previous=route.fluid?shared:connections.get(anchor);
        if (!route.fluid && previous && (previous.name!==route.name || previous.input!==!input ||
            previous.loader!==ports.get(key)?.p.loader)) {
          errors.add("Несовместимые ветви общего подключения: "+route.name);
          continue;
        }
        const terminal=previous || validateTerminal(anchor,{input:!input,name:route.name,fluid:route.fluid,
          loader:ports.get(key)?.p.loader},plan,network,used,errors);
        if (!terminal) continue;
        if (route.fluid) fluidTerminals.set(fluidKey,anchor);
        else if (!input || plan.eda) connections.set(anchor,{name:route.name,input:!input,loader:ports.get(key)?.p.loader});
        addRate(external,streamKey({input:!input,fluid:route.fluid,name:route.name}),route.rate);
        if (!route.fluid) {
          const limit=Math.min(plan.entities[anchor.name]?.speed*240,plan.equipment("belt")[0]?.speed*240);
          const total=loaderFlows.get(anchor) || emptyLanes();
          for (const side of beltSides) total[side]+=terminalLanes?.[side] ?? 0;
          if (beltSides.some(side=>!(total[side]<=limit+flowTolerance)))
            errors.add("Поток превышает лимит загрузчика: "+route.name);
          loaderFlows.set(anchor,total);
        }
      }
    }
    if (route.from && route.to) {
      const a=plan.recipes.get(route.from),b=plan.recipes.get(route.to);
      if (!a || !b || !(a.level<b.level || (a.cycle && a.cycle===b.cycle)))
        errors.add("Трасса соединяет блоки в неверном порядке: "+route.name);
    }
  }
  validateUnusedTerminals(scene,used,errors);

  const served=new Map();
  for (const [key,{p,line,local}] of ports) {
    const matching=portRates.get(key);
    if (!sameFlowRate(matching.reduce((sum,r)=>sum+r.rate,0),line.rate) || (!p.fluid &&
        beltSides.some(side=>!sameFlowRate(matching.reduce((sum,r)=>sum+(r.lanes?.[side] ?? 0),0),line.lanes[side]))))
      errors.add("Потоки трасс не совпадают с линией порта: "+p.name+" ("+p.x+", "+p.y+").");
    const keyForBlock=streamKey(p,p.block);
    if (!served.has(keyForBlock)) served.set(keyForBlock,new Set());
    const tracks=served.get(keyForBlock);
    for (const e of local) tracks.add(e);
  }

  for (const {arm,source,machine} of armTransfers) if (arm.direct) {
    for (const [m,input] of [[source,false],[machine,true]])
      addRate(lineTotals,streamKey({name:arm.resource,input},m.block),arm.rate);
  }
  validateMachineLogistics(scene,plan,network,armTransfers,served,errors);
  validatePlannedFlows(plan,lineTotals,external,errors);
  validateBeltFlows(scene,network,beltTransfers,loaderFlows,errors);
}

function validateMachineLogistics(scene,plan,network,armTransfers,served,errors) {
  const {tiles}=network,delivered=new Map();
  for (const {arm,belt,machine,source} of armTransfers) {
    if (arm.direct) {
      for (const [m,input] of [[source,false],[machine,true]]) {
        if (!delivered.has(m)) delivered.set(m,new Map());
        addRate(delivered.get(m),streamKey({name:arm.resource,input}),arm.rate);
      }
      continue;
    }
    if (!delivered.has(machine)) delivered.set(machine,new Map());
    const items=arm.pickupItems?beltSides.map(side=>[arm.pickupItems[side],arm.pickupRates?.[side]]):
      arm.products?arm.products.map((name,i)=>[name,arm.dropRates?.[i]]):[[arm.resource,arm.rate]];
    for (const [name,rate] of items) {
      const stream={name,input:arm.input,fluid:false};
      if (!served.get(streamKey(stream,machine.block))?.has(belt))
        errors.add("Нет связи ленты манипулятора с портом: "+name);
      addRate(delivered.get(machine),streamKey(stream),rate);
    }
  }

  for (const machine of scene.entities.filter(e=>e.kind==="machine")) {
    const recipe=plan.recipes.get(machine.recipe);
    const rates=delivered.get(machine) || new Map();
    const fluidNames=new Set();
    if (!recipe || machine.block!==machine.recipe) {
      errors.add("Машина без блока рецепта: "+machine.recipe);
      continue;
    }
    for (const stream of recipe.streams) {
      const key=streamKey(stream);
      if (stream.fluid) {
        const sockets=(machine.fluidPorts || []).filter(p=>p.name===stream.name && (p.input===undefined || p.input===stream.input));
        fluidNames.add(stream.name);
        if (!sockets.length || sockets.some(p=>{
          const face=routeDirs[p.face/4];
          return !face || tiles.get(routeKey(p.x+face[0],p.y+face[1]))!==machine ||
            !served.get(streamKey(stream,machine.block))?.has(tiles.get(routeKey(p.x,p.y)));
        })) errors.add("Нет связи жидкостного порта машины с портом блока: "+stream.name+
          " ("+machine.x+", "+machine.y+").");
      } else {
        const rate=recipeMachineRate(recipe,stream);
        if (!sameFlowRate(rates.get(key) ?? 0,rate))
          errors.add("Поток машины не совпадает с планом: "+stream.name+" ("+machine.x+", "+machine.y+").");
        rates.delete(key);
      }
    }
    if (rates.size || machine.fluidPorts?.some(p=>!fluidNames.has(p.name)))
      errors.add("Лишний поток машины: "+machine.recipe+" ("+machine.x+", "+machine.y+").");
  }

}

function validatePlannedFlows(plan,lineTotals,external,errors) {
  const expected=new Map(),net=new Map();
  for (const [id,recipe] of plan.recipes) for (const stream of recipe.streams) {
    const rate=stream.rate*recipe.machines;
    expected.set(streamKey(stream,id),rate);
    addRate(net,streamKey({...stream,input:false}),(stream.input?-1:1)*rate);
  }
  for (const key of new Set([...expected.keys(),...lineTotals.keys()])) {
    if (!sameFlowRate(lineTotals.get(key) ?? 0,expected.get(key) ?? 0)) {
      const [block,,,name]=JSON.parse(key);
      errors.add("Поток линий не совпадает с планом: "+name+" / "+block);
    }
  }
  const externalExpected=new Map();
  for (const [key,rate] of net) {
    const [,,fluid,name]=JSON.parse(key);
    externalExpected.set(streamKey({input:rate<0,fluid,name}),Math.abs(rate));
  }
  for (const key of new Set([...external.keys(),...externalExpected.keys()])) {
    const [,,,name]=JSON.parse(key);
    const rate=externalExpected.get(key) ?? 0;
    if (!sameFlowRate(external.get(key) ?? 0,rate)) errors.add("Внешний поток не совпадает с планом: "+name);
  }
}

function validateBeltFlows(scene,network,transfers,loaderFlows,errors) {
  const {links,reverse}=network;
  const track=e=>e.kind==="belt" || e.kind==="beltTunnel";
  const after=(e,side)=>(e.lanes || loaderFlows.get(e))?.[side]-(transfers.get(e)?.take[side] ?? 0);
  const before=(e,side)=>(e.lanes || loaderFlows.get(e))?.[side]-(transfers.get(e)?.put[side] ?? 0);
  const conveyorLinks=(graph,e)=>[...graph.get(e)].filter(isConveyor);
  const sources=[],sinks=[];
  for (const [belt,{take,put}] of transfers) {
    if (beltSides.some(side=>put[side]>flowTolerance)) sources.push(belt);
    if (beltSides.some(side=>take[side]>flowTolerance)) sinks.push(belt);
  }
  for (const e of loaderFlows.keys()) (e.mode==="output"?sources:sinks).push(e);
  const suppliedTracks=reachableLogistics(sources,links,isConveyor);
  const drainedTracks=reachableLogistics(sinks,reverse,isConveyor);
  const examined=new Set();
  for (const e of scene.entities.filter(isConveyor)) {
    const incoming=conveyorLinks(reverse,e),outgoing=conveyorLinks(links,e);
    const error=()=>errors.add("Разрыв потока полос ленты: "+(e.resource ?? Object.values(e.laneItems || {}).join(" / "))+
      " ("+e.x+", "+e.y+").");
    if (outgoing.some(next=>next.resource!==e.resource && !(e.kind==="splitter" && e.products?.includes(next.resource)) &&
        !(next.laneItems && next.laneItems[e.sideLoad ?? mixedSplitterSide(e,next)]===e.resource) &&
        !(throughBeltSide(e,next) && beltSides.every(s=>sameFlowRate(after(e,s),e.lanes[s])))))
      error();
    if (track(e) && beltSides.some(side=>e.lanes?.[side]>flowTolerance) &&
        (!suppliedTracks.has(e) || !drainedTracks.has(e))) error();
    if (e.kind==="splitter") {
      if (e.doubleMix) {
        const sides=outgoing.map(next=>mixedSplitterSide(e,next));
        if (incoming.length!==1 || incoming[0].resource!==e.resource || outgoing.length!==2 ||
            !sides.every(Boolean) || sides[0]===sides[1] ||
            !sameFlowRate(after(incoming[0],"left")+after(incoming[0],"right"),
              outgoing.reduce((sum,next,i)=>sum+before(next,sides[i]),0))) error();
        continue;
      }
      if (examined.has(e)) continue;
      const group=new Set([e]);
      for (const part of group) {
        examined.add(part);
        for (const other of [...links.get(part),...reverse.get(part)])
          if (other.kind==="splitter" && other.resource===e.resource) group.add(other);
      }
      const entries=[...group].flatMap(part=>conveyorLinks(reverse,part).filter(prev=>!group.has(prev)));
      const exits=[...group].flatMap(part=>conveyorLinks(links,part).filter(next=>!group.has(next)));
      if (beltSides.some(side=>!sameFlowRate(entries.reduce((sum,prev)=>sum+after(prev,side),0),
          exits.reduce((sum,next)=>sum+before(next,side),0)))) error();
      continue;
    }
    if (e.laneItems) {
      if (!outgoing.length && beltSides.some(side=>!sameFlowRate(after(e,side),0))) error();
      continue;
    }
    if (incoming.every(prev=>prev.kind!=="splitter") && !(e.kind==="loader" && e.mode==="output")) {
      const direction=e.endFeedDirection ?? e.direction;
      if (beltSides.some(side=>{
        const supplied=incoming.reduce((sum,prev)=>{
          if (e.kind!=="belt" || incoming.length===1 || !network.surface.get(prev).has(e) ||
              prev.direction===direction) return sum+after(prev,side);
          const [dx,dy]=routeDirs[direction/4] || [0,0];
          const left=(prev.x-e.x)*(-dy)+(prev.y-e.y)*dx<0;
          return sum+((side==="left")===left?after(prev,"left")+after(prev,"right"):0);
        },0);
        return !sameFlowRate(supplied,before(e,side));
      })) error();
    }
    if (track(e) && !outgoing.length && beltSides.some(side=>!sameFlowRate(after(e,side),0))) error();
  }
}
