"use strict";

const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {coreFiles}=require("../../scripts/build-core");
const root=path.resolve(__dirname,"../..");
const files=dir=>fs.readdirSync(path.join(root,"js",dir),{recursive:true})
  .filter(file=>file.endsWith(".js")).map(file=>dir+"/"+file.replaceAll("\\","/")).sort();

test("Каждый модуль ядра включён в сборку один раз",()=>{
  assert.deepEqual([...coreFiles].sort(),files("core"));
});

test("HTML и Vite подключают одинаковый набор файлов построителя",()=>{
  const html=fs.readFileSync(path.join(root,"visualizer.html"),"utf8");
  const vite=fs.readFileSync(path.join(root,"../planner/app/vite.config.ts"),"utf8");
  const links=[...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m=>m[1]).filter(url=>!url.startsWith("#"));
  const assets=[...vite.matchAll(/\["\/(visualizer\.(?:html|css)|js\/[\w./-]+\.js)",/g)].map(m=>m[1]);
  assert.deepEqual(links.filter(file=>file.startsWith("js/ui/")).sort(),files("ui").map(file=>"js/"+file));
  assert.deepEqual([...links,"visualizer.html"].sort(),assets.sort());
  for (const file of links) assert.ok(fs.existsSync(path.join(root,file)),file);
});
test("Индекс рецептов соответствует атласу планировщика",()=>{
  const {buildIconIndex}=require("../../scripts/build-icon-index");
  const index=fs.readFileSync(path.join(root,"js/ui/recipeIcons.generated.js"),"utf8");
  assert.equal(index.replaceAll("\r\n","\n"),buildIconIndex());
});
