import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import highsLoader from "highs";
import { ModelIndex } from "./model";
import { rankRecipes, resolveRows, defaultSettings } from "./resolve";
import { solve, type HighsLike } from "./solver";
import { extractionRows, topTargets } from "./groups";
import type { Model, Plan } from "./types";

/*
 * Регрессия по всему дампу: каждый научный пакет, автонастройка на глубину 1…7 (первый основной
 * рецепт, листья — сырьё). Ни один каталог, данные, открытие или пакет не должен оказаться
 * в «Не хватает», баланс — точный. Без имён предметов в проверках: сработает и на другом дампе.
 */
const model: Model = JSON.parse(readFileSync(new URL("../../public/model.json", import.meta.url), "utf-8"));
const ix = new ModelIndex(model);
let highs: HighsLike;
beforeAll(async () => { highs = (await highsLoader()) as unknown as HighsLike; });

function deepPlan(item: string, maxDepth: number): Plan {
  const chosen = new Map<string, string>(); const leaves = new Set<string>();
  const q: [string, number][] = [[item, 0]];
  while (q.length) {
    const [it, d] = q.shift()!;
    if (chosen.has(it) || leaves.has(it)) continue;
    const rk = rankRecipes(ix, it, { starred: [], hidden: [] });
    if (d >= maxDepth || !rk.main.length) { leaves.add(it); continue; }
    chosen.set(it, rk.main[0]);
    for (const g of ix.recipe(rk.main[0]).ingredients) q.push([g.name, d + 1]);
  }
  for (const k of chosen.keys()) leaves.delete(k);
  return { version: 3, name: "", raw: [...leaves], targets: [{ id: "T", item, rate: 1 / 60, settings: {} }],
    rows: [...chosen.values()].map((recipe, i) => ({ id: "r" + i, recipe, owner: "T", custom: null })) };
}
const run = (plan: Plan) => solve(model, { targets: topTargets(plan), rows: resolveRows(ix, plan, defaultSettings()), raw: plan.raw }, highs);
const science = /catalogue|insight|science-pack|-data$/;
const junk = /junk|empty/;

it("все научные пакеты × глубина 1…7: наука не в дефиците, баланс точный", () => {
  const packs = Object.keys(model.items).filter((k) => /science-pack/.test(k) && ix.recipesFor(k).length);
  expect(packs.length).toBeGreaterThan(10);
  const bad: string[] = [];
  for (const p of packs) for (let d = 1; d <= 7; d++) {
    const s = run(deepPlan(p, d));
    if (s.status !== "ok") { bad.push(`${p}:${d} ${s.status}`); continue; }
    const def = Object.keys(s.deficit).filter((k) => science.test(k) && !junk.test(k));
    if (def.length) bad.push(`${p}:${d} дефицит ${def.join(",")}`);
    if (s.residual > 1e-9) bad.push(`${p}:${d} невязка ${s.residual.toExponential(1)}`);
  }
  expect(bad).toEqual([]);
}, 120000);

it("каталог в подцели работает (случай из ревью: материальная наука 2, каталог 2)", () => {
  const plan = deepPlan("se-material-science-pack-2", 5);
  const row = plan.rows.find((r) => r.recipe === "se-material-catalogue-2")!;
  const moved = new Set(extractionRows(model, plan, row.id));
  const p: Plan = {
    ...plan,
    targets: [...plan.targets, { id: "CAT", item: "se-material-catalogue-2", rate: 0, settings: {}, parent: "T" }],
    rows: plan.rows.map((r) => (moved.has(r.id) ? { ...r, owner: "CAT" } : r)),
  };
  const s = run(p);
  expect(s.status).toBe("ok");
  const idle = p.rows.filter((r) => r.owner === "CAT" && s.rows[r.id].crafts === 0).map((r) => r.recipe);
  expect(idle).toEqual([]);
  expect(Object.keys(s.deficit).filter((k) => science.test(k) && !junk.test(k))).toEqual([]);
  expect(s.residual).toBeLessThan(1e-9);
});
