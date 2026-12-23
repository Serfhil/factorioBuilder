"use strict";
// node blueprint_builder/scripts/verify-engines.js <входы> <отчёты> [1|2] [список id через запятую] [--save-best] [--jobs=3] [--timeout=120]
const fs=require("node:fs"),path=require("node:path"),{execFile}=require("node:child_process");
const {inflateSync}=require("node:zlib"),{createHash}=require("node:crypto");
const saveBest=process.argv.includes("--save-best");
function integerOption(key,fallback,maximum) {
  const arg=process.argv.slice(2).find(s=>s.startsWith("--"+key+"="));
  if (!arg) return fallback;
  const n=Number(arg.slice(key.length+3));
  if (!Number.isInteger(n) || n<1 || n>maximum) throw Error("Проверьте --"+key+" (1–"+maximum+").");
  return n;
}
const concurrency=integerOption("jobs",3,64),timeout=1000*integerOption("timeout",120,86400);
const [inputs,output,engine="2",names,child]=process.argv.slice(2).filter(arg=>
  arg!=="--save-best" && !/^--(jobs|timeout)=/.test(arg));
if (saveBest) {
  const relative=path.relative(path.resolve(__dirname,"../../output"),path.resolve(output));
  if (path.isAbsolute(relative) || relative.startsWith("..")) throw Error("Чертежи сохраняются только внутри output/");
}
async function inspect(id) {
  if (!/^[\p{L}\p{N} _.()-]+$/u.test(id)) throw Error("Недопустимое имя плана");
  const core=require("../js/builderTestContext")();
  const raw=JSON.parse(fs.readFileSync(path.join(inputs,id+"-build.json"),"utf8"));
  const start=performance.now(),timing={};
  let plan;
  try {plan=core.parsePlan(raw,{eda:engine==="2"})}
  catch(error) {return {id,engine,status:"parse-error",error:error.message}}
  const result=core.createScenarioSearch(plan).run({},step=>timing[step]=Math.round(performance.now()-start),
    ()=>timing.first??=Math.round(performance.now()-start));
  result.accepted.sort((a,b)=>core.compareScenarioMetrics(a.metrics,b.metrics,plan));
  const variants=[];
  for (const {scene,metrics,choices} of result.accepted) {
    const errors=core.validateFinalScene(scene,plan);
    const str=await core.factorioString(scene,plan,"Проверка");
    const document=JSON.parse(inflateSync(Buffer.from(str.slice(1),"base64")));
    if (engine==="2") errors.push(...core.verifyExportDocument(document,plan,scene));
    if (errors.length || !document.blueprint.entities.length) throw Error(errors.join("\n")||"Пустой экспорт");
    if (saveBest && !variants.length) {
      const file=await core.factorioString(scene,plan,id);
      const saved=JSON.parse(inflateSync(Buffer.from(file.slice(1),"base64")));
      if (engine==="2" && core.verifyExportDocument(saved,plan,scene).length) throw Error("Ошибка экспорта "+id);
      fs.writeFileSync(path.join(output,"blueprints",id+".txt"),file);
    }
    const terminals=[];
    if (engine==="2") for (const g of result.network.resources) for (const input of [true,false]) {
      const rate=input?g.externalInput:g.externalOutput;
      const expected=g.fluid?Number(rate>0):input?g.inputBelts:g.outputBelts;
      const actual=scene.entities.filter(e=>e.kind===(input?"source":"sink") &&
        e.resource===g.name && !!e.fluid===g.fluid).length;
      if (actual || expected) terminals.push({name:g.name,input,rate,expected,actual});
    }
    variants.push({steps:choices.map(c=>c.id),metrics,...(engine==="2"?{terminals}:{}),
      hash:createHash("sha256").update(JSON.stringify(document)).digest("hex")});
  }
  return {id,engine,status:variants.length?"ok":"no-layout",variants,
    timing:{...timing,total:Math.round(performance.now()-start)},peakKiB:process.resourceUsage().maxRSS,
    failures:result.rejected.map(r=>({path:r.choices.map(c=>c.id),errors:r.errors}))};
}
async function batch() {
  fs.mkdirSync(output,{recursive:true});
  if (saveBest) fs.mkdirSync(path.join(output,"blueprints"),{recursive:true});
  const jobs=names?names.split(","):fs.readdirSync(inputs).filter(f=>f.endsWith("-build.json")).map(f=>f.slice(0,-11));
  await Promise.all(Array.from({length:Math.min(jobs.length,concurrency)},async()=>{
    while(jobs.length){
      const id=jobs.shift();
      if (!/^[\p{L}\p{N} _.()-]+$/u.test(id)) throw Error("Недопустимое имя плана");
      const result=await new Promise(resolve=>execFile(process.execPath,[__filename,inputs,output,engine,id,"child",...(saveBest?["--save-best"]:[])],
        {windowsHide:true,timeout,maxBuffer:16*1024*1024},(error,out,err)=>{
          if(error)resolve({id,status:error.killed?"timeout":"error",error:err||error.message});
          else resolve(JSON.parse(out));
        }));
      console.log(id,result.status,result.variants?.length??"",result.timing?.total??"",result.error?.slice(0,105)??"");
      fs.writeFileSync(path.join(output,id+".json"),JSON.stringify(result,null,2));
    }
  }));
}
if (child) inspect(names).then(r=>console.log(JSON.stringify(r)),e=>console.log(JSON.stringify({id:names,status:"error",error:e.stack})));
else batch().catch(e=>{console.error(e);process.exitCode=1});
