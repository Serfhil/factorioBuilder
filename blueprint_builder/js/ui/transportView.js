"use strict";

// Оттенки значков планировщика на тёмной схеме. На светлых фонах стрелка темнее.
const lightArrow="#ffffff59",darkArrow="#131d2769";
const inserterPalette=new Map([
  ["inserter",            {label:"Обычный",        color:"#dcaa36",arrow:darkArrow}],
  ["fast-inserter",       {label:"Быстрый",        color:"#389fd2",arrow:darkArrow}],
  ["long-handed-inserter",{label:"Длинный",        color:"#c84c40",arrow:lightArrow}],
  ["bulk-inserter",       {label:"Массовый",       color:"#85b743",arrow:darkArrow}],
  ["burner-inserter",     {label:"Твердотопливный",color:"#60636a",arrow:lightArrow}]
]);

// Сцены сменяются целиком. Индекс нужен и для наведения, и для отрисовки.
function indexTransport(entities, core) {
  const {indexTiles,routeKey,routeDirs,isFluidTrack,hasSurfaceConnection}=core;
  const tiles=indexTiles(entities), pipes=new Map(), bends=new Map(), ports=[];
  for (const e of entities) {
    const fluid=isFluidTrack(e);
    if (!fluid && e.kind!=="belt") continue;
    const faces=[];
    for (const [i,[dx,dy]] of routeDirs.entries()) {
      const next=tiles.get(routeKey(e.x+dx,e.y+dy));
      if (fluid ? hasSurfaceConnection(e,next,i*4) :
          hasSurfaceConnection(next,e,(i*4+8)%16)) faces.push(i);
    }
    if (fluid) pipes.set(e,faces);
    // Единственный поперечный вход даёт поворот. При слиянии лента прямая.
    else if (faces.length===1) {
      const side=(faces[0]-e.direction/4+4)%4;
      if (side===1 || side===3) bends.set(e,side===1?1:-1);
    }
  }
  // Общий патрубок может обслуживать машины с обеих сторон.
  for (const machine of entities) for (const port of machine.fluidPorts || []) {
    ports.push(port);
    const pipe=tiles.get(routeKey(port.x,port.y)), faces=pipes.get(pipe);
    if (faces && pipe.resource===port.name && (pipe.kind!=="underground" || pipe.direction===port.face)
        && !faces.includes(port.face/4)) faces.push(port.face/4);
  }
  return {tiles,pipes,bends,ports};
}

function drawFluidPort(ctx,port) {
  // face направлен от центра трубы к машине. Стык находится на полтайла дальше.
  ctx.save();
  ctx.translate(port.x,port.y);
  ctx.rotate(port.face*Math.PI/8);
  ctx.translate(0,-.63);
  ctx.beginPath();
  if (typeof port.input==="boolean") {
    if (!port.input) ctx.rotate(Math.PI);
    ctx.moveTo(0,-.22);
    ctx.lineTo(-.25,.18);
    ctx.lineTo(.25,.18);
    ctx.closePath();
    ctx.fillStyle=port.input?"#91e5dd":"#ffb46e";
  } else {
    // В старом проекте направление может отсутствовать.
    ctx.arc(0,0,.15,0,2*Math.PI);
    ctx.fillStyle="#a5eaff";
  }
  ctx.lineJoin="round";
  ctx.lineWidth=.09;
  ctx.strokeStyle="#18313d";
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

function drawBelt(ctx,e,bend=0) {
  ctx.save();
  ctx.translate(e.x,e.y);
  ctx.rotate(e.direction*Math.PI/8);
  // Выход направлен вверх. На повороте каждая кромка доходит до
  // диагонали на 50% загрузки, независимо от длины внутренней полосы.
  function track(offset,width,color,fraction=1) {
    ctx.fillStyle=color;
    if (!bend) {
      ctx.fillRect(offset-width/2,.5-fraction,width,fraction);
      return;
    }
    const left=offset-width/2,right=offset+width/2;
    const along=(x,t)=>.5-(.5-bend*x)*t;
    ctx.beginPath();
    ctx.moveTo(bend*.5,-bend*left);
    if (fraction<=.5) {
      ctx.lineTo(bend*along(left,2*fraction),-bend*left);
      ctx.lineTo(bend*along(right,2*fraction),-bend*right);
    } else {
      ctx.lineTo(left,-bend*left);
      ctx.lineTo(left,-along(left,2*(1-fraction)));
      ctx.lineTo(right,-along(right,2*(1-fraction)));
      ctx.lineTo(right,-bend*right);
    }
    ctx.lineTo(bend*.5,-bend*right);
    ctx.fill();
  }
  track(0,.92,"#b99959");
  track(0,.81,"#20282c");
  for (const [side,offset] of [["left",-.21],["right",.21]]) {
    const fraction=Math.min(1,Math.max(0,e.lanes[side]/e.laneLimit));
    track(offset,.38,"#344248");
    if (fraction>0) track(offset,.38,"#358e7f",fraction);
    ctx.save();
    ctx.translate(offset,-bend*offset);
    ctx.rotate(-bend*Math.PI/4);
    ctx.beginPath();
    ctx.moveTo(-.105,.065);ctx.lineTo(0,-.055);ctx.lineTo(.105,.065);
    ctx.lineWidth=.063;
    ctx.strokeStyle=fraction>0?lightArrow:"#ffffff36";
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawTerminalSign(ctx,source) {
  ctx.fillStyle="#fff";
  ctx.fillRect(-.19,-.044,.38,.088);
  if (source) ctx.fillRect(-.044,-.19,.088,.38);
}

function drawChest(ctx,e) {
  ctx.save();
  ctx.translate(e.x,e.y);
  const source=e.kind==="source";
  ctx.fillStyle=source?"#6cd4a5":"#ffa387";
  ctx.fillRect(-.45,-.44,.90,.88);
  ctx.fillStyle=source?"#225944":"#803f34";
  ctx.fillRect(-.39,-.26,.78,.64);
  ctx.fillRect(-.45,-.34,.9,.045);
  ctx.translate(0,.055);
  drawTerminalSign(ctx,source);
  ctx.restore();
}

function drawPipe(ctx,e,faces,dirs) {
  ctx.save();
  ctx.translate(e.x,e.y);
  function disk(radius,color) {
    ctx.beginPath();ctx.arc(0,0,radius,0,Math.PI*2);
    ctx.fillStyle=color;ctx.fill();
  }
  // До самой границы тайла доходят только открытые стороны.
  for (const [width,color] of [[.64,"#183645"],[.54,"#85d8ee"],[.36,"#37839e"]]) {
    ctx.beginPath();
    for (const face of faces) {
      const [dx,dy]=dirs[face];
      ctx.moveTo(0,0);ctx.lineTo(dx*.5,dy*.5);
    }
    ctx.lineWidth=width;ctx.strokeStyle=color;ctx.stroke();
    disk(width/2,color);
  }
  if (e.kind==="underground") {
    ctx.rotate(e.direction*Math.PI/8);
    disk(.38,"#94def2");disk(.31,"#1b394c");
    ctx.beginPath();
    ctx.moveTo(-.15,.055);ctx.lineTo(0,-.13);ctx.lineTo(.15,.055);
    ctx.lineWidth=.085;ctx.strokeStyle=lightArrow;ctx.stroke();
  } else if (e.kind==="source" || e.kind==="sink") {
    const source=e.kind==="source";
    disk(.46,"#a5eaff");disk(.385,"#122e3c");
    disk(.33,source?"#287857":"#a34a3a");
    drawTerminalSign(ctx,source);
  }
  ctx.restore();
}
