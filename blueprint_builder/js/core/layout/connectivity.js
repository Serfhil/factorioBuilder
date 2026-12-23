"use strict";

const isFluidTrack=e=>!!e && (e.kind==="pipe" || e.kind==="underground" || e.fluid===true);
const isConveyor=e=>!!e && ["belt","beltTunnel","splitter","loader"].includes(e.kind);
const isTerminal=e=>e?.kind==="source" || e?.kind==="sink";
const oppositeDirection=d=>(d+8)%16;

function pipeReach(prototype) {
  return prototype?.fluid_boxes?.flatMap(box=>box.pipe_connections || [])
    .find(connection=>connection.connection_type==="underground")?.max_underground_distance;
}

function hasSurfaceConnection(from,to,direction) {
  if (!from || !to || from===to) return false;
  if (isFluidTrack(from) && isFluidTrack(to)) {
    return (from.kind!=="underground" || from.direction===direction) &&
      (to.kind!=="underground" || to.direction===oppositeDirection(direction));
  }
  if (from.kind==="source" && to.kind==="loader") return !from.fluid && to.mode==="output" && to.direction===direction;
  if (from.kind==="loader" && to.kind==="sink") return !to.fluid && from.mode==="input" && from.direction===direction;
  return isConveyor(from) && isConveyor(to) && from.direction===direction &&
    (from.kind!=="beltTunnel" || from.type==="output") &&
    (from.kind!=="loader" || from.mode==="output") &&
    (to.kind==="belt" ? to.direction!==oppositeDirection(direction) : to.direction===direction) &&
    (to.kind!=="beltTunnel" || to.type==="input") &&
    (to.kind!=="loader" || to.mode==="input");
}

function surfaceConnections(entities,tiles=indexTiles(entities)) {
  const surface=new Map(entities.map(e=>[e,new Set()]));
  for (const e of entities) {
    if (!isFluidTrack(e) && !isConveyor(e) && !isTerminal(e)) continue;
    for (let x=e.x;x<e.x+e.w;x++) for (let y=e.y;y<e.y+e.h;y++) {
      for (const [i,[dx,dy]] of routeDirs.entries()) {
        const next=tiles.get(routeKey(x+dx,y+dy));
        if (hasSurfaceConnection(e,next,4*i)) surface.get(e).add(next);
      }
    }
  }
  return surface;
}

function buildConnectivity(entities,{tiles=indexTiles(entities),prototypes,pipeLimit}={}) {
  const surface=surfaceConnections(entities,tiles);
  const links=new Map([...surface].map(([e,neighbors])=>[e,new Set(neighbors)]));
  const candidates=new Map(),pairs=new Map(),brokenPairs=new Set();
  for (const e of entities) {
    const fluid=e.kind==="underground";
    if (!fluid && e.kind!=="beltTunnel") continue;
    const proto=prototypes?.[e.name];
    const reach=fluid ? (pipeReach(proto) ?? pipeLimit) : proto?.max_distance;
    if (!prototypes && (!fluid || pipeLimit===undefined)) continue;
    const direction=routeDirs[e.direction/4];
    if (!direction || (!fluid && !["input","output"].includes(e.type))) continue;
    const sign=fluid || e.type==="output" ? -1 : 1;
    const [dx,dy]=direction;
    for (let distance=1;distance<=reach;distance++) {
      const next=tiles.get(routeKey(e.x+sign*dx*distance,e.y+sign*dy*distance));
      if (!next || next.kind!==e.kind) continue;
      const facing=fluid ? next.direction===oppositeDirection(e.direction) :
        next.name===e.name && next.direction===e.direction && next.type===(e.type==="input"?"output":"input");
      if (facing) {candidates.set(e,next);break}
    }
  }
  for (const e of entities) {
    if (e.kind!=="underground" && e.kind!=="beltTunnel") continue;
    if (!prototypes && (e.kind!=="underground" || pipeLimit===undefined)) continue;
    const paired=candidates.get(e);
    if (!paired || candidates.get(paired)!==e || paired.resource!==e.resource ||
        e.pair?.[0]!==paired.x || e.pair?.[1]!==paired.y || paired.pair?.[0]!==e.x || paired.pair?.[1]!==e.y) {
      brokenPairs.add(e);
      continue;
    }
    pairs.set(e,paired);
    if (e.kind==="underground" || e.type==="input") links.get(e).add(paired);
  }
  const reverse=new Map(entities.map(e=>[e,new Set()]));
  for (const [e,neighbors] of links) for (const next of neighbors) reverse.get(next).add(e);

  function connects(from,to) {
    const a=tiles.get(tileKey(from)),b=tiles.get(tileKey(to));
    if (!links.get(a)?.has(b)) return false;
    if (pairs.get(a)===b) return true;
    const dx=to[0]-from[0],dy=to[1]-from[1];
    const direction=routeDirs.findIndex(([x,y])=>x===dx && y===dy);
    return direction>=0 && hasSurfaceConnection(a,b,direction*4);
  }
  return {tiles,surface,links,reverse,pairs,brokenPairs,connects};
}

function reachableLogistics(starts,links,accept) {
  const seen=new Set(starts.filter(e=>e && accept(e))),queue=[...seen];
  for (const e of queue) for (const next of links.get(e) || []) {
    if (accept(next) && !seen.has(next)) {seen.add(next);queue.push(next)}
  }
  return seen;
}
