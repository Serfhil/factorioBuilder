"use strict";

// Новое размещение заменяет предыдущую геометрию. При повторном
// конфликте одного ресурса защищаем подход к его следующей ветви.
function* gridRoutes({plan,previous,limit}) {
  const working=workingLayout(previous,plan);
  let last;
  for (let pass=0;pass<Math.min(limit,4);pass++) {
    const gap=12+4*pass;
    const layout=working.packingOptions?.alignRows?repackWorkingLayout(plan,working,gap):
      junctionGrid(plan,working,6+4*(pass%2),gap);
    if (!layout || mandatoryStripArea(layout)>20*layout.entities.reduce((n,e)=>
      n+(e.kind==="machine"?e.w*e.h:0),0)) continue;
    const priority=new Map();
    let guard=false;
    // Отдельные повторы для подходов к портам, лент и труб.
    for (let iteration=0;iteration<=Math.min(limit+1,4);iteration++) {
      const state={remote:true,grid:true,guard,localFirst:true,margin:7,pipeAccess:2,priority};
      const trial={...plan,routingBudget:{remaining:10000*limit}};
      try {
        const routed=routePackedFactory(trial,layout,false,undefined,state);
        if (routed.errors.length) {last=new FactoryRouteConflict(routed.errors[0],[]);break}
        routed.edaRouting={gap,iteration};
        workingStages.set(routed,layout);
        yield routed;
        return;
      } catch (error) {
        if (!(error instanceof FactoryRouteConflict) && trial.routingBudget.remaining>=0) throw error;
        last=error;
        if (!state.failed) break;
        if (priority.has(state.failed)) {
          if (guard) break;
          guard=true;
        }
        priority.set(state.failed,iteration+1);
      }
    }
  }
  if (last) throw last;
}

// У подземной трубы открыт только торец. Два устья разных сетей
// могут стоять рядом, если обращены к своим продолжениям. Ближайшее
// ответвление ищем от всей уже соединённой сети.
function channelPipePath(sources,goal,tiles,tunnels,open,space,reach) {
  if (!reach) return;
  const distances=new Map(),buckets=new Map(),targets=[...goal];
  let pending=0,score=Infinity;
  function enqueue(node,cost) {
    const {x,y,jump}=node,key=[x,y,jump].join();
    if ((distances.get(key)??Infinity)<=cost) return;
    distances.set(key,cost);
    const weight=cost+2*targets.reduce((d,p)=>Math.min(d,Math.abs(p.x-x)+Math.abs(p.y-y)),Infinity);
    if (!buckets.has(weight)) buckets.set(weight,[]);
    buckets.get(weight).push({...node,key,cost});
    score=Math.min(score,weight);pending++;
  }
  function used(node,x,y) {
    for (let q=node;q;q=q.prev) if (x===q.x && y===q.y) return true;
    return false;
  }
  for (const source of sources) enqueue(source,0);
  let budget=8000;
  while (pending && budget>0) {
    const list=buckets.get(score);
    if (!list?.length) {score++;continue}
    const node=list.pop();
    pending--;
    if (distances.get(node.key)!==node.cost) continue;
    budget--;
    const origin=tiles.get(routeKey(node.x,node.y));
    for (const [i,[dx,dy]] of routeDirs.entries()) {
      if (node.jump!==undefined && node.jump!==i || origin?.kind==="underground" && origin.direction!==4*i) continue;
      const x=node.x+dx,y=node.y+dy,at=tiles.get(routeKey(x,y));
      if (goal.has(at) && (at.kind!=="underground" || at.direction===oppositeDirection(i*4))) return node;
      if (!space(x,y) || used(node,x,y)) continue;
      const next={x,y,prev:node};
      if (open(x,y)) enqueue(next,node.cost+2);
      if (tunnels.has([!!dx,x,y].join()) || tunnels.has([!!dx,x+dx,y+dy].join())) continue;
      for (let span=2;span<=reach;span++) {
        const bx=x+dx*span,by=y+dy*span;
        if (tunnels.has([!!dx,bx,by].join())) break;
        if (!space(bx,by) || used(node,bx,by)) continue;
        const beyond=tiles.get(routeKey(bx+dx,by+dy));
        if (beyond && !goal.has(beyond)) continue;
        enqueue({x:bx,y:by,prev:next,jump:i},node.cost+span+3);
      }
    }
  }
}

// В большом графе один уровень может содержать почти всю фабрику.
// Ограничиваем длину рядов по суммарной площади рабочих блоков.
function junctionGrid(plan,working,gapX,gapY) {
  const entries=workingBlocks(working);
  const area=entries.reduce((n,e)=>n+(e.bounds.width+gapX)*(e.bounds.height+gapY),0);
  const span=Math.ceil(Math.sqrt(area*1.7));
  const entities=[],ports=[],lines=[],blocks=[];
  let x=0,y=0,height=0;
  for (const e of entries) {
    const {width:w,height:h}=e.bounds;
    if (x && x+w>span) {x=0;y-=height+gapY;height=0}
    const moved=translateBlock(e,x,y-h);
    blocks.push({id:e.id,level:e.level,x,y:y-h,w,h});
    entities.push(...moved.entities);ports.push(...moved.ports);lines.push(...e.scene.lines);
    x+=w+gapX;
    height=Math.max(height,h);
  }
  const beacons=placeBeacons(plan,entities);
  if (!beacons) return;
  entities.push(...beacons);
  const {width,height:total}=blockBounds(entities);
  return {...working,entities,ports,lines,blocks,beacons:beacons.length,width,height:total,
    reservations:[],backbone:undefined,packingOptions:{gapX,gapY}};
}

// Освобождаем соседние порты. Каскад разделителей занимает ступени
// в проходе, до него ведёт одна лента с суммарным потоком всех ветвей.
function remoteJunctions(ports,{free,reserve,add,splitter}) {
  const trunks=[];
  const ordered=ports.filter(p=>!p.fluid).sort((a,b)=>b.edges.length-a.edges.length);
  for (const p of ordered) {
    const [dx,dy]=routeDirs[portOutward(p)/4],dir=(portOutward(p)/4+(p.input?2:0))%4;
    const end=p.input?"finish":"start",other=p.input?"start":"finish";
    const n=p.edges.length;
    const socket=(e,side,x,y,sign)=>{
      e[side+"Anchor"]={x,y};
      e[side+"Dir"]=dir;
      e[side]={x:x+sign*dx,y:y+sign*dy};
      reserve(e[side].x,e[side].y);
    };
    if (n===1) {socket(p.edges[0],end,p.x,p.y,1);continue}
    if (!splitter || !n) throw new FactoryRouteConflict("Нет разделителя для "+p.name,[p.block]);
    const candidates=[];
    for (let distance=2;distance<=12;distance++) for (let shift=-9;shift<=9;shift++) {
      if (shift && distance<4) continue;
      for (const sign of [-1,1]) {
        const at=(i,j)=>[p.x+dx*(distance+j)-dy*(shift+i*sign),p.y+dy*(distance+j)+dx*(shift+i*sign)];
        const cells=[at(0,-1)];
        for (let i=0;i<n-1;i++) cells.push(at(i,i),at(i+1,i),at(i,i+1),at(i+1,i-1));
        cells.push(at(n-1,n-1));
        if (!cells.every(([x,y])=>free(x,y))) continue;
        let score=distance+Math.abs(shift)+Number(!!shift)*2;
        for (let i=0;i<n;i++) for(let d=1;d<=2;d++)
          if(!free(...at(i,Math.min(i+1,n-1)+d))) score+=5;
        candidates.push({score,at,cells});
      }
    }
    candidates.sort((a,b)=>a.score-b.score);
    if (!candidates.length) throw new FactoryRouteConflict("Для выносной развилки нет прохода: "+p.name,[p.block]);
    const {at,cells}=candidates[0];
    for (const [x,y] of cells) reserve(x,y);
    const lanes=emptyLanes();
    for (const e of p.edges) for (const side of beltSides) lanes[side]+=e.lanes[side];
    const trunk={name:p.name,lanes,rate:p.line.rate};
    socket(trunk,end,p.x,p.y,1);
    socket(trunk,other,...at(0,0),-1);
    trunks.push(trunk);
    for (let i=0;i<n-1;i++) {
      const [x,y]=at(i,i),[u,v]=at(i+1,i);
      const [fx,fy]=routeDirs[dir];
      const side=(x-u)*(-fy)+(y-v)*fx<0?"left":"right";
      const edge=p.edges[i];
      const priority=p.edges.some(e=>!e.from || !e.to) || edge.from?.level===edge.to?.level ?
        {[p.input?"input_priority":"output_priority"]:side}:{};
      add(splitter,"splitter",Math.min(x,u),Math.min(y,v),{resource:p.name,direction:dir*4,
        w:dx?1:2,h:dx?2:1,...priority});
      socket(edge,end,x,y,1);
      if (i===n-2) socket(p.edges[i+1],end,u,v,1);
    }
  }
  return trunks;
}
