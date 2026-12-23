import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import highsLoader from "highs";
import { ModelIndex } from "./model";
import { rankRecipes, resolveRows, defaultSettings } from "./resolve";
import { solve, type HighsLike } from "./solver";
import type { Model, Plan } from "./types";

const model: Model = JSON.parse(readFileSync(new URL("../../public/model.json", import.meta.url), "utf-8"));
const ix = new ModelIndex(model);

/** Как автонастройка: раскрываем всё, что можно, первым основным рецептом; листья — сырьё. */
function deepPlan(item: string, maxDepth: number): Plan {
  const chosen = new Map<string, string>();
  const leaves = new Set<string>();
  const queue: [string, number][] = [[item, 0]];
  while (queue.length) {
    const [it, d] = queue.shift()!;
    if (chosen.has(it) || leaves.has(it)) continue;
    const rk = rankRecipes(ix, it, { starred: [], hidden: [] });
    if (d >= maxDepth || !rk.main.length) { leaves.add(it); continue; }
    const r = rk.main[0];
    chosen.set(it, r);
    for (const ing of ix.recipe(r).ingredients) queue.push([ing.name, d + 1]);
  }
  for (const it of chosen.keys()) leaves.delete(it);
  return {
    version: 3, name: "deep", raw: [...leaves],
    targets: [{ id: "T", item, rate: 1 / 60, settings: {} }],
    rows: [...chosen.values()].map((recipe, i) => ({ id: "r" + i, recipe, owner: "T", custom: null })),
  };
}

it("энергетический пакет 4: дефицит только в корнях петель без входа, вся цепочка науки работает", async () => {
  const real = (await highsLoader()) as unknown as HighsLike;
  const highs: HighsLike = { solve: (lp, o) => { if (process.env.LPDUMP) writeFileSync(process.env.LPDUMP, lp); return real.solve(lp, o); } };
  // план нарочно «глупый»: вода из бочек, потоки из канистр — петли без входа (руда теперь добывается бурами)
  const plan = deepPlan("se-energy-science-pack-4", 8);
  const rows = resolveRows(ix, plan, defaultSettings());
  const s = solve(model, { targets: plan.targets, rows, raw: plan.raw }, highs);
  if (s.status !== "ok") throw new Error(s.status + ": " + s.message);
  expect(s.residual).toBeLessThan(1e-12);
  // каталоги, пакеты и данные производятся, а не попадают в «Не хватает»
  const science = rows.filter((r) => /catalogue|science-pack|insight|significant-data|quantum-processor/.test(r.recipe));
  expect(science.length).toBeGreaterThan(10);
  expect(science.filter((r) => s.rows[r.id].crafts === 0).map((r) => r.recipe)).toEqual([]);
  // дефицит — только у дешёвого корня каждой петли (то, что игрок пометит сырьём)
  expect(Object.keys(s.deficit).sort()).toEqual(["se-ion-stream", "se-plasma-stream", "se-space-water", "steam"]);
});

it("энергетический пакет 4, автонастройка на любую глубину: каталоги и пакеты производятся", async () => {
  const highs = (await highsLoader()) as unknown as HighsLike;
  for (let depth = 1; depth <= 8; depth++) {
    const plan = deepPlan("se-energy-science-pack-4", depth);
    const rows = resolveRows(ix, plan, defaultSettings());
    const s = solve(model, { targets: plan.targets, rows, raw: plan.raw }, highs);
    expect(s.status, `глубина ${depth}`).toBe("ok");
    expect(s.residual, `глубина ${depth}`).toBeLessThan(1e-12);
    const bad = Object.keys(s.deficit).filter((it) => /catalogue|science-pack|insight|significant-data|quantum-processor/.test(it));
    expect(bad, `глубина ${depth}: дефицит ${Object.keys(s.deficit).join(", ")}`).toEqual([]);
    const idle = rows.filter((r) => /catalogue|science-pack/.test(r.recipe) && s.rows[r.id].crafts === 0).map((r) => r.recipe);
    expect(idle, `глубина ${depth}`).toEqual([]);
  }
});
