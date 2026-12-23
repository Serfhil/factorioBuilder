const test=require("node:test"), assert=require("node:assert/strict");
const {inflateSync}=require("node:zlib");
const c=require("../builderTestContext")();
// Получен через audit.mjs prepare на данных заново импортированной модели.
const oil=()=>c.parsePlan(require("../../Чертежи/test-fixtures/oil-basic-build.json"),{eda:true});
const clean=errors=>assert.equal(errors.length,0,errors.join("\n"));

test("Номер выхода не включает входы. Резервирование не зависит от порядка потоков",()=>{
  const machine={fluid_boxes:["input","input","output","output","output"].map(production_type=>({
    production_type,pipe_connections:[{flow_direction:production_type}]
  }))};
  const a={input:false,name:"a"},b={input:false,name:"b",boxIndex:2},d={input:false,name:"d"};
  const inlet={input:true,name:"a",boxIndex:2};
  const boxes=c.fluidBoxAssignments(machine,[d,b,a,inlet],{results:[a,b,d],ingredients:[inlet]});
  assert.deepEqual([boxes.get(a),boxes.get(b),boxes.get(d),boxes.get(inlet)],[2,3,4,1]);
  assert.throws(()=>c.fluidBoxAssignments(machine,[{...inlet,boxIndex:3}]),/номер жидкостной камеры/);
});

test("НПЗ подключён к третьему выходу при каждом повороте и отражении",()=>{
  const plan=oil(),id="basic-oil-processing";
  const block=c.buildOrientedBlock(plan,id,0);
  for (const turn of [0,90,180,270]) {
    const scene=turn?c.rotateRecipeBlock(block,plan,turn):block;
    const doc=c.blueprintDocument(scene,plan,"НПЗ"), entities=doc.blueprint.entities;
    const machines=entities.filter(e=>e.recipe===id);
    assert.equal(new Set(machines.map(m=>!!m.mirror)).size,2);
    clean(c.verifyExportDocument(doc,plan,scene));
    for (const m of machines) {
      const outputs=plan.entities[m.name].fluid_boxes.filter(b=>b.production_type==="output");
      const [px,py]=outputs[2].pipe_connections[0].position;
      let x=m.mirror?-px:px,y=py-1;
      for (let k=0;k<turn;k+=90) [x,y]=[-y,x];
      const pipe=entities.find(e=>e.position.x===m.position.x+x && e.position.y===m.position.y+y);
      assert(["pipe","pipe-to-ground"].includes(pipe?.name));
      const broken=structuredClone(doc);
      broken.blueprint.entities.splice(pipe.entity_number-1,1);
      assert(c.verifyExportDocument(broken,plan,scene).some(msg=>msg.includes("petroleum-gas") && msg.includes("выход 3")));
    }
  }
});

test("Проверка распакованного чертежа находит обрыв проводов, смену рецепта и жидкости",async()=>{
  const plan=oil(),result=c.createScenarioSearch(plan).run({limit:1,perScenario:1});
  assert(result.accepted.length);
  const scene=result.accepted[0].scene;
  const encoded=await c.factorioString(scene,plan,"НПЗ");
  const document=JSON.parse(inflateSync(Buffer.from(encoded.slice(1),"base64")));
  clean(c.verifyExportDocument(document,plan,scene));
  const broken=structuredClone(document);
  broken.blueprint.wires.pop();
  broken.blueprint.entities.find(e=>e.recipe).recipe="unknown";
  const supply=broken.blueprint.entities.find(e=>e.infinity_settings?.name==="water");
  supply.infinity_settings.name="crude-oil";
  const errors=c.verifyExportDocument(broken,plan,scene).join("\n");
  assert.match(errors,/провода/);
  assert.match(errors,/рецепт/);
  assert.match(errors,/смешиваются жидкости/);
});

test("Чертежная 2 сверяет слоты модулей и направление по документу",()=>{
  const plan=c.parsePlan(require("../../Чертежи/test-fixtures/Твёрдое_ракетное_топливо-build.json"),{eda:true});
  const scene=c.recipeBlockVariants(plan,plan.recipes.keys().next().value)[0];
  const document=c.blueprintDocument(scene,plan,"Блок");
  clean(c.verifyExportDocument(document,plan,scene));
  const machine=document.blueprint.entities.find(e=>e.recipe);
  machine.items[0].items.in_inventory.pop();
  machine.direction=((machine.direction||0)+4)%16;
  const errors=c.verifyExportDocument(document,plan,scene).join("\n");
  assert.match(errors,/модули/);
  assert.match(errors,/направление/);
});

test("Прототип с четырьмя positions подключается без повторного поворота",()=>{
  const raw=require("../../Чертежи/test-fixtures/pumpjack-build.json");
  const plan=c.parsePlan(raw,{eda:true}),id=raw.recipes[0].recipe;
  const machine=plan.recipes.get(id).machine;
  const p=machine.fluid_boxes[0].pipe_connections[0];
  assert(!p.position && p.positions.length===4);
  for (const direction of [0,4,8,12]) {
    const block=c.buildOrientedBlock(plan,id,direction);
    const doc=c.blueprintDocument(block,plan,"Нефть");
    clean(c.verifyExportDocument(doc,plan,block));
    const [dx,dy]=p.positions[direction/4], [sx,sy]=[[0,-1],[1,0],[0,1],[-1,0]][direction/4];
    const m=doc.blueprint.entities.find(e=>e.recipe===id && !e.mirror);
    assert(doc.blueprint.entities.some(e=>e.position.x===m.position.x+dx+sx &&
      e.position.y===m.position.y+dy+sy && ["pipe","pipe-to-ground"].includes(e.name)));
  }
});
