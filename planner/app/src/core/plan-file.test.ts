import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { migrate, openFactory } from '../state';
import { portablePlan, validateModelReferences, validatePlan } from './plan-file';
import { defaultSettings, resolveRows } from './resolve';
import { ModelIndex } from './model';
import type { Model, Plan, GlobalPrefs } from './types';

const model: Model = JSON.parse(readFileSync(new URL('../../public/model.json', import.meta.url), 'utf8'));
const plan = (): Plan => ({ version: 3, name: 'Тест', targets: [{ id: 'T', item: 'iron-gear-wheel', rate: 1, settings: {} }], rows: [{ id: 'R', recipe: 'iron-gear-wheel', owner: 'T', custom: null }], raw: [] });
describe('граница файлов плана', () => {
  it('отвергает повреждённые поля, ссылки и циклы до изменения состояния', () => {
    for (const patch of [{ targets: null }, { raw: {} }, { rows: [{ ...plan().rows[0], owner: 'missing' }] }, { targets: [{ ...plan().targets[0], rate: Infinity }] }, { targets: [{ ...plan().targets[0], parent: 'T' }] }, { rows: [plan().rows[0], plan().rows[0]] }, { settings: { beacon: null } }]) {
      expect(() => migrate({ ...plan(), ...patch })).toThrow();
    }
  });
  it('показывает путь неизвестной сущности модели', () => {
    const p = plan(); p.rows[0].recipe = 'missing';
    expect(() => validateModelReferences(p, model)).toThrow(/rows\[0\].recipe/);
  });
  it('переносит эффективную конфигурацию независимо от глобальных настроек получателя', () => {
    const ix = new ModelIndex(model), defaults = { ...defaultSettings(), module: 'speed-module-3', miningProductivity: 0.5 };
    const original = plan(); original.targets[0].settings = { moduleFallback: 'efficiency-module-3' };
    const exported = JSON.parse(JSON.stringify(portablePlan(original, defaults, model)));
    validatePlan(exported); validateModelReferences(exported, model);
    const imported = migrate(exported)!.plan;
    expect(resolveRows(ix, imported, { ...defaultSettings(), module: 'productivity-module-3', miningProductivity: 2 })).toEqual(resolveRows(ix, original, defaults));
  });
  it('сохраняет миграцию старых форматов', () => {
    expect(migrate({ version: 1, name: 'old', targets: [{ id: 'T', item: 'iron-gear-wheel', rate: 1 }], rows: [{ id: 'R', recipe: 'iron-gear-wheel', machine: 'assembling-machine-2' }] })?.plan.version).toBe(3);
    expect(migrate({ version: 2, name: 'old', targets: [], rows: [], raw: [] })?.plan.version).toBe(3);
  });
});

describe("настройки вкладки", () => {
  const template = (): GlobalPrefs => ({
    defaults: { ...defaultSettings(), machines: { crafting: "assembling-machine-2" } },
    transport: { belt: "transport-belt", pump: null }, unit: { time: "m", belt: null, pump: null },
    buildDefaults: { belt: ["transport-belt"] }, buildSurface: { kind: "ground", name: "Планета" },
    starred: [], hidden: [], templates: [],
  });
  it("создаёт независимые копии вложенных настроек и сохраняет их после импорта", () => {
    const prefs = template();
    const a = openFactory(plan(), prefs);
    const b = openFactory(plan(), prefs);
    prefs.defaults.machines.crafting = "assembling-machine-3";
    prefs.buildDefaults.belt!.push("fast-transport-belt");
    a.factory!.buildSurface!.name = "Другой мир";
    expect(b.factory!.buildSurface!.name).toBe("Планета");
    expect(b.factory!.buildDefaults.belt).toEqual(["transport-belt"]);
    expect(b.settings!.machines!.crafting).toBe("assembling-machine-2");
    const file = JSON.parse(JSON.stringify(portablePlan(b, b.settings as GlobalPrefs["defaults"], model)));
    validateModelReferences(file, model);
    expect(openFactory(migrate(file)!.plan, prefs)).toMatchObject(b);
  });
  it("переносит настройки старой цели и подцели без изменения расчёта строки", () => {
    const prefs = template();
    const old = plan();
    old.targets[0].settings = { miningProductivity: .75, module: "speed-module-3" };
    old.targets.push({ id: "child", parent: "T", rate: 0, item: "iron-plate", settings: { machines: { crafting: "assembling-machine-3" } } });
    old.rows[0].owner = "child";
    const next = openFactory(old, prefs);
    const ix = new ModelIndex(model);
    expect(resolveRows(ix, next, prefs.defaults)).toEqual(resolveRows(ix, old, prefs.defaults));
    expect(next.targets.map(t => t.settings)).toEqual([{}, {}]);
    expect(next.rows[0].legacySettings).toMatchObject({ miningProductivity: .75, module: "speed-module-3" });
    expect(openFactory(next, template())).toEqual(next);
  });
  it("отклоняет некорректные настройки до открытия вкладки", () => {
    const p = openFactory(plan(), template());
    expect(() => migrate({ ...p, factory: { ...p.factory, buildDefaults: { belt: 123 } } })).toThrow(/buildDefaults/);
    expect(() => migrate({ ...p, factory: { ...p.factory, buildSurface: { kind: "bad" } } })).toThrow(/buildSurface/);
    expect(() => validateModelReferences({ ...p, factory: { ...p.factory!, transport: { belt: "missing", pump: null } } }, model)).toThrow(/missing/);
  });
});
