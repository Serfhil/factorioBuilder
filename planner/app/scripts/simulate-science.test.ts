// npm.cmd test -- scripts/simulate-science.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import highsLoader from "highs";
import { ModelIndex } from "../src/core/model";
import { defaultSettings, rankRecipes, resolveRows } from "../src/core/resolve";
import { solve, type HighsLike } from "../src/core/solver";
import type { Model, Plan } from "../src/core/types";

const model: Model = JSON.parse(readFileSync(new URL("../public/model.json", import.meta.url), "utf8"));
const ix = new ModelIndex(model);
const packs = ["se-astronomic-science-pack-4", "se-deep-space-science-pack-4"];

function build(items: string[], depth: number, rate: number, direct = false): Plan {
  const chosen = new Map<string, string>();
  const leaves = new Set<string>();
  const q: [string, number][] = items.map((item) => [item, 0]);
  while (q.length) {
    const [item, d] = q.shift()!;
    if (chosen.has(item) || leaves.has(item)) continue;
    const candidates = d < depth ? rankRecipes(ix, item, { starred: [], hidden: [] }).main : [];
    // Дополнительный сценарий: не выбираем упаковку/распаковку как способ получить ресурс.
    const container = (name: string) => /(?:^|-)(?:barrel|canister)(?:-|$)/.test(name);
    const r = candidates.find((rn) => {
      const ingredients = model.recipes[rn].ingredients;
      return !direct || (!container(item) && !(ingredients.length === 1 && container(ingredients[0].name)));
    });
    if (!r) { leaves.add(item); continue; }
    chosen.set(item, r);
    for (const ing of model.recipes[r].ingredients) q.push([ing.name, d + 1]);
  }
  for (const item of chosen.keys()) leaves.delete(item);
  return {
    version: 3, name: items.map((it) => ix.itemName(it)).join(" + "), raw: [...leaves],
    targets: items.map((item, i) => ({ id: `T${i}`, item, rate, settings: {} })),
    rows: [...new Set(chosen.values())].map((recipe) => ({ id: recipe, recipe, owner: "T0", custom: null })),
  };
}

it("симуляция астрономической и глубокой космической науки 4", async () => {
  const highs = await highsLoader() as unknown as HighsLike;
  const reports = [];
  const critical = /science-pack|catalogue|insight|significant-data|quantum-processor/;
  const named = (values: Record<string, number>) => Object.entries(values)
    .sort((a, b) => b[1] - a[1])
    .map(([id, perSecond]) => ({ id, name: ix.itemName(id), perMinute: perSecond * 60 }));
  const cases = [[packs[0]], [packs[1]], packs].flatMap((items) => [
    ...[...Array.from({ length: 10 }, (_, i) => i + 1), 100].flatMap((depth) =>
      (depth === 100 ? [1 / 60, 1] : [1]).map((rate) => ({ items, depth, rate, direct: false }))),
    ...[1 / 60, 1].map((rate) => ({ items, depth: 100, rate, direct: true })),
  ]);
  cases.push({ items: [packs[1]], depth: 5, rate: 1, direct: true });
  for (const { items, depth, rate, direct } of cases) {
        const p = build(items, depth, rate, direct);
        const rows = resolveRows(ix, p, defaultSettings());
        const started = performance.now();
        const s = solve(model, { targets: p.targets, rows, raw: p.raw }, highs);
        const elapsedMs = performance.now() - started;
        const idle = rows.filter((r) => s.rows[r.id]?.crafts === 0).map((r) => ({ id: r.recipe, name: model.recipes[r.recipe].name.ru }));
        const report = {
          items, name: p.name, sourceMode: direct ? "без упаковочных рецептов" : "по умолчанию", depth: depth === 100 ? "full" : depth, targetPerMinute: rate * 60,
          status: s.status, message: s.message, elapsedMs, rows: rows.length,
          activeRows: rows.filter((r) => (s.rows[r.id]?.crafts ?? 0) > 0).length,
          unresolvedRows: p.rows.length - rows.length,
          residual: s.residual, electricMW: s.power.electric / 1e6,
          machines: Object.values(s.rows).reduce((sum, r) => sum + r.machines, 0),
          imports: named(s.imports), deficit: named(s.deficit), surplus: named(s.surplus),
          cycles: Object.keys(s.cycles).map((id) => ({ id, name: ix.itemName(id) })),
          relaxed: s.relaxed ?? [], idle,
          criticalDeficit: Object.keys(s.deficit).filter((id) => critical.test(id)),
          criticalIdle: idle.filter((r) => critical.test(r.id)),
        };
        reports.push(report);
        console.log(JSON.stringify({ items, depth: report.depth, perMin: rate * 60, rows: rows.length,
          active: report.activeRows, status: s.status, residual: s.residual, ms: Math.round(elapsedMs),
          deficit: report.deficit.map((d) => d.id), criticalIdle: report.criticalIdle.map((r) => r.id) }));
  }
  writeFileSync(new URL("../../science-simulation.json", import.meta.url), JSON.stringify({
    assumptions: { machine: "самая быстрая подходящая", modules: "нет", beacons: "нет", recipes: "первый основной рецепт по сортировке планировщика", surfaceConstraints: "как в текущем решателе" },
    warnings: reports.filter((r) => r.criticalDeficit.length || r.criticalIdle.length).map((r) => ({
      name: r.name, depth: r.depth, sourceMode: r.sourceMode, targetPerMinute: r.targetPerMinute,
      criticalDeficit: r.criticalDeficit, criticalIdle: r.criticalIdle,
    })), reports,
  }, null, 2));
  // Проверяем сходимость. Недостатки выбранных цепочек сохраняем в warnings отчёта.
  expect(reports.filter((r) => r.status !== "ok" || r.residual > 1e-9)
    .map((r) => ({ name: r.name, depth: r.depth, sourceMode: r.sourceMode, status: r.status, residual: r.residual }))).toEqual([]);
}, 180000);
