"use strict";

// Координаты сцены отсчитываются от центра первого тайла (0,0).
// В чертеже Factorio центр этого же тайла находится в (0.5,0.5).
function blueprintDocument(scene,plan,label) {
  const final=scene.scenarioFinal || scene.stage===5 || (scene.stage===4 && !plan.equipment("pole").length);
  const errors=new Set(final?validateFinalScene(scene,plan):[...scene.errors,...validateScene(scene,plan)]);
  if (!scene.entities.length) errors.add("Сцена не содержит сущностей.");
  const machines=new Map();
  for (const e of scene.entities) {
    if (![e.x,e.y,e.w,e.h].every(Number.isInteger) || e.w<1 || e.h<1)
      errors.add("Некорректная геометрия: "+e.name);
    if (e.kind==="machine") machines.set(e.recipe,(machines.get(e.recipe) || 0)+1);
  }
  if (scene.stage>=3) for (const [recipe,r] of plan.recipes) {
    if (machines.get(recipe)!==Math.ceil(r.machines)) errors.add("Неполный блок рецепта: "+recipe);
  }
  if (errors.size) throw Error([...errors].join("\n"));

  const document=encodeBlueprintDocument(scene,plan,label);
  if (plan.eda) {
    const issues=verifyExportDocument(document,plan,scene);
    if (issues.length) throw Error(issues.join("\n"));
  }
  return document;
}

// Поиск уже проверил сцену. Отдельная сериализация позволяет сверить
// документ перед выдачей без рекурсивного вызова валидатора.
function encodeBlueprintDocument(scene,plan,label) {
  const numbers=new Map();
  const entities=scene.entities.map((e,i)=>{
    numbers.set(e,i+1);
    const out={entity_number:i+1,name:e.name,position:{x:e.x+e.w/2,y:e.y+e.h/2}};
    if (e.direction) out.direction=e.direction;
    if (e.kind==="machine") {
      out.recipe=e.recipe;
      if (e.mirror) out.mirror=true;
    }
    const modules=e.kind==="beacon"?e.modules:e.kind==="machine"?plan.recipes.get(e.recipe)?.equipment?.modules:null;
    if (modules?.length) {
      if (modules.length>plan.entities[e.name]?.module_slots)
        throw Error("Недостаточно слотов для модулей: "+e.name);
      const groups=new Map();
      for (const [stack,name] of modules.entries()) {
        if (name===null) continue;
        if (!groups.has(name)) groups.set(name,[]);
        groups.get(name).push({inventory:e.kind==="beacon"?1:4,stack,count:1});
      }
      if (groups.size)
        out.items=Array.from(groups,([name,in_inventory])=>({id:{name,quality:"normal"},items:{in_inventory}}));
    }
    if (e.kind==="arm" && e.itemFilter) {
      out.use_filters=true;
      out.filters=[{index:1,name:e.itemFilter,quality:"normal",comparator:"="}];
    }
    if (e.kind==="loader") out.type=e.mode;
    if (e.kind==="beltTunnel") out.type=e.type;
    if (e.kind==="splitter") {
      if (e.itemFilter) out.filter={name:e.itemFilter,quality:"normal",comparator:"="};
      if (e.input_priority) out.input_priority=e.input_priority;
      if (e.output_priority) out.output_priority=e.output_priority;
    }
    if (e.infinity_settings) out.infinity_settings=e.infinity_settings;
    if (e.kind==="lamp") out.always_on=true;
    return out;
  });
  const [major,minor,patch]=String(plan.factorioVersion || "2.0").split(".").map(Number);
  if (major!==2 || ![0,1].includes(minor) || (patch!==undefined && !Number.isInteger(patch)))
    throw Error("Неподдерживаемая версия Factorio: "+plan.factorioVersion);
  const blueprint={item:"blueprint",label,version:major*2**48+minor*2**32+(patch || 0)*2**16,entities};
  if (scene.wires?.length) blueprint.wires=scene.wires.map(([a,b])=>[numbers.get(a),5,numbers.get(b),5]);
  return {blueprint};
}

async function factorioString(scene,plan,label) {
  const json=JSON.stringify(blueprintDocument(scene,plan,label));
  const compressed=new Blob([json]).stream().pipeThrough(new CompressionStream("deflate"));
  const bytes=new Uint8Array(await new Response(compressed).arrayBuffer());
  const chunks=[];
  for (let i=0;i<bytes.length;i+=8192) chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
  return "0"+btoa(chunks.join(""));
}
