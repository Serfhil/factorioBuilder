import { modulesForBeacon, modulesForMachine } from "./effects";
import { categoryKey, type ModelIndex } from "./model";
import type { ChainOverrides, ChainSettings, Plan, RecipePrefs, ResolvedRow, Row, Slot, Surface } from "./types";

export function fitsSurface(placement?: string, surface?: Surface) {
  return !surface || !placement || placement === "any" || placement === surface.kind;
}

/** Поверхность сборки применяется к расчёту без записи в настройки фабрики и строк. */
export function planForBuildSurface(ix: ModelIndex, plan: Plan, global: ChainSettings, surface?: Surface): Plan {
  if (!surface) return plan;
  return {
    ...plan, surface,
    rows: plan.rows.map(row => {
      let custom = row.custom;
      if (custom && !fitsSurface(ix.m.machines[custom.machine]?.placement, surface)) {
        const recipe = ix.m.recipes[row.recipe];
        const replacement = recipe && resolveFromSettings(ix, { ...row, surface }, settingsFor(plan, row, global));
        if (replacement) {
          const machine = ix.machine(replacement.machine);
          const allowed = new Set(modulesForMachine(ix.m, machine, recipe));
          const oldModules = custom.modules;
          custom = {
            machine: replacement.machine,
            modules: replacement.modules.map((_, i) => {
              const name = oldModules[i];
              return name && allowed.has(name) ? name : null;
            }),
            beacon: machine.usesBeacons ? custom.beacon : { name: null, count: 1, modules: [] },
          };
        } else custom = null;
      }
      if (custom?.beacon.name && !fitsSurface(ix.m.buildEntities?.[custom.beacon.name]?.placement, surface)) {
        custom = { ...custom, beacon: { name: null, count: 1, modules: [] } };
      }
      return { ...row, surface: undefined, custom };
    }),
  };
}

export const defaultSettings = (): ChainSettings => ({
  miningProductivity: 0,
  module: null, moduleFallback: null,
  beacon: { name: null, count: 1, module: null },
  machines: {},
});

/** Глобальные настройки + переопределения цели. */
export function effectiveSettings(global: ChainSettings, o: ChainOverrides | undefined): ChainSettings {
  if (!o) return global;
  return {
    miningProductivity: o.miningProductivity ?? global.miningProductivity ?? 0,
    module: "module" in o ? o.module ?? null : global.module,
    moduleFallback: "moduleFallback" in o ? o.moduleFallback ?? null : global.moduleFallback,
    beacon: o.beacon ?? global.beacon,
    machines: { ...global.machines, ...(o.machines ?? {}) },
  };
}

/**
 * Настройки цели: глобальные → фабрика → цели-предки (от верхней к подцели) → сама цель.
 * targetId = null — настройки фабрики.
 */
export function settingsForTarget(plan: Plan, targetId: string | null, global: ChainSettings): ChainSettings {
  const chain: ChainOverrides[] = [];
  const seen = new Set<string>();
  for (let t = plan.targets.find((x) => x.id === targetId); t && !seen.has(t.id); t = plan.targets.find((x) => x.id === t!.parent)) {
    seen.add(t.id);
    chain.unshift(t.settings);
  }
  return chain.reduce<ChainSettings>((acc, o) => effectiveSettings(acc, o), effectiveSettings(global, plan.settings));
}

/** Настройки, которые подхватывает строка: её цели (с предками и фабрикой) или фабрики. */
export function settingsFor(plan: Plan, row: Row, global: ChainSettings): ChainSettings {
  return effectiveSettings(settingsForTarget(plan, row.owner, global), row.legacySettings);
}

/** Машина для рецепта по настройкам; если предпочтение не подходит — самая быстрая. */
export function machineFor(ix: ModelIndex, recipe: string, s: ChainSettings): string | null {
  const list = ix.machinesFor(recipe);
  if (!list.length) return null;
  const pref = s.machines[categoryKey(ix.recipe(recipe))];
  return pref && list.includes(pref) ? pref : list[list.length - 1];
}

/** Конфигурация строки из настроек цепочки. */
export function resolveFromSettings(ix: ModelIndex, row: Row, s: ChainSettings): ResolvedRow | null {
  const available = ix.machinesFor(row.recipe).filter(m => fitsSurface(ix.machine(m).placement, row.surface));
  const preferred = machineFor(ix, row.recipe, s);
  const machineName = preferred && available.includes(preferred) ? preferred : available[available.length - 1];
  if (!machineName) return null;
  const machine = ix.machine(machineName);
  const recipe = ix.recipe(row.recipe);
  const allowed = new Set(modulesForMachine(ix.m, machine, recipe));
  const mod = s.module && allowed.has(s.module) ? s.module : s.moduleFallback && allowed.has(s.moduleFallback) ? s.moduleFallback : null;
  const modules: Slot[] = Array.from({ length: machine.usesModules ? machine.moduleSlots : 0 }, () => mod);
  let beacon: ResolvedRow["beacon"] = { name: null, count: 1, modules: [] };
  const b = s.beacon.name ? ix.m.beacons[s.beacon.name] : null;
  if (b && machine.usesBeacons && fitsSurface(ix.m.buildEntities?.[s.beacon.name ?? ""]?.placement, row.surface)) {
    const okB = s.beacon.module && modulesForBeacon(ix.m, b, recipe).includes(s.beacon.module) ? s.beacon.module : null;
    beacon = { name: s.beacon.name, count: s.beacon.count, modules: Array.from({ length: b.moduleSlots }, () => okB) };
  }
  return { id: row.id, recipe: row.recipe, consume: row.consume, mainProduct: row.mainProduct, machine: machineName, modules, beacon, miningProductivity: s.miningProductivity ?? 0 };
}

/** Итоговая конфигурация строки с учётом настроек фабрики и индивидуальных правок. */
export function resolveRow(ix: ModelIndex, plan: Plan, row: Row, global: ChainSettings): ResolvedRow | null {
  if (!ix.m.recipes[row.recipe]) return null;
  const surface = row.surface ?? plan.surface;
  row = { ...row, surface };
  if (row.custom && ix.m.machines[row.custom.machine]) {
    const placement = ix.machine(row.custom.machine).placement;
    if (!fitsSurface(placement, surface)) return null;
    return { id: row.id, recipe: row.recipe, consume: row.consume, mainProduct: row.mainProduct, ...row.custom, miningProductivity: settingsFor(plan, row, global).miningProductivity ?? 0 };
  }
  return resolveFromSettings(ix, row, settingsFor(plan, row, global));
}

export function resolveRows(ix: ModelIndex, plan: Plan, global: ChainSettings): ResolvedRow[] {
  return plan.rows.map((r) => resolveRow(ix, plan, r, global)).filter((r): r is ResolvedRow => !!r);
}

/** Все типы рецептов, где есть выбор машины (для глобальных настроек). */
export function allCategories(ix: ModelIndex): { key: string; recipe: string }[] {
  const seen = new Map<string, string>();
  for (const rn of Object.keys(ix.m.recipes)) {
    const r = ix.m.recipes[rn];
    if (r.hidden || !r.hasMachine) continue;
    const k = categoryKey(r);
    if (!seen.has(k) && ix.machinesFor(rn).length > 1) seen.set(k, rn);
  }
  return [...seen].map(([key, recipe]) => ({ key, recipe })).sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** Категории рецептов строк цели (для настройки машин в цепочке). */
export function chainCategories(ix: ModelIndex, plan: Plan, owner: string | null): { key: string; recipe: string }[] {
  const seen = new Map<string, string>();
  for (const r of plan.rows) {
    if (r.owner !== owner || !ix.m.recipes[r.recipe]) continue;
    const k = categoryKey(ix.recipe(r.recipe));
    if (!seen.has(k) && ix.machinesFor(r.recipe).length > 1) seen.set(k, r.recipe);
  }
  return [...seen].map(([key, recipe]) => ({ key, recipe }));
}

// ---------------------------------------------------------------- выбор рецептов

export interface RankedRecipes {
  main: string[]; // предмет — основной продукт (отмеченные звездой — первыми)
  byproduct: string[]; // предмет — побочный продукт
  hidden: string[]; // скрытые пользователем
}

export function isMainProduct(ix: ModelIndex, recipe: string, item: string): boolean {
  const r = ix.recipe(recipe);
  if (r.main) return r.main === item;
  return r.results.length === 1 ? r.results[0].name === item : recipe === item || r.results[0]?.name === item;
}

export function rankRecipes(ix: ModelIndex, item: string, prefs: RecipePrefs, includeGameHidden = false): RankedRecipes {
  const starred = new Set(prefs.starred), hidden = new Set(prefs.hidden);
  const all = ix.recipesFor(item, includeGameHidden).filter((r) => ix.machinesFor(r).length > 0);
  const star = (a: string, b: string) => Number(starred.has(b)) - Number(starred.has(a));
  const visible = all.filter((r) => !hidden.has(r));
  return {
    main: visible.filter((r) => isMainProduct(ix, r, item)).sort(star),
    byproduct: visible.filter((r) => !isMainProduct(ix, r, item)).sort(star),
    hidden: all.filter((r) => hidden.has(r)),
  };
}

/** Рецепт, который можно выбрать без вопроса: единственный отмеченный или единственный основной. */
export function autoPick(ix: ModelIndex, item: string, prefs: RecipePrefs): string | null {
  const rk = rankRecipes(ix, item, prefs);
  const starred = [...rk.main, ...rk.byproduct].filter((r) => prefs.starred.includes(r));
  if (starred.length === 1) return starred[0];
  if (rk.main.length === 1 && starred.length === 0) return rk.main[0];
  return null;
}
