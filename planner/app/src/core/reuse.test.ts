import { beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import highsLoader from 'highs';
import { ModelIndex } from './model';
import { consumersFor, reuseSurplus } from './reuse';
import { defaultSettings, resolveRows } from './resolve';
import { solve, type HighsLike } from './solver';
import type { Model, Plan } from './types';
const m: Model = JSON.parse(readFileSync(new URL('../../public/model.json', import.meta.url), 'utf8'));
const ix = new ModelIndex(m);
let highs: HighsLike;
beforeAll(async () => { highs = await highsLoader() as unknown as HighsLike; });
const plan = (): Plan => ({ version: 3, name: 'reuse', raw: ['water', 'se-vitamelange'],
  targets: [{ id: 'T', item: 'se-vitamelange-bloom', rate: 1, settings: {} }, { id: 'S', item: 'sand', rate: 0.01, settings: {} }],
  rows: ['se-vitamelange-bloom', 'se-vitamelange-nugget'].map(recipe => ({ id: recipe, recipe, owner: 'T', custom: null })) });
it('предлагает переработку камня в песок, не способы производства камня', () => {
  expect(consumersFor(ix, 'stone', new Set(['sand']))).toContain('sand');
  expect(consumersFor(ix, 'stone').every(r => ix.recipe(r).ingredients.some(i => i.name === 'stone'))).toBe(true);
});
it('автоматически использует реальный побочный камень для потребности в песке', () => {
  const p = reuseSurplus(ix, plan(), defaultSettings(), highs, () => 'reuse');
  expect(p.rows.some(r => r.recipe === 'sand')).toBe(true);
  const s = solve(m, { targets: p.targets, rows: resolveRows(ix, p, defaultSettings()), raw: p.raw }, highs);
  expect(s.rows.reuse.crafts).toBeGreaterThan(0);
  expect(s.imports.sand ?? 0).toBeLessThan(1e-9);
  expect(reuseSurplus(ix, p, defaultSettings(), highs, () => 'duplicate').rows.length).toBe(p.rows.length);
});
it('выбирает планетную машину и блокирует личную космическую конфигурацию', () => {
  const p = plan(); p.surface = { name: 'Наувис', kind: 'ground' };
  const rows = resolveRows(ix, p, defaultSettings());
  expect(rows.length).toBe(p.rows.length);
  expect(rows.every(r => m.machines[r.machine].placement !== 'space')).toBe(true);
  const r = p.rows[0], space = ix.machinesFor(r.recipe).find(n => m.machines[n].placement === 'space')!;
  expect(space).toBeTruthy();
  r.custom = { machine: space, modules: [], beacon: { name: null, count: 0, modules: [] } } as any;
  expect(resolveRows(ix, p, defaultSettings()).length).toBe(p.rows.length - 1);
  r.surface = { name: 'Орбита', kind: 'space' };
  expect(resolveRows(ix, p, defaultSettings()).length).toBe(p.rows.length);
});
