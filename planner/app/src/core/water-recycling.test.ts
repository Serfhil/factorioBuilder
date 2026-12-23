import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import highsLoader from 'highs';
import { ModelIndex } from './model';
import { defaultSettings, resolveRows } from './resolve';
import { solve, type HighsLike } from './solver';
import { topTargets } from './groups';
import { migrate } from '../state';
import { validateModelReferences } from './plan-file';
import type { Model, Plan } from './types';

it('очистка остатка космической воды работает без спроса на чистую воду, с модулями и подцелью', async () => {
 const m: Model = JSON.parse(readFileSync(new URL('../../public/model.json', import.meta.url), 'utf8'));
 const ix = new ModelIndex(m), highs = await highsLoader() as unknown as HighsLike;
 const recipes = ['se-biological-science-pack-1','se-vitamelange-extract','se-vitamelange-spice','se-vitamelange-bloom','se-vitamelange-nugget','se-pulverised-sand','se-biological-catalogue-1','se-bio-combustion-data','se-biomechanical-data','se-biochemical-data','se-genetic-data','se-bio-sludge-decontamination'];
 const plan: Plan = {version:3,name:'regression',surface:{name:'orbit',kind:'space'},raw:['water','crude-oil'],
  settings:{module:'productivity-module-4',moduleFallback:'speed-module-4',beacon:{name:'se-wide-beacon',count:1,module:'speed-module-4'}},
  targets:[{id:'T',item:recipes[0],rate:10,settings:{}},{id:'C',parent:'T',item:'se-biological-catalogue-1',rate:0,settings:{}}],
  rows:recipes.map((recipe,i)=>({id:recipe,recipe,owner:i<6?'T':'C',custom:null}))};
 const run = (p: Plan) => solve(m,{targets:topTargets(p),rows:resolveRows(ix,p,defaultSettings()),raw:p.raw},highs);
 const before = run(plan);
 const recipe = 'se-space-water-decontamination', item = 'se-contaminated-space-water';
 plan.rows.push({id:'cleanup',recipe,owner:'C',custom:null});
 expect(run(plan).rows.cleanup.crafts).toBe(0); // Original failure: optimizer skips the selected recipe.
 plan.rows.at(-1)!.consume = item;
 const solution = run(plan);
 expect(solution.status).toBe('ok');
 expect(solution.rows.cleanup.crafts).toBeGreaterThan(0);
 expect(solution.surplus[item] ?? 0).toBeLessThan(1e-9);
 expect(solution.imports[item] ?? 0).toBe(0);
 expect(solution.rows.cleanup.flows[item]).toBeCloseTo(-before.surplus[item],7);
 expect(solution.residual).toBeLessThan(1e-9);
 const restored = migrate(JSON.parse(JSON.stringify(plan)))!.plan;
 validateModelReferences(restored,m);
 expect(run(restored)).toEqual(solution);
 restored.rows.at(-1)!.consume = undefined;
 expect(run(restored).rows.cleanup.crafts).toBe(0);
});
