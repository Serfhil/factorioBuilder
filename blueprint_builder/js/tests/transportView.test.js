"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const {buildCoreSource}=require("../../scripts/build-core");
const view=fs.readFileSync(path.join(__dirname,"../ui/transportView.js"),"utf8");
const {core,indexTransport,drawBelt,inserterPalette}=vm.runInNewContext(buildCoreSource()+"\n"+view+
  "\n({core:createBuilderCore(),indexTransport,drawBelt,inserterPalette})");
const tile=(kind,x,y,direction)=>({kind,x,y,w:1,h:1,direction});

test("Каждый манипулятор модели имеет свой цвет, подпись и полупрозрачную стрелку",()=>{
  const {buildEntities}=require("../../../planner/app/public/model.json");
  const names=Object.keys(buildEntities).filter(name=>buildEntities[name].category==="inserter");
  assert.deepEqual([...inserterPalette.keys()].sort(),names.sort());
  const styles=[...inserterPalette.values()];
  assert.equal(new Set(styles.map(s=>s.color)).size,names.length);
  for (const {label,color,arrow} of styles) {
    assert.ok(label);
    assert.match(color,/^#[a-f0-9]{6}$/i);
    const opacity=parseInt(arrow.slice(7),16)/255;
    assert.ok(opacity>=.2 && opacity<.5);
  }
});

test("Оба поворота при четырёх ориентациях, прямой вход и боковая загрузка",()=>{
  for (const [i,[dx,dy]] of core.routeDirs.entries()) {
    const belt=tile("belt",0,0,i*4),straight=tile("belt",-dx,-dy,i*4);
    for (const sign of [-1,1]) {
      const feeder=tile("belt",-dy*sign,dx*sign,((i-sign+4)%4)*4);
      const bend=(...inputs)=>indexTransport([belt,...inputs],core).bends.get(belt);
      assert.equal(bend(feeder),sign);
      assert.equal(bend(straight,feeder),undefined);
      assert.equal(bend({...feeder,kind:"beltTunnel",type:"input"}),undefined);
      assert.equal(bend({...feeder,kind:"beltTunnel",type:"output"}),sign);
      assert.equal(bend({...feeder,kind:"loader",mode:"output"}),sign);
      assert.equal(bend({...feeder,kind:"loader",mode:"input"}),undefined);
    }
  }
});

test("Тройник, общий патрубок машин и только открытая сторона подземной трубы",()=>{
  const pipe=tile("pipe",0,0),mouth=tile("underground",0,1,0);
  const side=tile("pipe",1,1),source={...tile("source",2,1),fluid:true};
  const machines=[-1,1].map(x=>({...tile("machine",x,0),fluidPorts:[{x:0,y:0,face:x<0?12:4,name:"water"}]}));
  const entities=[pipe,mouth,side,source,...machines];
  for (const e of entities) e.resource="water";
  const {pipes,ports}=indexTransport(entities,core);
  assert.deepEqual(Array.from(ports,p=>p.face),[12,4]);
  assert.deepEqual([...pipes.get(pipe)].sort(),[1,2,3]);
  assert.deepEqual([...pipes.get(mouth)],[0]);
  assert.deepEqual([...pipes.get(side)],[1]);
  assert.deepEqual([...pipes.get(source)],[3]);
});

test("Доля заливки по площади каждой полосы сохраняется на прямой и в углу",()=>{
  function areas(bend,left,right) {
    const fills=[],ctx={
      save(){},restore(){},translate(){},rotate(){},stroke(){},
      beginPath(){this.points=[]},
      moveTo(x,y){this.points.push([x,y])},lineTo(x,y){this.moveTo(x,y)},
      fillRect(x,y,w,h){fills.push(w*h)},
      fill(){
        let area=0, [a,b]=this.points.at(-1);
        for (const [x,y] of this.points) {area+=a*y-b*x;a=x;b=y}
        fills.push(Math.abs(area)/2);
      }
    };
    drawBelt(ctx,{x:0,y:0,direction:0,lanes:{left,right},laneLimit:10},bend);
    return fills.slice(2);
  }
  for (const bend of [-1,0,1]) {
    assert.equal(areas(bend,0,0).length,2);
    for (const rate of [1,4.99,5,5.01,9,10,12]) {
      const [l,lf,r,rf]=areas(bend,rate,3);
      assert.ok(Math.abs(lf/l-Math.min(1,rate/10))<1e-8);
      assert.ok(Math.abs(rf/r-.3)<1e-8);
    }
  }
});
