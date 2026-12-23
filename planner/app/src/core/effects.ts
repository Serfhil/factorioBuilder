import type { Beacon, Effect, EffectKey, Machine, Model, Module, Recipe, ResolvedRow as Row } from "./types";

const KEYS: EffectKey[] = ["speed", "productivity", "consumption", "pollution", "quality"];

/** Можно ли вставить модуль в здание (машину или маяк) для данного рецепта. */
export function moduleAllowed(
  mod: Module,
  host: { allowedEffects: EffectKey[]; allowedModuleCategories: string[] | null },
  recipe: Recipe | null,
): boolean {
  for (const k of KEYS) {
    const v = mod.effect[k] ?? 0;
    if (v !== 0 && !host.allowedEffects.includes(k)) return false;
  }
  if (host.allowedModuleCategories && !host.allowedModuleCategories.includes(mod.category)) return false;
  if (recipe) {
    if ((mod.effect.productivity ?? 0) > 0 && !recipe.allowProductivity) return false;
    if ((mod.effect.speed ?? 0) !== 0 && !recipe.allowSpeed) return false;
    if ((mod.effect.consumption ?? 0) !== 0 && !recipe.allowConsumption) return false;
    if (recipe.allowedModuleCategories && !recipe.allowedModuleCategories.includes(mod.category)) return false;
  }
  return true;
}

export function modulesForMachine(m: Model, machine: Machine, recipe: Recipe): string[] {
  if (!machine.moduleSlots || !machine.usesModules) return [];
  return sortedModules(m).filter((n) => moduleAllowed(m.modules[n], machine, recipe));
}

export function modulesForBeacon(m: Model, beacon: Beacon, recipe: Recipe): string[] {
  return sortedModules(m).filter((n) => moduleAllowed(m.modules[n], beacon, recipe));
}

function sortedModules(m: Model): string[] {
  return Object.keys(m.modules).sort((a, b) => {
    const A = m.modules[a], B = m.modules[b];
    return A.category === B.category ? A.tier - B.tier : A.category < B.category ? -1 : 1;
  });
}

function add(acc: Effect, e: Effect, mult = 1) {
  for (const k of KEYS) {
    const v = e[k];
    if (v) acc[k] = (acc[k] ?? 0) + v * mult;
  }
}

/** Множитель профиля маяков: profile[n-1], за пределами массива — последний элемент. */
export function beaconProfile(b: Beacon, count: number): number {
  if (count <= 0) return 0;
  const p = b.profile.length ? b.profile : [1];
  return p[Math.min(count, p.length) - 1];
}

export interface RowEffects {
  speed: number; // множитель скорости (≥ 0.2)
  productivity: number; // бонус (0 … maxProductivity)
  consumption: number; // множитель потребления (≥ 0.2)
  raw: Effect; // сумма эффектов до ограничений
  beaconActive: boolean;
  warnings: string[];
}

/**
 * Итоговые эффекты для строки плана (Factorio 2.x):
 *   базовый эффект машины + модули машины + маяки × эффективность × count × profile[count].
 * Ограничения: скорость и потребление не ниже −80 %, продуктивность 0…maximum_productivity,
 * продуктивность применяется только к рецептам с allow_productivity.
 */
export function rowEffects(m: Model, row: Row): RowEffects {
  const machine = m.machines[row.machine];
  const recipe = m.recipes[row.recipe];
  const warnings: string[] = [];
  const total: Effect = {};
  add(total, machine.baseEffect ?? {});
  const mining = machine.kind === "mining-drill";
  const research = row.miningProductivity ?? 0;
  if (mining && machine.usesMiningProductivity !== false && Number.isFinite(research)) {
    add(total, { productivity: Math.max(0, research) });
  }

  if (machine.usesModules) {
    for (const s of row.modules.slice(0, machine.moduleSlots)) {
      if (!s) continue;
      const mod = m.modules[s];
      if (!mod) continue;
      if (!moduleAllowed(mod, machine, recipe)) {
        warnings.push(`Модуль «${mod.name.ru}» нельзя использовать здесь — не учтён`);
        continue;
      }
      add(total, mod.effect);
    }
  }

  let beaconActive = false;
  const bc = row.beacon;
  if (bc.name && bc.count > 0) {
    const b = m.beacons[bc.name];
    if (!machine.usesBeacons) {
      warnings.push("Эта машина не принимает эффекты маяков");
    } else if (b) {
      const prof = beaconProfile(b, bc.count);
      if (prof === 0) {
        warnings.push(`${bc.count} маяка(ов) «${b.name.ru}» дают нулевой эффект (перегрузка: profile = [${b.profile.join(", ")}])`);
      }
      const per: Effect = {};
      for (const s of bc.modules.slice(0, b.moduleSlots)) {
        if (!s) continue;
        const mod = m.modules[s];
        if (!mod) continue;
        if (!moduleAllowed(mod, b, recipe)) {
          warnings.push(`Модуль «${mod.name.ru}» нельзя вставить в маяк — не учтён`);
          continue;
        }
        add(per, mod.effect);
      }
      add(total, per, b.effectivity * bc.count * prof);
      beaconActive = prof > 0 && Object.keys(per).length > 0;
    }
  }

  const speedBonus = recipe.allowSpeed ? total.speed ?? 0 : 0;
  const consBonus = recipe.allowConsumption ? total.consumption ?? 0 : 0;
  let prod = recipe.allowProductivity ? total.productivity ?? 0 : 0;
  if (!recipe.allowProductivity && (total.productivity ?? 0) > 0) {
    warnings.push("Рецепт не допускает продуктивность — бонус не применяется");
  }
  if (!mining && prod > recipe.maxProductivity) {
    warnings.push(`Продуктивность ограничена максимумом +${Math.round(recipe.maxProductivity * 100)} %`);
    prod = recipe.maxProductivity;
  }
  prod = Math.max(0, prod);

  return {
    speed: Math.max(0.2, 1 + speedBonus),
    consumption: Math.max(0.2, 1 + consBonus),
    productivity: prod,
    raw: total,
    beaconActive,
    warnings,
  };
}

/**
 * Чистый выход рецепта за один крафт с учётом продуктивности.
 * Для каждого результата: amount·p + extra + prod · max(0, amount − ignored_by_productivity)·p.
 * Ингредиенты вычитаются. Одинаковые предметы суммируются.
 */
export function netPerCraft(recipe: Recipe, productivity: number): Map<string, number> {
  const net = new Map<string, number>();
  for (const r of recipe.results) {
    const base = r.amount * r.p + r.extra;
    const bonus = productivity * Math.max(0, r.amount - r.ignoredByProd) * r.p;
    net.set(r.name, (net.get(r.name) ?? 0) + base + bonus);
  }
  for (const i of recipe.ingredients) net.set(i.name, (net.get(i.name) ?? 0) - i.amount);
  return net;
}

/** Валовые потоки за крафт — отдельно вход и выход (для отображения «оборота»). */
export function grossPerCraft(recipe: Recipe, productivity: number) {
  const out = new Map<string, number>();
  const inp = new Map<string, number>();
  for (const r of recipe.results) {
    const v = r.amount * r.p + r.extra + productivity * Math.max(0, r.amount - r.ignoredByProd) * r.p;
    out.set(r.name, (out.get(r.name) ?? 0) + v);
  }
  for (const i of recipe.ingredients) inp.set(i.name, (inp.get(i.name) ?? 0) + i.amount);
  return { out, inp };
}

/** Крафтов в секунду одной машиной. */
export function craftsPerMachine(machine: Machine, recipe: Recipe, eff: RowEffects): number {
  return (machine.speed * eff.speed) / recipe.time;
}
