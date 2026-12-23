"use strict";

// Профиль archive/legacy/tools/inserter_rates.json, Factorio 2.1.25. Для каждого уровня
// исследований используем меньшее из двух измерений по 60 секунд.
const directMeasurements={"inserter":[[51,1],[51,1],[102,2],[102,2],[102,2],[102,2],[102,2],[153,3]],"fast-inserter":[[150,1],[150,1],[300,2],[300,2],[300,2],[300,2],[300,2],[450,3]],"long-handed-inserter":[[75,1],[75,1],[150,2],[150,2],[150,2],[150,2],[150,2],[225,3]],"bulk-inserter":[[150,1],[300,2],[450,3],[600,4],[750,5],[1050,7],[1350,9],[1650,11]]};

function directArmRate(plan,arm,item) {
  const profile=inserterResearchProfile,proto=profile.arms[arm.name];
  const version=plan.factorioVersion;
  if (!proto || !version || !(profile.version===version || profile.version.startsWith(version+".")) ||
      arm.rotation_speed!==proto.rotationSpeed || arm.extension_speed!==proto.extensionSpeed ||
      !proto.pickup.every((n,i)=>arm.pickup_position?.[i]===n) ||
      !proto.drop.every((n,i)=>arm.insert_position?.[i]===n)) return null;
  const researchRates=(directMeasurements[arm.name] || []).flatMap(([count,hand],level)=>
    hand<=(plan.items[item]?.stack ?? 1) && level<=(plan.inserterResearchLevel ?? 7)?
      [{level,rate:count/60}]:[]);
  const sample=plan.inserterResearchLevel===undefined?researchRates.at(-1):
    researchRates.find(s=>s.level===plan.inserterResearchLevel);
  return sample && {rate:sample.rate,researchRates,direct:true};
}

function* directPairs(plan) {
  const all=[...plan.recipes.values()];
  for (const source of all) {
    const count=Math.ceil(source.machines);
    if (source.cycle) continue;
    const outputs=source.streams.filter(s=>!s.input);
    if (outputs.length!==1 || outputs[0].fluid) continue;
    const {name}=outputs[0],rate=outputs[0].rate*source.machines/count;
    const targets=all.filter(r=>r.streams.some(s=>s.input && s.name===name));
    const target=targets[0];
    if (targets.length!==1 || target===source || Math.ceil(target.machines)!==count || source.lanes!==target.lanes ||
        all.some(r=>r!==source && r.streams.some(s=>!s.input && s.name===name))) continue;
    const input=target.streams.find(s=>s.input && s.name===name);
    if (input.fluid || !sameFlowRate(input.rate*target.machines/count,rate)) continue;
    const options=plan.equipment("inserter").map(arm=>({arm,measured:directArmRate(plan,arm,name)}))
      .filter(o=>o.measured && o.measured.rate+flowTolerance>=rate)
      .sort((a,b)=>Math.abs(a.arm.pickup_position[1])-Math.abs(b.arm.pickup_position[1]));
    if (options.length) yield {from:source.recipe,to:target.recipe,name,rate,...options[0]};
  }
}

// Два блока сохраняют отдельные рецепты, но соседние машины получают
// общий манипулятор вместо двух портов и промежуточной ленты.
function* directLayouts(plan,previous) {
  for (const pair of directPairs(plan)) {
    const {from,to,name,rate,arm,measured}=pair;
    if (Math.ceil(plan.recipes.get(from).machines)>1) {
      yield* pairedLineLayouts(plan,pair,previous);
      continue;
    }
    const blocks=previous.filter(b=>b.id===from || b.id===to);
    if (blocks.some(b=>b.scene.entities.some(e=>e.pickupItems || e.widgetBelt))) continue;
    const entries=previous.map(({id,scene})=>{
      if (id===from || id===to) scene={...scene,entities:scene.entities.filter(e=>e.resource!==name),
        ports:scene.ports.filter(p=>p.name!==name),lines:scene.lines.filter(l=>l.name!==name)};
      return {id,level:plan.recipes.get(id).level,scene,bounds:blockBounds(scene.entities)};
    });
    const rest=entries.filter(e=>e.id!==from && e.id!==to).sort((a,b)=>a.level-b.level);
    const base=packBlocks(rest,new Map()),startX=rest.length?blockBounds(base.entities).right+1:0;
    const a=entries.find(e=>e.id===from),b=entries.find(e=>e.id===to);
    const machine=e=>e.scene.entities.find(m=>m.kind==="machine");
    const src=machine(a),dst=machine(b);
    const reach=-arm.pickup_position[1],drop=arm.insert_position[1];
    const tried=new Set();
    for (let i=0;i<src.w;i++) for (let j=0;j<dst.w;j++) {
      const x=startX+Math.max(src.x-a.bounds.left+i,dst.x-b.bounds.left+j);
      const y=-Math.max(src.h,dst.h)-1;
      if (tried.has(i-j)) continue;
      tried.add(i-j);
      const layout=copyScenarioData(base);
      for (const [entry,m,top] of [[a,src,y+reach],[b,dst,y-Math.round(drop)-dst.h+1]]) {
        const left=x-(m===src?i:j)+entry.bounds.left-m.x;
        const upper=top+entry.bounds.top-m.y;
        const moved=translateBlock(entry,left,upper);
        layout.entities.push(...moved.entities);
        layout.ports.push(...moved.ports);
        layout.lines.push(...entry.scene.lines.map(line=>({...line,block:entry.id})));
        layout.blocks.push({id:entry.id,level:entry.level,x:left,y:upper,w:entry.bounds.width,h:entry.bounds.height});
      }
      layout.entities.push({kind:"arm",name:arm.name,resource:name,block:to,direct:true,
        x,y,w:1,h:1,position:{x,y},direction:8,pickup:[x,y+reach],drop:[x,y-drop],rate,measured});
      const beacons=placeBeacons(plan,layout.entities);
      if (!beacons) continue;
      layout.entities.push(...beacons);
      const {width,height}=blockBounds(layout.entities);
      Object.assign(layout,{width,height,count:entries.reduce((sum,e)=>sum+e.scene.entities.filter(m=>m.kind==="machine").length,0),
        stage:3,beacons:beacons.length,packingOptions:{direct:true},warnings:[...new Set(entries.flatMap(e=>e.scene.warnings))]});
      setInserterResearchWarning(layout);
      layout.errors=validateScene(layout,plan);
      if (!layout.errors.length) yield layout;
    }
  }
}

// Серия независимых пар 1:1. По внешним сторонам остаются две линии
// потребителя и вход производителя. Между машинами — одна короткая рука.
function* pairedLineLayouts(plan,pair,previous) {
  const {from,to,name,rate,arm,measured}=pair;
  const a=plan.recipes.get(from),b=plan.recipes.get(to);
  const columns=a.lanes,rows=Math.ceil(a.machines)/columns;
  if (!Number.isInteger(rows) || rows<1 || arm.pickup_position[1]!==-1 ||
      [a,b].some(r=>r.machine.size.w!==3 || r.machine.size.h!==3 || r.streams.some(s=>s.fluid)) ||
      a.streams.length!==2 || b.streams.length!==3 || b.streams.filter(s=>s.input).length!==2) return;
  const recipes=new Map(plan.recipes);
  for (const r of [a,b]) recipes.set(r.recipe,{...r,streams:r.streams.filter(s=>s.name!==name)});
  const reduced={...plan,recipes};
  const left=buildOrientedColumn({...scenarioRowPlan(reduced,to),widgetSideBelts:{...pairedSideTracks,pairOnly:true}},to,0);
  const right=buildOrientedColumn(scenarioRowPlan(reduced,from),from,0);
  if (left.ports.some(p=>p.x>=0) || right.ports.some(p=>p.x<3)) return;
  const input=left.lines.find(l=>l.input);
  const others=previous.filter(e=>e.id!==from && e.id!==to);
  const support=[];
  for (const {id} of others) {
    const r=plan.recipes.get(id);
    if (r.lanes!==Math.ceil(r.machines) || r.streams.some(s=>s.fluid)) return;
    const row=buildOrientedColumn({...scenarioRowPlan(plan,id),portDemand:{name:input.name,rate:input.rate}},id,0);
    for (let i=0;i<r.lanes;i++) support.push({id,row,column:i});
  }
  // Собираем единый шаблон, чтобы при отражении рука осталась между
  // теми же машинами, а выходы соседних рядов оказались рядом.
  const shifted=translateBlock({id:from,scene:right,bounds:{left:0,top:0}},4,0);
  const pairRow={
    entities:[...left.entities.map(e=>({...e,block:to})),...shifted.entities],
    ports:[...left.ports.map(p=>({...p,block:to})),...shifted.ports],
    lines:[...left.lines.map(l=>({...l,block:to})),...right.lines.map(l=>({...l,block:from}))]
  };
  for (let k=0;k<rows;k++) {
    const y=1-3*k;
    pairRow.entities.push({kind:"arm",name:arm.name,block:to,direct:true,resource:name,
      x:3,y,w:1,h:1,position:{x:3,y},direction:4,pickup:[4,y],
      drop:[3-arm.insert_position[1],y],rate,measured});
  }
  const pairBounds=blockBounds(pairRow.entities),unit=pairBounds.width;
  const bottom=blockBounds(left.entities).bottom;
  for (const gap of [0,2,4]) {
    const entities=[],ports=[],lines=[],blocks=[],warnings=[...left.warnings,...right.warnings];
    for (let i=0;i<columns;i++) {
      // Как в блоке рецепта, нумеруем справа налево.
      const mirrored=i%2===1;
      const x=(columns-1-i)*(unit+gap)+(mirrored?pairBounds.left+pairBounds.right:0);
      const row=columnGeometry(pairRow,i,x,mirrored,true);
      entities.push(...row.entities);
      ports.push(...row.ports);
      lines.push(...row.lines);
    }
    const width=columns*(unit+gap);
    for (const [i,{id,row,column}] of support.entries()) {
      const bounds=blockBounds(row.entities);
      // При одном поставщике на ряд сохраняем совпадение его выхода
      // со входом потребителя и после отражения.
      const output=support.length===columns && others.length===1 && columns>1 &&
        row.ports.find(p=>!p.input && p.name===input.name);
      const target=output && ports.find(p=>p.block===to && p.input && p.name===input.name && p.columns[0]===column);
      const mirror=!!target && column%2===1;
      const x=target?target.x-(mirror?-output.x:output.x):Math.floor(width*(i+.5)/support.length)-4;
      const scene=columnGeometry(row,column,x,mirror,true);
      const moved=translateBlock({id,scene,bounds:{left:0,top:bounds.top}},0,bottom+1+gap);
      entities.push(...moved.entities);
      ports.push(...moved.ports);
      lines.push(...scene.lines.map(l=>({...l,block:id})));
      warnings.push(...row.warnings);
    }
    for (const [id,r] of plan.recipes) {
      const bounds=blockBounds(entities.filter(e=>e.block===id));
      blocks.push({id,level:r.level,x:bounds.left,y:bounds.top,w:bounds.width,h:bounds.height});
    }
    const beacons=placeBeacons(plan,entities);
    if (!beacons) continue;
    entities.push(...beacons);
    const bounds=blockBounds(entities);
    const layout={entities,ports,lines,blocks,stage:3,beacons:beacons.length,
      width:bounds.width,height:bounds.height,count:entities.filter(e=>e.kind==="machine").length,
      packingOptions:{direct:true,pairedLines:true},
      warnings:[...new Set(warnings.filter(w=>!w.startsWith("Расчёт по игровым замерам")))]};
    setInserterResearchWarning(layout);
    layout.errors=validateScene(layout,plan);
    yield layout;
  }
}
