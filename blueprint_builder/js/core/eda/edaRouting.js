"use strict";

// При плотной подаче в зеркальные ряды две ленты каждого ресурса
// должны начинаться рядом. Ищем положение групп одновременно с путями.
function* edaInputChannels(plan,layout) {
  if (layout.blocks.length!==1 || layout.reservations?.length || layout.backbone ||
      layout.ports.some(p=>p.fluid || portOutward(p)!==(p.input?8:0))) return;
  const inputs=layout.ports.filter(p=>p.input),outputs=layout.ports.filter(p=>!p.input);
  const names=new Set(inputs.map(p=>p.name));
  if (!names.size || inputs.length===names.size || outputs.some(p=>names.has(p.name)) ||
      inputs.some(p=>inputs.filter(q=>q.name===p.name).length>2)) return;
  // В тесном канале оставляем ряд для входных разделителей. Общий
  // торцевой выход освобождает место без переноса машин или рук.
  const joined=joinEdaEndOutputs(plan,layout,outputs);
  if (joined) yield* fitEdaChannel(plan,joined,inputs,true);
  yield* fitEdaChannel(plan,layout,inputs,false);
}

function* fitEdaChannel(plan,layout,inputs,joined) {
  const bounds=blockBounds(layout.entities);
  const machines=layout.entities.reduce((sum,e)=>sum+(e.kind==="machine"?e.w*e.h:0),0);
  const top=bounds.top-(joined?2:3),maxBottom=top+Math.floor(machines*20/bounds.width)-1-Number(joined);
  const depth=Math.min(inputs.length+2,maxBottom-bounds.bottom-2);
  if (depth<2 || inputs.length>bounds.width) return;
  const belt=plan.equipment("belt")[0],tiles=indexTiles(layout.entities);
  const underBelt=belt.family?.find(n=>plan.entities[n]?.category==="underground-belt");
  const requests=inputs.map(p=>({name:p.name,finish:{x:p.x,y:p.y+1}}));
  // Сначала совмещаем хотя бы один ввод группы с его портом. После
  // установки окончаний повторяем проверку с реальными препятствиями.
  for (let h=depth;h>=Math.max(2,depth-2);h--) {
    const channel={positions:new Map(),top,bottom:bounds.bottom+2+h,left:bounds.left,right:bounds.right};
    if (!routeEdaChannel(requests,channel,{belt,plan,tiles,underBelt,tunnels:new Set()})) continue;
    try {
      const result=routePackedFactory(plan,layout,false,undefined,{channel,margin:0});
      if (result.errors.length) continue;
      result.edaRouting={gap:0,iteration:depth-h,history:0};
      workingStages.set(result,layout);
      yield result;
      return;
    } catch(e) {
      if (!(e instanceof FactoryRouteConflict)) throw e;
    }
  }
}

// Канал пересекает параллельные вертикали на одном поперечном участке.
// Поиск выбирает уровень поворота и типы переходов совместно для всех
// линий. Захватываются тайлы устьев и подземные отрезки по каждой оси.
function routeEdaChannel(queue,channel,context) {
  const {belt,underBelt,plan,tiles,tunnels,add}=context;
  const reach=plan.entities[underBelt]?.max_distance || 0;
  function options(edge) {
    const a=edge.start,b=edge.finish,result=[];
    if (a.y<b.y) return result;
    const dx=Math.sign(b.x-a.x);
    const row=(x,y,d)=>({x,y,direction:d});
    for (let turn=a.y;turn>=b.y;turn--) {
      const parts=[[],[],[]];
      for (let y=a.y;y>turn;y--) parts[0].push(row(a.x,y,0));
      for (let x=a.x;x!==b.x;x+=dx) parts[1].push(row(x,turn,dx>0?4:12));
      for (let y=turn;y>=b.y;y--) parts[2].push(row(b.x,y,0));
      if (!dx) parts.splice(0,3,parts.flat());
      const variants=parts.map((path,i)=>{
        const choices=[path];
        const first=i===0?0:1,last=path.length-1;
        if (last-first>=2 && reach>=2) {
          const span=Math.min(last-first,reach);
          for(let j=first;j+span<=last;j++){
            const a=path[j],b=path[j+span];
            choices.unshift([...path.slice(0,j),{...a,pair:[b.x,b.y],type:"input"},
              {...b,pair:[a.x,a.y],type:"output"},...path.slice(j+span+1)]);
          }
          if (last-first>reach+2) for (let j=first+2;j<=first+reach && j+3<=last;j++) {
            if (last-j-1>reach) continue;
            const a=path[first],b=path[j],c=path[j+1],d=path[last];
            choices.unshift([...path.slice(0,first),{...a,pair:[b.x,b.y],type:"input"},
              {...b,pair:[a.x,a.y],type:"output"},{...c,pair:[d.x,d.y],type:"input"},
              {...d,pair:[c.x,c.y],type:"output"}]);
          }
        }
        return choices;
      });
      function join(i,path) {
        if (i<variants.length) {
          for (const part of variants[i]) join(i+1,path.concat(part));
          return;
        }
        const keys=[];
        for (const p of path) {
          const k=routeKey(p.x,p.y);
          if (tiles.has(k) || p.x<channel.left || p.x>channel.right) return;
          keys.push(k);
          if (p.type!=="input") continue;
          const [dx,dy]=routeDirs[p.direction/4];
          for (let x=p.x,y=p.y;;x+=dx,y+=dy) {
            const key=[underBelt,!!dx,x,y].join();
            if (tunnels.has(key)) return;
            keys.push(key);
            if (x===p.pair[0] && y===p.pair[1]) break;
          }
        }
        result.push({path,keys});
      }
      join(0,[]);
      if (!dx) break;
    }
    return result;
  }
  const taken=new Set(),chosen=new Map();
  if (!add) {
    const inputs=queue.filter(e=>!e.from);
    const banks=new Map();
    for (const e of inputs) {
      if (!banks.has(e.name)) banks.set(e.name,[]);
      banks.get(e.name).push(e);
    }
    // Наименьший из свободных проходов определяет, какой ввод
    // распределять следующим. Для ускорения сравниваем маски занятости.
    const bits=new Map();
    const mask=key=>{
      if (!bits.has(key)) bits.set(key,1n<<BigInt(bits.size));
      return bits.get(key);
    };
    const goals=inputs.reduce((v,e)=>v|mask(routeKey(e.finish.x,e.finish.y)),0n);
    const positions=[];
    for (const [name,bank] of banks) {
      bank.sort((a,b)=>a.finish.x-b.finish.x);
      const list=[];
      for(let x=channel.left;x+bank.length-1<=channel.right;x++) {
        const shift=Math.min(...bank.map((e,i)=>Math.abs(e.finish.x-x-i)));
        if (shift) continue;
        const sets=bank.map((e,i)=>{
          const own=mask(routeKey(e.finish.x,e.finish.y));
          const start={x:x+i,y:channel.bottom-2};
          const choices=[];
          for (const o of options({start,finish:e.finish})) {
            const occupied=o.keys.reduce((m,k)=>m|mask(k),0n);
            if ((occupied&goals)!==own) continue;
            choices.push(occupied);
          }
          return choices;
        });
        function pair(i,occupied) {
          if (i===sets.length) {
            list.push({x,occupied});
            return;
          }
          for (const used of sets[i]) if (!(used&occupied)) pair(i+1,occupied|used);
        }
        pair(0,0n);
      }
      positions.push({name,list});
    }
    let steps=20000;
    function assign(todo) {
      if (!todo.length) return true;
      const [b,...rest]=todo.sort((a,b)=>a.list.length-b.list.length);
      for (const branch of b.list) {
        if (--steps<0) return false;
        const next=[];
        for (const q of rest) {
          const list=q.list.filter(o=>!(o.occupied&branch.occupied));
          if (!list.length) break;
          next.push({name:q.name,list});
        }
        if (next.length===rest.length && assign(next)) {
          channel.positions.set(b.name,branch.x);
          return true;
        }
      }
      return false;
    }
    if (!assign(positions)) return false;
    return true;
  }
  let budget=3000;
  function search(todo) {
    if (!todo.length) return true;
    if (--budget<=0) return false;
    const [next,...rest]=todo.sort((a,b)=>a.options.length-b.options.length);
    for (const o of next.options) {
      for (const k of o.keys) taken.add(k);
      const reduced=rest.map(r=>({edge:r.edge,options:r.options.filter(v=>!v.keys.some(k=>taken.has(k)))}));
      if (reduced.every(r=>r.options.length) && search(reduced)) {
        chosen.set(next.edge,o);
        return true;
      }
      for (const k of o.keys) taken.delete(k);
      if (budget<=0) break;
    }
    return false;
  }
  if (!search(queue.map(edge=>({edge,options:options(edge)}))))
    throw new FactoryRouteConflict("Нет совместной разводки параллельных портов.",[]);
  for (const [edge,{path}] of chosen) {
    edge.path=path.map(p=>[p.x,p.y]);
    for (const {x,y,...segment} of path)
      add(segment.pair?underBelt:belt.name,segment.pair?"beltTunnel":"belt",x,y,
        {...segment,resource:edge.name,lanes:edge.lanes,laneLimit:belt.speed*240});
  }
}
