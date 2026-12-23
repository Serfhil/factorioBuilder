"use strict";

async function readWidgetCatalog(files) {
  const catalog={},errors=[];
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith(".txt")) continue;
    try {
      const text=(await file.text()).trim();
      if (!text.startsWith("0")) throw Error("Нужна строка чертежа Factorio.");
      const bytes=Uint8Array.from(atob(text.slice(1)),ch=>ch.charCodeAt(0));
      const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
      const {blueprint}=JSON.parse(await new Response(stream).text());
      if (!Array.isArray(blueprint?.entities)) throw Error("В файле нет отдельного чертежа.");
      const widget=classifyWidget(blueprint.entities);
      if (!widget) throw Error("Геометрия не совпадает с поддерживаемым виджетом.");
      if (catalog[widget.kind]) throw Error("В каталоге уже есть виджет этой схемы.");
      catalog[widget.kind]={...widget,name:file.name.replace(/\.txt$/i,"")};
    } catch(error) {errors.push(file.name+" — "+error.message)}
  }
  return {catalog,errors};
}

function classifyWidget(entities) {
  if (matchesDoubleMix(entities)) return {kind:"doubleMix"};
  const belts=entities.filter(e=>e.name.endsWith("transport-belt"));
  const at=(x,y)=>belts.find(e=>e.position.x===x && e.position.y===y);
  const direction=e=>e?.direction ?? 0;
  if (belts.length===3 && entities.length===7) {
    const center=belts.find(e=>direction(e)===0),{x,y}=center?.position || {};
    if (center && direction(at(x-1,y))===4 && direction(at(x+1,y))===12 &&
        [-1,1].every(dx=>entities.some(e=>e.type==="output" && e.position.x===x+dx &&
          e.position.y===y+1 && direction(e)===0)))
      return {kind:"sharedBelt",branches:[{side:"left",dx:-1,direction:4},{side:"right",dx:1,direction:12}]};
  }
  // В примере могут остаться машины, питание и стендовые окончания.
  for (const turn of belts) {
    if (![4,12].includes(direction(turn))) continue;
    const side=direction(turn)===12?1:-1,{x,y}=turn.position;
    if (laneShiftTiles.every(([dx,dy,d])=>{
      const e=at(x+side*dx,y+dy);
      return e && direction(e)===(side===1?d:(16-d)%16);
    })) return {...outputLaneShift};
  }
  const mouths=entities.filter(e=>e.name.endsWith("underground-belt"));
  const head=mouths.find(e=>e.type==="output"),tail=mouths.find(e=>e.type==="input");
  if (belts.length!==8 || mouths.length!==2 || !head || !tail) return null;
  const {x,y}=head.position;
  const arms=entities.filter(e=>e.name.endsWith("inserter")).map(e=>e.position.y-y).sort((a,b)=>a-b);
  if (tail.position.x!==x || tail.position.y!==y+5 || direction(head)!==0 || direction(tail)!==0 ||
      arms.join()!=="0,2,3,5" || entities.some(e=>e.name.endsWith("inserter") &&
        (e.position.x!==x+1 || direction(e)!==12))) return null;
  const path=[[x-1,5],[x-1,4],[x,4],[x,3],[x,2],[x,1],[x-1,1],[x-1,0]];
  if (path.some(([px,dy],i)=>!at(px,y+dy) || direction(at(px,y+dy))!==({1:4,5:12}[i] || 0))) return null;
  return {kind:"sideBelts",pitch:6,paths:[
    [{dx:0,dy:5,direction:0,type:"input",mate:0},{dx:0,dy:0,direction:0,type:"output",mate:5}],
    path.map(([px,dy])=>({dx:px-x,dy,direction:direction(at(px,y+dy))}))
  ],taps:[[arms[0],arms[3]],[arms[1],arms[2]]]};
}

// Встроенный вариант распознанной схемы «Два белта в одну машину без длинных».
// Нужен и при локальном открытии HTML без доступа браузера к папке виджетов.
const pairedSideTracks={kind:"sideBelts",name:"Две линии с подземным обходом",pitch:6,
  paths:[
    [{dx:0,dy:5,direction:0,type:"input",mate:0},{dx:0,dy:0,direction:0,type:"output",mate:5}],
    [[-1,5,0],[-1,4,4],[0,4,0],[0,3,0],[0,2,0],[0,1,12],[-1,1,0],[-1,0,0]]
      .map(([dx,dy,direction])=>({dx,dy,direction}))
  ],taps:[[0,5],[2,3]]};

function* widgetSideAssignments(solids,w,h,arms,widget) {
  if (h!==3 || solids.length<(widget.pairOnly?2:3) || solids.length>4) return;
  const arm=arms.find(a=>Math.round(-a.pickup_position[1])===1 &&
    Math.round(a.insert_position[1])===1 && !a.pickup_position[0] && !a.insert_position[0]);
  if (!arm) return;
  for (let mask=0;mask<2**solids.length;mask++) {
    const groups=[0,1].map(side=>solids.filter((_,i)=>((mask>>i)&1)===side));
    if (groups.some(g=>g.length>2)) continue;
    for (let order=0;order<4;order++) {
      if (groups.some((g,i)=>g.length<2 && ((order>>i)&1))) continue;
      yield groups.flatMap((group,i)=>{
        const side=i===0?-1:1,ax=i===0?-1:w;
        const ordered=(order>>i)&1?[...group].reverse():group;
        return ordered.map((stream,index)=>{
          const sign=stream.input?side:-side,rotate=([x,y])=>[-sign*y,sign*x];
          return {stream,arm,ax,bx:ax+side*(index+1),direction:sign===1?4:12,
            pickup:rotate(arm.pickup_position),drop:rotate(arm.insert_position),side,
            widget:group.length===2?widget:undefined,widgetTrack:index,rows:[1]};
        });
      });
    }
  }
}

function widgetSideMinimumTracks(plan,stream,belt,arms) {
  const rate=Math.max(0,...arms.filter(a=>Math.round(-a.pickup_position[1])===1 &&
    Math.round(a.insert_position[1])===1).flatMap(a=>inserterResearchRates(plan,a,belt,stream)
    .filter(s=>plan.inserterResearchLevel===undefined || s.level===plan.inserterResearchLevel).map(s=>s.rate)));
  return rate>0?Math.ceil(stream.rate/rate-1e-10):1;
}

function widgetSidePath(slot,top,count,low,high) {
  const {widget,widgetTrack,side,ax,bx}=slot,inner=ax+side;
  const groups=Math.ceil(count/2),path=[];
  for (let y=low-2;y>=top+groups*widget.pitch;y--) path.push({x:bx,y,direction:0});
  for (let group=groups-1;group>=0;group--) {
    const y=top+group*widget.pitch;
    for (const spec of widget.paths[widgetTrack]) {
      const x=inner-side*spec.dx;
      path.push({x,y:y+spec.dy,direction:side===1?(16-spec.direction)%16:spec.direction,
        ...(spec.type?{type:spec.type,pair:[x,y+spec.mate]}:{})});
    }
  }
  for (let y=top-1;y>=high+2;y--) path.push({x:bx,y,direction:0});
  return path;
}

// Обход на правой стороне машины от нижнего поворота к верхнему.
// Последний тайл оставляет прямой вход у места боковой загрузки.
const laneShiftTiles=[[0,0,12],[-1,0,0],[-1,-1,0],[-1,-2,4],[0,-2,0],[0,-1,0]];
const outputLaneShift={kind:"laneShift",name:"Смена полосы на выходе"};

function outputShiftPath(slot,path,y) {
  const side=slot.bx-slot.ax;
  const start=path.findIndex(t=>t.y===y);
  if (Math.abs(side)!==1 || start<0 || start+2>=path.length)
    throw new RowGeometryConflict("Нет места для смены полосы.");
  const tiles=laneShiftTiles.map(([dx,dy,d])=>({
    x:slot.bx+side*dx,y:y+dy,direction:side===1?d:(16-d)%16,widgetBelt:true
  }));
  const stub=tiles.pop();
  tiles.at(-1).shiftTo=side===1?"left":"right";
  path.splice(start,3,...tiles);
  return stub;
}
