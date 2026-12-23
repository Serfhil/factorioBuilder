import { craftsPerMachine, grossPerCraft, netPerCraft, rowEffects } from "./effects";
import type { CycleInfo, Model, ResolvedRow, RowResult, Solution, Target } from "./types";

/** Что нужно решателю: цели, строки с конкретной конфигурацией, сырьё. */
export interface SolveInput {
  targets: Pick<Target, "item" | "rate">[];
  rows: ResolvedRow[];
  raw: string[];
  produce?: string[]; // явный запрет автоматического ввоза добываемых побочных ресурсов
}

/** Минимальный интерфейс HiGHS, который нам нужен. */
export interface HighsLike {
  solve(problem: string, options?: Record<string, unknown>): {
    Status: string;
    Columns: Record<string, { Primal: number }>;
  };
}

const W_IMPORT = 1;
const W_DEFICIT = 1000; // дефицит на 2-м этапе (его величина уже зафиксирована 1-м этапом)
const W_SURPLUS = 1;
const W_CRAFT = 1e-6; // крошечная цена крафта: не запускать бесполезные циклы

/**
 * Постановка (линейное программирование):
 *   переменные: x_r ≥ 0 — крафтов/сек каждой строки,
 *               imp_i ≥ 0 — ввоз предмета (сырьё и то, что никто в плане не производит — дёшево;
 *                       то, что производится, — дорого: это «дефицит», его показываем отдельно),
 *               sur_i ≥ 0 — излишек предмета;
 *   для каждого предмета: Σ_r a_ir·x_r + imp_i − sur_i = target_i;
 *   минимизируем ввоз + излишки + ε·крафты.
 * Петли (рециклинг, возврат жидкостей, data cards) решаются автоматически.
 */
export function solve(model: Model, plan: SolveInput, highs: HighsLike): Solution {
  const empty: Solution = {
    status: "empty", rows: {}, imports: {}, deficit: {}, surplus: {}, production: {}, consumption: {},
    cycles: {}, power: { electric: 0, fuel: 0 }, residual: 0,
  };
  const rows = plan.rows.filter((r) => model.recipes[r.recipe] && model.machines[r.machine]);
  if (!plan.targets.length && !rows.length) return empty;

  // коэффициенты строк
  const eff = rows.map((r) => rowEffects(model, r));
  const net = rows.map((r, k) => netPerCraft(model.recipes[r.recipe], eff[k].productivity));

  const items: string[] = [];
  const idx = new Map<string, number>();
  const touch = (n: string) => {
    if (!idx.has(n)) {
      idx.set(n, items.length);
      items.push(n);
    }
  };
  for (const t of plan.targets) touch(t.item);
  for (const n of net) for (const k of n.keys()) touch(k);

  const produced = new Set<string>();
  for (const n of net) for (const [k, v] of n) if (v > 0) produced.add(k);
  // Выбранный пользователем основной продукт — подпись и подсветка строки.
  // Баланс и правила дефицита от этой пометки не зависят.
  const mains = rows.map((r) => mainProduct(model, r.recipe));
  const mainInPlan = new Set(mains.filter((x): x is string => !!x));
  const produce = new Set(plan.produce ?? []);
  const raw = new Set([...plan.raw.filter((it) => !produce.has(it)), ...automaticImports(model, plan)]);
  const isDeficit = (i: string) => !raw.has(i) && produced.has(i);

  const target = new Map<string, number>();
  for (const t of plan.targets) target.set(t.item, (target.get(t.item) ?? 0) + t.rate);

  /*
   * Где вообще возможен дефицит. Предмет, который строки плана могут сделать из сырья, всегда можно
   * произвести — достаточно запустить строки сильнее (излишки разрешены). Дефицит неизбежен только
   * у петель без входа (вода ↔ бочки, ионный поток ↔ канистры, горячий ↔ холодный хладагент): их
   * нечем подпитать. Дефицит разрешаем лишь в «корневых» петлях — тех, что не зависят от других
   * таких же петель, — и у предметов, которые в плане получаются только как побочный продукт.
   * Всё, что зависит от корней (данные, каталоги, пакеты), обязано производиться.
   * Цели с рецептом в плане ввозить нельзя, пока ввоз не разрешён явно через raw.
   */
  const gross = rows.map((r, k) => grossPerCraft(model.recipes[r.recipe], eff[k].productivity));
  let strict = true; // false — дефицит разрешён у всего производимого (только для поиска ослаблений)
  const relaxed = new Set<string>(); // предметы, которым дефицит разрешён сверх правил: без этого задача невыполнима
  const allowedStrict = (i: string) => loopRoots.has(i) || !mainInPlan.has(i) || relaxed.has(i);
  const canImport = (i: string) => {
    if (!isDeficit(i)) return true;
    if (target.has(i)) return false;
    return !strict || allowedStrict(i);
  };

  /*
   * Вес дефицита = стоимость предмета в сырье по строкам плана. Неизбежный дефицит (петля с потерями)
   * так оказывается там, где теряется дешёвый материал (терможидкость, пустые карты, вода из бочек),
   * а не на дорогом каталоге, который «закрыл» бы ту же петлю.
   * Стоимость: (Σ стоимость ингредиентов + 1) / выход основного продукта; сырьё и ввоз — 1.
   * Считаем обходом в глубину: предмет, к которому вернулись по петле (он ещё на стеке), стоит 1,
   * как сырьё. Итерации до неподвижной точки здесь не годятся: на петлях с усилением (бочки ↔
   * жидкость, синтез материи, карты данных) стоимость растёт без предела, все веса упираются
   * в потолок, и решатель записывает в дефицит саму цель вместо корня петли.
   */
  const producersOf = new Map<string, number[]>();
  rows.forEach((r, k) => {
    const p = mains[k];
    if (p && (net[k].get(p) ?? 0) > 0) producersOf.set(p, [...(producersOf.get(p) ?? []), k]);
  });
  const cost = new Map<string, number>();
  const onStack = new Set<string>();
  const costOf = (p: string): number => {
    const known = cost.get(p);
    if (known !== undefined) return known;
    const ks = producersOf.get(p);
    if (!ks || raw.has(p) || onStack.has(p)) return 1;
    onStack.add(p);
    let best = Infinity;
    for (const k of ks) {
      const { inp, out } = gross[k];
      let c = 1;
      for (const [it, a] of inp) c += a * costOf(it);
      best = Math.min(best, c / (out.get(p) ?? 1));
    }
    onStack.delete(p);
    best = Math.min(best, 1e12);
    cost.set(p, best);
    return best;
  };
  for (const t of target.keys()) costOf(t);
  for (const p of producersOf.keys()) costOf(p);
  // дефицит предмета, который в игре бывает только побочным продуктом (junk data, scrap), —
  // бессмысленный совет игроку: такой дефицит штрафуем сильнее
  const dedicated = dedicatedProducts(model);
  const deficitWeight = (it: string) => (cost.get(it) ?? 1) * (dedicated.has(it) ? 1 : 10);
  const loopRoots = sourcelessRoots(gross, net, (i) => !isDeficit(i), deficitWeight);
  // допуски HiGHS по умолчанию (1e-7): более жёсткие ломают большие задачи (HiGHS error -1),
  // а точность до ~1e-15 даёт шаг уточнения ниже
  let tight = false; // повторный проход с жёсткими допусками, если уточнение не свело баланс точно
  const run = (problem: string) => {
    const res = highs.solve(problem, tight
      ? { presolve: "on", primal_feasibility_tolerance: 1e-10, dual_feasibility_tolerance: 1e-10 }
      : { presolve: "on" });
    if (res.Status !== "Optimal") throw new SolveStatus(res.Status);
    return res.Columns;
  };

  /**
   * Двухэтапное решение (лексикографически):
   *  1) минимизируем только дефицит — он остаётся лишь там, где без него нельзя (петли с потерями);
   *  2) фиксируем дефицит на найденном минимуме и минимизируем ввоз + излишки + ε·крафты.
   * Так производство всегда выигрывает у дефицита, какими бы ни были количества сырья.
   */
  const attempt = (findRelax = false): Record<string, { Primal: number }> => {
    // LP в формате CPLEX: общие ограничения баланса + своя целевая функция и доп. ограничения
    const balance: string[] = [];
    items.forEach((it, i) => {
      const terms: string[] = [];
      net.forEach((n, k) => {
        const a = n.get(it);
        if (a) terms.push(`${a >= 0 ? "+" : "-"} ${num(Math.abs(a))} x${k}`);
      });
      if (canImport(it)) terms.push(`+ 1 m${i}`);
      terms.push(`- 1 s${i}`);
      balance.push(` c${i}:`);
      pushTerms(balance, terms);
      balance[balance.length - 1] += ` = ${num(target.get(it) ?? 0)}`;
    });
    const lp = (obj: string[], extra: string[] = [], bounds: string[] = []) => {
      const L = ["Minimize", " obj:"];
      pushTerms(L, obj);
      L.push("Subject To", ...balance, ...extra);
      const consumeBounds = [...new Set(rows.flatMap((r, k) => r.consume && (net[k].get(r.consume) ?? 0) < 0 ? [r.consume] : []))]
        .map(it => ` s${idx.get(it)} = 0`);
      if (bounds.length || consumeBounds.length) L.push("Bounds", ...bounds, ...consumeBounds);
      L.push("End");
      return L.join("\n");
    };
    const deficitItems = items.map((it, i) => [it, i] as const).filter(([it]) => canImport(it) && isDeficit(it));
    if (findRelax) {
      // какие предметы сверх правил должны получить дефицит, чтобы задача стала выполнимой: минимум их
      // дефицита (разрешённый правилами дефицит — бесплатно)
      const blocked = deficitItems.filter(([it]) => !allowedStrict(it)).map(([it, i]) => `+ ${num(deficitWeight(it))} m${i}`);
      return run(lp(blocked));
    }
    const deficitTerms = deficitItems.map(([it, i]) => `+ ${num(deficitWeight(it))} m${i}`);
    const obj: string[] = [];
    rows.forEach((_, k) => obj.push(`+ ${num(W_CRAFT)} x${k}`));
    items.forEach((it, i) => {
      if (canImport(it)) obj.push(`+ ${num(isDeficit(it) ? W_DEFICIT : W_IMPORT)} m${i}`);
      obj.push(`+ ${num(W_SURPLUS)} s${i}`);
    });
    if (!deficitTerms.length) return run(lp(obj));

    const c1 = run(lp(deficitTerms));
    const d1 = deficitItems.reduce((s, [it, i]) => s + deficitWeight(it) * (c1[`m${i}`]?.Primal ?? 0), 0);
    // строка-ограничение нормирована на самый большой вес: коэффициенты до ~1e8 (U-235 из руды)
    // в одной строке HiGHS не переваривает (статус Unknown / ложная недопустимость)
    const wMax = Math.max(...deficitItems.map(([it]) => deficitWeight(it)));
    const dlim = (slack: number) => {
      const extra = [" dlim:"];
      pushTerms(extra, deficitItems.map(([it, i]) => `+ ${num(deficitWeight(it) / wMax)} m${i}`));
      extra[extra.length - 1] += ` <= ${num((d1 / wMax) * (1 + 1e-6) + slack)}`;
      return extra;
    };
    /*
     * Точка 1-го этапа выполняет ограничения лишь с допуском HiGHS (~1e-7), поэтому слишком тугой
     * предел дефицита на 2-м этапе бывает «недопустим» на ровном месте. Тогда решатель уходил
     * в запасной режим, где дефицит разрешён у всего, и шум оседал на каталогах и данных.
     * Ослабляем предел ступенями; запасной режим — только если 1-й этап сам недопустим.
     */
    for (const slack of [1e-9, 1e-7, 1e-5]) {
      try {
        return run(lp(obj, dlim(slack)));
      } catch (e) {
        if (!(e instanceof SolveStatus)) throw e;
      }
    }
    /*
     * Строка-сумма не далась (на больших планах с крупным дефицитом HiGHS отвечает Unknown).
     * Запасной вариант без новой строки: дефицит каждого предмета не больше, чем на 1-м этапе
     * (простые границы переменных). Чуть строже — дефицит нельзя перекладывать между корнями, —
     * но численно надёжно и по-прежнему не даёт дефициту «расползтись».
     */
    const bounds = deficitItems.map(([, i]) => {
      const v = c1[`m${i}`]?.Primal ?? 0;
      return ` m${i} <= ${num(Math.max(0, v) * (1 + 1e-6) + 1e-9)}`;
    });
    return run(lp(obj, [], bounds));
  };

  let cols: Record<string, { Primal: number }>;
  try {
    try {
      cols = attempt();
    } catch (e) {
      /*
       * Со строгими правилами решения нет. Раньше здесь разрешали дефицит у всего производимого —
       * и «не понадобиться» могла любая строка (каталог, данные). Теперь находим минимальный набор
       * предметов, которым дефицит действительно нужен, разрешаем только им и решаем строго снова.
       */
      if (!(e instanceof SolveStatus) || e.status !== "Infeasible") throw e;
      strict = false;
      const c = attempt(true);
      strict = true;
      items.forEach((it, i) => {
        if (isDeficit(it) && !target.has(it) && !allowedStrict(it) && (c[`m${i}`]?.Primal ?? 0) > 1e-9) relaxed.add(it);
      });
      try {
        cols = attempt();
      } catch (e2) {
        if (!(e2 instanceof SolveStatus) || e2.status !== "Infeasible") throw e2;
        strict = false; // последний рубеж
        cols = attempt();
      }
    }
  } catch (e) {
    if (e instanceof SolveStatus) {
      return {
        ...empty,
        status: e.status === "Infeasible" ? "infeasible" : "error",
        message: e.status === "Infeasible"
          ? "Цели недостижимы с выбранными рецептами: какой-то предмет нельзя ни произвести в нужном количестве, ни ввезти."
          : `Решатель вернул статус: ${e.status}`,
      };
    }
    return { ...empty, status: "error", message: `Ошибка решателя: ${(e as Error).message}` };
  }
  // уточнение: решаем систему баланса точно на найденном наборе активных переменных
  let ref = refine(items, net, target, cols, rows.length);
  // большой план: симплекс с допуском 1e-7 мог ошибиться в активном наборе, и точное уточнение
  // не сошлось. Пробуем ещё раз с жёсткими допусками (на больших задачах HiGHS с ними иногда
  // падает — тогда остаёмся с первым ответом)
  const scale = Math.max(1, ...[...target.values()].map(Math.abs));
  if (ref.r > 1e-12 * scale) {
    try {
      tight = true;
      const again = refine(items, net, target, attempt(), rows.length);
      if (again.r < ref.r) ref = again;
    } catch { /* остаёмся с первым ответом */ } finally { tight = false; }
  }
  const values = ref.v;
  const val = (n: string) => clean(values.get(n) ?? 0);

  // результаты
  const sol: Solution = { ...empty, status: "ok", imports: {}, deficit: {}, surplus: {}, production: {}, consumption: {}, cycles: {}, power: { electric: 0, fuel: 0 } };
  const active: { inp: Map<string, number>; out: Map<string, number> }[] = [];
  rows.forEach((r, k) => {
    const recipe = model.recipes[r.recipe];
    const machine = model.machines[r.machine];
    const x = val(`x${k}`);
    const per = craftsPerMachine(machine, recipe, eff[k]);
    const flows: Record<string, number> = {};
    for (const [it, a] of net[k]) flows[it] = clean(a * x);
    const { out, inp } = grossPerCraft(recipe, eff[k].productivity);
    for (const [it, v] of out) sol.production[it] = (sol.production[it] ?? 0) + v * x;
    for (const [it, v] of inp) sol.consumption[it] = (sol.consumption[it] ?? 0) + v * x;
    if (x > 0) {
      // циклы ищем по нетто-потокам: частичный возврат ингредиента тем же рецептом (шарики 1 → 0,66,
      // вода 1000 → 990) — это просто нетто-потребление, а не петля
      const nIn = new Map<string, number>(), nOut = new Map<string, number>();
      for (const [it, a] of net[k]) (a < 0 ? nIn : nOut).set(it, Math.abs(a));
      active.push({ inp: nIn, out: nOut });
    }
    const machines = per > 0 ? x / per : 0;
    const power = machines * machine.energy * eff[k].consumption;
    if (machine.energySource === "electric") sol.power.electric += power;
    else if (machine.energySource !== "void") sol.power.fuel += power;
    const result: RowResult = {
      id: r.id, crafts: x, machines: clean(machines), speed: machine.speed * eff[k].speed,
      productivity: eff[k].productivity, consumption: eff[k].consumption, power, flows,
      warnings: [...eff[k].warnings],
    };
    if (machine.energySource !== "electric" && machine.energySource !== "void") {
      result.warnings.push("Машина на топливе: мощность указана в тепловых ваттах");
    }
    if (x === 0) result.warnings.push("Строка не используется: решателю она не понадобилась");
    sol.rows[r.id] = result;
  });

  // проверка баланса по исходным уравнениям
  let residual = 0;
  items.forEach((it, i) => {
    const imp = val(`m${i}`);
    const sur = val(`s${i}`);
    if (imp > 0) (isDeficit(it) ? sol.deficit : sol.imports)[it] = imp;
    if (sur > 0) sol.surplus[it] = sur;
    let lhs = imp - sur;
    rows.forEach((_, k) => (lhs += (net[k].get(it) ?? 0) * val(`x${k}`)));
    const t = target.get(it) ?? 0;
    residual = Math.max(residual, Math.abs(lhs - t) / Math.max(1, Math.abs(t)));
  });
  sol.residual = residual;
  if (!strict || relaxed.size) sol.relaxed = strict ? [...relaxed] : Object.keys(sol.deficit);
  sol.cycles = findCycles(active, sol);
  return sol;
}

const extractedCache = new WeakMap<Model, Set<string>>();

/** Добываемое сырьё не становится обязательным внутренним продуктом только из-за
 * побочного выхода. Например, камень из витамеланжа используется, а нехватка завозится.
 * Отдельная строка добычи, цель на этот ресурс или явный запрет ввоза отменяют это правило.
 * Нефтяные промежуточные продукты не являются добываемыми ресурсами.
 */
export function automaticImports(model: Model, plan: {
  rows: { recipe: string }[]; targets: { item: string }[]; produce?: string[];
}): Set<string> {
  let extracted = extractedCache.get(model);
  if (!extracted) {
    extracted = new Set<string>();
    for (const r of Object.values(model.recipes)) {
      if (!r.categories.some((c) => c.startsWith("mining:"))) continue;
      for (const [it, amount] of netPerCraft(r, 0)) if (amount > 0) extracted.add(it);
    }
    extractedCache.set(model, extracted);
  }
  const internal = new Set([...plan.targets.map((t) => t.item), ...(plan.produce ?? [])]);
  for (const row of plan.rows) {
    const main = mainProduct(model, row.recipe);
    if (main) internal.add(main);
  }
  const allowed = new Set<string>();
  for (const row of plan.rows) {
    const r = model.recipes[row.recipe];
    if (!r) continue;
    for (const [it, amount] of netPerCraft(r, 0)) {
      if (amount > 0 && extracted.has(it) && !internal.has(it)) allowed.add(it);
    }
  }
  return allowed;
}

/**
 * Предметы, которые ходят по кругу через несколько рецептов: сильно связная компонента размера > 1
 * графа «нетто-ингредиент → нетто-продукт» работающих строк (хладагент горячий ↔ холодный, бочки,
 * карты данных). Такие предметы закладываются один раз; постоянно нужна только подпитка (ввоз/дефицит).
 */
function findCycles(active: Flow[], sol: Solution): Record<string, CycleInfo> {
  const res: Record<string, CycleInfo> = {};
  for (const it of cyclicItems(active)) {
    const flow = sol.consumption[it] ?? 0;
    if (flow <= 0) continue;
    res[it] = { flow, makeup: (sol.imports[it] ?? 0) + (sol.deficit[it] ?? 0) };
  }
  return res;
}

type Flow = { inp: Map<string, number>; out: Map<string, number> };

/** Предметы на циклах графа «ингредиент → продукт» (компоненты размера > 1). */
function cyclicItems(flows: Flow[]): Set<string> {
  const adj = new Map<string, Set<string>>();
  for (const { inp, out } of flows) {
    for (const a of inp.keys()) {
      let s = adj.get(a);
      if (!s) adj.set(a, (s = new Set()));
      for (const b of out.keys()) if (a !== b) s.add(b);
    }
  }
  const cyclic = new Set<string>();
  for (const comp of components(adj)) if (comp.length > 1) comp.forEach((c) => cyclic.add(c));
  return cyclic;
}

/** Сильно связные компоненты графа (Тарьян, итеративно). */
function components(adj: Map<string, Set<string>>): string[][] {
  const index = new Map<string, number>(), low = new Map<string, number>(), onStack = new Set<string>();
  const stack: string[] = [];
  const comps: string[][] = [];
  let counter = 0;
  for (const start of adj.keys()) {
    if (index.has(start)) continue;
    const work: [string, string[]][] = [];
    const visit = (v: string) => {
      index.set(v, counter); low.set(v, counter); counter++;
      stack.push(v); onStack.add(v);
      work.push([v, [...(adj.get(v) ?? [])]]);
    };
    visit(start);
    while (work.length) {
      const [v, next] = work[work.length - 1];
      if (next.length) {
        const w = next.pop()!;
        if (!index.has(w)) visit(w);
        else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent)!, low.get(v)!));
      }
      if (low.get(v) === index.get(v)) {
        const comp: string[] = [];
        let w: string;
        do { w = stack.pop()!; onStack.delete(w); comp.push(w); } while (w !== v);
        comps.push(comp);
      }
    }
  }
  return comps;
}

/**
 * Корни петель без входа. Сначала замыкание: что делается из доступного (сырьё, ввоз) строками плана,
 * у которых доступны все ингредиенты. Недоступное разбиваем на сильно связные компоненты графа
 * «ингредиент → продукт»; в каждой компоненте без входящих рёбер от другого недоступного самый
 * дешёвый предмет — корень: считаем его доступным (подпитка дефицитом), пересчитываем замыкание
 * и повторяем, пока недоступного не останется.
 */
function sourcelessRoots(
  gross: Flow[], net: Map<string, number>[], available: (i: string) => boolean, cost: (i: string) => number,
): Set<string> {
  const makes = gross.map((_, k) => [...net[k]].filter(([, v]) => v > 0).map(([it]) => it));
  const all = new Set<string>();
  for (const { inp, out } of gross) for (const it of [...inp.keys(), ...out.keys()]) all.add(it);
  const ok = new Set([...all].filter(available));
  const roots = new Set<string>();
  const closure = () => {
    for (let changed = true; changed;) {
      changed = false;
      gross.forEach(({ inp }, k) => {
        if (![...inp.keys()].every((i) => ok.has(i))) return;
        for (const it of makes[k]) if (!ok.has(it)) (ok.add(it), (changed = true));
      });
    }
  };
  for (closure(); ;) {
    const adj = new Map<string, Set<string>>();
    gross.forEach(({ inp }, k) => {
      for (const a of inp.keys()) {
        if (ok.has(a)) continue;
        for (const b of makes[k]) if (!ok.has(b)) {
          let s = adj.get(a);
          if (!s) adj.set(a, (s = new Set()));
          s.add(b);
        }
      }
    });
    const pending = [...all].filter((i) => !ok.has(i));
    if (!pending.length) break;
    for (const i of pending) if (!adj.has(i)) adj.set(i, new Set());
    const comps = components(adj);
    const compOf = new Map<string, number>();
    comps.forEach((c, n) => c.forEach((i) => compOf.set(i, n)));
    const hasIn = new Set<number>();
    for (const [a, bs] of adj) for (const b of bs) if (compOf.get(a) !== compOf.get(b)) hasIn.add(compOf.get(b)!);
    let added = 0;
    comps.forEach((c, n) => {
      if (hasIn.has(n)) return;
      // петлю разрываем там, где дефицит дешевле всего (вес дефицита): вода, а не бочка с водой;
      // руда, а не каталог; предмет со своим рецептом, а не чистый побочный продукт
      const cheapest = c.reduce((a, b) => (cost(b) < cost(a) || (cost(b) === cost(a) && b < a) ? b : a));
      roots.add(cheapest);
      ok.add(cheapest);
      added++;
    });
    if (!added) break; // не должно случаться: у ациклического графа компонент всегда есть исток
    closure();
  }
  return roots;
}

/** Основной продукт рецепта (как в игре: main_product, иначе единственный результат, иначе одноимённый). */
export function mainProduct(model: Model, recipe: string, selected?: string): string | null {
  const r = model.recipes[recipe];
  if (!r) return null;
  if (selected && r.results.some((x) => x.name === selected && x.amount * x.p > 0)) return selected;
  if (r.main) return r.main;
  if (r.results.length === 1) return r.results[0].name;
  return r.results.find((x) => x.name === recipe)?.name ?? r.results[0]?.name ?? null;
}

const dedicatedCache = new WeakMap<Model, Set<string>>();
/** Предметы, у которых есть хотя бы один рецепт, где они — основной продукт. */
function dedicatedProducts(model: Model): Set<string> {
  let s = dedicatedCache.get(model);
  if (s) return s;
  s = new Set<string>();
  for (const [rn, r] of Object.entries(model.recipes)) {
    if (!r.hasMachine) continue;
    if (r.main) s.add(r.main);
    else if (r.results.length === 1) s.add(r.results[0].name);
    else if (r.results.some((x) => x.name === rn)) s.add(rn);
  }
  dedicatedCache.set(model, s);
  return s;
}

function num(v: number): string {
  // кратчайшая запись, которая точно восстанавливает это же число double
  return String(v);
}

function pushTerms(L: string[], terms: string[]) {
  if (!terms.length) terms.push("0 x_dummy");
  for (let i = 0; i < terms.length; i += 8) L.push("   " + terms.slice(i, i + 8).join(" "));
}

/** Убираем численный шум решателя: |v| < 1e-12 → 0. */
function clean(v: number): number {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

/**
 * Уточнение решения LP. Берём активные переменные (> 1e-9) и решаем A·v = b методом наименьших
 * квадратов (QR Хаусхолдера). Точность ~1e-15 вместо ~1e-7…1e-3 у симплекса на больших планах.
 *  - Линейно зависимые столбцы (во 2-м этапе дефицит можно перекладывать между корнями петель —
 *    это держит строка-предел, которой нет в балансе) фиксируем на значениях LP и переносим вправо.
 *    Порядок «крафты → излишки → дефицит/ввоз»: фиксируется то, что идёт последним, — ввоз.
 *  - Если точное решение даёт отрицательную переменную (симплекс оставил в базисе почти нулевую
 *    в пределах своего допуска), обнуляем её и решаем снова.
 * Берём уточнённое решение, только если невязка баланса не хуже, чем у LP.
 */
function refine(
  items: string[], net: Map<string, number>[], target: Map<string, number>,
  cols: Record<string, { Primal: number }>, nRows: number,
): { v: Map<string, number>; r: number } {
  // какие переменные считать активными: порог 1e-9 иногда отсекает базисные переменные с очень
  // малыми значениями (система становится несовместной) — пробуем и более низкие пороги
  let best: { v: Map<string, number>; r: number } | null = null;
  for (const th of [1e-9, 1e-12, 0]) {
    const v = refineAt(items, net, target, cols, nRows, th);
    if (!best || v.r < best.r) best = v;
    if (best.r < 1e-12) break;
  }
  return best!;
}

function refineAt(
  items: string[], net: Map<string, number>[], target: Map<string, number>,
  cols: Record<string, { Primal: number }>, nRows: number, threshold: number,
): { v: Map<string, number>; r: number } {
  const lp = new Map<string, number>();
  for (const [k, v] of Object.entries(cols)) lp.set(k, v.Primal);
  const rank = (k: string) => (k[0] === "x" ? 0 : k[0] === "s" ? 1 : 2);
  const vars = [...lp].filter(([k, v]) => v > threshold && k !== "x_dummy").map(([k]) => k)
    .sort((a, b) => rank(a) - rank(b));
  if (!vars.length) return { v: lp, r: 0 };

  const nI = items.length;
  const coef = (i: number, name: string): number => {
    const kind = name[0], k = Number(name.slice(1));
    if (kind === "x") return k < nRows ? net[k].get(items[i]) ?? 0 : 0;
    if (kind === "m") return k === i ? 1 : 0;
    if (kind === "s") return k === i ? -1 : 0;
    return 0;
  };
  const b: number[] = items.map((it) => target.get(it) ?? 0);
  const resid = (get: (k: string) => number) => {
    let r = 0;
    for (let i = 0; i < nI; i++) {
      let s = 0;
      for (const [k] of lp) s += coef(i, k) * get(k);
      r = Math.max(r, Math.abs(s - b[i]));
    }
    return r;
  };

  const lpR = resid((k) => lp.get(k) ?? 0);

  /*
   * Неотрицательные наименьшие квадраты (Лоусон — Хенсон) с тёплым стартом из точки LP.
   * HiGHS отдаёт значения с ~6 значащими цифрами, а система на активном наборе бывает плохо
   * обусловлена: точное решение на нём может уйти в минус. Тогда шагаем от текущей точки к точному
   * решению ровно до первого нуля, обнуляем упёршиеся переменные и решаем снова; если невязка
   * осталась — возвращаем переменную с наибольшим «желанием» расти (градиент), как в методе Л–Х.
   */
  const x = new Map(vars.map((k) => [k, Math.max(0, lp.get(k) ?? 0)] as const));
  const fixed = new Map<string, number>(); // линейно зависимые столбцы: фиксированы на значении LP
  let P = vars.slice(); // переменные, которые решаем (положительные)
  const rhsNow = () => b.map((bi, i) => {
    let r = bi;
    for (const [k, v] of fixed) r -= coef(i, k) * v;
    return r;
  });
  const colNorm = new Map(vars.map((k) => [k, Math.sqrt(items.reduce((acc, _, i) => acc + coef(i, k) ** 2, 0))] as const));
  for (let guard = 0; guard < 6 * vars.length + 10; guard++) {
    if (!P.length) break;
    const rhs = rhsNow();
    const A: number[][] = items.map((_, i) => P.map((v) => coef(i, v)));
    const sol = leastSquares(A, rhs, P.length);
    if (typeof sol === "number") {
      const k = P[sol];
      fixed.set(k, x.get(k) ?? 0);
      P = P.filter((_, j) => j !== sol);
      continue;
    }
    if (sol.every((v) => v > 0)) {
      P.forEach((k, j) => x.set(k, sol[j]));
      // остаток: можно ли его уменьшить, вернув обнулённую переменную?
      const res = rhs.map((ri, i) => ri - P.reduce((acc, k, j) => acc + coef(i, k) * sol[j], 0));
      const rn = Math.sqrt(res.reduce((acc, v) => acc + v * v, 0));
      if (rn < 1e-13 * Math.max(1, Math.sqrt(rhs.reduce((acc, v) => acc + v * v, 0)))) break;
      let bestK: string | null = null, bestW = 1e-12 * rn;
      for (const k of vars) {
        if (P.includes(k) || fixed.has(k)) continue;
        const w = items.reduce((acc, _, i) => acc + coef(i, k) * res[i], 0) / (colNorm.get(k) || 1);
        if (w > bestW) (bestW = w, (bestK = k));
      }
      if (!bestK) break;
      P = [...P, bestK].sort((a2, b2) => rank(a2) - rank(b2));
      continue;
    }
    // шаг от x к точному решению до первого нуля
    let alpha = 1;
    P.forEach((k, j) => {
      const xi = x.get(k) ?? 0;
      if (sol[j] <= 0 && xi - sol[j] > 0) alpha = Math.min(alpha, xi / (xi - sol[j]));
    });
    P.forEach((k, j) => x.set(k, (x.get(k) ?? 0) + alpha * (sol[j] - (x.get(k) ?? 0))));
    const before = P.length;
    P = P.filter((k) => {
      if ((x.get(k) ?? 0) <= 1e-15) { x.set(k, 0); return false; }
      return true;
    });
    if (P.length === before) {
      // численно не сдвинулись — убираем самую отрицательную переменную
      let worst = -1;
      sol.forEach((v, j) => { if (v <= 0 && (worst < 0 || v < sol[worst])) worst = j; });
      if (worst < 0) break;
      x.set(P[worst], 0);
      P = P.filter((_, j) => j !== worst);
    }
  }
  const refined = new Map<string, number>();
  for (const k of lp.keys()) refined.set(k, 0);
  for (const [k, v] of x) refined.set(k, Math.max(0, v));
  for (const [k, v] of fixed) refined.set(k, v);
  const r = resid((k) => refined.get(k) ?? 0);
  return r <= lpR ? { v: refined, r } : { v: lp, r: lpR };
}

/**
 * Наименьшие квадраты через QR Хаусхолдера. Если столбец линейно зависим от предыдущих,
 * возвращает его номер.
 */
function leastSquares(A: number[][], b: number[], n: number): number[] | number {
  const m = A.length;
  const R = A.map((r) => r.slice());
  const y = b.slice();
  // исходные нормы столбцов: зависимость проверяем относительно них
  const norm0 = Array.from({ length: n }, (_, j) => Math.sqrt(A.reduce((s, r) => s + r[j] * r[j], 0)));
  for (let k = 0; k < n; k++) {
    let norm = 0;
    for (let i = k; i < m; i++) norm += R[i][k] * R[i][k];
    norm = Math.sqrt(norm);
    if (norm <= 1e-11 * norm0[k] || norm < 1e-300) return k;
    const alpha = R[k][k] > 0 ? -norm : norm;
    const v = new Array(m).fill(0);
    for (let i = k; i < m; i++) v[i] = R[i][k];
    v[k] -= alpha;
    let vv = 0;
    for (let i = k; i < m; i++) vv += v[i] * v[i];
    if (vv === 0) continue;
    for (let j = k; j < n; j++) {
      let d = 0;
      for (let i = k; i < m; i++) d += v[i] * R[i][j];
      const f = (2 * d) / vv;
      for (let i = k; i < m; i++) R[i][j] -= f * v[i];
    }
    let d = 0;
    for (let i = k; i < m; i++) d += v[i] * y[i];
    const f = (2 * d) / vv;
    for (let i = k; i < m; i++) y[i] -= f * v[i];
  }
  const x = new Array(n).fill(0);
  for (let k = n - 1; k >= 0; k--) {
    if (Math.abs(R[k][k]) <= 1e-11 * norm0[k]) return k;
    let s = y[k];
    for (let j = k + 1; j < n; j++) s -= R[k][j] * x[j];
    x[k] = s / R[k][k];
  }
  return x;
}

class SolveStatus extends Error {
  constructor(readonly status: string) {
    super(status);
  }
}
