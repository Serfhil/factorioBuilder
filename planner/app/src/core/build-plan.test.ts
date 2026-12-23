import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import highsLoader from "highs";
import { beforeAll, expect, it } from "vitest";
import { buildPlan } from "./build-plan";
import { topTargets } from "./groups";
import { ModelIndex } from "./model";
import { defaultSettings, effectiveSettings, planForBuildSurface, resolveRows } from "./resolve";
import { solve, type HighsLike } from "./solver";
import type { ChainOverrides, ChainSettings, Model, Plan, Slot } from "./types";

const model: Model = JSON.parse(readFileSync(new URL("../../public/model.json", import.meta.url), "utf8"));
const ix = new ModelIndex(model);
const defaults: ChainSettings = {
  ...defaultSettings(),
  module: "productivity-module-3",
  moduleFallback: "speed-module-3",
  beacon: { name: "beacon", count: 2, module: "speed-module-3" },
  machines: { crafting: "assembling-machine-2", smelting: "electric-furnace" },
};
let highs: HighsLike;
beforeAll(async () => { highs = await highsLoader() as unknown as HighsLike; });

const fixture = (): Plan => ({
  version: 3, name: "Фабрика",
  targets: [
    { id: "internal-engine", item: "engine-unit", rate: 3, settings: {} },
    { id: "internal-gear", item: "iron-gear-wheel", rate: 42, parent: "internal-engine", settings: {} },
  ],
  rows: [
    { id: "internal-assembly", recipe: "engine-unit", owner: "internal-engine", custom: null, lanes: 3 },
    { id: "internal-component", recipe: "iron-gear-wheel", owner: "internal-gear", custom: null },
  ],
  raw: ["iron-plate", "iron-plate"],
  produce: ["iron-gear-wheel"],
});

function run(plan: Plan, settings = defaults) {
  const resolved = resolveRows(ix, plan, settings);
  const solution = solve(model, { ...plan, targets: topTargets(plan), rows: resolved }, highs);
  return { resolved, solution };
}

type Export = ReturnType<typeof buildPlan>;

function snapshot(plan: Plan, result = run(plan), belt?: string): Export {
  return JSON.parse(JSON.stringify(buildPlan(ix, plan, defaults, result.resolved, result.solution, belt)));
}

it("передаёт невосприимчивость стальной печи без изменения общего справочника", () => {
  const plan = fixture();
  plan.targets = [{ id: "plate", item: "iron-plate", rate: 1, settings: {} }];
  plan.rows = [{ id: "furnace", recipe: "iron-plate", owner: "plate", custom: {
    machine: "steel-furnace", modules: [], beacon: { name: null, count: 1, modules: [] },
  }}];
  plan.raw = ["iron-ore"];
  plan.produce = [];
  const before = structuredClone(model.buildEntities?.["steel-furnace"]);
  expect(snapshot(plan).meta.entities["steel-furnace"]).toMatchObject({ usesBeacons: false });
  expect(model.buildEntities?.["steel-furnace"]).toEqual(before);
});

function unpackSettings(delta: NonNullable<Export["targets"]>[number]["settings"], base: ChainSettings): ChainOverrides {
  if (!delta) return {};
  const { beacon, ...other } = delta;
  if (beacon === undefined) return other;
  return { ...other, beacon: beacon === null ? defaultSettings().beacon : { ...base.beacon, ...beacon } };
}

function unpackSlots(base: Slot[], count: number, changes?: NonNullable<Export["recipes"]>[number]["modules"]) {
  return Array.from({ length: count }, (_, i) =>
    changes === null || typeof changes === "string"
      ? changes
      : changes && i + 1 in changes ? changes[i + 1] : base[i] ?? null,
  );
}

function unpack(data: Export, plan: Plan) {
  const base = effectiveSettings(defaultSettings(), unpackSettings(data.settings, defaultSettings()));
  const restored: Plan = {
    version: 3, name: "",
    targets: data.targets!.map((t, i) => ({
      id: plan.targets[i].id, item: t.product, rate: t.rate ?? 0, settings: {},
      ...(t.parent ? { parent: plan.targets[t.parent - 1].id } : {}),
    })),
    rows: data.recipes!.map((r, i) => ({
      id: plan.rows[i].id, recipe: r.recipe, owner: r.target ? plan.targets[r.target - 1].id : null,
      custom: null, consume: r.consume,
    })),
    raw: data.raw ?? [], produce: data.produce,
  };
  for (const [i, target] of restored.targets.entries()) {
    const parent = data.targets![i].parent;
    const settings = parent ? effectiveSettings(base, restored.targets[parent - 1].settings) : base;
    target.settings = unpackSettings(data.targets![i].settings, settings);
  }
  const inherited = resolveRows(ix, restored, base);
  for (const [i, r] of data.recipes!.entries()) {
    const cfg = inherited[i];
    const machine = r.machine ?? cfg.machine;
    const beacon = r.beacon?.name ?? cfg.beacon.name;
    restored.rows[i].custom = {
      machine,
      modules: unpackSlots(cfg.modules, ix.machine(machine).moduleSlots, r.modules),
      beacon: r.beacon === null || !beacon ? { name: null, count: 1, modules: [] } : {
        name: beacon,
        count: r.beacon?.count ?? cfg.beacon.count,
        modules: unpackSlots(cfg.beacon.modules, ix.m.beacons[beacon].moduleSlots, r.beacon?.modules),
      },
    };
  }
  return run(restored, base);
}

it("экспортирует цели, границы производства и итоговые количества без повторов настроек", () => {
  const plan = fixture(), result = run(plan);
  expect(result.solution.status).toBe("ok");
  const data = snapshot(plan, result);
  expect(data).toMatchObject({
    targets: [
      { product: "engine-unit", rate: 3, unit: "items/s" },
      { product: "iron-gear-wheel", parent: 1 },
    ],
    settings: {
      machines: { crafting: "assembling-machine-2" },
      module: "productivity-module-3", moduleFallback: "speed-module-3",
      beacon: { name: "beacon", count: 2, module: "speed-module-3" },
    },
    raw: ["iron-plate"],
    produce: ["iron-gear-wheel"],
    recipes: [
      { recipe: "engine-unit", target: 1, lanes: 3, machines: 3 * Math.ceil(result.solution.rows[plan.rows[0].id].machines / 3 - 1e-9) },
      { recipe: "iron-gear-wheel", target: 2, lanes: 2, machines: 2 * Math.ceil(result.solution.rows[plan.rows[1].id].machines / 2 - 1e-9) },
    ],
  });
  expect(unpack(data, plan).solution).toEqual(result.solution);
});

it("записывает только изменённую машину, параметр маяка или слот и воспроизводит решение", () => {
  const inherited = run(fixture()).resolved[0];
  const edits = [
    [{ machine: "assembling-machine-3", modules: [...inherited.modules, null, null] }, { machine: "assembling-machine-3" }],
    [{ beacon: { ...inherited.beacon, name: "se-compact-beacon", modules: [...inherited.beacon.modules, null, null] } }, { beacon: { name: "se-compact-beacon" } }],
    [{ beacon: { ...inherited.beacon, count: 3 } }, { beacon: { count: 3 } }],
    [{ beacon: { ...inherited.beacon, modules: [] } }, { beacon: { modules: null } }],
    [{ beacon: { ...inherited.beacon, name: null } }, { beacon: null }],
    [{ modules: ["speed-module-2", inherited.modules[1]] }, { modules: { 1: "speed-module-2" } }],
    [{ modules: ["speed-module-2", "speed-module-2"] }, { modules: "speed-module-2" }],
    [{ modules: [] }, { modules: null }],
  ] satisfies [Partial<NonNullable<Plan["rows"][number]["custom"]>>, object][];
  for (const [edit, expected] of edits) {
    const plan = fixture();
    const { machine, modules, beacon } = inherited;
    plan.rows[0].custom = { machine, modules, beacon, ...structuredClone(edit) };
    const result = run(plan);
    const data = snapshot(plan, result);
    expect(result.solution.status).toBe("ok");
    const { machines, equipment, crafts_per_second, flows, ...row } = data.recipes![0];
    expect(row).toEqual({ recipe: "engine-unit", target: 1, lanes: 3, ...expected });
    expect(equipment?.machine).toBe(result.resolved[0].machine);
    expect(crafts_per_second).toBe(result.solution.rows[plan.rows[0].id].crafts);
    expect(flows).toEqual(result.solution.rows[plan.rows[0].id].flows);
    expect(machines).toBe(3 * Math.ceil(result.solution.rows[plan.rows[0].id].machines / 3 - 1e-9));
    const restored = unpack(data, plan);
    expect(restored.solution).toEqual(result.solution);
  }
});

it("сохраняет настройки подцели один раз и отличает отсутствующий расчёт от нулевого", () => {
  const plan = fixture();
  plan.targets[1].settings = { module: null, beacon: { name: null, count: 1, module: null } };
  plan.targets.push({ id: "fluid", item: "water", rate: 0.25, settings: {} });
  const result = run(plan);
  expect(result.solution.status).toBe("ok");
  const data = snapshot(plan, result);
  expect(data.targets![1].settings).toEqual({ module: null, beacon: null });
  expect(data.targets![2]).toEqual({ product: "water", rate: 0.25, unit: "fluid units/s" });
  expect(data.recipes![1]).toMatchObject({
    recipe: "iron-gear-wheel", target: 2, lanes: 2, machines: expect.any(Number),
    equipment: { machine: "assembling-machine-2", modules: ["speed-module-3", "speed-module-3"], beacon: null },
  });
  expect(unpack(data, plan).solution).toEqual(result.solution);
  const rows = { [plan.rows[0].id]: { ...result.solution.rows[plan.rows[0].id], machines: 0 } };
  const withoutCounts = snapshot(plan, { ...result, solution: { ...result.solution, rows } });
  expect(withoutCounts.recipes![0].lanes).toBe(3);
  expect(withoutCounts.recipes![0].machines).toBe(0);
  expect(withoutCounts.recipes![1]).not.toHaveProperty("lanes");
  expect(withoutCounts.recipes![1]).not.toHaveProperty("machines");
});

it("добавляет выбранные варианты инфраструктуры и оборудование из итоговых строк", () => {
  const plan = fixture();
  plan.settings = { machines: { crafting: "assembling-machine-3" } };
  plan.targets[0].settings = { beacon: { name: "se-wide-beacon", module: "speed-module-2", count: 1 } };
  plan.targets[1].settings = { module: null, beacon: { name: null, count: 1, module: null } };
  plan.rows[1].custom = { machine: "assembling-machine-1", modules: [], beacon: { name: null, count: 1, modules: [] } };
  const { resolved, solution } = run(plan);
  const data = buildPlan(ix, plan, defaults, resolved, solution, "express-transport-belt", {
    belt: ["se-deep-space-transport-belt-black"],
    inserter: ["long-handed-inserter", "fast-inserter", "fast-inserter"],
  });
  expect(data.settings.build_defaults).toMatchObject({
    belt: ["se-deep-space-transport-belt-black"], inserter: ["long-handed-inserter", "fast-inserter"],
  });
  expect(data.settings.build_defaults.lamp).toEqual(["small-lamp"]);
  expect(data.meta.used).toMatchObject({
    machines: ["assembling-machine-3", "assembling-machine-1"],
    beacons: ["se-wide-beacon"],
    belts: ["se-deep-space-transport-belt-black", "se-deep-space-underground-belt-black", "se-deep-space-splitter-black", "aai-se-deep-space-black-loader"],
    lamps: ["small-lamp"],
    inserters: ["long-handed-inserter", "fast-inserter"],
  });
  expect(data.meta.used.modules).toEqual(["productivity-module-3", "speed-module-2"]);
  expect(data.meta.entities).not.toHaveProperty("assembling-machine-2");
  expect(data.meta.entities["assembling-machine-3"]).toMatchObject({ usesBeacons: true });
  expect(data.meta.entities["se-wide-beacon"]).toMatchObject({ role: "beacon", size: { w: 4, h: 4 }, supply_distance: 14, module_slots: 15 });
  expect(data.meta.entities["pump"]).toMatchObject({ role: "pump", size: { w: 1, h: 2 }, fluid_boxes: expect.any(Array) });
  expect(data.meta.recipes["iron-gear-wheel"].ingredients).toEqual([{ name: "iron-plate", amount: 2 }]);
  expect(data.recipes?.[0].equipment?.beacon?.modules).toHaveLength(15);
  expect(data.recipes?.[1].equipment).toEqual({ machine: "assembling-machine-1", modules: [], beacon: null });
});

it("пересчитывает фабрику на выбранной поверхности и сохраняет прежние настройки для возврата", () => {
  const plan = fixture();
  plan.surface = { kind: "ground", name: "Наувис" };
  plan.rows[1].surface = plan.surface;
  plan.rows[1].custom = { machine: "assembling-machine-1", modules: [], beacon: { name: null, count: 1, modules: [] } };
  const space = { kind: "space", name: "Орбита Наувиса" } as const;
  const adjusted = planForBuildSurface(ix, plan, defaults, space);
  const { resolved, solution } = run(adjusted);
  expect(solution.status).toBe("ok");
  expect(resolved.map(r => r.machine)).toEqual(["se-space-manufactory", "se-space-manufactory"]);
  const data = buildPlan(ix, adjusted, defaults, resolved, solution, "express-transport-belt", {
    belt: ["express-transport-belt", "se-deep-space-transport-belt-black"],
    pipe: ["pipe"],
  }, null, space);
  expect(data.surface).toEqual(space);
  expect(data.settings.build_defaults).toMatchObject({ belt: ["se-deep-space-transport-belt-black"], pipe: ["se-space-pipe"] });
  expect(data.settings.build_defaults).not.toHaveProperty("tile");
  expect(data.meta.used.machines).toEqual(["se-space-manufactory"]);
  expect(data.recipes?.[1]).toMatchObject({ equipment: { machine: "se-space-manufactory", beacon: null }, machines: expect.any(Number) });
  expect(data.recipes?.[1].surface).toBeUndefined();
  expect(run(planForBuildSurface(ix, plan, defaults)).resolved[1].machine).toBe("assembling-machine-1");
  expect(plan.rows[1].surface).toEqual({ kind: "ground", name: "Наувис" });
});

it("подбирает чётные ряды по выбранному конвейеру, сохраняя ручное значение", () => {
  const plan = fixture();
  const result = run(plan);
  const row = result.solution.rows[plan.rows[1].id];
  const slow = "transport-belt", fast = "express-transport-belt";
  row.machines = 7.25;
  row.flows = { "iron-plate": -2.5 * model.belts[slow].rate, "iron-gear-wheel": 1, water: 100_000 };
  expect(snapshot(plan, result, slow).recipes![1]).toMatchObject({ lanes: 4, machines: 8 });
  expect(snapshot(plan, result, fast).recipes![1]).toMatchObject({ lanes: 2, machines: 8 });
  const multiple = buildPlan(ix, plan, defaults, result.resolved, result.solution, fast, { belt: [fast, slow] });
  expect(multiple.recipes![1]).toMatchObject({ lanes: 4, machines: 8 });
  expect(multiple.meta.used.belts).toEqual(expect.arrayContaining([slow, fast, "underground-belt", "express-underground-belt"]));
  row.flows["iron-gear-wheel"] = 4 * model.belts[slow].rate;
  expect(snapshot(plan, result, slow).recipes![1]).toMatchObject({ lanes: 4 });
  plan.rows[1].lanes = 5;
  expect(snapshot(plan, result, slow).recipes![1]).toMatchObject({ lanes: 5, machines: 10 });
  expect(plan.rows[0].lanes).toBe(3);
  plan.rows[1].lanes = undefined;
  row.machines = 0;
  const inactive = snapshot(plan, result, slow).recipes![1];
  expect(inactive).not.toHaveProperty("lanes");
  expect(inactive.machines).toBe(0);
});
it("передаёт экспорт с подцелью в браузерное ядро построителя без конвертации", async () => {
  const { runInNewContext } = await import("node:vm");
  const source = readFileSync(new URL("../../../../blueprint_builder/js/builderCore.generated.js", import.meta.url), "utf8");
  const builder = runInNewContext(source + "\ncreateBuilderCore()");
  const input = fixture();
  const data = snapshot(input, run(input, { ...defaults, beacon: { ...defaults.beacon, count: 1 } }));
  const plan = builder.parsePlan(data);
  expect(plan.recipes.size).toBe(data.recipes!.length);
  for (const row of data.recipes!) {
    expect(plan.recipes.get(row.recipe)).toMatchObject({
      machines: row.machines, lanes: row.lanes, equipment: { machine: row.equipment!.machine },
    });
  }
  data.targets![0].rate = 9999;
  expect(() => builder.parsePlan(data)).toThrow(/Чистый выпуск ниже цели/);
});

const core = createRequire(import.meta.url)("../../../../blueprint_builder/js/builderTestContext.js")();
const second = (data: Export) => core.parsePlan(data, { eda: true });

function handoff(item: string, recipes: string[], settings = defaultSettings()) {
  const plan: Plan = {
    version: 3, name: "Проверка", raw: [], surface: { kind: "ground", name: "Наувис" },
    targets: [{ id: "T", item, rate: 0.5, settings: {} }],
    rows: recipes.map(recipe => ({ id: recipe, recipe, owner: "T", custom: null })),
  };
  const { resolved, solution } = run(plan, settings);
  expect(solution.status).toBe("ok");
  const data: Export = JSON.parse(JSON.stringify(buildPlan(ix, plan, settings, resolved, solution, null, {}, null, plan.surface)));
  return data;
}

it("Чертежная 2 пропускает только нулевую операцию и сохраняет исходный JSON", () => {
  const data = handoff("iron-gear-wheel", ["iron-gear-wheel", "copper-cable"]);
  const before = JSON.stringify(data);
  expect(data.recipes![1]).toMatchObject({ machines: 0, crafts_per_second: 0 });
  expect(() => core.parsePlan(data)).toThrow(/machines и lanes/);
  const plan = second(data);
  expect([...plan.recipes.keys()]).toEqual(["iron-gear-wheel"]);
  expect(plan.edaNotes.join()).toContain("copper-cable");
  expect(JSON.stringify(data)).toBe(before);
  data.recipes![1].flows!["copper-cable"] = 1;
  expect(() => second(data)).toThrow(/crafts_per_second/);
});

it("Чертежная 2 сверяет валовые потоки Коварекса с частотой даже при модулях", () => {
  const data = handoff("uranium-235", ["kovarex-enrichment-process"], { ...defaultSettings(), module: "speed-module" });
  const row = data.recipes![0];
  expect(row.equipment?.modules).toContain("speed-module");
  expect(row.return_flows?.["uranium-235"].input).toBeCloseTo(40 * row.crafts_per_second!);
  const check = () => {
    const parsed = second(data).recipes.get(row.recipe);
    const input = parsed.streams.find((s: { input: boolean; name: string }) => s.input && s.name === "uranium-235");
    expect(input.rate * parsed.machines).toBeCloseTo(40 * row.crafts_per_second!);
  };
  check();
  row.return_flows!["uranium-235"] = { input: 20, output: 30 };
  expect(() => second(data)).toThrow(/Валовые потоки возврата/);
  row.return_flows = undefined;
  check();
  row.crafts_per_second = -1;
  expect(() => second(data)).toThrow(/crafts_per_second/);
});

it("Чертежная 2 получает индекс выхода из дампа НПЗ", () => {
  const data = handoff("petroleum-gas", ["basic-oil-processing"]);
  const parsed = second(data);
  expect(parsed.fluidboxIndices).toBe(true);
  expect(parsed.recipeDefinitions["basic-oil-processing"].results[0].fluidbox_index).toBe(3);
  expect(parsed.recipes.get("basic-oil-processing").streams).toContainEqual(
    expect.objectContaining({ name: "petroleum-gas", input: false, boxIndex: 3 }),
  );
  delete data.meta.model.fluidbox_indices;
  expect(second(data).edaNotes.join()).toContain("индексы жидкостных портов");
});

it("Чертежная 2 различает ввоз, принудительное производство, дефицит и ошибку расчёта", () => {
  const data = handoff("iron-gear-wheel", ["iron-gear-wheel"]);
  expect(data.balance).toMatchObject({ status: "ok", imports: { "iron-plate": 1 }, deficit: {} });
  expect(second(data).recipes.size).toBe(1);
  data.produce = ["iron-plate"];
  expect(() => second(data)).toThrow(/Ввоз запрещён/);
  data.produce = undefined;
  data.balance.imports = {};
  expect(() => second(data)).toThrow(/не подтвердил/);
  data.balance.deficit = { "iron-plate": 1 };
  expect(() => second(data)).toThrow(/Дефицит.*iron-plate/);
  data.balance.status = "error";
  expect(() => second(data)).toThrow(/успешного расчёта/);
});

it("Чертежная 2 не смешивает поверхности активных строк", () => {
  const data = handoff("iron-gear-wheel", ["iron-gear-wheel", "iron-plate"]);
  expect(second(data).recipes.size).toBe(2);
  data.recipes![1].surface = { kind: "ground", name: "Другая планета" };
  expect(() => second(data)).toThrow(/разных поверхностях/);
  data.recipes![1].surface = { kind: "space", name: "Орбита" };
  expect(() => second(data)).toThrow(/Несовместимые поверхности/);
});

it("Чертежная 2 указывает настройку для несовместимой наземной инфраструктуры", () => {
  const item = "se-astronomic-science-pack-1";
  const plan: Plan = {
    version: 3, name: "", raw: [],
    targets: [{ id: "T", item, rate: 1 / 60, settings: {} }],
    rows: [{ id: "r", recipe: item, owner: "T", custom: null }],
  };
  const settings = defaultSettings();
  const { resolved, solution } = run(plan, settings);
  const data = buildPlan(ix, plan, settings, resolved, solution);
  expect(() => second(data)).toThrow(/конвейеры.*Фабрика → Для сборки.*орбиту/);
  const space = { kind: "space", name: "Орбита" } as const;
  const adjusted = planForBuildSurface(ix, plan, settings, space);
  const next = run(adjusted, settings);
  const compatible = buildPlan(ix, adjusted, settings, next.resolved, next.solution, null, {}, null, space);
  expect(second(compatible).recipes.size).toBe(1);
});

