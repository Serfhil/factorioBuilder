"use strict";

const routeDirs=[[0,-1],[1,0],[0,1],[-1,0]];
const routeKey=(x,y)=>x+","+y;

function tileKey([x,y]) {
  return routeKey(Math.floor(x+.5),Math.floor(y+.5));
}

function indexTiles(entities) {
  const tiles=new Map();
  for (const e of entities) {
    for (let x=e.x;x<e.x+e.w;x++) {
      for (let y=e.y;y<e.y+e.h;y++) tiles.set(routeKey(x,y),e);
    }
  }
  return tiles;
}

function blockBounds(entities) {
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for (const e of entities) {
    left=Math.min(left,e.x);
    right=Math.max(right,e.x+e.w-1);
    top=Math.min(top,e.y);
    bottom=Math.max(bottom,e.y+e.h-1);
  }
  return {left,right,top,bottom,width:right-left+1,height:bottom-top+1};
}
