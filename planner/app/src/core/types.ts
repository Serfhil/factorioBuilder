// ---------- модель (то, что пишет importer/import_dump.py)

export type Names = { ru: string; en: string };
export type EffectKey = "speed" | "productivity" | "consumption" | "pollution" | "quality";
export type Effect = Partial<Record<EffectKey, number>>;

export interface Item {
  type: "item" | "fluid";
  name: Names;
  subgroup: string;
  order: string;
  icon: string | null;
  hidden: boolean;
  stack?: number;
}

export interface Ingredient {
  name: string;
  amount: number;
  fluidbox_index?: number;
  minT?: number;
  maxT?: number;
  T?: number;
}

export interface Result {
  name: string;
  fluidbox_index?: number;
  amount: number; // для amount_min/max — среднее
  p: number; // вероятность
  ignoredByProd: number;
  extra: number;
  T?: number;
}

export interface Recipe {
  name: Names;
  categories: string[];
  time: number;
  ingredients: Ingredient[];
  results: Result[];
  main: string | null;
  allowProductivity: boolean;
  allowSpeed: boolean;
  allowConsumption: boolean;
  maxProductivity: number;
  allowedModuleCategories: string[] | null;
  hidden: boolean;
  hasMachine: boolean;
  icon: string | null;
  subgroup: string;
  order: string;
}

export interface Machine {
  kind: string;
  name: Names;
  categories: string[];
  speed: number;
  energy: number; // Вт
  energySource: string;
  moduleSlots: number;
  allowedEffects: EffectKey[];
  allowedModuleCategories: string[] | null;
  baseEffect: Effect;
  usesModules: boolean;
  usesBeacons: boolean;
  usesMiningProductivity?: boolean; // uses_force_mining_productivity_bonus; у буров по умолчанию true
  placement: "space" | "ground" | "any";
  fixedRecipe: string | null;
  hidden: boolean;
  icon: string | null;
  order: string;
}

export interface Module {
  name: Names;
  category: string;
  tier: number;
  effect: Effect;
  icon: string | null;
  order: string;
}

export interface Beacon {
  name: Names;
  effectivity: number;
  profile: number[];
  counter: string;
  moduleSlots: number;
  allowedEffects: EffectKey[];
  allowedModuleCategories: string[] | null;
  energy: number;
  icon: string | null;
}

export interface Belt {
  name: Names;
  rate: number; // предметов/сек
  icon: string | null;
}

export interface Group {
  order: string;
  name: Names;
  icon: string | null;
}

export interface BuildEntity {
  category: string;
  role: string;
  size: { w: number; h: number };
  placement: Machine["placement"];
  items?: string[];
  family?: string[];
  variant_of?: string;
  [key: string]: unknown;
}

export type BuildDefaultKey = "belt" | "pipe" | "underground_pipe" | "pump" | "tank" | "lamp" | "pole" | "tile" | "inserter";
export type BuildDefaults = Partial<Record<BuildDefaultKey, string[]>>;

export interface Model {
  meta: Record<string, unknown>;
  groups: Record<string, Group>;
  subgroups: Record<string, { group: string; order: string }>;
  items: Record<string, Item>;
  recipes: Record<string, Recipe>;
  machines: Record<string, Machine>;
  modules: Record<string, Module>;
  beacons: Record<string, Beacon>;
  belts: Record<string, Belt>;
  pumps: Record<string, Pump>;
  buildEntities?: Record<string, BuildEntity>;
}

export interface Pump {
  name: Names;
  rate: number; // ед./сек
  icon: string | null;
}

// ---------- план (то, что редактирует пользователь)

export type Slot = string | null;

export interface BeaconConfig {
  name: string | null;
  count: number;
  modules: Slot[];
}

/** Конкретная конфигурация строки: что реально считает решатель. */
export interface ResolvedRow {
  consume?: string; // explicitly process the remaining surplus of this ingredient
  id: string;
  recipe: string;
  mainProduct?: string; // основной выход для отображения; баланс учитывает все выходы
  machine: string;
  modules: Slot[];
  beacon: BeaconConfig;
  miningProductivity?: number; // бонус исследования добычи: 1 = +100 %
}

/** Настройки цепочки: их подхватывают все строки цели, у которых нет своей настройки. */
export interface ChainSettings {
  miningProductivity: number; // исследование добычи, добавляется к бонусам буров
  module: string | null; // модуль во все слоты машины
  moduleFallback: string | null; // если основной нельзя (например, продуктивность) — этот
  beacon: { name: string | null; count: number; module: string | null };
  machines: Record<string, string>; // ключ категорий рецепта → машина
}

export interface Surface { name: string; kind: "ground" | "space" }

export interface Row {
  legacySettings?: ChainOverrides; // Перенесённые настройки прежней цели до сброса строки
  consume?: string;
  surface?: Surface;
  id: string;
  recipe: string;
  mainProduct?: string;
  owner: string | null; // группа строки в дереве целей
  custom: { machine: string; modules: Slot[]; beacon: BeaconConfig } | null; // своя настройка
  lanes?: number; // кратность: число рядов
}

/** Частичные настройки старых планов и строк. */
export interface ChainOverrides {
  miningProductivity?: number;
  module?: string | null;
  moduleFallback?: string | null;
  beacon?: ChainSettings["beacon"];
  machines?: Record<string, string>;
}

export interface Target {
  id: string;
  item: string;
  rate: number; // всегда в единицах/сек; у подцели не используется — её выпуск считается сам
  settings: ChainOverrides; // совместимость со старыми планами до openFactory
  parent?: string; // подцель: id цели, из которой выделена; выпуск = сколько нужно потребителям
}

export type TimeUnit = "s" | "m";

export interface DisplayUnit {
  time: TimeUnit;
  belt: string | null; // предметы: null — по времени, иначе — в конвейерах этого типа
  pump: string | null; // жидкости: null — по времени, иначе — в помпах
}

export type FactoryOptions = Pick<GlobalPrefs, "transport" | "buildDefaults" | "buildSurface" | "unit">;

export interface Plan {
  factory?: FactoryOptions; // У старых планов заполняется при открытии
  surface?: Surface;
  version: 3;
  name: string;
  autoName?: boolean;
  settings?: ChainOverrides; // полная копия настроек после открытия фабрики
  targets: Target[];
  rows: Row[];
  raw: string[]; // предметы, явно помеченные как сырьё
  produce?: string[]; // явно производить внутри фабрики, без автоматического ввоза
}

/** Отметки рецептов — общие для всех планов. */
export interface RecipePrefs {
  starred: string[]; // избранные рецепты
  hidden: string[]; // скрытые из предложений
}

/** Шаблон новых фабрик и общие отметки рецептов и шаблоны подцелей. */
export interface GlobalPrefs extends RecipePrefs {
  defaults: ChainSettings; // модули, маяк, машины по умолчанию для всех целей
  unit: DisplayUnit; // единицы отображения
  transport: { belt: string | null; pump: string | null }; // предпочтительные конвейер и помпа (null — по умолчанию)
  buildDefaults: BuildDefaults;
  buildSurface?: Surface;
  templates: Template[]; // сохранённые подцели (контур охлаждения и т. п.) — общие для всех фабрик
}

/** Шаблон подцели: её строки и настройки; вставляется в любую цель любой фабрики. */
export interface Template {
  id: string;
  name: string;
  item: string; // предмет подцели
  settings: ChainOverrides;
  rows: { legacySettings?: ChainOverrides; consume?: string; surface?: Surface; recipe: string; custom: Row["custom"]; lanes?: number; mainProduct?: string }[];
}

// ---------- результат решения

export interface RowResult {
  id: string;
  crafts: number; // крафтов/сек
  machines: number; // точное количество машин
  speed: number; // итоговая скорость машины
  productivity: number; // итоговый бонус продуктивности
  consumption: number; // множитель потребления
  power: number; // Вт (электричество или топливо — см. machine.energySource)
  flows: Record<string, number>; // предмет → ед/сек (+ производство, − потребление)
  warnings: string[];
}

export interface CycleInfo {
  flow: number; // сколько ходит по кругу, ед/сек (валовое потребление)
  makeup: number; // подпитка: сколько нужно добавлять постоянно, ед/сек
}

export interface Solution {
  status: "ok" | "infeasible" | "error" | "empty";
  message?: string;
  rows: Record<string, RowResult>;
  imports: Record<string, number>; // ввоз сырья и того, что в плане не производится, ед/сек
  deficit: Record<string, number>; // не хватает того, что в плане производится, ед/сек
  surplus: Record<string, number>;
  production: Record<string, number>; // суммарно произведено, ед/сек
  consumption: Record<string, number>; // суммарно потреблено, ед/сек
  cycles: Record<string, CycleInfo>; // предметы, которые ходят по кругу
  power: { electric: number; fuel: number };
  residual: number; // максимальная невязка баланса (проверка)
  relaxed?: string[]; // дефицит разрешён сверх правил: без него цепочка не сходится (подсказка, где искать ошибку)
}
