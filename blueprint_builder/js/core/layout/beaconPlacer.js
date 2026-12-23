"use strict";

function beaconResponsive(plan,machine) {
  const proto=plan.entities[machine.name];
  return (proto?.effect_receiver?.uses_beacon_effects ?? proto?.usesBeacons)!==false;
}

function beaconRequest(plan,machine) {
  const request=plan.recipes.get(machine.recipe)?.equipment?.beacon;
  if (!request || request.count===0) return null;
  return request;
}

function beaconCovers(beacon,machine) {
  const r=beacon.radius;
  return beacon.x-r<machine.x+machine.w && machine.x<beacon.x+beacon.w+r &&
    beacon.y-r<machine.y+machine.h && machine.y<beacon.y+beacon.h+r;
}

function beaconSignature(request) {
  return JSON.stringify([request.name,[...(request.modules || [])].sort()]);
}

function placeBeacons(plan,entities,reservations=[]) {
  const machines=entities.filter(e=>e.kind==="machine" && beaconResponsive(plan,e));
  const requests=machines.map(m=>beaconRequest(plan,m));
  const groups=new Map(), signatures=requests.map(r=>r && beaconSignature(r));
  const deficits=requests.map(r=>requestedBeacons(r,plan));
  const bits=machines.map((_,i)=>1n<<BigInt(i));
  let needed=0n;
  for (const [i,r] of requests.entries()) if (r) {
    groups.set(signatures[i],r);
    needed|=bits[i];
  }
  if (!needed) {
    for (const machine of machines) machine.beaconCount=0;
    return [];
  }
  const bounds=blockBounds(entities),occupied=new Map();
  for (const e of entities) for (let y=e.y;y<e.y+e.h;y++) {
    if (!occupied.has(y)) occupied.set(y,new Set());
    const row=occupied.get(y);
    for (let x=e.x;x<e.x+e.w;x++) row.add(x);
  }
  function blocked(x,y,w,h) {
    for (let yy=y;yy<y+h;yy++) {
      const row=occupied.get(yy);
      if (row) for (let xx=x;xx<x+w;xx++) if (row.has(xx)) return true;
    }
    return false;
  }
  const sets=new Map();
  for (const [signature,r] of groups) {
    const proto=plan.entities[r.name];
    const w=proto?.size?.w,h=proto?.size?.h,radius=proto?.supply_distance;
    if (![w,h].every(v=>Number.isInteger(v) && v>0) || !(Number.isFinite(radius) && radius>=0))
      throw Error("Нет габаритов или дальности маяка "+r.name);
    // Для каждой горизонтали один раз отбираем достижимые по вертикали
    // машины. Порядок обхода позиций, машин и равных вариантов сохраняется.
    const rows=new Map();
    let covered=0n;
    for (const [i,m] of machines.entries()) {
      if (signatures[i]!==signature) continue;
      for (let y=Math.floor(m.y-h-radius)+1;y<m.y+m.h+radius;y++) {
        if (!rows.has(y)) {
          const targets=[];
          for (const [j,t] of machines.entries())
            if (y-radius<t.y+t.h && t.y<y+h+radius) targets.push(j);
          rows.set(y,{targets,visited:new Set()});
        }
        const {targets,visited}=rows.get(y);
        for (let x=Math.floor(m.x-w-radius)+1;x<m.x+m.w+radius;x++) {
          if (visited.has(x)) continue;
          visited.add(x);
          if (blocked(x,y,w,h)) continue;
          const hits=[];
          let mask=0n,valid=true;
          for (const j of targets) {
            const t=machines[j];
            if (x-radius>=t.x+t.w || t.x>=x+w+radius) continue;
            if (signatures[j]!==signature) {valid=false;break}
            hits.push(j); mask|=bits[j];
          }
          if (!valid) continue;
          const e={kind:"beacon",name:r.name,x,y,w,h,radius,direction:0,
            position:{x:x+(w-1)/2,y:y+(h-1)/2},modules:[...(r.modules || [])]};
          if (overlapsReservation(e,reservations)) continue;
          covered|=mask;
          const area=(Math.max(bounds.right+1,x+w)-Math.min(bounds.left,x))*
            (Math.max(bounds.bottom+1,y+h)-Math.min(bounds.top,y));
          const recipes=new Set(hits.map(j=>machines[j].recipe)).size;
          const distance=hits.reduce((sum,j)=>sum+Math.abs(e.position.x-machines[j].position.x)+
            Math.abs(e.position.y-machines[j].position.y),0);
          const candidate={e,hits,mask,area,recipes,distance};
          if (!sets.has(mask)) sets.set(mask,[]);
          sets.get(mask).push(candidate);
        }
      }
      // Вся область покрытия i-й машины уже просмотрена, включая позиции
      // предыдущих машин. Позже новых мест для неё появиться не может.
      // Для нескольких групп сохраняем проверку прототипов остальных маяков.
      if (groups.size===1 && !(covered & bits[i])) return null;
    }
  }
  // Сначала подбираем непересекающиеся наборы машин, затем координаты.
  // Сотни позиций с одной зоной покрытия участвуют в одном выборе набора.
  const options=machines.map(()=>[]);
  for (const list of sets.values()) {
    list.sort((a,b)=>a.area-b.area || a.distance-b.distance);
    for (const j of list[0].hits) options[j].push(list);
  }
  for (const groups of options) groups.sort((a,b)=>b[0].hits.length-a[0].hits.length ||
    b[0].recipes-a[0].recipes || a[0].area-b[0].area);
  const selected=[],chosen=[];
  const multiple=deficits.some(n=>n>1);
  if (multiple && deficits.some((n,i)=>n>options[i].reduce((sum,g)=>sum+g.length,0))) return null;
  let budget=plan.beaconSearchBudget ?? (multiple?100000:Infinity);
  function locate(i) {
    if (i===selected.length) return true;
    for (const {e} of selected[i]) {
      if (--budget<0) return false;
      if (chosen.some(b=>b.x<e.x+e.w && e.x<b.x+b.w && b.y<e.y+e.h && e.y<b.y+b.h)) continue;
      chosen.push(e);
      if (locate(i+1)) return true;
      chosen.pop();
    }
    return false;
  }
  function cover(remaining) {
    if (!remaining) return locate(0);
    let choices;
    for (let i=0;i<machines.length;i++) {
      if (!(remaining & bits[i])) continue;
      const available=options[i].filter(g=>(g[0].mask & remaining)===g[0].mask);
      if (!available.length) return false;
      if (!choices || available.length<choices.length) choices=available;
    }
    for (const g of choices) {
      if (--budget<0) return false;
      selected.push(g);
      let next=remaining;
      for (const j of g[0].hits) if (--deficits[j]===0) next &= ~bits[j];
      if (cover(next)) return true;
      for (const j of g[0].hits) deficits[j]++;
      selected.pop();
    }
    return false;
  }
  if (!cover(needed)) return null;
  for (const machine of machines) machine.beaconCount=chosen.filter(b=>beaconCovers(b,machine)).length;
  return chosen;
}
