"use strict";

// flows хранит разность. Для физической петли нужны обе валовые скорости.
function restoreReturnStreams(row,ingredients,results,streams,items,eda=false) {
  const inputs=ingredients || [],outputs=results || [];
  const outputNames=new Set(outputs.map(s=>s.name));
  const common=inputs.filter(s=>outputNames.has(s.name));
  if (!common.length) return streams;
  const flows=row.flows || {};
  const hasEquipmentEffects=row.equipment.modules?.some(Boolean) || row.equipment.beacon;
  const reference=inputs.find(s=>!outputNames.has(s.name) && s.amount>0 && flows[s.name]<0);
  const product=outputs.find(s=>!inputs.some(i=>i.name===s.name) && s.amount>0 &&
    (s.p ?? s.probability ?? 1)===1 && flows[s.name]>0);
  const delta=common.find(s=>{
    const out=outputs.find(o=>o.name===s.name);
    return Number.isFinite(out.amount) && (out.p ?? out.probability ?? 1)===1 &&
      out.amount!==s.amount && flows[s.name] && !hasEquipmentEffects;
  });
  // Для старых планов без частоты оставляем вывод по независимому потоку.
  const operations=eda && row.crafts_per_second!==undefined ? row.crafts_per_second :
    reference ? -flows[reference.name]/reference.amount :
    delta ? flows[delta.name]/(outputs.find(o=>o.name===delta.name).amount-delta.amount) :
    product && !hasEquipmentEffects ? flows[product.name]/product.amount : NaN;
  if (eda && reference && Math.abs(operations*reference.amount+flows[reference.name])>1e-8)
    throw Error("Частота операций не совпадает с расходом "+reference.name+" для "+row.recipe+".");
  const restored=streams.filter(s=>!common.some(i=>i.name===s.name));
  for (const input of common) {
    const {name}=input,output=outputs.find(s=>s.name===name);
    const gross=eda && row.return_flows!==undefined ? row.return_flows?.[name] : undefined;
    const used=input.amount*operations,returned=gross ? gross.output : used+(flows[name] ?? 0);
    if (eda && row.return_flows!==undefined &&
        (!Number.isFinite(gross?.input) || !Number.isFinite(gross?.output) ||
          Math.abs(gross.input-used)>1e-8 || Math.abs(gross.output-gross.input-(flows[name] ?? 0))>1e-8))
      throw Error("Валовые потоки возврата "+name+" не совпадают с расходом или балансом для "+row.recipe+".");
    if (!(operations>0 && used>0 && returned>0 && Number.isFinite(returned)))
      throw Error("Не определены валовые потоки возврата "+name+" для "+row.recipe+". Проверьте состав рецепта и расход за операцию.");
    for (const entry of [input,output]) {
      const incoming=entry===input;
      restored.push({name,input:incoming,fluid:(entry.type || items[name]?.type)==="fluid",
        boxIndex:entry.fluidbox_index,rate:(incoming?used:returned)/row.machines});
    }
  }
  return restored;
}

// Компонента взаимозависимых рецептов занимает один уровень в графе размещения.
function assignProductionLevels(recipes,definitions,items) {
  const producers=new Map(),balance=new Map();
  for (const recipe of recipes.values()) for (const s of recipe.streams) {
    balance.set(s.name,(balance.get(s.name) || 0)+(s.input?-1:1)*s.rate*recipe.machines);
    if (s.input) continue;
    if (!producers.has(s.name)) producers.set(s.name,[]);
    producers.get(s.name).push(recipe);
  }
  for (const r of recipes.values()) delete r.cycle;
  const stack=[],active=new Set(),index=new Map(),low=new Map();
  function visit(r) {
    index.set(r,index.size);low.set(r,index.get(r));stack.push(r);active.add(r);
    const dependencies=r.streams.filter(s=>s.input).flatMap(s=>producers.get(s.name) || []);
    for (const d of dependencies) {
      if (!index.has(d)) {
        visit(d);low.set(r,Math.min(low.get(r),low.get(d)));
      } else if (active.has(d)) low.set(r,Math.min(low.get(r),index.get(d)));
    }
    if (low.get(r)!==index.get(r)) return;
    const group=new Set();
    do {const member=stack.pop();active.delete(member);group.add(member)} while (!group.has(r));
    let level=0;
    for (const member of group) for (const s of member.streams.filter(s=>s.input))
      for (const d of producers.get(s.name) || []) if (!group.has(d)) level=Math.max(level,d.level+1);
    for (const member of group) {
      member.level=level;
      if (group.size>1 || dependencies.includes(r)) member.cycle=r.recipe;
    }
  }
  for (const r of recipes.values()) if (!index.has(r)) visit(r);

  // Сначала запускаем всё, что снабжается извне или уже работающими рецептами.
  const available=new Set([...balance].filter(([,v])=>v < -1e-8).map(([name])=>name));
  const waiting=new Set(recipes.values()),hints=[];
  while (waiting.size) {
    const missing=r=>r.streams.filter(s=>s.input && !available.has(s.name));
    const ready=[...waiting].find(r=>!missing(r).length);
    if (ready) {
      waiting.delete(ready);
      for (const s of ready.streams) if (!s.input) available.add(s.name);
      continue;
    }
    const blocked=[...waiting].find(r=>r.cycle && missing(r).every(s=>
      producers.get(s.name)?.some(p=>p.cycle===r.cycle)));
    if (!blocked) throw Error("Не удалось определить начальную загрузку цикла.");
    for (const s of missing(blocked)) {
      const amount=definitions?.[blocked.recipe]?.ingredients?.find(i=>i.name===s.name)?.amount;
      const name=items[s.name]?.name?.ru || s.name;
      const product=items[definitions?.[blocked.recipe]?.main || blocked.recipe]?.name?.ru || blocked.recipe;
      hints.push("Для запуска «"+product+"» вручную внесите "+name+
        (amount>0?" × "+amount:" (количество за одну операцию не указано)")+" в первую машину.");
      available.add(s.name);
    }
  }
  return hints;
}
