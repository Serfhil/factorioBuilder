"use strict";

// Вторая ветвь входит сбоку. Первая приходит прямо от рук соседнего
// ряда на своей полосе, поэтому перед стыком ей не нужен поворот.
function throughInputRow(plan,row,feed,name,side) {
  const {join,ports}=feed;
  const flip=join.laneItems[side]!==name;
  const entries=row.ports.map((p,i)=>{
    const line=row.lines[i];
    if (!ports.includes(p)) return {port:p,line};
    if (p.name===name) {
      const lanes={...emptyLanes(),[side]:line.rate};
      return {port:{...p,x:join.x,y:join.y+1},line:{...line,lanes}};
    }
    return {port:{...p,x:join.x+(side==="left"?1:-1)},line};
  });
  const entities=[];
  for (const e of row.entities) {
    if (isTerminal(e) || e.kind==="loader") continue;
    const branch=e.sideLoad && ports.find(p=>p.x===e.x && p.y===e.y);
    if (branch) {
      const {port:{x,y},line}=entries[row.ports.indexOf(branch)];
      const axial=line.name===name;
      entities.push({...e,x,y,position:{x,y},lanes:line.lanes,direction:axial?0:x<join.x?4:12,
        sideLoad:axial?undefined:x<join.x?"left":"right"});
    } else if (flip && e.laneItems && e.laneItems[side]===join.laneItems[side] &&
        Object.values(e.laneItems).includes(name)) {
      entities.push({...e,laneItems:swapBeltLanes(e.laneItems),lanes:swapBeltLanes(e.lanes)});
    } else if (flip && e.pickupItems && Object.values(e.pickupItems).includes(name)) {
      entities.push({...e,pickupItems:swapBeltLanes(e.pickupItems),pickupRates:swapBeltLanes(e.pickupRates)});
    } else entities.push(e);
  }
  const result={...row,entities,ports:entries.map(e=>e.port),lines:entries.map(e=>e.line)};
  attachTestEndpoints(plan,result.ports,(name,kind,x,y,props)=>
    entities.push({name,kind,x,y,w:1,h:1,position:{x,y},...props}));
  const {width,height}=blockBounds(entities);
  return {...result,width,height,errors:validateScene(result,plan)};
}

function* throughRowBlocks(plan,blocks,rows,pair,limit) {
  const {from,to}=pair;
  const upper=rows.get(to),lower=rows.get(from);
  if (!upper || !lower) return;
  const axes=rowAxes(blocks.get(to)),offsets=axes.map(x=>axes[0]-x);
  if (axes.length*upper.count!==blocks.get(to).count || axes.length*lower.count!==blocks.get(from).count) return;
  const center=s=>s.entities.find(e=>e.kind==="machine").position.x;
  const outputs=lower.ports.filter(p=>!p.input && !p.fluid);
  for (const feed of doubleMixFeeds(upper)) {
    const input=feed.ports.find(p=>outputs.some(q=>q.name===p.name));
    if (!input) continue;
    const {name}=input,required=upper.lines[upper.ports.indexOf(input)].rate;
    const target=feed.join.x-center(upper);
    const seen=new Set();
    for (const row of [lower,...scenarioRows(plan,from,limit)]) {
      const i=row.ports.findIndex(p=>!p.input && p.name===name);
      if (i<0 || row.errors.length || row.count!==lower.count) continue;
      const dx=row.ports[i].x-center(row);
      if (Math.abs(dx)!==Math.abs(target)) continue;
      const reverse=dx!==target;
      const lanes=reverse?swapBeltLanes(row.lines[i].lanes):row.lines[i].lanes;
      const side=beltSides.find(s=>sameFlowRate(lanes[s],required));
      if (!side || !sameFlowRate(row.lines[i].rate,required)) continue;
      const key=layoutKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      const through=throughInputRow(plan,upper,feed,name,side);
      if (through.errors.length) continue;
      try {
        const source=buildOrientedBlock(plan,from,row.direction,offsets,row,reverse);
        const consumer=buildOrientedBlock(plan,to,upper.direction,offsets,through);
        if (source.errors.length || consumer.errors.length) continue;
        // Оставляем отдельные выходы и входы только для сквозного потока.
        // Остальные материалы по-прежнему можно собрать на общих линиях.
        const local={...plan,preserveRowSpacing:true,throughResource:name};
        const compact=(id,scene)=>{
          const block=compactRecipeBlock(local,id,scene);
          const ports=s=>s.ports.filter(p=>p.name===name).map(p=>p.x).sort((a,b)=>a-b);
          return matchesRowOffsets(block,offsets) && JSON.stringify(ports(block))===JSON.stringify(ports(scene))?block:scene;
        };
        yield {source:compact(from,source),consumer:compact(to,consumer),name,row,through};
      } catch (error) {
        if (!(error instanceof RowGeometryConflict)) throw error;
      }
    }
  }
}
