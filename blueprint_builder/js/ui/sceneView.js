"use strict";

const canvas = document.getElementById("scene"), ctx = canvas.getContext("2d");
let scale=24,ox=0,oy=0,drag,pointer,hoveredTransfer;
const palette = {pole:"#366dab",lamp:"#c9ae4a",power:"#8758ad",splitter:"#bb9453",beltTunnel:"#715a36",beacon:"#b88842",machine:"#475e6b",arm:"#d2974d",loader:"#a69775"};
const arrowColors={arm:darkArrow,loader:darkArrow,splitter:darkArrow,beltTunnel:lightArrow};
const names = {pole:"Опора ЛЭП",lamp:"Лампа",power:"Источник энергии",splitter:"Разделитель",beltTunnel:"Подземная лента",beacon:"Маяк",arm:"Манипулятор",belt:"Лента",loader:"Погрузчик",pipe:"Труба",underground:"Подземная труба",source:"Породитель",sink:"Поглотитель",machine:"Машина"};
const detailHint=document.getElementById("detail").textContent;

const transportViews=new WeakMap();
function transportView() {
  const entities=scene.entities;
  if (!transportViews.has(entities)) transportViews.set(entities,indexTransport(entities,core));
  return transportViews.get(entities);
}

function entityAtTile(x,y) {
  return scene && transportView().tiles.get(core.routeKey(x,y));
}

function targetAt(point) {
  if (!point) return;
  const [x,y]=point.map(n=>Math.floor(n+.5));
  return entityAtTile(x,y);
}

function hoverHighlights(entity) {
  if (entity.kind==="arm")
    return [[targetAt(entity.pickup),"#91e5dd"],[targetAt(entity.drop),"#ffb46e"]];
  const peer=targetAt(entity.pair);
  if (peer?.kind!==entity.kind || peer.pair?.[0]!==entity.x || peer.pair?.[1]!==entity.y) return [];
  const color=entity.kind==="underground"?"#91e5dd":"#ffb46e";
  return [[entity,color],[peer,color]];
}
function machineProductLabel(recipeId) {
  return recipeId ? recipeLabel(recipeId) : "";
}
function drawMachineLabel(e) {
  const full=machineProductLabel(e.recipe);
  const label=scale*e.w<80 && full.length>18 ?
    full.split(/\s+/).map(word=>word.length>6?word.slice(0,5)+"…":word).join(" ") : full;
  if(!label)return;
  const width=e.w-(e.fluidPorts?.some(p=>p.face%8===4) ? .86 : .24), lines=[];
  const height=e.h-(e.fluidPorts?.some(p=>p.face%8===0) ? .86 : .24);
  let line="";
  for(const word of label.split(/\s+/)){
    const next=line ? line+" "+word : word;
    if(line && ctx.measureText(next).width>width){
      lines.push(line);
      line=word;
    }else line=next;
  }
  lines.push(line);
  const lineHeight=Math.min(.68,height/lines.length);
  ctx.font=Math.min(.62,lineHeight*.9)+"px sans-serif";
  const x=e.x+(e.w-1)/2, y=e.y+(e.h-1)/2;
  lines.forEach((text,i)=>ctx.fillText(text,x,y+(i-(lines.length-1)/2)*lineHeight,width));
}
function laneText(s) {
  const item=side=>s.laneItems?.[side]?itemLabel(s.laneItems[side])+" · ":"";
  return "Левая " + item("left") + quantity.format(s.lanes.left) +
    " · правая " + item("right") + quantity.format(s.lanes.right)
    + " · лимит каждой " + quantity.format(s.laneLimit) + " предм/с";
}

function inserterLoadText(entity) {
  const measured=entity.measured;
  if (!measured) return "";
  const rate=quantity.format(entity.rate);
  if (measured.researchRates) {
    const required=measured.researchRates.find(sample=>sample.rate+1e-8>=entity.rate);
    const research=required?.level ? " · уровень грузоподъёмности "+required.level : "";
    const geometry=measured.direct?" между машинами":
      measured.terminal?" с учётом поворота ленты":" по расчёту на прямой ленте";
    return "нагрузка "+rate+" предм/с"+geometry+research;
  }
  return "нагрузка "+rate+" / игровой замер "+quantity.format(measured.rate)+" предм/с (без исследований)";
}
function draw() {
  const W=canvas.clientWidth,H=canvas.clientHeight,dpr=devicePixelRatio;
  canvas.width=Math.round(W*dpr); canvas.height=Math.round(H*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0); ctx.lineWidth=1; ctx.strokeStyle="#353232";
  ctx.beginPath();
  for(let x=(ox-scale/2)%scale;x<W;x+=scale){ctx.moveTo(x,0);ctx.lineTo(x,H)}
  for(let y=(oy-scale/2)%scale;y<H;y+=scale){ctx.moveTo(0,y);ctx.lineTo(W,y)}
  ctx.stroke();
  if(!scene)return;
  ctx.translate(ox,oy);ctx.scale(scale,scale);ctx.textAlign="center";ctx.textBaseline="middle";
  if (preferences.zones) {
    ctx.fillStyle="#448ed62b";
    for (const r of scene.reservations || []) ctx.fillRect(r.x-.5,r.y-.5,r.w,r.h);
    if (scene.backbone) {
      const r=scene.backbone;
      ctx.fillStyle="#9b824933";ctx.fillRect(r.x-.5,r.y-.5,r.w,r.h);
    }
  }
  for(const e of scene.entities){
    const radius=plan.entities[e.name]?.supply_distance;
    if(radius && preferences.zones){
      ctx.fillStyle=e.kind==="beacon"?"#bb8e412f":"#448ed637";
      if (e.kind==="pole") ctx.fillRect(e.position.x-radius,e.position.y-radius,2*radius,2*radius);
      else ctx.fillRect(e.x-.5-radius,e.y-.5-radius,e.w+2*radius,e.h+2*radius);
    }
  }
  const {pipes,bends,ports}=transportView();
  const arrows=["↑","→","↓","←"];
  for(const e of scene.entities){
    if (pipes.has(e)) {
      drawPipe(ctx,e,pipes.get(e),core.routeDirs);
      continue;
    }
    if (e.kind==="source" || e.kind==="sink") {
      drawChest(ctx,e);
      continue;
    }
    if(e.kind==="belt"){
      drawBelt(ctx,e,bends.get(e));
      continue;
    }
    const arm=e.kind==="arm" ? inserterPalette.get(e.name) : undefined;
    ctx.fillStyle=arm?.color || palette[e.kind] || "#76889b";
    ctx.fillRect(e.x-.47,e.y-.47,e.w-.06,e.h-.06);
    ctx.fillStyle=arm?.arrow || arrowColors[e.kind] || "#fff";
    ctx.font=".62px sans-serif";
    if(e.kind==="machine"){
      drawMachineLabel(e);
      continue;
    }
    const mark={pole:"ЛЭП",lamp:"☼",power:"⚡",splitter:"⇈",beltTunnel:arrows[e.direction/4],beacon:"Маяк",
      loader:arrows[e.direction/4],arm:arrows[(e.direction/4+2)%4]};
    ctx.fillText(mark[e.kind] || "",e.x+(e.w-1)/2,e.y+(e.h-1)/2,e.w-.14);
  }
  if(scene.wires && preferences.zones) {
    ctx.strokeStyle="#f3a866";ctx.lineWidth=.08;
    for (const [a,b] of scene.wires) {
      ctx.beginPath();ctx.moveTo(a.position.x,a.position.y);ctx.lineTo(b.position.x,b.position.y);ctx.stroke();
    }
  }
  drawAnalysis();
  for (const port of ports) drawFluidPort(ctx,port);
  if (hoveredTransfer) {
    ctx.save();
    ctx.lineWidth=Math.min(.25,2.5/scale);
    for (const [target,color] of hoverHighlights(hoveredTransfer)) {
      if (!target) continue;
      const {x,y,w,h}=target;
      ctx.fillStyle=color+"38";
      ctx.strokeStyle=color;
      ctx.fillRect(x-.45,y-.45,w-.1,h-.1);
      ctx.strokeRect(x-.45,y-.45,w-.1,h-.1);
    }
    ctx.restore();
  }
}
const analysisColors={cross:"#ff806c",detour:"#ffc064",turns:"#ffda80",supply:"#65d7ed",width:"#c4a0ff"};
let issues=[],focusedIssue=-1,comparedIssue;
function drawAnalysis() {
  if (byId("analysis").hidden) return;
  ctx.save();
  for (const [i,issue] of (comparedIssue?[comparedIssue]:issues).entries()) {
    if (focusedIssue!==-1 && focusedIssue!==i) continue;
    const color=comparedIssue?"#76efc0":analysisColors[issue.kind];
    for (const path of issue.paths) {
      ctx.beginPath();
      for (const [x,y] of path) ctx.lineTo(x,y);
      ctx.lineJoin="round";ctx.lineCap="round";
      ctx.strokeStyle=color+"65";ctx.lineWidth=.74;ctx.stroke();
      ctx.strokeStyle=color;ctx.lineWidth=Math.max(.07,1.8/scale);ctx.stroke();
      for (const [x,y] of [path[0],path.at(-1)]) {
        ctx.beginPath();ctx.arc(x,y,Math.max(.23,4/scale),0,2*Math.PI);
        ctx.strokeStyle="#172129";ctx.lineWidth=4/scale;ctx.stroke();
        ctx.strokeStyle=color;ctx.lineWidth=2.5/scale;ctx.stroke();
      }
    }
  }
  ctx.restore();
}
function focusIssue(index) {
  comparedIssue=undefined;
  focusedIssue=focusedIssue===index?-1:index;
  const issue=issues[focusedIssue];
  if (!issue) return fit();
  const points=issue.paths.flat(),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const left=Math.min(...xs),top=Math.min(...ys),right=Math.max(...xs),bottom=Math.max(...ys);
  scale=Math.min(48,canvas.clientWidth/(right-left+6),canvas.clientHeight/(bottom-top+6));
  ox=(canvas.clientWidth-(left+right)*scale)/2;
  oy=(canvas.clientHeight-(top+bottom)*scale)/2;
  updateIssueSelection();updateCanvasHover();draw();
}
function updateIssueSelection() {
  Array.from(byId("issueList").children).forEach((button,i)=>button.setAttribute("aria-pressed",i===focusedIssue));
}
function showAnalysis(run,final,before=false,keepView=false) {
  const prior=keepView && (comparedIssue || issues[focusedIssue]);
  comparedIssue=undefined;
  const available=!!scene?.routes?.length;
  byId("analyze").hidden=!available;
  const panel=byId("analysis");
  panel.hidden=!available || byId("analyze").getAttribute("aria-pressed")!=="true";
  focusedIssue=-1;issues=[];
  if (panel.hidden) return;
  const summary=final && run.scene.logistics;
  byId("comparison").hidden=!summary || !run.beforeLogistics;
  byId("beforeRoutes").setAttribute("aria-pressed",before);
  byId("afterRoutes").setAttribute("aria-pressed",!before);
  const delta=n=>n>0?"−"+n:n<0?"+"+(-n):"0";
  byId("savedRoutes").textContent=summary?
    "Изменение после оптимизации · ленты "+delta(summary.belts)+" тайл. · трубы "+delta(summary.pipes)+" · повороты "+delta(summary.turns):
    final?"Исходные трассы сохранены.":"Промежуточный этап до итоговой оптимизации.";
  issues=core.analyzeLogistics(scene);
  if (prior) {
    focusedIssue=issues.findIndex(i=>i.kind===prior.kind && i.name===prior.name &&
      String(i.indices)===String(prior.indices));
    if (focusedIssue===-1 && prior.indices) {
      const paths=prior.indices.map(i=>core.routeShape(scene.routes[i]).points);
      comparedIssue={...prior,paths};
      byId("savedRoutes").textContent+=" · "+itemLabel(prior.name)+" — выбранная трасса выделена зелёным.";
    }
  }
  byId("issueCount").textContent=issues.length?"Участков для проверки · "+issues.length:"Явных обходов не найдено";
  const list=byId("issueList");list.replaceChildren();
  for (const [index,issue] of issues.entries()) {
    const button=document.createElement("button"),note=document.createElement("small");
    button.style.setProperty("--tint",analysisColors[issue.kind]);
    button.textContent=(index+1)+". "+(issue.kind==="width"?recipeLabel(issue.name):itemLabel(issue.name));
    note.textContent={
      cross:"Выходы разделителя ведут к противоположным потребителям",
      detour:"На "+issue.excess+" тайл. длиннее расстояния по сетке · поворотов "+issue.turns,
      turns:"Поворотов на трассе · "+issue.turns,
      supply:"Отдельных вводов жидкости · "+issue.paths.length+". Проверить общую подачу",
      width:"Блок выступает за край остальных на "+issue.overhang+" тайл. Проверить сдвиг к центру"
    }[issue.kind];
    button.append(note);button.onclick=()=>focusIssue(index);list.append(button);
  }
}
function fit(){
  comparedIssue=undefined;focusedIssue=-1;updateIssueSelection();
  if(scene?.entities.length){
    let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
    for(const e of scene.entities){l=Math.min(l,e.x-.5);r=Math.max(r,e.x+e.w-.5);t=Math.min(t,e.y-.5);b=Math.max(b,e.y+e.h-.5)}
    scale=Math.min(52,canvas.clientWidth/(r-l+2),canvas.clientHeight/(b-t+2));
    ox=(canvas.clientWidth-(l+r)*scale)/2;oy=(canvas.clientHeight-(t+b)*scale)/2;
  }
  updateCanvasHover();
  draw();
}

function clearCanvasHover() {
  pointer=undefined;
  if (updateCanvasHover()) draw();
}
const resourceTip=document.getElementById("resourceTip");
function showResourceTip(hit) {
  const terminal=hit?.kind==="source" || hit?.kind==="sink";
  const fluid=core.isFluidTrack(hit);
  if (!hit?.resource || !(terminal || fluid)) {
    resourceTip.hidden=true;
    return;
  }
  const title=terminal ? (fluid?"Труба":"Сундук")+(hit.kind==="source"?" · вход":" · выход") : names[hit.kind];
  const label=itemLabel(hit.resource);
  if (resourceTip.firstElementChild.textContent!==label) resourceTip.firstElementChild.textContent=label;
  if (resourceTip.lastElementChild.textContent!==title) resourceTip.lastElementChild.textContent=title;
  resourceTip.hidden=false;
  const place=(center,size,limit)=>{
    const gap=scale/2+8;
    return Math.max(0,center+gap+size<=limit?center+gap:center-gap-size);
  };
  resourceTip.style.left=place(ox+hit.x*scale,resourceTip.offsetWidth,canvas.clientWidth)+"px";
  resourceTip.style.top=place(oy+hit.y*scale,resourceTip.offsetHeight,canvas.clientHeight)+"px";
}
function updateCanvasHover() {
  const previous=hoveredTransfer;
  hoveredTransfer=undefined;
  if (!scene || !pointer || pointer[0]<0 || pointer[1]<0 ||
      pointer[0]>=canvas.clientWidth || pointer[1]>=canvas.clientHeight) {
    resourceTip.hidden=true;
    byId("detail").textContent=detailHint;
    return !!previous;
  }
  const x=Math.floor((pointer[0]-ox)/scale+.5),y=Math.floor((pointer[1]-oy)/scale+.5);
  const hit=entityAtTile(x,y);
  showResourceTip(hit);
  if (["arm","beltTunnel","underground"].includes(hit?.kind)) hoveredTransfer=hit;
  byId("detail").textContent=hit?[names[hit.kind],hit.name,hit.itemFilter && "Фильтр · "+itemLabel(hit.itemFilter),hit.products?.map(itemLabel).join(" + ") || (hit.resource && itemLabel(hit.resource)),hit.recipe && recipeLabel(hit.recipe),hit.beaconCount!==undefined && "маяков: "+hit.beaconCount,hit.columns ? "колонки "+hit.columns.map(i=>i+1).join(", ") : hit.column!==undefined && "колонка "+(hit.column+1),hit.mirror && "зеркально",inserterLoadText(hit),hit.lanes && laneText(hit),hit.dropLane && "Выкладка: "+(hit.dropLane==="left"?"левая":"правая")+" полоса","тайл ("+x+", "+y+")",hit.pickup && "забор ("+hit.pickup+") → выкладка ("+hit.drop+")",hit.pair && "пара ("+hit.pair+")"].filter(Boolean).join(" · "):"Тайл ("+x+", "+y+")";
  return hoveredTransfer!==previous;
}

function installSceneView() {
  canvas.onwheel=e=>{
    e.preventDefault();const next=Math.min(100,Math.max(2,scale*Math.exp(-e.deltaY*.0015)));
    pointer=[e.offsetX,e.offsetY];
    ox=e.offsetX-(e.offsetX-ox)*next/scale;oy=e.offsetY-(e.offsetY-oy)*next/scale;scale=next;
    updateCanvasHover();draw();
  };
  canvas.addEventListener("wheel",e=>e.preventDefault(),{passive:false});
  canvas.onpointerdown=e=>{drag=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId)};
  canvas.onpointerup=()=>{drag=null};
  canvas.onpointercancel=()=>{drag=null;clearCanvasHover()};
  canvas.onpointerleave=clearCanvasHover;
  canvas.onpointermove=e=>{
    pointer=[e.offsetX,e.offsetY];
    if (drag) {
      ox+=e.clientX-drag[0];oy+=e.clientY-drag[1];
      drag=[e.clientX,e.clientY];
    }
    if (updateCanvasHover() || drag) draw();
  };
  byId("fit").onclick=fit;
  new ResizeObserver(fit).observe(canvas);
}
