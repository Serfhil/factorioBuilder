import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import highsLoader from "highs";
import { ModelIndex } from "./model";
import { defaultSettings, resolveRows } from "./resolve";
import { solve, type HighsLike } from "./solver";
import { canExtract, extractionRows, factoryFlows, topTargets } from "./groups";
import type { Model, Plan } from "./types";

const model: Model = JSON.parse(readFileSync(new URL("../../public/model.json", import.meta.url), "utf-8"));
const ix = new ModelIndex(model);
let highs: HighsLike;
beforeAll(async () => { highs = (await highsLoader()) as unknown as HighsLike; });

const run = (plan: Plan) => {
  const rows = resolveRows(ix, plan, defaultSettings());
  return solve(model, { targets: topTargets(plan), rows, raw: plan.raw }, highs);
};
const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9 * Math.max(1, Math.abs(b)));

// химическая наука 1/с + стальные сундуки 0,5/с: сталь нужна и двигателям, и сундукам
const base = (): Plan => ({
  version: 3, name: "t",
  raw: ["iron-plate", "copper-plate", "petroleum-gas", "coal", "sulfur"],
  targets: [
    { id: "C", item: "chemical-science-pack", rate: 1, settings: {} },
    { id: "S", item: "steel-chest", rate: 0.5, settings: {} },
  ],
  rows: [
    ["chemical-science-pack", "C"], ["engine-unit", "C"], ["steel-plate", "C"], ["iron-gear-wheel", "C"], ["motor", "C"],
    ["advanced-circuit", "C"], ["electronic-circuit", "C"], ["copper-cable", "C"], ["plastic-bar", "C"], ["steel-chest", "S"],
  ].map(([recipe, owner]) => ({ id: recipe, recipe, owner, custom: null })),
});

/** Как действие extract в state.ts. */
function extract(plan: Plan, rowId: string): Plan {
  const item = canExtract(model, plan, rowId)!;
  const parent = plan.rows.find((r) => r.id === rowId)!.owner!;
  const moved = new Set(extractionRows(model, plan, rowId));
  return {
    ...plan,
    targets: [...plan.targets, { id: "sub:" + item, item, rate: 0, settings: {}, parent }],
    rows: plan.rows.map((r) => (moved.has(r.id) ? { ...r, owner: "sub:" + item } : r)),
  };
}

describe("подцели", () => {
  it("выделение двигателей: уходит своя цепочка, общая сталь остаётся у науки", () => {
    const moved = extractionRows(model, base(), "engine-unit").sort();
    // шестерни и моторы работают только на двигатели; сталь нужна и сундукам — остаётся
    expect(moved).toEqual(["engine-unit", "iron-gear-wheel", "motor"]);
  });

  it("предмет цели и уже выделенный предмет выделить нельзя", () => {
    expect(canExtract(model, base(), "chemical-science-pack")).toBeNull();
    const p = extract(base(), "engine-unit");
    expect(canExtract(model, p, "engine-unit")).toBeNull();
  });

  it("выделение не меняет расчёт; темп подцели = потребность науки", () => {
    const before = run(base());
    const p = extract(base(), "engine-unit");
    const after = run(p);
    for (const r of p.rows) close(after.rows[r.id].crafts, before.rows[r.id].crafts);
    const f = factoryFlows(p, after);
    close(f.subRate["sub:engine-unit"], after.consumption["engine-unit"]);
    // подсистема получает сталь из группы науки
    const steelIn = f.groups["sub:engine-unit"].inputs.find((x) => x.item === "steel-plate")!;
    expect(steelIn.parts.map((x) => x.party)).toEqual(["C"]);
    close(steelIn.total, after.consumption["steel-plate"] - 0.5 * model.recipes["steel-chest"].ingredients[0].amount);
  });

  it("сталь: всего и на какую подсистему — суммы сходятся с решением", () => {
    const p = extract(base(), "engine-unit");
    const s = run(p);
    const f = factoryFlows(p, s);
    const use = f.usage["steel-plate"];
    expect(new Set(use.map((x) => x.party))).toEqual(new Set(["sub:engine-unit", "S"]));
    close(use.reduce((a, x) => a + x.amount, 0), s.consumption["steel-plate"]);
    // группа науки отдаёт сталь двум потребителям, сумма = её выпуск
    const out = f.groups.C.outputs.find((x) => x.item === "steel-plate")!;
    close(out.total, s.production["steel-plate"]);
    expect(new Set(out.parts.map((x) => x.party))).toEqual(new Set(["sub:engine-unit", "S"]));
  });

  it("сырьё делится между группами без потерь", () => {
    const p = extract(base(), "engine-unit");
    const s = run(p);
    const f = factoryFlows(p, s);
    let iron = 0;
    for (const gf of Object.values(f.groups)) iron += gf.inputs.find((x) => x.item === "iron-plate")?.total ?? 0;
    close(iron, s.imports["iron-plate"]);
  });
});

describe("настройки: глобальные → фабрика → цель → подцель", () => {
  it("каждый уровень наследует предыдущий, пока не переопределит", async () => {
    const { settingsForTarget } = await import("./resolve");
    const G = { ...defaultSettings(), module: "speed-module" };
    const p: Plan = {
      ...base(), settings: { module: "speed-module-2" },
      targets: [
        { id: "C", item: "chemical-science-pack", rate: 1, settings: { beacon: { name: "beacon", count: 2, module: null } } },
        { id: "E", item: "engine-unit", rate: 0, settings: { module: "speed-module-3" }, parent: "C" },
        { id: "S", item: "steel-chest", rate: 0.5, settings: {} },
      ],
    };
    expect(settingsForTarget(p, null, G).module).toBe("speed-module-2"); // фабрика поверх глобальных
    expect(settingsForTarget(p, "S", G).module).toBe("speed-module-2"); // цель без своих — как фабрика
    const e = settingsForTarget(p, "E", G);
    expect(e.module).toBe("speed-module-3"); // подцель — своё
    expect(e.beacon.count).toBe(2); // а маяк — от родительской цели
  });
});
