import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import highsLoader from "highs";
import { ModelIndex } from "./model";
import { defaultSettings, rankRecipes, resolveRows } from "./resolve";
import { automaticImports, solve, type HighsLike } from "./solver";
import type { Model, Plan } from "./types";

const model: Model = JSON.parse(readFileSync(new URL("../../public/model.json", import.meta.url), "utf8"));
const ix = new ModelIndex(model);
let highs: HighsLike;
beforeAll(async () => { highs = await highsLoader() as unknown as HighsLike; });
const run = (p: Plan) => solve(model, { targets: p.targets, rows: resolveRows(ix, p, defaultSettings()), raw: p.raw, produce: p.produce }, highs);

function bioPlan(sand: string | null): Plan {
  const root = "se-biological-science-pack-1";
  const vita = new Set(["se-vitamelange-extract", "se-vitamelange-spice", "se-vitamelange-bloom", "se-vitamelange-nugget"]);
  const chosen = new Map<string, string>();
  const leaves = new Set<string>();
  const q: [string, number][] = [[root, 0]];
  while (q.length) {
    const [item, depth] = q.shift()!;
    if (chosen.has(item) || leaves.has(item)) continue;
    const r = item === "sand" ? sand : depth < 3 || vita.has(item) ? rankRecipes(ix, item, { starred: [], hidden: [] }).main[0] : null;
    if (!r) { leaves.add(item); continue; }
    chosen.set(item, r);
    for (const x of model.recipes[r].ingredients) q.push([x.name, depth + 1]);
  }
  return {
    version: 3, name: "Биопакет до самородка", raw: [...leaves],
    targets: [{ id: "T", item: root, rate: 1 / 60, settings: {} }],
    rows: [...new Set(chosen.values())].map((recipe) => ({ id: recipe, recipe, owner: "T", custom: null })),
  };
}

it.each(["sand", "se-pulverised-sand"])("биопакет 1: %s использует побочный камень и завозит недостающее без разгона витамеланжа", (sand) => {
  const base = run(bioPlan(null));
  const plan = bioPlan(sand);
  // Камень уже есть среди выходов самородка; не помечаем его сырьём вручную.
  plan.raw = plan.raw.filter((it) => it !== "stone");
  const s = run(plan);
  const vita = "se-vitamelange";
  expect(base.status).toBe("ok");
  expect(s.status).toBe("ok");
  expect(s.imports[vita]).toBeCloseTo(base.imports[vita], 10);
  expect(s.imports.stone).toBeGreaterThan(0);
  expect(s.deficit.stone).toBeUndefined();
  expect(s.surplus.stone).toBeUndefined();
  expect(s.residual).toBeLessThan(1e-12);
});

it("явный запрет ввоза камня сохраняется независимо от побочного выхода", () => {
  const p = bioPlan("sand");
  p.produce = ["stone"];
  const s = run(p);
  expect(automaticImports(model, p).has("stone")).toBe(false);
  expect(s.status).toBe("ok");
  expect(s.imports.stone).toBeUndefined();
  expect(s.imports["se-vitamelange"]).toBeGreaterThan(run(bioPlan(null)).imports["se-vitamelange"] * 2);
});

it("добавленная добыча камня покрывает нехватку, не разгоняя витамеланж", () => {
  const p = bioPlan("sand");
  p.rows.push({ id: "mine:stone", recipe: "mine:stone", owner: "T", custom: null });
  const s = run(p);
  expect(automaticImports(model, p).has("stone")).toBe(false);
  expect(s.status).toBe("ok");
  expect(s.imports.stone).toBeUndefined();
  expect(s.rows["mine:stone"].crafts).toBeGreaterThan(0);
  expect(s.imports["se-vitamelange"]).toBeCloseTo(run(bioPlan(null)).imports["se-vitamelange"], 10);
  expect(s.residual).toBeLessThan(1e-12);
});
