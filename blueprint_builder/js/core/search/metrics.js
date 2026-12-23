"use strict";

const metricOrder=Object.freeze(["manipulators","externalPorts","area","splitters","beltLength","turns"]);

function defaultPriorities(eda) {
  return metricOrder.filter(key=>eda || key!=="externalPorts");
}

function validatePriorities(order,eda) {
  const expected=defaultPriorities(eda);
  if (order===undefined) return expected;
  if (!Array.isArray(order) || order.length!==expected.length || !expected.every(key=>order.includes(key)))
    throw Error("Проверьте приоритеты. Каждый критерий должен встречаться ровно один раз.");
  return [...order];
}

function customPriorities(plan) {
  const order=plan.policy?.priorities;
  if (!order) return false;
  const expected=defaultPriorities(plan.eda);
  return order.some((key,i)=>key!==expected[i]);
}

// Порядок хранится в плане. Параллельные поиски не меняют настройки друг друга.
function compareScenarioMetrics(a,b,plan) {
  for (const key of plan?.policy?.priorities ?? metricOrder) {
    const delta=(a[key] ?? 0)-(b[key] ?? 0);
    if (delta) return delta;
  }
  return 0;
}

// Считаем физические колена один раз, даже когда несколько потоков
// проходят по общему участку. Тройник и боковая загрузка не являются коленами.
function countLogisticTurns(entities) {
  const tiles=indexTiles(entities.filter(e=>isConveyor(e) || isFluidTrack(e)));
  let turns=0;
  for (const e of entities) {
    if (e.kind!=="pipe" && e.kind!=="belt") continue;
    const faces=[];
    for (const [i,[dx,dy]] of routeDirs.entries()) {
      const n=tiles.get(routeKey(e.x+dx,e.y+dy)),d=4*i;
      if (e.kind==="pipe" ? e.socketFace===d || hasSurfaceConnection(e,n,d) :
          hasSurfaceConnection(n,e,oppositeDirection(d))) faces.push(d);
    }
    if (e.kind==="belt") faces.push(e.direction);
    if (faces.length===2 && faces[0]%8!==faces[1]%8) turns++;
  }
  return turns;
}

function scenarioMetrics(scene,plan) {
  const {width,height}=scene.entities.length?blockBounds(scene.entities):{width:0,height:0};
  const distance=(a,b)=>Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
  let manipulators=0,splitters=0,beltLength=0,routeLength=0,underground=0,machineArea=0,beacons=0,poles=0,longInserters=0;
  for (const e of scene.entities) {
    if (e.kind==="machine") machineArea+=e.w*e.h;
    if (e.kind==="beacon") beacons++;
    if (e.kind==="pole") poles++;
    if (e.kind==="splitter") splitters++;
    if (e.kind==="belt" || e.kind==="beltTunnel") beltLength+=e.w*e.h;
    if (e.kind==="arm") {
      manipulators++;
      const proto=plan.entities[e.name];
      if (Math.hypot(...(proto?.pickup_position || [0,0]))>=2 ||
          Math.hypot(...(proto?.insert_position || [0,0]))>=2 || e.name==="long-handed-inserter") longInserters++;
    }
    if (["belt","pipe","splitter","beltTunnel","underground"].includes(e.kind)) routeLength+=e.w*e.h;
    if (e.pair && (e.x<e.pair[0] || (e.x===e.pair[0] && e.y<e.pair[1]))) {
      underground++;
      if (e.kind==="beltTunnel") beltLength+=distance([e.x,e.y],e.pair)-1;
      routeLength+=distance([e.x,e.y],e.pair)-1;
    }
  }
  // На ранних этапах окончания стендовые. После трассировки считаем
  // физические источники и поглотители, даже если у них несколько трасс.
  const ports=plan.eda && (scene.stage>=4 || plan.policy?.compactBlocks && !scene.stage && scene.ports)?
    {externalPorts:scene.entities.filter(isTerminal).length}:{};
  return {manipulators,...ports,splitters,beltLength,width,height,area:width*height,machineArea,routeLength,underground,beacons,poles,longInserters,
    turns:countLogisticTurns(scene.entities)};
}

