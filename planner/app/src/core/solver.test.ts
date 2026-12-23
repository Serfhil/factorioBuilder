import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import highsLoader from "highs";
import { rowEffects } from "./effects";
import { mainProduct, solve, type HighsLike, type SolveInput } from "./solver";
import { ModelIndex } from "./model";
import { autoPick, effectiveSettings, rankRecipes, resolveRow, defaultSettings } from "./resolve";
import { parseRate, toDisplay } from "./units";
import type { Model, Plan, ResolvedRow as Row } from "./types";

const model: Model = JSON.parse(readFileSync(new URL("../../public/model.json", import.meta.url), "utf-8"));
let highs: HighsLike;
beforeAll(async () => {
  highs = (await highsLoader()) as unknown as HighsLike;
});

const row = (recipe: string, machine: string, modules: (string | null)[] = [], beacon?: Row["beacon"]): Row => ({
  id: recipe, recipe, machine, modules, beacon: beacon ?? { name: null, count: 0, modules: [] },
});
const plan = (targets: [string, number][], rows: Row[], raw: string[] = []): SolveInput => ({
  rows, raw, targets: targets.map(([item, rate]) => ({ item, rate })),
});
const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9 * Math.max(1, Math.abs(b)));

describe("базовый расчёт", () => {
  it("электросхемы 1/с в assembling-machine-2", () => {
    const s = solve(model, plan([["electronic-circuit", 1]], [row("electronic-circuit", "assembling-machine-2")]), highs);
    expect(s.status).toBe("ok");
    const r = model.recipes["electronic-circuit"];
    const speed = model.machines["assembling-machine-2"].speed;
    close(s.rows["electronic-circuit"].crafts, 1);
    close(s.rows["electronic-circuit"].machines, r.time / speed);
    close(s.imports["copper-cable"], 3);
    close(s.imports["stone-tablet"], 1);
    expect(s.residual).toBeLessThan(1e-9);
  });

  it("цепочка: схемы + кабель — кабель не ввозится, а производится", () => {
    const s = solve(model, plan([["electronic-circuit", 2]], [
      row("electronic-circuit", "assembling-machine-2"),
      row("copper-cable", "assembling-machine-2"),
    ]), highs);
    const cable = model.recipes["copper-cable"];
    const perCraft = cable.results.find((x) => x.name === "copper-cable")!.amount;
    expect(s.imports["copper-cable"]).toBeUndefined();
    close(s.rows["copper-cable"].crafts, 6 / perCraft);
  });
});

describe("модули и маяки", () => {
  it("продуктивность 3 ×4 в assembling-machine-3", () => {
    const m3 = model.machines["assembling-machine-3"];
    const mods = Array(m3.moduleSlots).fill("productivity-module-3");
    const r = row("electronic-circuit", "assembling-machine-3", mods);
    const e = rowEffects(model, r);
    const p3 = model.modules["productivity-module-3"].effect;
    close(e.productivity, p3.productivity! * m3.moduleSlots);
    close(e.speed, Math.max(0.2, 1 + p3.speed! * m3.moduleSlots));
    const s = solve(model, plan([["electronic-circuit", 1]], [r]), highs);
    close(s.rows["electronic-circuit"].crafts, 1 / (1 + e.productivity));
    close(s.rows["electronic-circuit"].machines, (1 / (1 + e.productivity)) * 0.5 / (m3.speed * e.speed));
  });

  it("один compact beacon работает, два — перегрузка (profile [1, 0])", () => {
    const b = model.beacons["se-compact-beacon"];
    const mods = Array(b.moduleSlots).fill("speed-module-3");
    const one = rowEffects(model, row("electronic-circuit", "assembling-machine-3", [], { name: "se-compact-beacon", count: 1, modules: mods }));
    close(one.speed, 1 + model.modules["speed-module-3"].effect.speed! * b.moduleSlots * b.effectivity);
    const two = rowEffects(model, row("electronic-circuit", "assembling-machine-3", [], { name: "se-compact-beacon", count: 2, modules: mods }));
    close(two.speed, 1);
    expect(two.warnings.some((w) => w.includes("нулевой"))).toBe(true);
  });

  it("продуктивность нельзя вставить в маяк", () => {
    const e = rowEffects(model, row("electronic-circuit", "assembling-machine-3", [], {
      name: "se-compact-beacon", count: 1, modules: ["productivity-module-3"],
    }));
    close(e.productivity, 0);
    expect(e.warnings.length).toBeGreaterThan(0);
  });
});

describe("жидкости и особые выходы", () => {
  it("возврат жидкости внутри рецепта: 1000 → 990 space water", () => {
    const rn = "se-pressure-containment-data";
    const machine = Object.entries(model.machines).find(([, m]) => !m.hidden && m.categories.includes(model.recipes[rn].categories[0]))![0];
    const s = solve(model, plan([[rn, 1]], [row(rn, machine)]), highs);
    close(s.imports["se-space-water"], 10);
    close(s.consumption["se-space-water"], 1000); // оборот
  });

  it("ignored_by_productivity: пар у iridium ingot не умножается", () => {
    const rn = "se-iridium-ingot";
    const machine = Object.entries(model.machines).find(([, m]) => !m.hidden && m.moduleSlots >= 2 && m.allowedEffects.includes("productivity") && m.categories.includes("smelting"))![0];
    const mods = Array(model.machines[machine].moduleSlots).fill("productivity-module-3");
    const s = solve(model, plan([[rn, 1]], [row(rn, machine, mods)]), highs);
    const prod = s.rows[rn].productivity;
    expect(prod).toBeGreaterThan(0);
    close(s.rows[rn].crafts, 1 / (1 + prod));
    close(s.surplus["steam"], 5 / (1 + prod)); // пар: ровно 5 за крафт, без бонуса
  });

  it("вероятностный выход: infrared observation data 85 %", () => {
    const rn = "se-infrared-observation-data";
    const machine = Object.entries(model.machines).find(([, m]) => !m.hidden && m.categories.includes(model.recipes[rn].categories[0]))![0];
    const s = solve(model, plan([[rn, 1]], [row(rn, machine)]), highs);
    close(s.rows[rn].crafts, 1 / 0.85);
  });
});

describe("дефицит указывает на то, что реально нужно добавить", () => {
  it("охлаждение работает, не хватает тёплой терможидкости (а не холодной)", () => {
    const astro = "se-astronomic-science-pack-1", cool = "se-space-coolant-cold-cryonite";
    const mach = (rn: string) => Object.entries(model.machines).find(([, m]) => !m.hidden && m.categories.includes(model.recipes[rn].categories[0]))![0];
    const s = solve(model, plan([[astro, 1]], [row(astro, mach(astro)), row(cool, mach(cool))]), highs);
    expect(s.rows[cool].crafts).toBeGreaterThan(0);
    expect(s.deficit["se-space-coolant-cold"]).toBeUndefined();
    expect(s.deficit["se-space-coolant-warm"] ?? s.imports["se-space-coolant-warm"]).toBeGreaterThan(0);
    expect(s.residual).toBeLessThan(1e-12);
  });
});

describe("синтетическая петля (проверка решателя вручную)", () => {
  // A: 2 X → 1 Y + 1 Z ;  B: 1 Z → 1 X.  Цель 1 Y/с.
  // Ручной расчёт: a = 1; Z: a − b = 0 ⇒ b = 1; X: −2a + b + d = 0 ⇒ дефицит X d = 1
  // (X производится рецептом B, но его не хватает — это дефицит, а не обычный ввоз).
  const m: Model = {
    meta: {}, groups: {}, subgroups: {}, modules: {}, beacons: {}, belts: {}, pumps: {},
    items: Object.fromEntries(["X", "Y", "Z"].map((n) => [n, { type: "item", name: { ru: n, en: n }, subgroup: "", order: "", icon: null, hidden: false }])),
    machines: { M: { kind: "assembling-machine", name: { ru: "M", en: "M" }, categories: ["c"], speed: 1, energy: 1000, energySource: "electric", moduleSlots: 0, allowedEffects: [], allowedModuleCategories: null, baseEffect: {}, usesModules: true, usesBeacons: true, placement: "any", fixedRecipe: null, hidden: false, icon: null, order: "" } },
    recipes: {
      A: rec([["X", 2]], [["Y", 1], ["Z", 1]]),
      B: rec([["Z", 1]], [["X", 1]]),
    },
  };
  it("решение совпадает с ручным", () => {
    const s = solve(m, plan([["Y", 1]], [row("A", "M"), row("B", "M")]), highs);
    if (s.status !== "ok") throw new Error(String(s.status) + " " + s.message);
    close(s.rows.A.crafts, 1);
    close(s.rows.B.crafts, 1);
    close(s.deficit.X, 1);
    expect(s.imports.X).toBeUndefined();
    expect(s.surplus.Z).toBeUndefined();
    expect(s.residual).toBeLessThan(1e-12);
  });
});

function rec(ing: [string, number][], res: [string, number][]) {
  return {
    name: { ru: "", en: "" }, categories: ["c"], time: 1, main: null, allowProductivity: true, allowSpeed: true,
    allowConsumption: true, maxProductivity: 3, allowedModuleCategories: null, hidden: false, hasMachine: true,
    icon: null, subgroup: "", order: "",
    ingredients: ing.map(([name, amount]) => ({ name, amount })),
    results: res.map(([name, amount]) => ({ name, amount, p: 1, ignoredByProd: 0, extra: 0 })),
  };
}

describe("циклы", () => {
  it("возврат воды в том же рецепте (1000 → 990) — не цикл, а нетто-потребление 10", () => {
    const rn = "se-pressure-containment-data";
    const machine = Object.entries(model.machines).find(([, m]) => !m.hidden && m.categories.includes(model.recipes[rn].categories[0]))![0];
    const s = solve(model, plan([[rn, 1]], [row(rn, machine)]), highs);
    expect(s.cycles["se-space-water"]).toBeUndefined();
    close(s.imports["se-space-water"], 10 * s.rows[rn].crafts);
  });
  it("частичный возврат ингредиента (иридиевый порошок: шарики 1 → 0,66) — не цикл, ввоз нетто", () => {
    const rows = ["se-iridium-powder", "se-iridium-ore-crushed"].map((rn) => {
      const machine = Object.entries(model.machines).find(([, m]) => !m.hidden && m.categories.includes(model.recipes[rn].categories[0]))![0];
      return row(rn, machine);
    });
    const beads = "se-vulcanite-ion-exchange-beads";
    const s = solve(model, plan([["se-iridium-powder", 1]], rows, [beads, "se-iridium-ore", "water"]), highs);
    expect(Object.keys(s.cycles)).toEqual([]);
    close(s.imports[beads], 2 * (1 - 0.66)); // 2 крафта/с на 1 порошок/с, каждый тратит 0,34 шарика
  });
  it("замкнутая петля без потерь — подпитка 0", () => {
    // P: 1 C → 1 T + 1 H ;  Q: 1 H → 1 C.  Цель 1 T/с: C и H ходят по кругу, ввоза нет.
    const m = synth({ P: rec([["C", 1]], [["T", 1], ["H", 1]]), Q: rec([["H", 1]], [["C", 1]]) }, ["C", "T", "H"]);
    const s = solve(m, plan([["T", 1]], [row("P", "M"), row("Q", "M")]), highs);
    close(s.cycles.C.flow, 1);
    close(s.cycles.C.makeup, 0);
    expect(s.cycles.H).toBeDefined();
    expect(s.cycles.T).toBeUndefined();
    expect(Object.keys(s.imports)).toEqual([]);
  });
  it("обычный промежуточный продукт — не цикл", () => {
    const s = solve(model, plan([["electronic-circuit", 1]], [
      row("electronic-circuit", "assembling-machine-2"), row("copper-cable", "assembling-machine-2"),
    ]), highs);
    expect(Object.keys(s.cycles)).toEqual([]);
  });
});

describe("настройки цепочки", () => {
  const ix = new ModelIndex(model);
  const G = defaultSettings();
  const mkPlan = (module: string, fallback: string | null): Plan => ({
    version: 3, name: "t", raw: [], rows: [],
    targets: [{ id: "T", item: "electronic-circuit", rate: 1, settings: { module, moduleFallback: fallback, machines: { crafting: "assembling-machine-3" } } }],
  });
  it("продуктивность там, где можно; иначе — запасной модуль", () => {
    const p = mkPlan("productivity-module-3", "speed-module-3");
    const ok = resolveRow(ix, p, { id: "a", recipe: "electronic-circuit", owner: "T", custom: null }, G)!;
    expect(ok.modules.every((m) => m === "productivity-module-3")).toBe(true);
    // космический завод не принимает продуктивность → запасной модуль
    const space = Object.keys(model.recipes).find((r) => ix.machinesFor(r).every((m) => model.machines[m].placement === "space") && ix.machinesFor(r).length > 0 && !model.recipes[r].allowProductivity)!;
    const fb = resolveRow(ix, p, { id: "b", recipe: space, owner: "T", custom: null }, G)!;
    expect(fb.modules.filter(Boolean).every((m) => m === "speed-module-3")).toBe(true);
  });
  it("глобальные настройки: цель без переопределений берёт их, переопределение важнее", () => {
    const global = { ...G, module: "speed-module-3", machines: { crafting: "assembling-machine-2" } };
    const p: Plan = { version: 3, name: "t", raw: [], rows: [], targets: [{ id: "T", item: "electronic-circuit", rate: 1, settings: {} }] };
    const r = resolveRow(ix, p, { id: "a", recipe: "electronic-circuit", owner: "T", custom: null }, global)!;
    expect(r.machine).toBe("assembling-machine-2");
    expect(r.modules.every((m) => m === "speed-module-3")).toBe(true);
    const eff = effectiveSettings(global, { module: null });
    expect(eff.module).toBeNull(); // явное «без модуля» в цели важнее глобального
    expect(eff.machines.crafting).toBe("assembling-machine-2");
  });

  it("своя настройка строки важнее настроек цели", () => {
    const p = mkPlan("productivity-module-3", null);
    const r = resolveRow(ix, p, { id: "a", recipe: "electronic-circuit", owner: "T", custom: { machine: "assembling-machine-2", modules: [null, null], beacon: { name: null, count: 1, modules: [] } } }, G)!;
    expect(r.machine).toBe("assembling-machine-2");
    expect(r.modules).toEqual([null, null]);
  });
  it("рецепты: основные отдельно от побочных; скрытые пользователем убираются", () => {
    const rk = rankRecipes(ix, "se-space-coolant-warm", { starred: [], hidden: [] });
    expect(rk.main.length).toBeGreaterThan(0);
    expect(rk.byproduct.length).toBeGreaterThan(rk.main.length);
    const rk2 = rankRecipes(ix, "se-space-coolant-warm", { starred: [], hidden: [rk.main[0]] });
    expect(rk2.main).not.toContain(rk.main[0]);
    expect(rk2.hidden).toContain(rk.main[0]);
    // у схем два основных рецепта (обычный и из дерева) — нужно спросить; звезда решает
    expect(autoPick(ix, "electronic-circuit", { starred: [], hidden: [] })).toBeNull();
    expect(autoPick(ix, "electronic-circuit", { starred: ["electronic-circuit-wood"], hidden: [] })).toBe("electronic-circuit-wood");
  });
});

describe("единицы", () => {
  const unit = { time: "m" as const, belt: null, pump: null };
  it("ввод и вывод: минуты, конвейеры, помпы", () => {
    close(parseRate("120", unit, model, false)!.perSec, 2);
    close(parseRate("3/s", unit, model, false)!.perSec, 3);
    close(parseRate("1к", { ...unit, belt: "transport-belt" }, model, false)!.perSec, 15);
    close(parseRate("1п", unit, model, true)!.perSec, 1200);
    expect(parseRate("1п", unit, model, false)).toBeNull();
    expect(toDisplay(600, { ...unit, pump: "pump" }, model, true)).toEqual({ value: 0.5, suffix: " п." });
    expect(toDisplay(30, { ...unit, belt: "transport-belt" }, model, false)).toEqual({ value: 2, suffix: " к." });
  });
});

function synth(recipes: Record<string, ReturnType<typeof rec>>, items: string[]): Model {
  return {
    meta: {}, groups: {}, subgroups: {}, modules: {}, beacons: {}, belts: {}, pumps: {},
    items: Object.fromEntries(items.map((n) => [n, { type: "item", name: { ru: n, en: n }, subgroup: "", order: "", icon: null, hidden: false }])),
    machines: { M: { kind: "assembling-machine", name: { ru: "M", en: "M" }, categories: ["c"], speed: 1, energy: 1000, energySource: "electric", moduleSlots: 0, allowedEffects: [], allowedModuleCategories: null, baseEffect: {}, usesModules: true, usesBeacons: true, placement: "any", fixedRecipe: null, hidden: false, icon: null, order: "" } },
    recipes,
  } as Model;
}

describe("основной продукт строки", () => {
  const m = synth({
    P: rec([["ore", 1]], [["A", 1], ["B", 10]]),
    C: rec([["A", 2]], [["final", 1]]),
    Q: rec([["ore", 1]], [["B", 1]]),
  }, ["ore", "A", "B", "final"]);
  const primary = (item: string): Row => ({ ...row("P", "M"), mainProduct: item });

  it("производит оба требуемых выхода, даже если ярким помечен A", () => {
    const s = solve(m, plan([["A", 1], ["B", 100]], [primary("A")]), highs);
    expect(s.status).toBe("ok");
    close(s.rows.P.crafts, 10);
    expect(s.imports.B).toBeUndefined();
    close(s.imports.ore, 10);
    expect(s.deficit).toEqual({});
    close(s.surplus.A, 9);
    expect(s.residual).toBeLessThan(1e-12);
  });

  it("пометка B не разрешает ввоз A и не ограничивает загрузку строки", () => {
    const s = solve(m, plan([["A", 20], ["B", 10]], [primary("B")]), highs);
    expect(s.status).toBe("ok");
    close(s.rows.P.crafts, 20);
    expect(s.imports.A).toBeUndefined();
    close(s.surplus.B, 190);
    expect(s.imports.B).toBeUndefined();
    expect(s.deficit).toEqual({});
    expect(s.residual).toBeLessThan(1e-12);
  });

  it("смена подсветки не меняет решение всей цепочки", () => {
    const run = (main: string) => solve(m, plan([["final", 3], ["B", 100]], [primary(main), row("C", "M")]), highs);
    expect(run("A")).toEqual(run("B"));
  });

  it("избыток побочного остаётся излишком", () => {
    const s = solve(m, plan([["A", 2], ["B", 1]], [primary("A")]), highs);
    close(s.rows.P.crafts, 2);
    close(s.surplus.B, 19);
    expect(s.imports.B).toBeUndefined();
  });

  it("запускается ради другого выхода даже без потребности в помеченном основном", () => {
    const s = solve(m, plan([["B", 10]], [primary("A")]), highs);
    expect(s.status).toBe("ok");
    close(s.rows.P.crafts, 1);
    expect(s.imports.B).toBeUndefined();
    close(s.surplus.A, 1);
  });

  it("учитывает все выходы при выборе между несколькими производителями", () => {
    const s = solve(m, plan([["A", 1], ["B", 15]], [primary("A"), row("Q", "M")]), highs);
    expect(s.status).toBe("ok");
    close(s.rows.P.crafts, 1.5);
    close(s.rows.Q.crafts, 0);
    expect(s.imports.B).toBeUndefined();
    expect(s.deficit).toEqual({});
    expect(s.residual).toBeLessThan(1e-12);
  });

  it("ввоз разрешается отдельно, в том числе для помеченного основного продукта", () => {
    const s = solve(m, plan([["A", 20], ["B", 10]], [primary("A")], ["A"]), highs);
    expect(s.status).toBe("ok");
    close(s.rows.P.crafts, 1);
    close(s.imports.A, 19);
    expect(s.imports.B).toBeUndefined();
    expect(s.deficit).toEqual({});
    expect(s.residual).toBeLessThan(1e-12);
  });

  it("выбор проходит через наследуемые и личные настройки; некорректный выход заменяется значением из рецепта", () => {
    const ix = new ModelIndex(m);
    const p: Plan = { version: 3, name: "", targets: [], rows: [], raw: [] };
    const r = { id: "r", recipe: "P", owner: null, custom: null, mainProduct: "B" };
    expect(resolveRow(ix, p, r, defaultSettings())?.mainProduct).toBe("B");
    expect(resolveRow(ix, p, { ...r, custom: row("P", "M") }, defaultSettings())?.mainProduct).toBe("B");
    expect(mainProduct(m, "P", "missing")).toBe("A");
  });

  it("вероятностные выходы переработки урана сохраняют точный баланс", () => {
    const s = solve(model, plan([["uranium-238", 100], ["uranium-235", 1]], [
      { ...row("uranium-processing", "centrifuge"), mainProduct: "uranium-238" },
    ]), highs);
    expect(s.status).toBe("ok");
    close(s.rows["uranium-processing"].crafts, 1 / 0.007);
    expect(s.imports["uranium-235"]).toBeUndefined();
    expect(s.deficit).toEqual({});
    expect(s.residual).toBeLessThan(1e-12);
  });
});

describe("совместный баланс нефтепереработки и крекинга", () => {
  const oilRows = (main: string) => [
    { ...row("advanced-oil-processing", "oil-refinery"), mainProduct: main },
    row("heavy-oil-cracking", "chemical-plant"),
    row("light-oil-cracking", "chemical-plant"),
  ];
  const noOilImports = (s: ReturnType<typeof solve>) => {
    expect(s.status).toBe("ok");
    for (const it of ["heavy-oil", "light-oil", "petroleum-gas"]) expect(s.imports[it]).toBeUndefined();
    expect(s.deficit).toEqual({});
    expect(s.residual).toBeLessThan(1e-12);
  };

  it("только газ: использует все три выхода и оба крекинга", () => {
    const s = solve(model, plan([["petroleum-gas", 260]], oilRows("heavy-oil")), highs);
    noOilImports(s);
    close(s.rows["advanced-oil-processing"].crafts, 3);
    close(s.rows["heavy-oil-cracking"].crafts, 1.5);
    close(s.rows["light-oil-cracking"].crafts, 8.5);
    close(s.imports["crude-oil"], 300);
    close(s.imports.water, 450);
    expect(s.surplus).toEqual({});
  });

  it("сохраняет требуемые мазут и дизель, отправляя в крекинг только остаток", () => {
    const s = solve(model, plan([["heavy-oil", 60], ["light-oil", 210], ["petroleum-gas", 350]], oilRows("petroleum-gas")), highs);
    noOilImports(s);
    close(s.rows["advanced-oil-processing"].crafts, 6);
    close(s.rows["heavy-oil-cracking"].crafts, 1.5);
    close(s.rows["light-oil-cracking"].crafts, 8.5);
    close(s.imports["crude-oil"], 600);
    expect(s.surplus).toEqual({});
  });

  it("выбор любого основного выхода не меняет баланс", () => {
    const run = (main: string) => solve(model, plan([["petroleum-gas", 260]], oilRows(main)), highs);
    expect(run("heavy-oil")).toEqual(run("light-oil"));
    expect(run("heavy-oil")).toEqual(run("petroleum-gas"));
  });

  it("отдельное разрешение ввоза газа позволяет завозить его вместо переработки", () => {
    const s = solve(model, plan([["petroleum-gas", 260]], oilRows("heavy-oil"), ["petroleum-gas"]), highs);
    expect(s.status).toBe("ok");
    close(s.imports["petroleum-gas"], 260);
    close(s.rows["advanced-oil-processing"].crafts, 0);
    expect(s.deficit).toEqual({});
  });
});

describe("добыча бурами", () => {
  it("+100 % исследований вдвое уменьшает число буров, мощность и кислоту при том же выпуске урана", () => {
    const r = row("mine:uranium-ore", "electric-mining-drill");
    const base = solve(model, plan([["uranium-ore", 1]], [r]), highs);
    const s = solve(model, plan([["uranium-ore", 1]], [{ ...r, miningProductivity: 1 }]), highs);
    close(s.rows[r.id].machines, base.rows[r.id].machines / 2);
    close(s.power.electric, base.power.electric / 2);
    close(s.imports["sulfuric-acid"], base.imports["sulfuric-acid"] / 2);
    close(s.production["uranium-ore"], 1);
    expect(s.residual).toBeLessThan(1e-12);
  });

  it("исследование +500 % складывается с модулями и не обрезается до +300 %", () => {
    const r = { ...row("mine:iron-ore", "electric-mining-drill", ["productivity-module-3", "productivity-module-3", "productivity-module-3"]), miningProductivity: 5 };
    const s = solve(model, plan([["iron-ore", 1]], [r]), highs);
    const moduleBonus = 3 * model.modules["productivity-module-3"].effect.productivity!;
    close(s.rows[r.id].productivity, 5 + moduleBonus);
    close(s.rows[r.id].crafts, 1 / (1 + 5 + moduleBonus));
    expect(s.rows[r.id].warnings).toEqual([]);
  });

  it("бонус исследования не действует на обычные машины и на бур с отключённым бонусом силы", () => {
    const r = row("electronic-circuit", "assembling-machine-2");
    expect(rowEffects(model, { ...r, miningProductivity: 5 })).toEqual(rowEffects(model, r));
    const m = { ...model, machines: { ...model.machines, "electric-mining-drill": { ...model.machines["electric-mining-drill"], usesMiningProductivity: false } } };
    close(rowEffects(m, { ...row("mine:iron-ore", "electric-mining-drill"), miningProductivity: 5 }).productivity, 0);
  });

  it("глобальный бонус наследуется фабрикой, целью и подцелью, в том числе для личной конфигурации бура", () => {
    const ix = new ModelIndex(model);
    const global = { ...defaultSettings(), miningProductivity: 1 };
    const r = { id: "R", recipe: "mine:iron-ore", owner: "S", custom: null };
    const p: Plan = { version: 3, name: "", raw: [], rows: [r], settings: { miningProductivity: 2 }, targets: [
      { id: "T", item: "iron-ore", rate: 1, settings: { miningProductivity: 3 } },
      { id: "S", item: "iron-ore", rate: 0, settings: {}, parent: "T" },
    ] };
    close(resolveRow(ix, p, r, global)!.miningProductivity!, 3);
    close(resolveRow(ix, p, { ...r, custom: row("mine:iron-ore", "electric-mining-drill") }, global)!.miningProductivity!, 3);
    p.targets[1].settings.miningProductivity = 0;
    close(resolveRow(ix, p, r, global)!.miningProductivity!, 0);
    close(resolveRow(ix, p, { ...r, owner: null }, global)!.miningProductivity!, 2);
    delete p.settings;
    close(resolveRow(ix, p, { ...r, owner: null }, global)!.miningProductivity!, 1);
  });

  it("железная руда 1/с электрическим буром: машин = 1 / (скорость бура / время добычи)", () => {
    const r = model.recipes["mine:iron-ore"], m = model.machines["electric-mining-drill"];
    const s = solve(model, plan([["iron-ore", 1]], [row("mine:iron-ore", "electric-mining-drill")]), highs);
    close(s.rows["mine:iron-ore"].machines, 1 / (m.speed / r.time));
    expect(s.residual).toBeLessThan(1e-12);
  });
  it("уран: на каждую руду — серная кислота (fluid_amount на 10 циклов)", () => {
    const s = solve(model, plan([["uranium-ore", 1]], [row("mine:uranium-ore", "electric-mining-drill")]), highs);
    close(s.imports["sulfuric-acid"], 1);
  });
  it("модули продуктивности в буре увеличивают выход", () => {
    const s = solve(model, plan([["iron-ore", 1]], [row("mine:iron-ore", "electric-mining-drill", ["productivity-module-3", "productivity-module-3", "productivity-module-3"])]), highs);
    const prod = 3 * model.modules["productivity-module-3"].effect.productivity!;
    close(s.rows["mine:iron-ore"].crafts, 1 / (1 + prod));
  });
});

