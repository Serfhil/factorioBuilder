import {it} from 'vitest';
import {readFileSync,writeFileSync} from 'node:fs';
import highsLoader from 'highs';
import {ModelIndex} from '../src/core/model';
import {defaultSettings,rankRecipes,resolveRows} from '../src/core/resolve';
import {solve,type HighsLike} from '../src/core/solver';
import type {Model,Plan,Recipe} from '../src/core/types';
it('диагностические сценарии ревью',async()=>{
 const m:Model=JSON.parse(readFileSync(new URL('../public/model.json',import.meta.url),'utf8'));
 const ix=new ModelIndex(m), h=await highsLoader() as unknown as HighsLike;
 const chosen=new Map<string,string>(), leaves=new Set<string>(), q=['se-astronomic-science-pack-4','se-deep-space-science-pack-4'];
 while(q.length){const item=q.shift()!;if(chosen.has(item)||leaves.has(item))continue;const r=rankRecipes(ix,item,{starred:[],hidden:[]}).main[0];if(!r){leaves.add(item);continue;}chosen.set(item,r);for(const g of m.recipes[r].ingredients)q.push(g.name);}
 for(const k of chosen.keys())leaves.delete(k);
 const p:Plan={version:3,name:'Ревью: две науки IV — 60/мин',raw:[...leaves],targets:['se-astronomic-science-pack-4','se-deep-space-science-pack-4'].map((item,i)=>({id:'T'+i,item,rate:1,settings:{}})),rows:[...new Set(chosen.values())].map(recipe=>({id:recipe,recipe,owner:'T0',custom:null}))};
 writeFileSync(new URL('../../review-artifacts/large-plan.json',import.meta.url),JSON.stringify(p,null,2));
 const outputs:any[]=[];
 for(const rate of [1/60000,1/60,1,100]){const plan={...p,targets:p.targets.map(t=>({...t,rate}))};const t=performance.now();const s=solve(m,{targets:plan.targets,rows:resolveRows(ix,plan,defaultSettings()),raw:plan.raw},h);outputs.push({rate,status:s.status,residual:s.residual,ms:performance.now()-t,deficit:s.deficit});}
 const recipe=(ingredients:any[],results:any[]):Recipe=>({name:{ru:'test',en:'test'},categories:['c'],time:1,main:null,allowProductivity:false,allowSpeed:true,allowConsumption:true,maxProductivity:0,allowedModuleCategories:null,hidden:false,hasMachine:true,icon:null,subgroup:'',order:'',ingredients,results:results.map(r=>({...r,amount:1,p:1,extra:0,ignoredByProd:0}))});
 const test:Model={...m,recipes:{cold:recipe([{name:'water',amount:1}],[{name:'steam',T:100}]),hot:recipe([{name:'steam',amount:1,minT:500}],[{name:'iron-plate'}])},machines:{M:{...m.machines['assembling-machine-2'],categories:['c'],speed:1}}};
 const rows=['cold','hot'].map(recipe=>({id:recipe,recipe,machine:'M',modules:[],beacon:{name:null,count:1,modules:[]}}));
 const s=solve(test,{targets:[{id:'T',item:'iron-plate',rate:1,settings:{}}],rows,raw:['water']},h);
 outputs.push({case:'100 C steam supplied to min 500 C recipe',status:s.status,residual:s.residual,deficit:s.deficit,imports:s.imports,crafts:Object.fromEntries(Object.entries(s.rows).map(([k,v])=>[k,v.crafts]))});
 writeFileSync(new URL('../../review-artifacts/simulation-probes.json',import.meta.url),JSON.stringify(outputs,null,2));
},120000);
