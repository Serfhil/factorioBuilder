"use strict";

// Сравниваем дешёвые геометрические оценки до дорогостоящей трассировки.
// Прямые передачи фиксируют участвующие блоки в общей системе координат.
function placementMoves(plan,layout,routed,local=false) {
  const entries=workingBlocks(layout),tiles=indexTiles(layout.entities),fixed=new Set();
  for (const {from,to} of layout.packingOptions?.alignRows || []) {
    fixed.add(from);
    fixed.add(to);
  }
  for (const e of layout.entities) if (e.direct)
    for (const point of [e.pickup,e.drop]) fixed.add(tiles.get(tileKey(point)).block);
  const moves=[],seen=new Set();
  for (const entry of entries) {
    if (fixed.has(entry.id)) continue;
    const rest=entries.filter(e=>e!==entry);
    const bounds=blockBounds(rest.flatMap(e=>e.scene.entities));
    const others=rest.flatMap(e=>e.scene.ports);
    const {left,top}=entry.bounds;
    const links=routed.routes.filter(r=>r.from && r.to && (r.from===entry.id)!==(r.to===entry.id));
    for (const turn of local || !scenarioEnabled(plan,"rotate")?[0]:[0,90,180,270]) {
      let scene=entry.scene;
      if (turn) {
        try {scene=rotateRecipeBlock(scene,plan,turn)}
        catch (error) {
          if (error.message.startsWith("Прототип не допускает поворот")) continue;
          throw error;
        }
      }
      const b=blockBounds(scene.entities),w=b.width,h=b.height;
      const moving={...entry,scene,bounds:b};
      const ports=scene.ports.map(p=>({...p,x:p.x-b.left,y:p.y-b.top,
        peers:others.filter(q=>q.name===p.name && q.input!==p.input && !!q.fluid===!!p.fluid)}));
      function offer(x,y) {
        const key=[entry.id,turn,x,y].join();
        if ((!turn && x===left && y===top) || seen.has(key)) return;
        seen.add(key);
        if (rest.some(({bounds:q})=>x<=q.right && x+w>q.left && y<=q.bottom && y+h>q.top)) return;
        const minX=Math.min(bounds.left,x),maxX=Math.max(bounds.right,x+w-1);
        let minY=Math.min(bounds.top,y),maxY=Math.max(bounds.bottom,y+h-1);
        let distance=0;
        for (const p of ports) {
          const [dx,dy]=routeDirs[portOutward(p)/4],a=x+p.x+dx,c=y+p.y+dy;
          if (rest.some(({bounds:q})=>a>=q.left && a<=q.right && c>=q.top && c<=q.bottom)) return;
          if (p.peers.length) distance+=Math.min(...p.peers.map(q=>Math.abs(a-q.x)+Math.abs(c-q.y)));
          else distance+=p.input?maxY-c:c-minY;
        }
        if (local) for (const r of links) {
          const [a,c]=r.from===entry.id?[r.fromPort,r.toPort]:[r.toPort,r.fromPort];
          distance+=Math.abs(a.x+x-left-c.x)+Math.abs(a.y+y-top-c.y);
        }
        const area=(maxX-minX+1)*(maxY-minY+1);
        moves.push({moving,x,y,turn,area,score:area+distance,local});
      }
      if (local) {
        for (const step of [1,2,3,4]) for (const [dx,dy] of routeDirs) offer(left+dx*step,top+dy*step);
      } else for (const {bounds:q} of rest) {
        for (const gap of [1,2,0,3]) {
          for (const x of [left,q.left,q.right-w+1,Math.floor((q.left+q.right-w+1)/2)]) {
            offer(x,q.top-h-gap);offer(x,q.bottom+1+gap);
          }
          for (const y of [top,q.top,q.bottom-h+1,Math.floor((q.top+q.bottom-h+1)/2)]) {
            offer(q.left-w-gap,y);offer(q.right+1+gap,y);
          }
        }
      }
    }
  }
  return moves.sort((a,b)=>a.score-b.score || a.area-b.area);
}

function applyPlacement(plan,layout,{moving,x,y,turn,local}) {
  const moved=translateBlock(moving,x,y),id=moving.id;
  const entities=layout.entities.filter(e=>e.block!==id && e.kind!=="beacon").map(e=>({...e})).concat(moved.entities);
  const beacons=placeBeacons(plan,entities);
  if (!beacons) return;
  entities.push(...beacons);
  let index=0;
  const ports=layout.ports.map(p=>p.block===id?moved.ports[index++]:{...p});
  const lines=layout.lines.map(l=>({...l}));
  const {width,height}=blockBounds(entities);
  const blocks=layout.blocks.map(b=>b.id===id?{...b,x,y,w:moving.bounds.width,h:moving.bounds.height}:b);
  const moves=[...(layout.moves || []),{id,x,y,turn,local}];
  return {...layout,entities,ports,lines,blocks,moves,width,height,beacons:beacons.length};
}

function reroutePlacement(plan,layout,original) {
  if (!layout || validateScene(layout,plan).length) return;
  let routed,scene;
  try {
    const options={...layout,shareBelts:original.stages[3].shareBelts};
    for (const alternate of [!!layout.packingOptions?.direct,!layout.packingOptions?.direct]) {
      try {
        routed=routePackedFactory(plan,options,alternate);
        if (!routed.errors.length) break;
      } catch(error) {
        if (!(error instanceof FactoryRouteConflict) && !error.message.startsWith("Пересечение трассы")) throw error;
      }
    }
    if (!routed) return;
    if (routed.errors.length) return;
    if (plan.eda) routed=consolidateEdaTerminals(plan,routed);
    const power=original.choices[4];
    scene=power?placeFactoryPower(plan,routed,power.id==="branches"?{connect:nearestPowerWires}:power.id==="adaptive-grid"?{selectGrid:adaptivePowerGrid}:{}):routed;
  } catch(error) {
    if (error.message.startsWith("В габаритах чертежа не найдена") ||
        error.message==="Не удалось связать все зоны питания." || error.message==="Исчерпан лимит перебора сеток опор.") return;
    throw error;
  }
  if (scene.errors.length) return;
  const compact=compactFactoryScene(scene,plan);
  const final={...compact.scene,scenarioFinal:true};
  if (validateFinalScene(final,plan).length) return;
  const stages=[...original.stages.slice(0,2),layout,routed];
  if (original.choices[4]) stages.push(scene);
  return {...original,stages,scene:final,metrics:scenarioMetrics(final,plan),removed:compact.removed};
}

// Оставляем разные ориентации и габариты даже при большом числе
// равноценных сдвигов вдоль одной стороны.
function optimizePlacement(plan,original,budget) {
  let best=original;
  const tested=new Set();
  for (const local of [false,true]) {
    const base=best,layout=base.stages[2];
    const moves=placementMoves(plan,layout,base.stages[3],local);
    const groups=new Set(),priority=[],other=[];
    for (const move of moves) {
      const key=JSON.stringify([move.moving.id,move.turn,move.area]);
      (groups.has(key)?other:priority).push(move);
      groups.add(key);
    }
    let remaining=budget;
    for (const move of [...priority,...other]) {
      const key=JSON.stringify([layout.moves,move.moving.id,move.turn,move.x,move.y]);
      if (tested.has(key)) continue;
      tested.add(key);
      const trial=reroutePlacement(plan,applyPlacement(plan,layout,move),base);
      if (trial && compareScenarioMetrics(trial.metrics,best.metrics,plan)<0) best=trial;
      if (--remaining===0) break;
    }
  }
  if (best===original) return null;
  const choices=best.choices.map(c=>c.step===3?{...c,parameters:{...c.parameters,moves:best.stages[2].moves}}:c);
  return {...best,choices};
}
