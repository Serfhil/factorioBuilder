import type { Machine, Model, Recipe } from "./types";

/** Индексы поверх модели для быстрых запросов интерфейса. */
export class ModelIndex {
  readonly producers = new Map<string, string[]>(); // предмет → рецепты, которые его производят
  readonly consumers = new Map<string, string[]>(); // предмет → рецепты, которые его потребляют
  readonly machinesByCategory = new Map<string, string[]>();

  constructor(readonly m: Model) {
    for (const [rn, r] of Object.entries(m.recipes)) {
      if (!r.hasMachine) continue;
      for (const res of r.results) push(this.producers, res.name, rn);
      for (const ing of r.ingredients) push(this.consumers, ing.name, rn);
    }
    for (const [mn, mc] of Object.entries(m.machines)) {
      if (mc.hidden) continue;
      for (const c of mc.categories) push(this.machinesByCategory, c, mn);
    }
    for (const list of this.producers.values()) list.sort((a, b) => cmp(m.recipes[a].order, m.recipes[b].order));
  }

  /** Машины, которые могут выполнять рецепт. */
  machinesFor(recipe: string): string[] {
    const r = this.m.recipes[recipe];
    if (!r) return [];
    const set = new Set<string>();
    for (const c of r.categories) for (const mn of this.machinesByCategory.get(c) ?? []) set.add(mn);
    return [...set]
      .filter((mn) => !this.m.machines[mn].fixedRecipe || this.m.machines[mn].fixedRecipe === recipe)
      .sort((a, b) => this.m.machines[a].speed - this.m.machines[b].speed || cmp(a, b));
  }

  /** Машина по умолчанию: запомненная для этого набора категорий или самая быстрая. */
  defaultMachine(recipe: string, defaults: Record<string, string>): string | null {
    const list = this.machinesFor(recipe);
    if (!list.length) return null;
    const remembered = defaults[categoryKey(this.m.recipes[recipe])];
    if (remembered && list.includes(remembered)) return remembered;
    return list[list.length - 1];
  }

  /** Рецепты, производящие предмет (без скрытых, если есть видимые). */
  recipesFor(item: string, includeHidden = false): string[] {
    const list = this.producers.get(item) ?? [];
    return includeHidden ? list : list.filter((r) => !this.m.recipes[r].hidden);
  }

  itemName(name: string, lang: "ru" | "en" = "ru"): string {
    return this.m.items[name]?.name[lang] ?? name;
  }

  isFluid(name: string): boolean {
    return this.m.items[name]?.type === "fluid";
  }

  machine(name: string): Machine {
    return this.m.machines[name];
  }

  recipe(name: string): Recipe {
    return this.m.recipes[name];
  }

  /** Ключ сортировки предмета как в игре: группа → подгруппа → order. */
  itemSortKey(name: string): string {
    const it = this.m.items[name];
    if (!it) return "~" + name;
    const sg = this.m.subgroups[it.subgroup];
    const g = sg ? this.m.groups[sg.group] : undefined;
    return [g?.order ?? "~", sg?.order ?? "~", it.order, name].join("|");
  }

  groupOf(item: string): string {
    const it = this.m.items[item];
    return (it && this.m.subgroups[it.subgroup]?.group) || "other";
  }
}

export function categoryKey(r: Recipe): string {
  return [...r.categories].sort().join("+");
}

function push<K, V>(map: Map<K, V[]>, k: K, v: V) {
  const a = map.get(k);
  if (a) {
    if (!a.includes(v)) a.push(v);
  } else map.set(k, [v]);
}

function cmp(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function loadModel(url = "/model.json"): Promise<Model> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Не удалось загрузить модель: ${res.status}`);
  return (await res.json()) as Model;
}
