import { ModelIndex } from './model';
import { netPerCraft } from './effects';
import { mainProduct, solve, type HighsLike } from './solver';
import { planForBuildSurface, resolveRows } from './resolve';
import { topTargets } from './groups';
import type { ChainSettings, Plan, RecipePrefs, Surface } from './types';

/** Consumers with a positive net use of the selected surplus. */
export function consumersFor(ix: ModelIndex, item: string, needed?: Set<string>) {
  return [...new Set(ix.consumers.get(item) ?? [])].filter(rn => {
    const r = ix.recipe(rn), net = netPerCraft(r, 0);
    return !r.hidden && ix.machinesFor(rn).length > 0 && (net.get(item) ?? 0) < 0 &&
      (!needed || [...net].some(([it, v]) => v > 0 && needed.has(it)));
  });
}

/** Single-input reuse is automatic; every addition is re-solved. */
export function reuseSurplus(ix: ModelIndex, initial: Plan, defaults: ChainSettings, highs: HighsLike, id: () => string,
  prefs: RecipePrefs = { starred: [], hidden: [] }, buildSurface?: Surface): Plan {
  let plan = initial;
  const resolve = (candidate: Plan) => resolveRows(ix, planForBuildSurface(ix, candidate, defaults, buildSurface), defaults);
  for (let step = 0; step < 40 && plan.rows.length < 40; step++) {
    const resolved = resolve(plan);
    if (resolved.length !== plan.rows.length) break;
    const solution = solve(ix.m, { targets: topTargets(plan), rows: resolved, raw: plan.raw, produce: plan.produce }, highs);
    if (solution.status !== 'ok') break;
    const needed = new Set([...Object.keys(solution.imports), ...Object.keys(solution.deficit)]);
    let added = false;
    for (const item of Object.keys(solution.surplus)) {
      const options = consumersFor(ix, item, needed).filter(rn => !prefs.hidden.includes(rn) && !plan.rows.some(r => r.recipe === rn) && new Set(ix.recipe(rn).ingredients.map(i => i.name)).size === 1)
        .sort((a, b) => Number(prefs.starred.includes(b)) - Number(prefs.starred.includes(a)));
      for (const recipe of options) {
      const owner = plan.rows.find(r => ix.recipe(r.recipe).ingredients.some(i => needed.has(i.name) && ix.recipe(recipe).results.some(o => o.name === i.name)))?.owner ?? plan.targets[0]?.id ?? null;
      const row = { id: id(), recipe, owner, custom: null, mainProduct: mainProduct(ix.m, recipe) ?? undefined };
      const trial = { ...plan, rows: [...plan.rows, row] };
      const trialRows = resolve(trial);
      if (!trialRows.some(r => r.id === row.id)) continue;
      const next = solve(ix.m, { targets: topTargets(trial), rows: trialRows, raw: trial.raw, produce: trial.produce }, highs);
      if (next.status !== 'ok' || (next.rows[row.id]?.crafts ?? 0) <= 0 || (next.surplus[item] ?? 0) >= solution.surplus[item] - 1e-9) continue;
      plan = trial; added = true; break;
      }
      if (added) break;
    }
    if (!added) break;
  }
  return plan;
}
