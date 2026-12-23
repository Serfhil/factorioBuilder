import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { validatePlan } from "./core/plan-file";
import { defaultSettings, effectiveSettings } from "./core/resolve";
import type { BuildDefaultKey, BuildDefaults, ChainOverrides, ChainSettings, DisplayUnit, GlobalPrefs, Plan, Row, Surface, Template } from "./core/types";

const STORAGE_KEY = "se-planner.plan.v1";
const PREFS_KEY = "se-planner.prefs.v1";
const HISTORY_LIMIT = 200;

export const DEFAULT_PLAN_NAME = "Новый план";
export const emptyPlan = (): Plan => ({ version: 3, name: DEFAULT_PLAN_NAME, targets: [], rows: [], raw: [] });
const defaultUnit = (): DisplayUnit => ({ time: "m", belt: null, pump: null });

let seq = 0;
export const uid = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export type Action = (
  | { type: "setConsume"; id: string; item: string | undefined }
  | { type: "setSurface"; surface: Plan["surface"]; row?: string }
  | { type: "setName"; name: string; autoName?: boolean }
  | { type: "addTarget"; item: string; rate: number; id?: string }
  | { type: "setTargetRate"; id: string; rate: number }
  | { type: "removeTarget"; id: string }
  | { type: "addRows"; rows: Row[]; raw?: string[] }
  | { type: "removeRow"; id: string }
  | { type: "moveRow"; id: string; dir: -1 | 1 }
  | { type: "setCustom"; id: string; custom: Row["custom"] }
  | { type: "setLanes"; id: string; lanes: number | undefined }
  | { type: "setMainProduct"; id: string; item: string | undefined }
  | { type: "toggleRaw"; item: string }
  | { type: "setImportAllowed"; item: string; allowed: boolean }
  | { type: "replace"; plan: Plan }
  | { type: "setPlanSettings"; settings: ChainSettings }
  | { type: "setFactory"; options: NonNullable<Plan["factory"]> }
  | { type: "extract"; id: string; item: string; parent: string; rows: string[] }
  | { type: "insertTemplate"; id: string; parent: string; template: Template }
) & { coalesce?: string };

function apply(p: Plan, a: Action): Plan {
  const rows = (f: (r: Row) => Row) => ({ ...p, rows: p.rows.map(f) });
  switch (a.type) {
    case "setConsume": return rows(r => r.id === a.id ? { ...r, consume: a.item } : r);
    case "setSurface": return a.row ? rows(r => r.id === a.row ? { ...r, surface: a.surface } : r) : { ...p, surface: a.surface };
    case "setName": return { ...p, name: a.name, autoName: a.autoName ?? false };
    case "addTarget":
      if (p.targets.some((t) => t.item === a.item)) return p;
      return { ...p, targets: [...p.targets, { id: a.id ?? uid(), item: a.item, rate: a.rate, settings: {} }] };
    case "setTargetRate": return { ...p, targets: p.targets.map((t) => (t.id === a.id ? { ...t, rate: a.rate } : t)) };
    case "removeTarget": {
      const t = p.targets.find((x) => x.id === a.id);
      if (!t) return p;
      if (t.parent) {
        // подцель убираем «обратно»: её строки и подцели переходят к родителю
        return {
          ...p,
          targets: p.targets.filter((x) => x.id !== a.id).map((x) => (x.parent === a.id ? { ...x, parent: t.parent } : x)),
          rows: p.rows.map((r) => (r.owner === a.id ? { ...r, owner: t.parent! } : r)),
        };
      }
      // строки живут вместе с целью: удаляем цель — удаляем её цепочку вместе с подцелями
      const gone = new Set([a.id]);
      for (let grew = true; grew;) {
        grew = false;
        for (const x of p.targets) if (x.parent && gone.has(x.parent) && !gone.has(x.id)) (gone.add(x.id), (grew = true));
      }
      return { ...p, targets: p.targets.filter((x) => !gone.has(x.id)), rows: p.rows.filter((r) => !r.owner || !gone.has(r.owner)) };
    }
    case "setFactory": return { ...p, factory: a.options };
    case "setPlanSettings": return { ...p, settings: a.settings };
    case "insertTemplate": {
      // шаблон становится подцелью: строки, которых ещё нет в фабрике, + настройки шаблона
      const tp = a.template;
      if (!p.targets.some((t) => t.id === a.parent) || p.targets.some((t) => t.item === tp.item)) return p;
      const have = new Set(p.rows.map((r) => r.recipe));
      const rows = tp.rows.filter((r) => !have.has(r.recipe)).map((r) => ({ id: uid(), recipe: r.recipe, owner: a.id, legacySettings: r.legacySettings ?? (Object.keys(tp.settings ?? {}).length ? tp.settings : undefined), custom: r.custom, lanes: r.lanes, mainProduct: r.mainProduct, surface: r.surface, consume: r.consume }));
      const i = p.targets.findIndex((t) => t.id === a.parent);
      const targets = p.targets.slice();
      targets.splice(i + 1, 0, { id: a.id, item: tp.item, rate: 0, settings: {}, parent: a.parent });
      return { ...p, targets, rows: [...p.rows, ...rows] };
    }
    case "extract": {
      if (!p.targets.some((t) => t.id === a.parent) || p.targets.some((t) => t.item === a.item)) return p;
      const moved = new Set(a.rows);
      const i = p.targets.findIndex((t) => t.id === a.parent);
      const targets = p.targets.slice();
      targets.splice(i + 1, 0, { id: a.id, item: a.item, rate: 0, settings: {}, parent: a.parent });
      return { ...p, targets, rows: p.rows.map((r) => (moved.has(r.id) ? { ...r, owner: a.id } : r)) };
    }
    case "addRows": {
      const have = new Set(p.rows.map((r) => r.recipe));
      const fresh = a.rows.filter((r) => !have.has(r.recipe));
      const raw = [...new Set([...p.raw, ...(a.raw ?? [])])];
      if (!fresh.length && raw.length === p.raw.length) return p;
      return { ...p, rows: [...p.rows, ...fresh], raw };
    }
    case "removeRow": return { ...p, rows: p.rows.filter((r) => r.id !== a.id) };
    case "moveRow": {
      // сдвиг внутри своей цели: меняемся с ближайшей строкой той же цели
      const i = p.rows.findIndex((r) => r.id === a.id);
      if (i < 0) return p;
      let j = i + a.dir;
      while (j >= 0 && j < p.rows.length && p.rows[j].owner !== p.rows[i].owner) j += a.dir;
      if (j < 0 || j >= p.rows.length) return p;
      const next = p.rows.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return { ...p, rows: next };
    }
    case "setCustom": return rows((r) => (r.id === a.id ? { ...r, custom: a.custom, legacySettings: a.custom ? r.legacySettings : undefined } : r));
    case "setLanes": return rows((r) => (r.id === a.id ? { ...r, lanes: a.lanes } : r));
    case "setMainProduct": return rows((r) => (r.id === a.id ? { ...r, mainProduct: a.item } : r));
    case "setImportAllowed": return {
      ...p,
      raw: a.allowed ? [...new Set([...p.raw, a.item])] : p.raw.filter((it) => it !== a.item),
      produce: a.allowed ? p.produce?.filter((it) => it !== a.item) : [...new Set([...(p.produce ?? []), a.item])],
    };
    case "toggleRaw":
      return apply(p, { type: "setImportAllowed", item: a.item, allowed: !p.raw.includes(a.item) });
    case "replace": return a.plan;
  }
}

interface History { past: Plan[]; present: Plan; future: Plan[]; lastCoalesce?: string }
type HAction = Action | { type: "undo" } | { type: "redo" };

function reducer(h: History, a: HAction): History {
  if (a.type === "undo") {
    if (!h.past.length) return h;
    return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] };
  }
  if (a.type === "redo") {
    if (!h.future.length) return h;
    return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
  }
  const next = apply(h.present, a);
  if (next === h.present) return h;
  // серия однотипных изменений (ползунок) — один шаг отмены
  if (a.coalesce && a.coalesce === h.lastCoalesce) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: next, future: [], lastCoalesce: a.coalesce };
}

export interface Migrated { plan: Plan; legacy?: { defaults: ChainSettings; unit: DisplayUnit } }

/**
 * Миграция планов старых версий в версию 3.
 *  1 (0.1): настройки строк становятся «своими»;
 *  2 (0.2): настройки цели, совпадающие с умолчаниями плана, убираются (берутся из глобальных);
 *           умолчания и единицы плана предлагаются как глобальные.
 */
export function migrate(raw: unknown): Migrated | null {
  const result = migrateUnchecked(raw);
  if (result) validatePlan(result.plan);
  return result;
}

function migrateUnchecked(raw: unknown): Migrated | null {
  const p = raw as Record<string, any>;
  if (!p || typeof p !== "object") return null;
  if (p.version === 3) return { plan: { ...emptyPlan(), ...p } as Plan };
  if (p.version === 2) {
    const defaults: ChainSettings = { ...defaultSettings(), ...p.defaults };
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const targets = (p.targets ?? []).map((t: any) => {
      const s = t.settings ?? {};
      const o: ChainOverrides = {};
      if ("module" in s && !same(s.module, defaults.module)) o.module = s.module;
      if ("moduleFallback" in s && !same(s.moduleFallback, defaults.moduleFallback)) o.moduleFallback = s.moduleFallback;
      if (s.beacon && !same(s.beacon, defaults.beacon)) o.beacon = s.beacon;
      const machines = Object.fromEntries(Object.entries(s.machines ?? {}).filter(([k, v]) => defaults.machines[k] !== v)) as Record<string, string>;
      if (Object.keys(machines).length) o.machines = machines;
      return { id: t.id, item: t.item, rate: t.rate, settings: o };
    });
    return {
      plan: { version: 3, name: p.name ?? "План", raw: p.raw ?? [], rows: p.rows ?? [], targets },
      legacy: { defaults, unit: { ...defaultUnit(), ...p.unit } },
    };
  }
  if (p.version === 1) {
    const defaults = { ...defaultSettings(), machines: p.machineDefaults ?? {} };
    return {
      plan: {
        version: 3, name: p.name ?? "План", raw: p.raw ?? [],
        targets: (p.targets ?? []).map((t: any) => ({ id: t.id, item: t.item, rate: t.rate, settings: {} })),
        rows: (p.rows ?? []).map((r: any) => ({
          id: r.id, recipe: r.recipe, owner: null,
          custom: { machine: r.machine, modules: r.modules ?? [], beacon: r.beacon ?? { name: null, count: 1, modules: [] } },
        })),
      },
      legacy: { defaults, unit: { time: p.unit?.time === "s" ? "s" : "m", belt: p.unit?.belt ?? null, pump: null } },
    };
  }
  return null;
}

/** Если глобальные настройки ещё не заданы — берём их из старого плана. */
function adoptLegacy(legacy: Migrated["legacy"]) {
  if (!legacy) return;
  try {
    const s = localStorage.getItem(PREFS_KEY);
    const prefs = s ? JSON.parse(s) : {};
    if (prefs.defaults) return;
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, defaults: legacy.defaults, unit: legacy.unit }));
  } catch { /* ignore */ }
}

function loadLegacyPlan(): Plan {
  try {
    const s = localStorage.getItem(STORAGE_KEY);
    if (s) {
      const m = migrate(JSON.parse(s));
      if (m) { adoptLegacy(m.legacy); return m.plan; }
      throw new Error("Неизвестная версия прежнего сохранения");
    }
  } catch (e) { throw new Error("Не удалось открыть прежнее сохранение: " + (e as Error).message); }
  return emptyPlan();
}

// ---------------------------------------------------------------- проект: паки целей

/**
 * Проект — несколько паков целей. У каждого пака свои цели, цепочки, сырьё и своя история отмены;
 * переключение — вкладками. Глобальные параметры копируются один раз при создании фабрики.
 */
const PROJECT_KEY = "se-planner.project.v1";

interface Project { order: string[]; active: string; hist: Record<string, History> }
type PAction =
  | HAction
  | { type: "pack/switch"; id: string }
  | { type: "pack/add"; id: string; plan: Plan }
  | { type: "pack/remove"; id: string; replacement: Plan }
  | { type: "pack/move"; id: string; dir: -1 | 1 };

const fresh = (plan: Plan): History => ({ past: [], present: plan, future: [] });

export function projectReducer(p: Project, a: PAction): Project {
  switch (a.type) {
    case "pack/switch":
      return p.hist[a.id] && p.active !== a.id ? { ...p, active: a.id } : p;
    case "pack/add":
      return { order: [...p.order, a.id], active: a.id, hist: { ...p.hist, [a.id]: fresh(a.plan) } };
    case "pack/remove": {
      if (!p.hist[a.id]) return p;
      const order = p.order.filter((x) => x !== a.id);
      const hist = { ...p.hist };
      delete hist[a.id];
      if (!order.length) { // последний пак не удаляем, а заменяем пустым
        const id = uid();
        return { order: [id], active: id, hist: { [id]: fresh(a.replacement) } };
      }
      const i = p.order.indexOf(a.id);
      return { order, hist, active: p.active === a.id ? order[Math.min(i, order.length - 1)] : p.active };
    }
    case "pack/move": {
      const i = p.order.indexOf(a.id), j = i + a.dir;
      if (i < 0 || j < 0 || j >= p.order.length) return p;
      const order = p.order.slice();
      [order[i], order[j]] = [order[j], order[i]];
      return { ...p, order };
    }
    default: {
      const cur = p.hist[p.active];
      const next = reducer(cur, a);
      return next === cur ? p : { ...p, hist: { ...p.hist, [p.active]: next } };
    }
  }
}

// Старые цели могли наследовать частичные настройки по цепочке родителей.
// Сохраняем исключения только у уже существующих строк.
export function openFactory(plan: Plan, prefs: GlobalPrefs): Plan {
  const { transport, buildDefaults, buildSurface, unit } = prefs;
  const settings = effectiveSettings(plan.factory ? defaultSettings() : prefs.defaults, plan.settings);
  const factory = plan.factory ?? { transport, buildDefaults, buildSurface, unit };
  const targets = new Map(plan.targets.map(t => [t.id, t]));
  const rows = plan.rows.map(row => {
    const chain: ChainOverrides[] = [];
    const seen = new Set<string>();
    for (let id = row.owner; id && !seen.has(id); ) {
      seen.add(id);
      const target = targets.get(id);
      if (!target) break;
      if (Object.keys(target.settings).length) chain.unshift(target.settings);
      id = target.parent ?? null;
    }
    if (!chain.length) return row;
    if (row.legacySettings) chain.push(row.legacySettings);
    const legacySettings = chain.reduce<ChainOverrides>((base, next) => ({
      ...base, ...next, machines: { ...base.machines, ...next.machines },
    }), {});
    return { ...row, legacySettings };
  });
  return structuredClone({ ...plan, settings, factory, rows, targets: plan.targets.map(t => ({ ...t, settings: {} })) });
}

export function loadProject(): Project {
  try {
    const s = localStorage.getItem(PROJECT_KEY);
    if (s) {
      const raw = JSON.parse(s) as { active?: string; packs?: { id: string; plan: unknown }[] };
      if (!raw || !Array.isArray(raw.packs) || !raw.packs.length) throw new Error("packs: ожидался непустой список фабрик");
      const prefs = loadPreferences();
      const hist: Record<string, History> = {};
      const order: string[] = [];
      for (const pk of raw.packs ?? []) {
        const m = pk && pk.id && !hist[pk.id] ? migrate(pk.plan) : null;
        if (!m) throw new Error("Некорректная фабрика или повторяющийся ID");
        order.push(pk.id);
        hist[pk.id] = fresh(openFactory(m.plan, prefs));
      }
      if (order.length) return { order, hist, active: raw.active && hist[raw.active] ? raw.active : order[0] };
    }
  } catch (e) { throw new Error("Сохранённый проект повреждён: " + (e as Error).message); }
  // первый запуск 0.3: единственный план прошлых версий становится первым паком
  const id = uid();
  return { order: [id], active: id, hist: { [id]: fresh(openFactory(loadLegacyPlan(), loadPreferences())) } };
}

export interface PackInfo { id: string; plan: Plan }

export function useProject() {
  const [saveError, setSaveError] = useState<string | null>(null);
  const [p, dispatchP] = useReducer(projectReducer, undefined, loadProject);
  const global = usePrefs();
  const { prefs } = global;
  useEffect(() => {
    try {
      const next = JSON.stringify({ active: p.active, packs: p.order.map((id) => ({ id, plan: p.hist[id].present })) });
      const previous = localStorage.getItem(PROJECT_KEY);
      if (previous && previous !== next) localStorage.setItem(PROJECT_KEY + ".backup", previous);
      localStorage.setItem(PROJECT_KEY, next);
      setSaveError(null);
    } catch { setSaveError("Фабрика не сохранена в браузере. Скачайте экспорт перед закрытием страницы."); }
  }, [p]);
  const h = p.hist[p.active];
  const packs: PackInfo[] = useMemo(() => p.order.map((id) => ({ id, plan: p.hist[id].present })), [p.order, p.hist]);
  return {
    global, saveError, plan: h.present, dispatch: dispatchP as (a: Action) => void,
    undo: useCallback(() => dispatchP({ type: "undo" }), []),
    redo: useCallback(() => dispatchP({ type: "redo" }), []),
    canUndo: h.past.length > 0, canRedo: h.future.length > 0,
    packs, active: p.active,
    switchPack: useCallback((id: string) => dispatchP({ type: "pack/switch", id }), []),
    addPack: useCallback((plan: Plan = emptyPlan()) => dispatchP({ type: "pack/add", id: uid(), plan: openFactory(plan, prefs) }), [prefs]),
    removePack: useCallback((id: string) => dispatchP({ type: "pack/remove", id, replacement: openFactory(emptyPlan(), prefs) }), [prefs]),
    movePack: useCallback((id: string, dir: -1 | 1) => dispatchP({ type: "pack/move", id, dir }), []),
  };
}

/** Чтение старого одиночного и нового множественного выбора инфраструктуры. */
function loadBuildDefaults(raw: unknown): BuildDefaults {
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([key, selection]) => {
    if (!selection || typeof selection !== "object") return [];
    const names = Array.isArray(selection) ? selection : Array.isArray(selection.names) ? selection.names
      : typeof selection.name === "string" && selection.name ? [selection.name] : [];
    return [[key, names.filter((name: unknown) => typeof name === "string")]];
  }));
}

function loadPreferences(): GlobalPrefs {
  const base: GlobalPrefs = { starred: [], hidden: [], defaults: defaultSettings(), unit: defaultUnit(), transport: { belt: null, pump: null }, buildDefaults: {}, templates: [] };
  try {
    const s = localStorage.getItem(PREFS_KEY);
    if (s) {
      const p = JSON.parse(s);
      const buildSurface = p.buildSurface?.kind === "ground" || p.buildSurface?.kind === "space"
        ? { kind: p.buildSurface.kind, name: typeof p.buildSurface.name === "string" ? p.buildSurface.name : "" }
        : undefined;
      return { ...base, ...p, defaults: { ...base.defaults, ...p.defaults }, unit: { ...base.unit, ...p.unit }, transport: { ...base.transport, ...p.transport }, buildDefaults: loadBuildDefaults(p.buildDefaults), buildSurface };
    }
  } catch { /* ignore */ }
  return base;
}

function usePrefs() {
  const [saveError, setSaveError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<GlobalPrefs>(loadPreferences);
  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); setSaveError(null); } catch { setSaveError("Настройки не сохранены в браузере. Скачайте экспорт перед закрытием страницы."); }
  }, [prefs]);
  const toggle = useCallback((key: "starred" | "hidden", recipe: string) => setPrefs((p) => {
    const other = key === "starred" ? "hidden" : "starred";
    const on = !p[key].includes(recipe);
    return {
      ...p,
      [key]: on ? [...p[key], recipe] : p[key].filter((r) => r !== recipe),
      [other]: on ? p[other].filter((r) => r !== recipe) : p[other],
    };
  }), []);
  return {
    prefs, saveError,
    toggleStar: useCallback((r: string) => toggle("starred", r), [toggle]),
    toggleHidden: useCallback((r: string) => toggle("hidden", r), [toggle]),
    setDefaults: useCallback((defaults: ChainSettings) => setPrefs((p) => ({ ...p, defaults })), []),
    setBuildDefault: useCallback((key: BuildDefaultKey, value: string[]) =>
      setPrefs(p => ({ ...p, buildDefaults: { ...p.buildDefaults, [key]: value } })), []),
    setBuildSurface: useCallback((buildSurface?: Surface) => setPrefs(p => ({ ...p, buildSurface })), []),
    setUnit: useCallback((unit: DisplayUnit) => setPrefs((p) => ({ ...p, unit })), []),
    addTemplate: useCallback((t: Template) => setPrefs((p) => ({ ...p, templates: [...p.templates.filter((x) => x.id !== t.id), t] })), []),
    removeTemplate: useCallback((id: string) => setPrefs((p) => ({ ...p, templates: p.templates.filter((x) => x.id !== id) })), []),
    // смена предпочтительного конвейера/помпы сразу действует и на режим «Конвейеры»
    setTransport: useCallback((transport: GlobalPrefs["transport"]) => setPrefs((p) => ({
      ...p, transport,
      unit: p.unit.belt ? { ...p.unit, belt: transport.belt ?? p.unit.belt, pump: transport.pump ?? p.unit.pump } : p.unit,
    })), []),
  };
}

export const newRow = (recipe: string, owner: string | null): Row => ({ id: uid(), recipe, owner, custom: null });
