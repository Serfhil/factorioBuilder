"use strict";

// Внутренний стенд одной попытки. Контекст отдельный для каждого запуска.
// Сцена из стенда никогда не возвращается в поиск, проект или визуализатор.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {deflateSync,inflateSync}=require("node:zlib");
const createContext=require("../js/builderTestContext");

function diagnoseRoutes(raw) {
  const core=createContext(),plan=core.parsePlan(raw,{eda:true});
  const layout=core.buildFactoryLayout(plan);
  if (layout.errors.length) throw Error(layout.errors.join("\n"));
  const {FactoryRouteConflict,routeKey}=vm.runInContext("({FactoryRouteConflict,routeKey})",core);
  const trace=core.traceRoute,missing=[];
  let connected=0;
  core.traceRoute=(edge,limits,context)=>{
    try {
      trace(edge,limits,context);
      connected++;
    } catch(error) {
      if (!(error instanceof FactoryRouteConflict) || edge.fluid || edge.path || context.layout!==layout)
        throw error;
      if (missing.length===2) throw Error("Более двух непроложенных лент. Диагностическая книга не создана.");
      const {name,from,to,start,finish}=edge;
      // traceRoute освобождает концы перед поиском. Оставляем место для
      // указателей, чтобы следующий маршрут не занял незакрытый порт.
      for (const p of [start,finish]) context.reserved.add(routeKey(p.x,p.y));
      missing.push({resource:name,from:from?.block??"Внешний вход",to:to?.block??"Внешний выход",
        start:{x:start.x,y:start.y},finish:{x:finish.x,y:finish.y},reason:error.message});
    }
  };
  // Забираем только физические объекты после прокладки труб. Незавершённый
  // граф не передаём следующему этапу, мощность и выпуск не вычисляем.
  core.finishRoutedFactory=(_plan,_layout,entities)=>({entities});
  const snapshot=core.routePackedOnce(plan,layout,false);
  if (!missing.length) return null;
  const {entities}=snapshot,tiles=core.indexTiles(entities);
  if (tiles.size!==entities.reduce((n,e)=>n+e.w*e.h,0)) throw Error("Пересечение объектов стенда.");
  const label="ДИАГНОСТИКА · НЕ ЗАВЕРШЕНО · обрывов лент "+missing.length;
  const coords=p=>"("+p.x+", "+p.y+")";
  const description=[label,"Базовая попытка без электросети. Выпуск не проверен.",
    ...missing.map((m,i)=>(i+1)+". "+m.resource+" · "+m.from+" "+coords(m.start)+" → "+m.to+" "+coords(m.finish))].join("\n");
  const document=core.encodeBlueprintDocument(snapshot,plan,label);
  const errors=core.verifyExportDocument(document,plan,snapshot);
  if (errors.length) throw Error(errors.join("\n"));
  const {blueprint}=document;
  blueprint.description=description;
  for (const [i,m] of missing.entries()) for (const [side,caption] of [["start","Начало"],["finish","Конец"]]) {
    const p=m[side];
    // Если сам тайл занят, ближайшая свободная клетка получает подпись
    // с точными координатами разрыва. Существующие сущности не смещаем.
    let x=p.x,y=p.y;
    outer:for (let r=0;;r++) for (let dx=-r;dx<=r;dx++) for (const dy of [r-Math.abs(dx),Math.abs(dx)-r]) {
      x=p.x+dx;y=p.y+dy;
      if (!tiles.has(routeKey(x,y))) break outer;
    }
    tiles.set(routeKey(x,y),true);
    blueprint.entities.push({entity_number:blueprint.entities.length+1,name:"display-panel",
      position:{x:x+.5,y:y+.5},icon:{type:"item",name:m.resource},always_show:true,
      text:"Обрыв "+(i+1)+" · "+caption+" "+coords(p)+" · "+m.resource});
  }
  const json=JSON.stringify({blueprint_book:{item:"blueprint-book",label,description,
    version:blueprint.version,active_index:0,blueprints:[{index:0,blueprint}]}});
  const book="0"+deflateSync(Buffer.from(json)).toString("base64");
  if (inflateSync(Buffer.from(book.slice(1),"base64")).toString()!==json)
    throw Error("Повреждена диагностическая книга.");
  return {book,report:{diagnostic:true,label,connected,missing}};
}

if (require.main===module) {
  try {
    if (process.argv.length!==3) throw Error('Запуск: node scripts/diagnose-routes.js "план-build.json"');
    const raw=JSON.parse(fs.readFileSync(process.argv[2],"utf8").replace(/^\uFEFF/,""));
    const result=diagnoseRoutes(raw);
    if (result) {
      const root=path.resolve(__dirname,"../../output");
      fs.mkdirSync(root,{recursive:true});
      const dir=fs.mkdtempSync(path.join(root,"route-diagnostic-"));
      fs.writeFileSync(path.join(dir,"missing-belts.json"),JSON.stringify(result.report,null,2)+"\n");
      fs.writeFileSync(path.join(dir,"unfinished-book.txt"),result.book);
      console.log(result.report.label,dir);
    } else console.log("В базовой попытке нет отказов поиска пути лент. Готовность фабрики не проверялась.");
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
module.exports={diagnoseRoutes};
