import type { ChainSettings, Model, Plan } from './types';
import { effectiveSettings } from './resolve';

const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`); };
function object(v: any, path: string) { if (!v || typeof v !== 'object' || Array.isArray(v)) fail(path, 'ожидался объект'); }
function text(v: any, path: string) { if (typeof v !== 'string' || !v) fail(path, 'ожидалась непустая строка'); }
function number(v: any, path: string, integer = false) { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (integer && !Number.isInteger(v))) fail(path, 'ожидалось конечное неотрицательное число' + (integer ? ' (целое)' : '')); }
function list(v: any, path: string) { if (!Array.isArray(v)) fail(path, 'ожидался массив'); }
function slot(v: any, path: string) { if (v !== null) text(v, path); }
function settings(v: any, path: string) {
  object(v, path);
  for (const k of ['module', 'moduleFallback']) if (k in v) slot(v[k], `${path}.${k}`);
  if ('miningProductivity' in v) number(v.miningProductivity, `${path}.miningProductivity`);
  if ('machines' in v) { object(v.machines, `${path}.machines`); for (const [k, m] of Object.entries(v.machines)) text(m, `${path}.machines.${k}`); }
  if ('beacon' in v) { object(v.beacon, `${path}.beacon`); slot(v.beacon.name, `${path}.beacon.name`); slot(v.beacon.module, `${path}.beacon.module`); number(v.beacon.count, `${path}.beacon.count`, true); }
}

function surface(v: any, path: string) {
  object(v, path); if (typeof v.name !== 'string') fail(path + '.name', 'ожидалась строка');
  if (v.kind !== 'ground' && v.kind !== 'space') fail(path + '.kind', 'ожидалось ground или space');
}

/** Validate before a plan can enter React state or persisted history. */
export function validatePlan(p: any): asserts p is Plan {
  if (p && p.surface !== undefined) surface(p.surface, 'surface');
  object(p, 'план'); if (p.version !== 3) fail('version', 'неподдерживаемая версия');
  if (typeof p.name !== 'string') fail('name', 'ожидалась строка');
  if ('autoName' in p && typeof p.autoName !== 'boolean') fail('autoName', 'ожидалось логическое значение');
  for (const k of ['targets', 'rows', 'raw']) list(p[k], k);
  for (const k of ['raw', 'produce']) if (k in p) { list(p[k], k); p[k].forEach((v: any, i: number) => text(v, `${k}[${i}]`)); }
  if (p.factory !== undefined) {
    const f = p.factory;
    object(f, 'factory');
    object(f.transport, 'factory.transport');
    object(f.unit, 'factory.unit');
    if (!['m', 's'].includes(f.unit.time)) fail('factory.unit.time', 'ожидалось m или s');
    for (const k of ['belt', 'pump']) {
      slot(f.transport[k], 'factory.transport.' + k);
      slot(f.unit[k], 'factory.unit.' + k);
    }
    object(f.buildDefaults, 'factory.buildDefaults');
    for (const [key, names] of Object.entries(f.buildDefaults)) {
      const path = 'factory.buildDefaults.' + key;
      list(names, path);
      for (const name of names as unknown[]) text(name, path);
    }
    if (f.buildSurface !== undefined) surface(f.buildSurface, 'factory.buildSurface');
  }
  if ('settings' in p) settings(p.settings, 'settings');
  const ids = new Set<string>();
  p.targets.forEach((t: any, i: number) => { const path = `targets[${i}]`; object(t, path); text(t.id, `${path}.id`); if (ids.has(t.id)) fail(`${path}.id`, 'повторяющийся ID'); ids.add(t.id); text(t.item, `${path}.item`); number(t.rate, `${path}.rate`); settings(t.settings, `${path}.settings`); if ('parent' in t) text(t.parent, `${path}.parent`); });
  const targets = new Map<string, any>(p.targets.map((t: any) => [t.id, t]));
  for (const t of p.targets) { const seen = new Set<string>(); for (let cur = t; cur; cur = cur.parent ? targets.get(cur.parent) : null) { if (seen.has(cur.id)) fail('targets.parent', 'цикл родителей'); seen.add(cur.id); if (cur.parent && !targets.has(cur.parent)) fail('targets.parent', `неизвестная цель ${cur.parent}`); } }
  const rows = new Set<string>();
  p.rows.forEach((r: any, i: number) => {
    const path = `rows[${i}]`; object(r, path); if (r.legacySettings !== undefined) settings(r.legacySettings, path + ".legacySettings"); if (r.surface !== undefined) surface(r.surface, path + ".surface"); text(r.id, `${path}.id`); if (rows.has(r.id)) fail(`${path}.id`, 'повторяющийся ID'); rows.add(r.id); text(r.recipe, `${path}.recipe`);
    if (r.owner !== null && !targets.has(r.owner)) fail(`${path}.owner`, 'неизвестная цель');
    if ('mainProduct' in r) text(r.mainProduct, `${path}.mainProduct`);
    if (r.consume !== undefined) text(r.consume, `${path}.consume`);
    if ('lanes' in r) { number(r.lanes, `${path}.lanes`, true); if (!r.lanes) fail(`${path}.lanes`, 'должно быть больше нуля'); }
    if (r.custom !== null) { object(r.custom, `${path}.custom`); text(r.custom.machine, `${path}.custom.machine`); list(r.custom.modules, `${path}.custom.modules`); r.custom.modules.forEach((v: any) => slot(v, `${path}.custom.modules`)); const b = r.custom.beacon; object(b, `${path}.custom.beacon`); slot(b.name, `${path}.custom.beacon.name`); number(b.count, `${path}.custom.beacon.count`, true); list(b.modules, `${path}.custom.beacon.modules`); b.modules.forEach((v: any) => slot(v, `${path}.custom.beacon.modules`)); }
  });
}

export function validateModelReferences(p: Plan, m: Model) {
  const check = (map: object, value: string | null | undefined, path: string) => { if (value != null && !Object.hasOwn(map, value)) fail(path, `нет в текущей модели: ${value}. Обновите данные или откройте файл с подходящим набором модов`); };
  const cfg = (s: any, path: string) => { if (!s) return; check(m.modules, s.module, path + '.module'); check(m.modules, s.moduleFallback, path + '.moduleFallback'); for (const v of Object.values(s.machines ?? {})) check(m.machines, v as string, path + '.machines'); if (s.beacon) { check(m.beacons, s.beacon.name, path + '.beacon'); check(m.modules, s.beacon.module, path + '.beacon.module'); } };
  cfg(p.settings, 'settings');
  if (p.factory) {
    for (const scope of ['transport', 'unit'] as const) {
      check(m.belts, p.factory[scope].belt, 'factory.' + scope + '.belt');
      check(m.pumps, p.factory[scope].pump, 'factory.' + scope + '.pump');
    }
    for (const [key, names] of Object.entries(p.factory.buildDefaults))
      names.forEach(name => check(m.buildEntities ?? {}, name, 'factory.buildDefaults.' + key));
  }
  p.targets.forEach((t, i) => { check(m.items, t.item, `targets[${i}].item`); cfg(t.settings, `targets[${i}].settings`); });
  [...p.raw, ...(p.produce ?? [])].forEach(v => check(m.items, v, 'ресурсы'));
  p.rows.forEach((r, i) => {
    cfg(r.legacySettings, 'rows[' + i + '].legacySettings');
    if (r.consume === undefined) return;
    check(m.items, r.consume, `rows[${i}].consume`);
    const recipe = m.recipes[r.recipe];
    const incoming = recipe?.ingredients.filter(x => x.name === r.consume).reduce((s, x) => s + x.amount, 0) ?? 0;
    const outgoing = recipe?.results.filter(x => x.name === r.consume).reduce((s, x) => s + x.amount * x.p + x.extra, 0) ?? 0;
    if (incoming <= outgoing) fail(`rows[${i}].consume`, 'рецепт не потребляет выбранный остаток');
  });
  p.rows.forEach((r, i) => { const path = `rows[${i}]`; check(m.recipes, r.recipe, path + '.recipe'); check(m.items, r.mainProduct, path + '.mainProduct'); if (r.mainProduct && !m.recipes[r.recipe].results.some(x => x.name === r.mainProduct)) fail(path + '.mainProduct', 'не является продуктом рецепта'); if (r.custom) { check(m.machines, r.custom.machine, path + '.machine'); r.custom.modules.forEach(v => check(m.modules, v, path + '.modules')); check(m.beacons, r.custom.beacon.name, path + '.beacon'); r.custom.beacon.modules.forEach(v => check(m.modules, v, path + '.beacon.modules')); } });
}

export function portablePlan(plan: Plan, defaults: ChainSettings, model: Model) {
  return { ...plan, settings: effectiveSettings(defaults, plan.settings), exportedWith: { format: 'se-planner-factory', version: 1, model: model.meta } };
}
