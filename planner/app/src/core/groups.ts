import { mainProduct } from "./solver";
import type { Model, Plan, Solution, Target } from "./types";

/**
 * Цели и подцели фабрики.
 *
 * Цель верхнего уровня задаёт темп вручную. Подцель выделена из цели: это группа строк, которая
 * делает один предмет для остальной фабрики; её темп не задаётся, а получается сам — сколько нужно
 * потребителям. Вся фабрика решается одной задачей, поэтому общий ресурс (сталь для науки и для печей)
 * делится между группами точно; здесь — только разнесение уже найденных потоков по группам.
 */

/** Группа строки: id цели-владельца; строки без цели (планы 0.1) — в группе NO_GROUP. */
export const NO_GROUP = "";
/** Не группы, а стороны баланса: сырьё/ввоз, нехватка, цель фабрики, излишек. */
export type Party = string | "@raw" | "@deficit" | "@goal" | "@surplus";

export const topTargets = (plan: Plan) => plan.targets.filter((t) => !t.parent);

/** Цели в порядке дерева: каждая цель, за ней её подцели (рекурсивно). Глубина — для отступа. */
export function targetTree(plan: Plan): { t: Target; depth: number }[] {
  const ids = new Set(plan.targets.map((t) => t.id));
  const kids = new Map<string, Target[]>();
  const roots: Target[] = [];
  for (const t of plan.targets) {
    if (t.parent && ids.has(t.parent)) kids.set(t.parent, [...(kids.get(t.parent) ?? []), t]);
    else roots.push(t);
  }
  const out: { t: Target; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (t: Target, depth: number) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    out.push({ t, depth });
    for (const k of kids.get(t.id) ?? []) walk(k, depth + 1);
  };
  roots.forEach((r) => walk(r, 0));
  return out;
}

/** Цель и все её подцели (рекурсивно). */
export function subtree(plan: Plan, id: string): Set<string> {
  const res = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const t of plan.targets) if (t.parent && res.has(t.parent) && !res.has(t.id)) (res.add(t.id), (grew = true));
  }
  return res;
}

/**
 * Что уходит в подцель при выделении строки: сама строка и строки той же группы, которые работают
 * только на неё (их основной продукт потребляют лишь уже выбранные строки). Общие строки (сталь,
 * которая нужна и науке, и печам) остаются в исходной группе — подцель получает их продукт оттуда.
 */
export function extractionRows(model: Model, plan: Plan, rowId: string): string[] {
  const row = plan.rows.find((r) => r.id === rowId);
  if (!row) return [];
  const owner = plan.targets.find((t) => t.id === row.owner);
  const consumersOf = (item: string) => plan.rows.filter((r) => model.recipes[r.recipe]?.ingredients.some((i) => i.name === item));
  const picked = new Set([rowId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const q of plan.rows) {
      if (picked.has(q.id) || q.owner !== row.owner) continue;
      const m = mainProduct(model, q.recipe, q.mainProduct);
      if (!m || m === owner?.item) continue;
      const cons = consumersOf(m);
      if (cons.length && cons.every((c) => picked.has(c.id))) (picked.add(q.id), (grew = true));
    }
  }
  return plan.rows.filter((r) => picked.has(r.id)).map((r) => r.id);
}

/** Можно ли выделить строку в подцель: у неё есть основной продукт, и это не предмет самой цели. */
export function canExtract(model: Model, plan: Plan, rowId: string): string | null {
  const row = plan.rows.find((r) => r.id === rowId);
  if (!row) return null;
  const m = mainProduct(model, row.recipe, row.mainProduct);
  if (!m) return null;
  const owner = plan.targets.find((t) => t.id === row.owner);
  if (owner && owner.item === m) return null;
  if (plan.targets.some((t) => t.item === m)) return null; // такая цель/подцель уже есть
  return m;
}

export interface Part { party: Party; amount: number }
export interface ItemFlow { item: string; total: number; parts: Part[] }
export interface GroupFlows {
  inputs: ItemFlow[]; // что группа получает со стороны: откуда и сколько
  outputs: ItemFlow[]; // что группа отдаёт: кому и сколько (своим строкам — party = id группы)
}
export interface FactoryFlows {
  groups: Record<string, GroupFlows>;
  /** Потребление предмета строками каждой группы (сколько всего и на какую подсистему). */
  usage: Record<string, Part[]>;
  /** Темп подцели: сколько её предмета уходит потребителям (другим группам и в цели фабрики). */
  subRate: Record<string, number>;
}

/** Boundary of a block including its descendants; internal transfers cancel out. */
export function blockFlows(plan: Plan, flows: FactoryFlows, id: string): GroupFlows {
  const ids = subtree(plan, id);
  const collect = (side: 'inputs' | 'outputs') => {
    const byItem = new Map<string, Map<string, number>>();
    for (const group of ids) for (const flow of flows.groups[group]?.[side] ?? []) {
      for (const part of flow.parts) {
        if (ids.has(part.party)) continue;
        let parts = byItem.get(flow.item);
        if (!parts) byItem.set(flow.item, parts = new Map());
        parts.set(part.party, (parts.get(part.party) ?? 0) + part.amount);
      }
    }
    return [...byItem].map(([item, parts]) => ({ item, total: [...parts.values()].reduce((a,b) => a+b,0), parts: [...parts].map(([party, amount]) => ({party,amount})) })).filter(f => f.total > EPS).sort((a,b) => b.total-a.total);
  };
  return { inputs: collect('inputs'), outputs: collect('outputs') };
}

/** Attribution of external supply, rather than total use including internal production. */
export function externalSupply(flows: FactoryFlows, item: string, source: '@raw' | '@deficit'): Part[] {
  return Object.entries(flows.groups).flatMap(([party, g]) => {
    const amount = g.inputs.find(f => f.item === item)?.parts.filter(p => p.party === source).reduce((a,p) => a+p.amount,0) ?? 0;
    return amount > EPS ? [{party,amount}] : [];
  });
}

const EPS = 1e-12;

/**
 * Разнесение потоков решения по группам. Для каждого предмета: группа, которая его и делает, и тратит,
 * сначала покрывает себя («свои строки»); остальное делится между потребителями пропорционально
 * источникам (другие группы, сырьё/ввоз, нехватка). Суммы точно сходятся с решением.
 */
export function factoryFlows(plan: Plan, sol: Solution): FactoryFlows {
  const groups: Record<string, GroupFlows> = {};
  const usage: Record<string, Part[]> = {};
  const subRate: Record<string, number> = {};
  const g = (id: string) => (groups[id] ??= { inputs: [], outputs: [] });
  plan.targets.forEach((t) => g(t.id));

  const prod = new Map<string, Map<string, number>>(); // предмет → группа → выпуск
  const cons = new Map<string, Map<string, number>>(); // предмет → группа → расход
  const add = (m: Map<string, Map<string, number>>, it: string, grp: string, v: number) => {
    let x = m.get(it);
    if (!x) m.set(it, (x = new Map()));
    x.set(grp, (x.get(grp) ?? 0) + v);
  };
  for (const r of plan.rows) {
    const res = sol.rows[r.id];
    if (!res) continue;
    const grp = r.owner ?? NO_GROUP;
    for (const [it, v] of Object.entries(res.flows)) {
      if (v > EPS) add(prod, it, grp, v);
      else if (v < -EPS) add(cons, it, grp, -v);
    }
  }
  const goal = new Map<string, number>();
  for (const t of topTargets(plan)) goal.set(t.item, (goal.get(t.item) ?? 0) + t.rate);

  const items = new Set([...prod.keys(), ...cons.keys(), ...goal.keys()]);
  for (const it of items) {
    const P = prod.get(it) ?? new Map<string, number>(), C = cons.get(it) ?? new Map<string, number>();
    usage[it] = [...C].filter(([, v]) => v > EPS).map(([party, amount]) => ({ party, amount })).sort((a, b) => b.amount - a.amount);

    const sources: Part[] = [], sinks: Part[] = [];
    const self = new Map<string, number>();
    for (const grp of new Set([...P.keys(), ...C.keys()])) {
      const p = P.get(grp) ?? 0, c = C.get(grp) ?? 0, s = Math.min(p, c);
      self.set(grp, s);
      if (p - s > EPS) sources.push({ party: grp, amount: p - s });
      if (c - s > EPS) sinks.push({ party: grp, amount: c - s });
    }
    if ((sol.imports[it] ?? 0) > EPS) sources.push({ party: "@raw", amount: sol.imports[it] });
    if ((sol.deficit[it] ?? 0) > EPS) sources.push({ party: "@deficit", amount: sol.deficit[it] });
    if ((goal.get(it) ?? 0) > EPS) sinks.push({ party: "@goal", amount: goal.get(it)! });
    if ((sol.surplus[it] ?? 0) > EPS) sinks.push({ party: "@surplus", amount: sol.surplus[it] });
    const totalSrc = sources.reduce((a, s) => a + s.amount, 0);
    if (totalSrc <= EPS) continue;

    // потребитель получает от каждого источника долю, пропорциональную источнику
    const into = new Map<string, Part[]>(); // группа-потребитель → откуда
    const outOf = new Map<string, Part[]>(); // группа-источник → кому
    for (const d of sinks) {
      for (const s of sources) {
        const f = (d.amount * s.amount) / totalSrc;
        if (f <= EPS) continue;
        if (!d.party.startsWith("@")) into.set(d.party, [...(into.get(d.party) ?? []), { party: s.party, amount: f }]);
        if (!s.party.startsWith("@")) outOf.set(s.party, [...(outOf.get(s.party) ?? []), { party: d.party, amount: f }]);
      }
    }
    for (const [grp, parts] of into) {
      g(grp).inputs.push({ item: it, total: parts.reduce((a, p) => a + p.amount, 0), parts: parts.sort((a, b) => b.amount - a.amount) });
    }
    for (const [grp, parts] of outOf) {
      const own = self.get(grp) ?? 0;
      const all = own > EPS ? [{ party: grp, amount: own }, ...parts] : parts;
      g(grp).outputs.push({ item: it, total: all.reduce((a, p) => a + p.amount, 0), parts: all.sort((a, b) => b.amount - a.amount) });
    }
  }
  for (const t of plan.targets) {
    if (!t.parent) continue;
    const out = groups[t.id]?.outputs.find((o) => o.item === t.item);
    subRate[t.id] = out ? out.parts.filter((p) => p.party !== t.id && p.party !== "@surplus").reduce((a, p) => a + p.amount, 0) : 0;
  }
  for (const gf of Object.values(groups)) {
    gf.inputs.sort((a, b) => b.total - a.total);
    gf.outputs.sort((a, b) => b.total - a.total);
  }
  return { groups, usage, subRate };
}
