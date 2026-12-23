"use strict";

// Ветви и циклы не должны требовать двух блоков на одном месте.
// Из нескольких поставщиков сначала пробуем ближайший по уровню.
function matchingRowPairs(plan) {
  const recipes=[...plan.recipes.values()];
  const count=r=>Math.min(r.lanes,Math.ceil(r.machines));
  const pairs=[];
  for (const to of recipes) for (const from of recipes) {
    if (from.level>=to.level || count(from)!==count(to)) continue;
    if (from.streams.some(p=>!p.input && to.streams.some(q=>q.input &&
        q.name===p.name && !!q.fluid===!!p.fluid)))
      pairs.push({from:from.recipe,to:to.recipe,distance:to.level-from.level});
  }
  return pairs.sort((a,b)=>a.distance-b.distance);
}

function rowAxes(scene) {
  const axes=new Map();
  for (const e of scene.entities) if (e.kind==="machine") {
    if (axes.has(e.column) && axes.get(e.column)!==e.position.x) return [];
    axes.set(e.column,e.position.x);
  }
  return [...axes.values()].sort((a,b)=>b-a);
}

function matchesRowOffsets(scene,offsets) {
  const axes=rowAxes(scene);
  return axes.length===offsets.length && axes.every((x,i)=>axes[0]-x===offsets[i]);
}

const alignedBlocks=new WeakMap();
const alignedRows=new WeakMap();

function* alignedRowLayouts({plan,previous,rows,beaconGap,network,limit=2}) {
  const choices=new Map(previous.map(b=>[b.id,b.scene]));
  const templates=new Map(rows?.map(b=>[b.id,b.scene]));
  const pairs=[],above=new Map(),below=new Set();
  for (const {from,to} of matchingRowPairs(plan)) {
    if (above.has(from) || below.has(to)) continue;
    above.set(from,to);
    below.add(to);
  }
  for (const start of above.keys()) {
    if (below.has(start)) continue;
    const chain=[];
    for (let id=start;id;id=above.get(id)) chain.push(id);
    const axes=chain.map(id=>rowAxes(choices.get(id)));
    const n=axes[0].length;
    if (!n || axes.some(a=>a.length!==n || !Number.isInteger(a[0]-axes[0][0]))) continue;
    // Соседние зеркальные ряды могут иметь разный шаг даже в одном
    // блоке. Расширяем только те промежутки, где соседу тесно.
    const offsets=[0];
    for (let i=1;i<n;i++)
      offsets.push(offsets[i-1]+Math.max(...axes.map(a=>a[i-1]-a[i])));
    const replacements=new Map();
    for (const id of chain) {
      let scene=choices.get(id);
      if (!matchesRowOffsets(scene,offsets)) {
        const row=templates.get(id);
        if (!row) break;
        try {scene=buildOrientedBlock(plan,id,row.direction,offsets,row)}
        catch (error) {
          if (!(error instanceof RowGeometryConflict)) throw error;
          break;
        }
        if (scene.errors.length || !matchesRowOffsets(scene,offsets)) break;
        if (beaconGap && plan.eda && plan.policy.compactBlocks) {
          const compact=compactRecipeBlock({...plan,preserveRowSpacing:true},id,scene);
          if (matchesRowOffsets(compact,offsets)) scene=compact;
        }
      }
      replacements.set(id,scene);
    }
    if (replacements.size!==chain.length) continue;
    for (const [id,scene] of replacements) {
      choices.set(id,scene);
      if (above.has(id)) pairs.push({from:id,to:above.get(id)});
    }
  }
  if (!pairs.length) return;
  const options={alignRows:pairs,alignPorts:true,commonInputs:true,
    placement:beaconGap && scenarioEnabled(plan,"network")?(network || planFactoryNetwork(plan)).placement:undefined};
  const snapshot=blocks=>previous.map(({id})=>({id,scene:blocks.get(id)}));
  const layout=buildFactoryLayout(plan,choices,options);
  alignedBlocks.set(layout,snapshot(choices));
  yield layout;
  for (const pair of pairs) {
    const {from,to}=pair;
    for (const {source,consumer,name,row,through} of throughRowBlocks(plan,choices,templates,pair,limit)) {
      const blocks=new Map(choices).set(from,source).set(to,consumer);
      const direct=buildFactoryLayout(plan,blocks,{...options,throughBelts:[{from,to,name}]});
      alignedBlocks.set(direct,snapshot(blocks));
      alignedRows.set(direct,new Map([[from,row],[to,through]]));
      yield direct;
    }
  }
}
