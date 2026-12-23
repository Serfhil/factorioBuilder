const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const vm=require("node:vm");
const key=vm.runInNewContext(readFileSync(require.resolve("../core/search/layoutKey.js"),"utf8")+"\nlayoutKey");

function line(length,mouths=[]) {
  const entities=[];
  for (let y=0;y<=length;y++) {
    const pair=mouths.find(([start,end])=>start<=y && y<=end);
    if (pair && pair[0]!==y && pair[1]!==y) continue;
    const end=y===0 || y===length;
    const kind=end?(y===0?"sink":"source"):(pair?"underground":"pipe");
    const e={kind,name:kind,x:0,y,w:1,h:1,resource:"water",fluid:end};
    if (pair) {
      e.direction=y===pair[0]?0:8;
      e.pair=[0,y===pair[0]?pair[1]:pair[0]];
    }
    entities.push(e);
  }
  // Машины в фиксированных строках: их координаты не должны делать
  // смещение устья вдоль соседней прямой трубы отдельным вариантом.
  entities.push({kind:"machine",name:"plant",x:3,y:1,w:3,h:3,direction:0});
  return {direction:0,entities};
}
test("Одна линия с разной длиной, положением устьев и числом пар",()=>{
  const original=key(line(9,[[2,5]]));
  for (const s of [line(9,[[2,4]]),line(9),line(13,[[1,4],[6,10]]),line(16)]) {
    assert.equal(key(s),original);
  }
});
test("Ответвление к машине и другое подключение сохраняются в каталоге",()=>{
  const original=line(9,[[2,5]]);
  const branched=line(9,[[2,5]]);
  branched.entities.push({kind:"pipe",name:"pipe",x:1,y:6,w:1,h:1,resource:"water",socketFace:4});
  assert.notEqual(key(original),key(branched));
  const otherPort=line(9,[[2,5]]);
  otherPort.entities.find(e=>e.y===6).socketFace=4;
  assert.notEqual(key(original),key(otherPort));
});

test("Каталог лент различает порядок магистралей и сворачивает прямое удлинение",()=>{
  function belts(length,names) {
    return {direction:0,entities:names.flatMap((resource,x)=>Array.from({length},(_,y)=>({
      x,y,w:1,h:1,direction:0,resource,kind:y===0 || y===length-1?"loader":"belt",name:"transport"
    })))};
  }
  const initial=key(belts(6,["iron","copper"]));
  assert.equal(key(belts(9,["iron","copper"])),initial);
  assert.notEqual(key(belts(6,["copper","iron"])),initial);
});
