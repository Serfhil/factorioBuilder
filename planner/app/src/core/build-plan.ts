import { categoryKey, type ModelIndex } from "./model";
import { defaultSettings, fitsSurface, machineFor, resolveFromSettings, settingsForTarget } from "./resolve";
import { machinesToBuild } from "./machine-count";
import { beltLoadFor, minLanes } from "./belt-load";
import { resolveBuildDefaults } from "./build-defaults";
import { grossPerCraft, moduleAllowed } from "./effects";
import { preferredBelt } from "./units";
import type { BuildDefaults, ChainSettings, Plan, ResolvedRow, Slot, Solution, Surface } from "./types";

type ScopedSettings = Partial<Omit<ChainSettings, "beacon">> & {
  beacon?: Partial<ChainSettings["beacon"]> | null;
};

// Ключи — номера слотов с 1. Строка и null задают одинаковое значение всем слотам.
type SlotChanges = Record<number, Slot> | Slot;
type RowBeaconChanges = { name?: string; count?: number; modules?: SlotChanges } | null;

function settingsChanges(current: ChainSettings, base: ChainSettings, categories: Iterable<string>) {
  const changes: ScopedSettings = {};
  for (const key of ["module", "moduleFallback", "miningProductivity"] as const) {
    if (current[key] !== base[key]) Object.assign(changes, { [key]: current[key] });
  }
  const machines = Object.fromEntries([...categories].flatMap(category => {
    const machine = current.machines[category];
    return machine && machine !== base.machines[category] ? [[category, machine]] : [];
  }));
  if (Object.keys(machines).length) changes.machines = machines;

  const b = current.beacon, a = base.beacon;
  if (!b.name) {
    if (a.name) changes.beacon = null;
  } else {
    const beacon = {
      name: b.name !== a.name ? b.name : undefined,
      count: !a.name || b.count !== a.count ? b.count : undefined,
      module: b.module !== (a.name ? a.module : null) ? b.module : undefined,
    };
    if (Object.values(beacon).some(value => value !== undefined)) changes.beacon = beacon;
  }
  return Object.keys(changes).length ? changes : undefined;
}

function slotChanges(current: Slot[], base: Slot[], count: number): SlotChanges | undefined {
  const changes: Record<number, Slot> = {};
  const first = current[0] ?? null;
  let uniform = true;
  for (let i = 0; i < count; i++) {
    const slot = current[i] ?? null;
    uniform &&= slot === first;
    if (slot !== (base[i] ?? null)) changes[i + 1] = slot;
  }
  const changed = Object.keys(changes).length;
  if (changed === 0) return undefined;
  return uniform && (first === null || changed > 1) ? first : changes;
}

function beaconChanges(ix: ModelIndex, current: ResolvedRow["beacon"], base?: ResolvedRow["beacon"]): RowBeaconChanges | undefined {
  if (!current.name) return base?.name ? null : undefined;
  const changes = {
    name: current.name !== base?.name ? current.name : undefined,
    count: current.count !== (base?.count ?? 1) ? current.count : undefined,
    modules: slotChanges(current.modules, base?.modules ?? [], ix.m.beacons[current.name]?.moduleSlots ?? 0),
  };
  return Object.values(changes).some(value => value !== undefined) ? changes : undefined;
}

function surfaceChanges(surface?: Surface, base?: Surface) {
  if (!surface || (surface.kind === base?.kind && surface.name === base.name)) return undefined;
  return { kind: surface.kind, name: surface.name || undefined };
}

export function buildPlan(ix: ModelIndex, plan: Plan, defaults: ChainSettings, resolved: ResolvedRow[], solution: Solution,
  belt: string | null = null, infrastructure: BuildDefaults = {}, pump: string | null = null, buildSurface?: Surface) {
  const options = resolveBuildDefaults(ix.m, infrastructure, belt, pump, buildSurface);
  const activeOptions = options.filter(option => option.names.length);
  const belts = options.find(option => option.key === "belt")?.names ?? [];
  const layoutBelt = belts.filter(name => ix.m.belts[name]).sort((a, b) => ix.m.belts[a].rate - ix.m.belts[b].rate)[0]
    ?? preferredBelt(ix.m, belt);
  const catalog = ix.m.buildEntities ?? {};
  const used = {
    machines: new Set<string>(), beacons: new Set<string>(), modules: new Set<string>(),
    belts: new Set<string>(), pipes: new Set<string>(), underground_pipes: new Set<string>(),
    pumps: new Set<string>(), tanks: new Set<string>(), lamps: new Set<string>(), poles: new Set<string>(),
    tiles: new Set<string>(), inserters: new Set<string>(),
  };
  const buildDefaults = Object.fromEntries(activeOptions.map(({ key, names, used: group }) => {
    for (const name of names) {
      const members = catalog[name].family ?? [name];
      for (const member of members) if (fitsSurface(catalog[member]?.placement, buildSurface)) used[group].add(member);
      if (key === "tile") {
        for (const [variant, info] of Object.entries(catalog)) if (info.variant_of === name) used.tiles.add(variant);
      }
    }
    return [key, names];
  }));
  const targets = new Map(plan.targets.map((target, i) => [target.id, { target, number: i + 1 }]));
  const common = settingsForTarget(plan, null, defaults);
  const targetSettings = new Map(plan.targets.map(t => [t.id, settingsForTarget(plan, t.id, defaults)]));
  const categories = new Set<string>();
  const targetCategories = new Map(plan.targets.map(t => [t.id, new Set<string>()]));
  const automaticMachines = new Map<string, Set<string>>();
  for (const row of plan.rows) {
    const recipe = ix.m.recipes[row.recipe];
    if (!recipe) continue;
    const category = categoryKey(recipe);
    categories.add(category);
    // Фиксируем автоматический выбор только там, где он общий для всей категории.
    const machine = machineFor(ix, row.recipe, common);
    if (machine) {
      const choices = automaticMachines.get(category) ?? new Set<string>();
      choices.add(machine);
      automaticMachines.set(category, choices);
    }
    for (let id = row.owner; id; id = targets.get(id)?.target.parent ?? null) {
      const used = targetCategories.get(id);
      if (!used) break;
      used.add(category);
    }
  }
  const inferredMachines: Record<string, string> = {};
  for (const [category, choices] of automaticMachines) {
    if (!common.machines[category] && choices.size === 1) inferredMachines[category] = [...choices][0];
  }
  const withInferredMachines = (settings: ChainSettings): ChainSettings => ({
    ...settings, machines: { ...inferredMachines, ...settings.machines },
  });

  const goals = plan.targets.map(t => ({
    product: t.item,
    rate: t.parent ? undefined : t.rate,
    unit: t.parent ? undefined : ix.isFluid(t.item) ? "fluid units/s" : "items/s",
    parent: t.parent ? targets.get(t.parent)?.number : undefined,
    settings: targetCategories.get(t.id)!.size ? settingsChanges(
      withInferredMachines(targetSettings.get(t.id)!),
      withInferredMachines((t.parent && targetSettings.get(t.parent)) || common),
      targetCategories.get(t.id)!,
    ) : undefined,
  }));

  const resolvedById = new Map(resolved.map(row => [row.id, row]));
  const recipes = plan.rows.map(row => {
    const surface = row.surface ?? plan.surface;
    const cfg = resolvedById.get(row.id);
    const equipment = cfg ?? row.custom;
    const inherited = row.custom && ix.m.recipes[row.recipe]
      ? resolveFromSettings(ix, { ...row, surface }, (row.owner && targetSettings.get(row.owner)) || common)
      : cfg;
    const machine = equipment ? ix.m.machines[equipment.machine] : undefined;
    const recipe = ix.m.recipes[row.recipe];
    const result = solution.rows[row.id];
    // У оборотных ресурсов чистый поток может быть нулём при загрузке обеих линий.
    // Выход уже учитывает продуктивность, вероятность и часть без бонуса.
    const gross = recipe && result && result.crafts > 0 ? grossPerCraft(recipe, result.productivity) : undefined;
    const returns = gross && result ? [...gross.inp].flatMap(([name, amount]) => {
      const output = gross.out.get(name);
      return output ? [[name, { input: amount * result.crafts, output: output * result.crafts }] as const] : [];
    }) : [];
    const lanes = row.lanes ?? (result && result.machines > 0
      ? 2 * Math.ceil(minLanes(beltLoadFor(ix, layoutBelt, result.flows)) / 2)
      : undefined);
    const installedModules = cfg && machine?.usesModules && recipe
      ? Array.from({ length: machine.moduleSlots }, (_, i) => {
        const name = cfg.modules[i];
        return name && ix.m.modules[name] && moduleAllowed(ix.m.modules[name], machine, recipe) ? name : null;
      }) : [];
    const beacon = cfg?.beacon.name ? ix.m.beacons[cfg.beacon.name] : undefined;
    const activeBeacon = cfg?.beacon.name && cfg.beacon.count > 0 && machine?.usesBeacons && beacon && recipe ? {
      name: cfg.beacon.name,
      count: cfg.beacon.count,
      modules: Array.from({ length: beacon.moduleSlots }, (_, i) => {
        const name = cfg.beacon.modules[i];
        return name && ix.m.modules[name] && moduleAllowed(ix.m.modules[name], beacon, recipe) ? name : null;
      }),
    } : null;
    if (cfg) {
      used.machines.add(cfg.machine);
      if (activeBeacon) used.beacons.add(activeBeacon.name);
      for (const module of [...installedModules, ...(activeBeacon?.modules ?? [])]) {
        if (module) used.modules.add(module);
      }
    }
    return {
      recipe: row.recipe,
      target: row.owner ? targets.get(row.owner)?.number : undefined,
      lanes,
      machines: result ? machinesToBuild(result.machines, lanes) : undefined,
      machine: equipment && equipment.machine !== inherited?.machine ? equipment.machine : undefined,
      modules: equipment && machine?.usesModules
        ? slotChanges(equipment.modules, inherited?.modules ?? [], machine.moduleSlots)
        : undefined,
      beacon: equipment ? beaconChanges(ix, equipment.beacon, inherited?.beacon) : undefined,
      surface: surfaceChanges(row.surface, plan.surface),
      consume: row.consume,
      unavailable: cfg ? undefined : true,
      equipment: cfg ? { machine: cfg.machine, modules: installedModules, beacon: activeBeacon } : undefined,
      main_product: row.mainProduct,
      crafts_per_second: result?.crafts,
      flows: result?.flows,
      return_flows: returns.length ? Object.fromEntries(returns) : undefined,
    };
  });

  const produce = [...new Set(plan.produce)];
  const raw = [...new Set(plan.raw)].filter(item => !produce.includes(item));
  const items = new Set([...plan.targets.map(target => target.item), ...produce, ...raw]);
  const recipeCatalog = Object.fromEntries([...new Set(plan.rows.map(row => row.recipe))].flatMap(name => {
    const recipe = ix.m.recipes[name];
    if (!recipe) return [];
    const { ingredients, results, time, main, categories } = recipe;
    for (const item of [...ingredients, ...results]) items.add(item.name);
    return [[name, { ingredients, results, time, main, categories }]];
  }));
  for (const row of plan.rows) if (row.mainProduct) items.add(row.mainProduct);
  const entityNames = Object.entries(used).flatMap(([group, names]) => group === "modules" ? [] : [...names]);
  for (const name of entityNames) for (const item of catalog[name]?.items ?? []) items.add(item);
  for (const name of used.modules) items.add(name);
  const settings = settingsChanges(withInferredMachines(common), defaultSettings(), categories);
  return {
    targets: goals.length ? goals : undefined,
    settings: { ...settings, build_defaults: buildDefaults },
    surface: surfaceChanges(plan.surface),
    raw: raw.length ? raw : undefined,
    produce: produce.length ? produce : undefined,
    balance: { status: solution.status, message: solution.message, imports: solution.imports, deficit: solution.deficit },
    recipes: recipes.length ? recipes : undefined,
    meta: {
      source: "calculator-backend",
      model: ix.m.meta,
      entities: Object.fromEntries(entityNames.flatMap(name => {
        const proto = catalog[name];
        if (!proto) return [];
        const receives = ix.m.machines[name]?.usesBeacons;
        return [[name, typeof receives === "boolean" ? { ...proto, usesBeacons: receives } : proto]];
      })),
      recipes: recipeCatalog,
      items: Object.fromEntries([...items].flatMap(name => ix.m.items[name] ? [[name, ix.m.items[name]]] : [])),
      modules: Object.fromEntries([...used.modules].flatMap(name => ix.m.modules[name] ? [[name, ix.m.modules[name]]] : [])),
      used: Object.fromEntries(Object.entries(used).map(([group, names]) => [group, [...names]])),
    },
  };
}
