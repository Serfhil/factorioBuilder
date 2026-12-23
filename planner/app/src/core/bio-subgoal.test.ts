import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import highsLoader from 'highs';
import { ModelIndex } from './model';
import { rankRecipes, defaultSettings, resolveRows } from './resolve';
import { extractionRows, topTargets } from './groups';
import { solve, type HighsLike } from './solver';
import type { Model, Plan } from './types';
it('выделение биокаталога не меняет баланс загрязнённых жидкостей', async () => {
 const m: Model = JSON.parse(readFileSync(new URL('../../public/model.json', import.meta.url), 'utf8'));
 const ix = new ModelIndex(m), highs = await highsLoader() as unknown as HighsLike;
 for (const depth of [3,4,5,6]) {
  const chosen = new Map<string,string>(), raw = new Set<string>(), queue: [string,number][] = [['se-biological-science-pack-1',0]];
  while(queue.length) { const [it,d] = queue.shift()!; if(chosen.has(it) || raw.has(it)) continue;
   const recipe = d < depth ? rankRecipes(ix,it,{starred:[],hidden:[]}).main[0] : undefined;
   if(!recipe) {raw.add(it);continue;} chosen.set(it,recipe); for(const i of ix.recipe(recipe).ingredients)queue.push([i.name,d+1]); }
  for(const it of chosen.keys())raw.delete(it);
  const p: Plan = {version:3,name:'bio',targets:[{id:'T',item:'se-biological-science-pack-1',rate:1/60,settings:{}}],raw:[...raw],rows:[...new Set(chosen.values())].map(recipe=>({id:recipe,recipe,owner:'T',custom:null}))};
  const moved = new Set(extractionRows(m,p,'se-biological-catalogue-1'));
  const next: Plan = {...p,targets:[...p.targets,{id:'CAT',parent:'T',item:'se-biological-catalogue-1',rate:0,settings:{}}],rows:p.rows.map(r=>moved.has(r.id)?{...r,owner:'CAT'}:r)};
  const run = (p:Plan)=>solve(m,{targets:topTargets(p),rows:resolveRows(ix,p,defaultSettings()),raw:p.raw},highs);
  expect(run(next)).toEqual(run(p));
 }
});
