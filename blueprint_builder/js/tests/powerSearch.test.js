"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const context=require("../builderTestContext");

const pole={size:{w:1,h:1},name:"pole",supply_distance:1.5,wire_reach:3};
const target=(x,y)=>({w:1,h:1,position:{x,y}});

test("Сетка опор сохраняет порядок равнозначных решений полного перебора и ограничение числа попыток",()=>{
  const c=context();
  for (let seed=0;seed<16;seed++) {
    const bounds={left:0,right:9,top:0,bottom:4};
    const targets=[target(0,seed%4),target(9,(seed+2)%4),target(4,seed%3)];
    const workspace={cutsFor:({x,y})=>(x*13+y*7+seed)%5===0?null:[]};
    const search=budget=>c.choosePowerGrid(pole,targets,bounds,workspace,[],budget);
    const reference=search(100000);
    assert.deepEqual(search(Infinity),reference);
    assert.throws(()=>search(0),/лимит перебора/);
  }
});

test("Участки, разделённые разрывом длиннее провода, отсеиваются до перебора перемычек",()=>{
  const c=context(),network=c.wireNetwork;
  let calls=0;
  c.wireNetwork=(...args)=>{calls++;return network(...args)};
  const targets=[target(0,0),target(25,0)];
  const workspace={cutsFor:({x})=>Math.abs(x-12)<2?null:[]};
  assert.throws(()=>c.choosePowerGrid(pole,targets,{left:0,right:25,top:0,bottom:0},workspace),/не найдена/);
  assert.ok(calls>0 && calls<=12,"Посещено состояний связности: "+calls);
});
