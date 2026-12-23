import { categoryKey, type ModelIndex } from "./model";

/** Русские названия типов рецептов (в локализации игры их нет). Ключ — категории через «+». */
const LABELS: Record<string, string> = {
  "crafting": "Сборка",
  "advanced-crafting": "Сложная сборка",
  "advanced-crafting+burner-crafting": "Сложная сборка (можно на топливе)",
  "crafting-with-fluid": "Сборка с жидкостью",
  "crafting-or-electromagnetics": "Сборка / электромагнетика",
  "casting": "Литьё",
  "centrifuging": "Центрифуга",
  "chemistry": "Химия",
  "kiln": "Обжиг",
  "melting": "Расплавление",
  "oil-processing": "Переработка нефти",
  "pulverising": "Измельчение",
  "smelting": "Плавка",
  "space-crafting": "Космическая сборка",
  "space-manufacturing": "Космическое производство",
  "space-radiator": "Космический радиатор",
  "mining:basic-solid": "Добыча руды (буры)",
  "mining:basic-fluid": "Добыча нефти (насосы-качалки)",
  "mining:hard-resource": "Добыча твёрдых пород",
  "mining:se-core-mining": "Шахта ядра",
};

export function categoryLabel(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const sc = key.match(/^space-supercomputing-(\d+)$/);
  if (sc) return `Суперкомпьютер, уровень ${sc[1]}`;
  // запасной вариант: человекочитаемый ключ
  const s = key.replace(/^se-/, "").replace(/\+/g, " / ").replace(/-/g, " ");
  return s[0].toUpperCase() + s.slice(1);
}

const cache = new WeakMap<ModelIndex, Map<string, string[]>>();
/** Видимые рецепты этого типа (для подсказки «например: …»). */
export function categoryRecipes(ix: ModelIndex, key: string): string[] {
  let m = cache.get(ix);
  if (!m) {
    m = new Map();
    for (const [rn, r] of Object.entries(ix.m.recipes)) {
      if (r.hidden || !r.hasMachine) continue;
      const k = categoryKey(r);
      m.set(k, [...(m.get(k) ?? []), rn]);
    }
    cache.set(ix, m);
  }
  return m.get(key) ?? [];
}

/** «44 рецепта: Астрометрические данные, Данные о…» */
export function categoryHint(ix: ModelIndex, key: string, n = 2): { short: string; full: string } {
  const list = categoryRecipes(ix, key).map((r) => ix.recipe(r).name.ru);
  const count = list.length;
  const word = count % 10 === 1 && count % 100 !== 11 ? "рецепт" : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? "рецепта" : "рецептов";
  return {
    short: `${count} ${word}: ${list.slice(0, n).join(", ")}${count > n ? "…" : ""}`,
    full: `${categoryLabel(key)} — ${count} ${word}:\n${list.slice(0, 25).join("\n")}${count > 25 ? "\n…" : ""}`,
  };
}
