"use strict";

function verifyExportScene(scene,plan) {
  try {
    return verifyExportDocument(encodeBlueprintDocument(scene,plan,"Проверка"),plan,scene);
  } catch (error) {
    return ["Ошибка подготовки экспорта: "+error.message];
  }
}

// Сверяем именно поля, которые прочитает игра. Проверка применима и
// к документу после распаковки строки, где нет ссылок на объекты сцены.
function verifyExportDocument(document,plan,scene) {
  const blueprint=document?.blueprint, entities=blueprint?.entities;
  if (!Array.isArray(entities) || !entities.length) return ["В экспорте отсутствуют сущности."];
  const errors=new Set(), numbers=new Map(), expected=new Map();
  const fail=message=>errors.add("Экспорт: "+message);
  for (const [i,e] of scene.entities.entries()) expected.set(e,i+1);
  if (entities.length!==expected.size) fail("число сущностей отличается от сцены.");
  for (const e of entities) {
    const id=e?.entity_number;
    if (!Number.isInteger(id) || !scene.entities[id-1] || numbers.has(id) ||
        !Number.isFinite(e.position?.x) || !Number.isFinite(e.position?.y))
      return ["Экспорт: неверный номер или координаты сущности "+id+"."];
    numbers.set(id,e);
    const original=scene.entities[id-1], label=e.name+" №"+id;
    if (original.name!==e.name || e.position.x!==original.x+original.w/2 ||
        e.position.y!==original.y+original.h/2) fail("изменены имя или положение "+label);
    if ((e.direction??0)!==(original.direction??0) || !!e.mirror!==!!original.mirror)
      fail("изменены направление или отражение "+label);
    const machine=original.kind==="machine";
    if (e.recipe!==(machine?original.recipe:undefined) ||
        (machine && plan.recipes.get(e.recipe)?.equipment.machine!==e.name))
      fail("изменён рецепт или машина "+label);
    const modules=machine?plan.recipes.get(original.recipe)?.equipment.modules:
      original.kind==="beacon"?original.modules:undefined;
    if (!exportedModulesMatch(e.items,modules,machine?4:1)) fail("неверные модули "+label);
    const mode=original.kind==="loader"?original.mode:original.kind==="beltTunnel"?original.type:undefined;
    if (mode!==e.type) fail("изменён тип подключения "+label);
    if (original.kind==="splitter" && (e.input_priority!==original.input_priority ||
        e.output_priority!==original.output_priority || !exportedFilterMatches(e.filter,original.itemFilter)))
      fail("неверный приоритет или фильтр разделителя "+label);
    if (original.kind==="arm" && (!!e.use_filters!==!!original.itemFilter ||
        (e.filters?.length??0)!==Number(!!original.itemFilter) ||
        !exportedFilterMatches(e.filters?.[0],original.itemFilter) ||
        (original.itemFilter && e.filters?.[0]?.index!==1)))
      fail("неверный фильтр манипулятора "+label);
    if (JSON.stringify(original.infinity_settings)!==JSON.stringify(e.infinity_settings))
      fail("изменены настройки внешнего порта "+label);
  }

  const wireKey=(a,b)=>Math.min(a,b)+":"+Math.max(a,b);
  const wires=new Set((scene.wires||[]).map(([a,b])=>wireKey(expected.get(a),expected.get(b))));
  for (const wire of blueprint.wires||[]) {
    if (!Array.isArray(wire) || wire.length!==4 || wire[1]!==5 || wire[3]!==5 ||
        !numbers.has(wire[0]) || !numbers.has(wire[2]) || !wires.delete(wireKey(wire[0],wire[2])))
      fail("неверное соединение проводов.");
  }
  if (wires.size) fail("потеряны провода.");
  verifyExportFluids(entities,plan,fail);
  return [...errors];
}

function exportedFilterMatches(filter,expected) {
  return expected?filter?.name===expected && filter.quality==="normal" && filter.comparator==="=":filter==null;
}

function exportedModulesMatch(groups,slots,inventory) {
  const pending=new Map();
  (slots||[]).forEach((name,i)=>{if (name) pending.set(i,name)});
  if (groups!==undefined && !Array.isArray(groups)) return false;
  for (const group of groups||[]) {
    const positions=group?.items?.in_inventory;
    if (!Array.isArray(positions) || !positions.length || group.id?.quality!=="normal") return false;
    for (const p of positions) {
      if (p.inventory!==inventory || p.count!==1 || pending.get(p.stack)!==group.id.name ||
          !pending.delete(p.stack)) return false;
    }
  }
  return pending.size===0;
}

// Связность восстанавливается без scene.fluidPorts, resource, pair и routes.
// Координаты ниже — центры сущностей из документа Factorio, включая полтайла.
function verifyExportFluids(entities,plan,fail) {
  const pipes=new Map(), key=(x,y)=>x+","+y;
  const headings=[[0,-1],[1,0],[0,1],[-1,0]];
  const physicalFace=(e,d)=>((e.mirror?16-d:d)+(e.direction||0))%16;
  for (const e of entities) {
    const prototype=plan.entities[e.name], terminal=e.name==="infinity-pipe";
    if (!terminal && !["pipe","pipe-to-ground"].includes(prototype?.category)) continue;
    const node={e,faces:new Set(),links:[],ports:[]};
    if (terminal) {
      node.faces=new Set([0,4,8,12]);
      node.ports.push({name:e.infinity_settings?.name,input:e.infinity_settings?.mode==="at-most"});
    } else for (const box of prototype.fluid_boxes||[]) for (const p of box.pipe_connections||[]) {
      const direction=physicalFace(e,p.direction);
      if (p.connection_type==="underground") node.tunnel={direction,reach:p.max_underground_distance};
      else node.faces.add(direction);
    }
    pipes.set(key(e.position.x,e.position.y),node);
  }
  for (const pipe of pipes.values()) {
    const {x,y}=pipe.e.position;
    for (const [i,[dx,dy]] of headings.entries()) {
      const neighbor=pipes.get(key(x+dx,y+dy));
      if (pipe.faces.has(i*4) && neighbor?.faces.has((i*4+8)%16)) pipe.links.push(neighbor);
      if (pipe.tunnel?.direction!==i*4) continue;
      for (let k=1;k<=pipe.tunnel.reach;k++) {
        const candidate=pipes.get(key(x+k*dx,y+k*dy));
        if (candidate?.tunnel?.direction===(i*4+8)%16) {pipe.partner=candidate;break}
      }
    }
  }
  for (const pipe of pipes.values()) if (pipe.tunnel) {
    if (pipe.partner?.partner!==pipe) fail("нет подземной пары у трубы №"+pipe.e.entity_number);
    else pipe.links.push(pipe.partner);
  }
  for (const e of entities) if (e.recipe && plan.recipes.has(e.recipe)) {
    const recipe=plan.recipes.get(e.recipe), definition=plan.recipeDefinitions?.[e.recipe];
    const boxes=plan.entities[e.name]?.fluid_boxes||[], taken=new Set();
    for (const input of [true,false]) {
      const role=input?"input":"output";
      const ordered=(input?definition?.ingredients:definition?.results)||[];
      const streams=recipe.streams.filter(s=>s.fluid && s.input===input);
      const byName=name=>ordered.findIndex(entry=>entry.name===name);
      streams.sort((a,b)=>byName(a.name)-byName(b.name));
      const available=boxes.filter(b=>!b.production_type || [role,"input-output"].includes(b.production_type));
      const index=s=>ordered[byName(s.name)]?.fluidbox_index??s.boxIndex;
      const reserved=new Set(streams.map(index).filter(n=>n!=null));
      for (const s of streams) {
        const number=index(s);
        const connections=b=>(b.pipe_connections||[]).filter(p=>
          !p.flow_direction || [role,"input-output"].includes(p.flow_direction));
        const box=available.find((b,i)=>!taken.has(b) && (!b.filter || b.filter===s.name) &&
          (number==null?!reserved.has(i+1):i+1===number) && connections(b).length);
        if (!box) {fail("не определена жидкостная камера "+s.name+" у "+e.recipe);continue}
        taken.add(box);
        let found=false;
        for (const p of connections(box)) {
          const angle=e.direction||0;
          const offset=p.position ?? p.positions?.[angle/4];
          if (!Array.isArray(offset) || offset.length!==2 || !offset.every(Number.isFinite)) continue;
          let [dx,dy]=offset;
          if (p.position) for (let i=0;i<angle;i+=4) [dx,dy]=[-dy,dx];
          // После поворота локальная ось отражения может быть горизонтальной.
          if (e.mirror) {
            if (angle%8) dy=-dy;
            else dx=-dx;
          }
          const d=physicalFace(e,p.direction), step=headings[d/4];
          if (!step) continue;
          const pipe=pipes.get(key(e.position.x+dx+step[0],e.position.y+dy+step[1]));
          if (!pipe?.faces.has((d+8)%16)) continue;
          pipe.ports.push({name:s.name,input});
          found=true;
        }
        if (!found) fail("нет подключения "+s.name+" у "+e.recipe+" №"+e.entity_number+
          " ("+(input?"вход":"выход")+" "+(available.indexOf(box)+1)+").");
      }
    }
  }
  const visited=new Set();
  for (const start of pipes.values()) {
    if (visited.has(start)) continue;
    const names=new Set(), roles=new Set(), queue=[start];
    visited.add(start);
    for (const node of queue) {
      for (const p of node.ports) {names.add(p.name);roles.add(p.input)}
      for (const child of node.links) if (!visited.has(child)) {visited.add(child);queue.push(child)}
    }
    if (names.size>1) fail("смешиваются жидкости "+[...names].join(", ")+".");
    if (roles.size!==2) fail("у сети труб №"+start.e.entity_number+" нет источника или потребителя.");
  }
}
