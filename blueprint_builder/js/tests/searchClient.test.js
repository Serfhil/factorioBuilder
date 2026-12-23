const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {Worker}=require("node:worker_threads"),{buildCoreSource}=require("../../scripts/build-core");
const root=path.join(__dirname,".."),read=file=>fs.readFileSync(path.join(root,file),"utf8");

test("Сгенерированное ядро соответствует исходникам",()=>{
  assert.equal(read("builderCore.generated.js").replace(/\r\n/g,"\n"),buildCoreSource().replace(/\r\n/g,"\n"));
});

test("Фоновый поиск совпадает с ядром, повторно используется и отменяется",{timeout:60000},async()=>{
  const workers=[],urls=new Map();let nextUrl=0;
  class BrowserBlob {constructor(parts) {this.source=parts.join("")}}
  class BrowserWorker {
    constructor(url) {
      const bootstrap=`const {parentPort}=require("node:worker_threads");
        globalThis.self={postMessage:data=>parentPort.postMessage(data)};
        parentPort.on("message",data=>self.onmessage({data}));\n`;
      this.thread=new Worker(bootstrap+urls.get(url),{eval:true});this.terminated=false;
      this.exit=new Promise(resolve=>this.thread.once("exit",resolve));
      this.thread.on("message",data=>this.onmessage?.({data}));
      this.thread.on("error",error=>this.onerror?.({message:error.message,preventDefault(){}}));
      this.thread.on("messageerror",()=>this.onmessageerror?.());workers.push(this);
    }
    postMessage(data) {this.thread.postMessage(data)}
    terminate() {this.terminated=true;return this.thread.terminate()}
  }
  const URL={createObjectURL(blob){const url=String(++nextUrl);urls.set(url,blob.source);return url},
    revokeObjectURL(url){urls.delete(url)}};
  const sandbox=vm.createContext({Worker:BrowserWorker,Blob:BrowserBlob,URL});
  vm.runInContext(read("builderCore.generated.js")+"\n"+read("ui/searchClient.js"),sandbox);
  const raw=JSON.parse(read("../Чертежи/fluid-example-build.json"));
  const core=require("../builderTestContext")(),plan=core.parsePlan(raw);
  plan.widgets=undefined;
  const options={limit:2,perScenario:1},expected=core.createScenarioSearch(plan).run(options);
  const client=sandbox.createSearchClient({raw},4),progress=[];
  try {
    const first=await client.run(options,(step,total)=>progress.push([step,total]));
    assert(expected.accepted.length>0);
    assert.equal(JSON.stringify(first),JSON.stringify(expected));
    assert.deepEqual(progress,[[1,4],[2,4],[3,4],[4,4],[5,4]]);
    const layouts=[],events=[];
    const streamed=await client.run(options,step=>events.push(step),layout=>{
      events.push("layout");
      assert.equal(layout.errors.length,0);
      assert.equal(layout.scene.scenarioFinal,true);
      layouts.push(layout);
    });
    assert.equal(events[0],"layout");
    assert(layouts.length>0);
    assert.equal(streamed.accepted.length,layouts.length);
    layouts.forEach((layout,index)=>assert.equal(streamed.accepted[index],layout));
    const second=await client.run(options);
    assert.equal(JSON.stringify(second),JSON.stringify(expected));assert.equal(workers.length,1);
    await assert.rejects(client.run({...options,limit:0}));
    assert.equal(JSON.stringify(await client.run(options)),JSON.stringify(expected));
    assert.equal(workers.length,1);assert(!workers[0].terminated);
    for(let i=0;i<expected.accepted.length;i++) {
      assert.equal(first.accepted[i].scene===first.baseline?.scene,
        expected.accepted[i].scene===expected.baseline?.scene);
    }
    let received=0;
    const cancelled=client.run(options,undefined,()=>{received++;client.cancel()});
    await assert.rejects(cancelled,{name:"AbortError"});assert(workers[0].terminated);
    assert.equal(received,1);
    const replaced=client.run(options),replacement=client.run(options);
    await assert.rejects(replaced,{name:"AbortError"});
    assert.equal(JSON.stringify(await replacement),JSON.stringify(expected));
    assert(workers[1].terminated);
    const pending=client.run(options);client.dispose();
    await assert.rejects(pending,{name:"AbortError"});
    await assert.rejects(client.run(options),/закрыт/);
    assert(workers.every(worker=>worker.terminated));
    await Promise.all(workers.map(worker=>worker.exit));
    assert.equal(urls.size,0);
  } finally {
    client.dispose();
    await Promise.all(workers.map(worker=>worker.terminated?worker.exit:worker.terminate()));
  }
});
