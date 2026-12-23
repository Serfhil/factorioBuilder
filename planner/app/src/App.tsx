import { Brand, Glyph } from "./components/Glyph";
import { consumersFor, reuseSurplus } from "./core/reuse";
import { netPerCraft } from "./core/effects";
import { SurfaceEditor } from "./components/SurfaceEditor";
import { portablePlan, validateModelReferences } from "./core/plan-file";
import { buildPlan } from "./core/build-plan";
import { machinesToBuild } from "./core/machine-count";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import highsLoader from "highs";
import highsUrl from "highs/runtime?url";
import { AppCtx, Delta, Icon, ItemChip, Modal, useApp } from "./components/common";
import { AutoBuild } from "./components/AutoBuild";
import { BuildSettings } from "./components/BuildSettings";
import { ItemPicker, RecipePicker, RecipeOption } from "./components/Pickers";
import { RowCard } from "./components/RowCard";
import { SettingsEditor } from "./components/Settings";
import { Parts } from "./components/Groups";
import { BlockCard, BlockSummary, Breadcrumbs } from "./components/Subgoals";
import { FactoryGraph } from "./components/Graph";
import { Help, helpSeen, markHelpSeen } from "./components/Help";
import { NO_GROUP, externalSupply, canExtract, extractionRows, factoryFlows, subtree, targetTree, topTargets, type FactoryFlows } from "./core/groups";
import { ModelIndex, loadModel } from "./core/model";
import { loadAtlas } from "./core/atlas";
import { allCategories, autoPick, planForBuildSurface, resolveRows } from "./core/resolve";
import { automaticImports, mainProduct, solve, type HighsLike } from "./core/solver";
import type { BuildDefaults, ChainSettings, DisplayUnit, Plan, ResolvedRow, Solution, Surface, Target } from "./core/types";
import { TIME_FACTOR, beltChoices, fmt, fmtPower, parseRate, plural, preferredBelt, preferredPump, toDisplay } from "./core/units";
import { type Action, type PackInfo, DEFAULT_PLAN_NAME, emptyPlan, migrate, newRow, uid, useProject } from "./state";

function usesAutomaticName(plan: Plan) {
  return plan.autoName ?? (plan.name === DEFAULT_PLAN_NAME || !plan.name.trim());
}

function planTitle(plan: Plan, ix: ModelIndex) {
  if (!usesAutomaticName(plan)) return plan.name;
  const first = plan.targets.find(t => !t.parent);
  return first ? ix.itemName(first.item) : DEFAULT_PLAN_NAME;
}

async function loadHighs(): Promise<HighsLike> {
  return (await highsLoader({ locateFile: () => highsUrl })) as unknown as HighsLike;
}

export default function App() {
  const [ix, setIx] = useState<ModelIndex | null>(null);
  const [highs, setHighs] = useState<HighsLike | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([loadModel(), loadHighs(), loadAtlas()])
      .then(([m, h]) => { setIx(new ModelIndex(m)); setHighs(h); })
      .catch((e) => setError(String(e)));
  }, []);
  if (error) return <div className="loading error">Ошибка загрузки: {error}</div>;
  if (!ix || !highs) return <div className="loading">Загрузка модели и решателя…</div>;
  return <Planner ix={ix} highs={highs} reloadHighs={async () => setHighs(await loadHighs())} />;
}

const EMPTY_SOLUTION = (message: string): Solution => ({
  status: "error", message, rows: {}, imports: {}, deficit: {}, surplus: {}, production: {}, consumption: {},
  cycles: {}, power: { electric: 0, fuel: 0 }, residual: 0,
});

type PickerState = null | { kind: "consume"; item: string; owner: string | null } | { kind: "target" } | { kind: "recipe"; item: string; owner: string | null } | { kind: "auto"; target: string } | { kind: "global" } | { kind: "factory" } | { kind: "templates"; parent: string };

function extractionMessage(ix: ModelIndex, plan: Plan, owner: string, moved: string[]) {
  const ids = new Set(moved);
  const shared = plan.rows.filter(r => r.owner === owner && !ids.has(r.id)).flatMap(r => {
    const product = mainProduct(ix.m, r.recipe, r.mainProduct);
    return product && plan.rows.some(c => ids.has(c.id) && ix.recipe(c.recipe).ingredients.some(i => i.name === product)) ? [ix.itemName(product)] : [];
  });
  return `В подцель перенесено строк: ${moved.length}.` + (shared.length ? ` На общем уровне остались: ${[...new Set(shared)].join(', ')}.` : '');
}

function Planner({ ix, highs, reloadHighs }: { ix: ModelIndex; highs: HighsLike; reloadHighs: () => Promise<void> }) {
  const { global, plan, dispatch, undo, redo, canUndo, canRedo, packs, active, switchPack, addPack, removePack, movePack, saveError: projectSaveError } = useProject();
  const { prefs, toggleStar, toggleHidden, addTemplate, removeTemplate, saveError: prefsSaveError } = global;
  // Все пути входа в проект инициализируют настройки через openFactory.
  const options = plan.factory!;
  const defaults = plan.settings as ChainSettings;
  const updateFactory = (patch: Partial<typeof options>) =>
    dispatch({ type: "setFactory", options: { ...options, ...patch } });
  const [globalSection, setGlobalSection] = useState<"calculation" | "build">("calculation");
  const belt = preferredBelt(ix.m, options.transport.belt);
  const pump = preferredPump(ix.m, options.transport.pump);
  const unit = options.unit;
  const [extractionNotice, setExtractionNotice] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerState>(null);
  const openSettings = (kind: "global" | "factory") => {
    setGlobalSection("calculation");
    setPicker({ kind });
  };
  const editingGlobal = picker?.kind === "global";
  const current = editingGlobal ? prefs : options;
  const editBelt = preferredBelt(ix.m, current.transport.belt);
  const editPump = preferredPump(ix.m, current.transport.pump);
  // справка открывается сама только при самом первом запуске (пустая фабрика, ещё не видели)
  const [help, setHelp] = useState(() => !helpSeen() && plan.targets.length === 0);
  const closeHelp = useCallback(() => { setHelp(false); markHelpSeen(); }, []);

  const calculationPlan = useMemo(() => planForBuildSurface(ix, plan, defaults, options.buildSurface), [ix, plan, defaults, options.buildSurface]);
  const resolved = useMemo(() => resolveRows(ix, calculationPlan, defaults), [ix, calculationPlan, defaults]);
  const allowedImports = useMemo(() => [...new Set([
    ...plan.raw.filter((it) => !plan.produce?.includes(it)),
    ...automaticImports(ix.m, { ...plan, targets: topTargets(plan) }),
  ])], [ix, plan]);
  const solution = useMemo<Solution>(() => {
    // темп задают только цели верхнего уровня; подцели — это группы строк, их выпуск считается сам
    if (resolved.length !== plan.rows.length) return EMPTY_SOLUTION(options.buildSurface
      ? "Для части рецептов нет подходящих машин. Смените поверхность в разделе «Фабрика → Для сборки» или выберите другие рецепты."
      : "Не все строки можно разместить на выбранных поверхностях. Смените поверхность или машину в настройках строки.");
    try { return solve(ix.m, { targets: topTargets(plan), rows: resolved, raw: plan.raw, produce: plan.produce }, highs); } catch (e) {
      void reloadHighs(); // HiGHS в wasm иногда «падает» — перезапускаем экземпляр
      return EMPTY_SOLUTION(String(e));
    }
  }, [ix, plan.targets, plan.raw, plan.produce, resolved, options.buildSurface, highs, reloadHighs]);

  const flows = useMemo(() => factoryFlows(plan, solution), [plan, solution]);

  // выбранная цель/подцель: в середине только её строки и её потоки; null — вся фабрика
  const [focusRaw, setFocus] = useState<string | null>(null);
  const focus = focusRaw !== null && plan.targets.some((t) => t.id === focusRaw) ? focusRaw : null;
  useEffect(() => { setFocus(null); setExtractionNotice(null); }, [active]);
  // какие группы строк раскрыты в общем виде: цели — да, подцели — нет (их составные «под катом»)
  const [view, setView] = useState<"rows" | "graph">("rows");


  // предыдущее решение — для подсветки изменений
  // (после переключения пака сравнивать не с чем — дельты не показываем)
  const prevRef = useRef<{ cur: Solution | null; prev: Solution | null; pack: string }>({ cur: null, prev: null, pack: active });
  if (prevRef.current.cur !== solution) {
    prevRef.current = { prev: prevRef.current.pack === active ? prevRef.current.cur : null, cur: solution, pack: active };
  }
  const prev = prevRef.current.prev;

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [undo, redo]);

  const recipesInPlan = useMemo(() => new Set(plan.rows.map((r) => r.recipe)), [plan.rows]);

  // чья цепочка: явно переданная, иначе — владелец строки, которая потребляет предмет, иначе первая цель
  const ownerFor = useCallback((item: string): string | null => {
    const consumer = plan.rows.find((r) => ix.m.recipes[r.recipe]?.ingredients.some((i) => i.name === item));
    return consumer?.owner ?? plan.targets[0]?.id ?? null;
  }, [plan.rows, plan.targets, ix]);

  const pickRecipe = useCallback((item: string, owner?: string | null) =>
    setPicker({ kind: "recipe", item, owner: owner === undefined ? focus ?? ownerFor(item) : owner }), [ownerFor, focus]);

  const pickConsumer = useCallback((item: string, owner?: string | null) => {
    const producer = plan.rows.find(r => (solution.rows[r.id]?.flows[item] ?? 0) > 0);
    setPicker({ kind: "consume", item, owner: owner === undefined ? focus ?? producer?.owner ?? ownerFor(item) : owner });
  }, [ownerFor, focus, plan.rows, solution]);

  const onTargetPicked = (item: string) => {
    const isFluid = ix.isFluid(item);
    const rate = !isFluid && unit.belt ? ix.m.belts[unit.belt].rate
      : isFluid && unit.pump ? ix.m.pumps[unit.pump].rate : 1 / TIME_FACTOR[unit.time];
    const id = uid();
    dispatch({ type: "addTarget", item, rate, id });
    const already = plan.rows.some((r) => ix.m.recipes[r.recipe]?.results.some((x) => x.name === item));
    const auto = autoPick(ix, item, prefs);
    if (already || !ix.recipesFor(item).length) setPicker(null);
    else if (auto) { dispatch({ type: "addRows", rows: [newRow(auto, id)] }); setPicker(null); }
    else setPicker({ kind: "recipe", item, owner: id });
  };

  const cycles = useMemo(() => new Set(Object.keys(solution.cycles)), [solution.cycles]);
  const subItems = useMemo(() => new Map(plan.targets.filter((t) => t.parent).map((t) => [t.item, { id: t.id, name: ix.itemName(t.item) }])), [plan.targets, ix]);
  const produced = useMemo(() => new Set(plan.rows.flatMap(r => [...netPerCraft(ix.recipe(r.recipe), 0)].filter(([,v]) => v > 0).map(([it]) => it))), [ix, plan.rows]);
  const ctx = useMemo(() => ({ ix, unit, pickRecipe, pickConsumer, prefs, toggleStar, toggleHidden, cycles, belt, subItems, produced }),
    [ix, unit, pickRecipe, pickConsumer, prefs, toggleStar, toggleHidden, cycles, belt, subItems, produced]);
  const targetName = (id: string | null) => (id ? ix.itemName(plan.targets.find((t) => t.id === id)?.item ?? "") || null : null);

  const autoTarget = picker?.kind === "auto" ? plan.targets.find((t) => t.id === picker.target) : undefined;
  const existing = useMemo(() => {
    const m: Record<string, string> = {};
    for (const r of plan.rows) {
      const rec = ix.m.recipes[r.recipe];
      if (!rec) continue;
      const main = mainProduct(ix.m, r.recipe, r.mainProduct);
      if (main && !m[main]) m[main] = r.recipe;
    }
    return m;
  }, [plan.rows, ix]);

  return (
    <AppCtx.Provider value={ctx}>
      <div className="app">
        <div className="topbar">
        <Header defaults={defaults} buildDefaults={options.buildDefaults} buildSurface={options.buildSurface} calculationPlan={calculationPlan} saveError={projectSaveError ?? prefsSaveError} plan={plan} resolved={resolved} solution={solution} dispatch={dispatch} undo={undo} redo={redo} canUndo={canUndo} canRedo={canRedo}
          setUnit={unit => updateFactory({ unit })} belt={belt} pump={pump} onGlobal={() => openSettings("global")} onFactory={() => openSettings("factory")} onImport={(p, legacyUnit) => addPack(legacyUnit ? {
            ...p, factory: { transport: prefs.transport, buildDefaults: prefs.buildDefaults, buildSurface: prefs.buildSurface, unit: legacyUnit },
          } : p)} onHelp={() => setHelp(true)}>
        <PackTabs packs={packs} active={active} onSwitch={switchPack} onAdd={() => addPack()} onRemove={removePack} onMove={movePack}
          onDuplicate={(p) => addPack({ ...structuredClone(p), name: planTitle(p, ix) + " (копия)", autoName: false })} />
        </Header>
        </div>
        <main className="layout">
          <aside className="panel">
            <h2 className="row-gap"><Glyph name="target" size={19} />Цели
              {focus && <button className="btn ghost small push-right" onClick={() => setFocus(null)} title="Показать строки всех целей">вся фабрика</button>}
            </h2>
            <div className="targets">
              {targetTree(plan).map(({ t, depth }) => (
                <TargetCard key={t.id} t={t} depth={depth} plan={plan} dispatch={dispatch} solution={solution}
                  flows={flows} focused={focus === t.id} onFocus={() => setFocus(focus === t.id ? null : t.id)} onFocusId={setFocus}
                  onSaveTemplate={t.parent ? () => {
                    const name = prompt("Название шаблона", ix.itemName(t.item));
                    if (name === null) return;
                    const ids = subtree(plan, t.id);
                    addTemplate({
                      id: uid(), name: name.trim() || ix.itemName(t.item), item: t.item, settings: {},
                      rows: plan.rows.filter((r) => r.owner && ids.has(r.owner)).map((r) => ({ recipe: r.recipe, legacySettings: r.legacySettings, custom: r.custom, lanes: r.lanes, mainProduct: r.mainProduct, surface: r.surface, consume: r.consume })),
                    });
                  } : undefined}
                  onInsertTemplate={prefs.templates.length ? () => setPicker({ kind: "templates", parent: t.id }) : undefined}
                  onAuto={() => setPicker({ kind: "auto", target: t.id })} />
              ))}
            </div>
            <button className="btn primary wide" onClick={() => setPicker({ kind: "target" })}>+ Добавить цель</button>
          </aside>

          <section className="panel rows">
            <h2 className="row-gap"><Glyph name="layers" size={19} />Производство{focus && <span className="muted"> — {targetName(focus)}</span>}
              <span className="seg push-right" title="Как показывать фабрику">
                <button className={view === "rows" ? "active" : ""} onClick={() => setView("rows")}><Glyph name="list" />Строки</button>
                <button className={view === "graph" ? "active" : ""} onClick={() => setView("graph")}><Glyph name="branches" />Граф</button>
              </span>
            </h2>
            {view === "graph" && <FactoryGraph plan={plan} flows={flows} onFocus={(id) => { setFocus(id); setView("rows"); }} />}
            {solution.status !== "ok" && solution.status !== "empty" && <div className="alert bad">{solution.message}</div>}
            {solution.relaxed && solution.relaxed.length > 0 && (
              <div className="alert warn" title="Обычно дефицит допустим только там, где петлю нечем подпитать. Здесь цепочка не сходится иначе: проверьте рецепты этих предметов и их ингредиентов">
                Цепочка не сходится без нехватки: {solution.relaxed.map((it) => ix.itemName(it)).join(", ")}. Остальные строки посчитаны как обычно.
              </div>
            )}
            {!plan.rows.length && (
              <div className="empty">
                <Glyph name="branches" size={32} />
                <strong>{plan.targets.length ? "Выберите рецепт" : "Добавьте первую цель"}</strong>
                <span>{plan.targets.length
                  ? "Выберите рецепт для цели или нажмите «Автонастройка», чтобы построить цепочку."
                  : "Укажите продукт и объём выпуска. Здесь появятся рецепты, оборудование и расход сырья."}</span>
              </div>
            )}
            {focus && <Breadcrumbs plan={plan} id={focus} onFocus={setFocus} />}
            {extractionNotice && <div className="extraction-notice small" role="status">{extractionNotice}<button className="btn ghost small" onClick={() => setExtractionNotice(null)} aria-label="Закрыть"><Glyph name="close" /></button></div>}
            {view === "rows" && rowGroups(plan, focus).filter(g => focus === g.id || !plan.targets.find(t => t.id === g.id)?.parent).map(({ id, rows: grp }) => {
              const sub = !!plan.targets.find((t) => t.id === id)?.parent;
              const shown = true;
              const subRate = sub ? toDisplay(flows.subRate[id] ?? 0, unit, ix.m, ix.isFluid(plan.targets.find((t) => t.id === id)!.item)) : null;
              return (
              <div key={id} className={"row-group" + (sub ? " sub" : "")}>
                {!focus && plan.targets.length > 1 && grp.length > 0 && (
                  <div className="group-head">

                    <Icon path={ix.m.items[plan.targets.find((t) => t.id === id)?.item ?? ""]?.icon} size={20} />
                    <span>{id === NO_GROUP ? "Без цели" : targetName(id)}</span>
                    {sub && <span className="badge sub">подцель</span>}
                    {subRate && <span className="muted small">{fmt(subRate.value)}{subRate.suffix} · {grp.length} {plural(grp.length, "строка", "строки", "строк")}</span>}
                    {id !== NO_GROUP && <button className="btn ghost small push-right" onClick={() => setFocus(id)} title="Работать только с этой частью фабрики">открыть →</button>}
                  </div>
                )}
                {shown && grp.map((r, i) => {
                    const cfg = resolved.find((c) => c.id === r.id) ?? resolveRows(ix, { ...plan, surface: undefined, rows: [{ ...r, surface: undefined }] }, defaults)[0];
                  if (!cfg) return null;
                  const extractItem = r.owner ? canExtract(ix.m, plan, r.id) : null;
                    return <RowCard key={r.id} factorySurface={plan.surface} buildSurface={options.buildSurface} row={r} cfg={cfg} res={solution.rows[r.id]} prev={prev?.rows[r.id]} dispatch={dispatch}
                    index={i} total={grp.length} ownerName={null} raw={allowedImports}
                    onExtract={extractItem ? () => {
                      const id2 = uid();
                      const moved = extractionRows(ix.m, plan, r.id);
                      dispatch({ type: "extract", id: id2, item: extractItem, parent: r.owner!, rows: moved });
                      setExtractionNotice(extractionMessage(ix, plan, r.owner!, moved));
                      setFocus(id2);
                    } : undefined} />;
                })}
              </div>
              );
            })}
            {view === "rows" && <div className="subgoal-cards">{plan.targets.filter(t => t.parent && (focus ? t.parent === focus : !plan.targets.find(p => p.id === t.parent)?.parent)).map(t => <BlockCard key={t.id} id={t.id} plan={plan} flows={flows} solution={solution} onFocus={setFocus} />)}</div>}
          </section>

          <aside className="panel">
            {focus ? <BlockSummary id={focus} plan={plan} flows={flows} solution={solution} onFocus={setFocus} /> : <Summary plan={plan} solution={solution} prev={prev} dispatch={dispatch} resolved={resolved} flows={flows} onFocus={setFocus} />}
          </aside>
        </main>

        {help && <Help onClose={closeHelp} />}
        {picker?.kind === "target" && <ItemPicker title="Что производим?" onPick={onTargetPicked} onClose={() => setPicker(null)} />}
        {picker?.kind === "recipe" && (
          <RecipePicker item={picker.item} inPlan={recipesInPlan} isRaw={allowedImports.includes(picker.item)}
            onPick={(r) => { if (!recipesInPlan.has(r)) dispatch({ type: "addRows", rows: [newRow(r, picker.owner)] }); setPicker(null); }}
            onRaw={() => { dispatch({ type: "setImportAllowed", item: picker.item, allowed: !allowedImports.includes(picker.item) }); setPicker(null); }}
            onClose={() => setPicker(null)} />
        )}
        {picker?.kind === "consume" && <Modal title={`Переработка: ${ix.itemName(picker.item)}`} onClose={() => setPicker(null)} wide>
          <ConsumerChoices item={picker.item} plan={plan} onPick={recipe => { const existing = plan.rows.find(r => r.recipe === recipe); if (existing) dispatch({ type: "setConsume", id: existing.id, item: picker.item }); else dispatch({ type: "addRows", rows: [{ ...newRow(recipe, picker.owner), consume: picker.item }] }); setPicker(null); }} />
        </Modal>}
        {picker?.kind === "templates" && (
          <Modal title="Шаблоны подцелей" onClose={() => setPicker(null)}>
            <p className="muted small">Сохранённые подцели — например, контур охлаждения. Клик вставляет шаблон подцелью в «{targetName(picker.parent)}»; строки, которые в фабрике уже есть, не дублируются. Сохранить: у подцели ▸ → «💾 В шаблоны».</p>
            {!prefs.templates.length && <div className="muted">Шаблонов пока нет.</div>}
            <div className="templates">
              {prefs.templates.map((tp) => {
                const taken = plan.targets.some((t) => t.item === tp.item);
                return (
                  <div key={tp.id} className="template-row">
                    <button className="template-main" disabled={taken} title={taken ? "Подцель с этим предметом в фабрике уже есть" : "Вставить"}
                      onClick={() => { const id = uid(); dispatch({ type: "insertTemplate", id, parent: picker.parent, template: tp }); setPicker(null); setFocus(id); }}>
                      <Icon path={ix.m.items[tp.item]?.icon} size={24} />
                      <span>{tp.name}</span>
                      <span className="muted small">{tp.rows.length} {plural(tp.rows.length, "строка", "строки", "строк")}{taken ? " · уже есть" : ""}</span>
                    </button>
                    <button className="btn ghost danger small" onClick={() => { if (confirm(`Удалить шаблон «${tp.name}»?`)) removeTemplate(tp.id); }} title="Удалить шаблон"><Glyph name="close" size={14} /></button>
                  </div>
                );
              })}
            </div>
          </Modal>
        )}
        {(editingGlobal || picker?.kind === "factory") && (
          <Modal title={editingGlobal ? "Глобальные настройки" : `Настройки фабрики «${planTitle(plan, ix)}»`}
            onClose={() => setPicker(null)} className={globalSection === "build" ? "global build-global" : "global"}>
            <div className="global-sections" role="group" aria-label="Разделы настроек">
              <button className="btn" aria-pressed={globalSection === "calculation"} onClick={() => setGlobalSection("calculation")}><Glyph name="chart" />Расчёт</button>
              <button className="btn" aria-pressed={globalSection === "build"} onClick={() => setGlobalSection("build")}><Glyph name="cube" />Для сборки</button>
            </div>
            <p className="muted small">{editingGlobal
              ? "Шаблон для новых фабрик. Изменения не затрагивают уже созданные вкладки."
              : "Изменения сразу применяются только к этой фабрике."}</p>
            {globalSection === "calculation" ? <>
              {editingGlobal && <div className="row-gap unit-template">
                <span>Единицы новых фабрик</span>
                <div className="seg">
                  {(["s", "m"] as const).map(time => <button key={time}
                    className={!prefs.unit.belt && prefs.unit.time === time ? "active" : ""}
                    onClick={() => global.setUnit({ time, belt: null, pump: null })}>{time === "s" ? "В секунду" : "В минуту"}</button>)}
                  {editBelt && <button className={prefs.unit.belt ? "active" : ""}
                    onClick={() => global.setUnit({ ...prefs.unit, belt: editBelt, pump: editPump })}>Конвейеры</button>}
                </div>
              </div>}
              {!editingGlobal && <SurfaceEditor value={plan.surface} onChange={surface => dispatch({ type: "setSurface", surface })} />}
              {!editingGlobal && options.buildSurface && <p className="muted small">Сейчас действует поверхность из раздела «Для сборки».</p>}
              <TransportSettings belt={editBelt} pump={editPump} onChange={editingGlobal ? global.setTransport : transport =>
                updateFactory({ transport, unit: unit.belt ? { ...unit, ...transport } : unit })} />
              <SettingsEditor value={editingGlobal ? prefs.defaults : defaults} categories={allCategories(ix)} wide
                onChange={editingGlobal ? global.setDefaults : settings => dispatch({ type: "setPlanSettings", settings })} />
            </> : <BuildSettings value={current.buildDefaults} belt={editBelt} pump={editPump} surface={current.buildSurface}
              onSurface={editingGlobal ? global.setBuildSurface : buildSurface => updateFactory({ buildSurface })}
              onChange={editingGlobal ? global.setBuildDefault : (key, names) =>
                updateFactory({ buildDefaults: { ...options.buildDefaults, [key]: names } })} />}
          </Modal>
        )}
        {autoTarget && (
          <AutoBuild item={autoTarget.item} existing={existing} onClose={() => setPicker(null)}
            onApply={(recipes, resources) => {
              const have = new Set(plan.rows.map(r => r.recipe));
              const next = { ...plan, rows: [...plan.rows, ...recipes.filter(r => !have.has(r)).map(r => newRow(r, autoTarget.id))], raw: [...new Set([...plan.raw, ...resources])] };
              dispatch({ type: "replace", plan: reuseSurplus(ix, next, defaults, highs, uid, prefs, options.buildSurface) });
              setPicker(null);
            }} />
        )}
      </div>
    </AppCtx.Provider>
  );
}

function Header({ children, defaults, buildDefaults, buildSurface, calculationPlan, saveError, plan, resolved, solution, dispatch, undo, redo, canUndo, canRedo, setUnit: setDisplayUnit, belt, pump, onGlobal, onFactory, onImport, onHelp }: {
  children: React.ReactNode; defaults: ChainSettings; buildDefaults: BuildDefaults; buildSurface?: Surface; calculationPlan: Plan;
  saveError: string | null; plan: Plan; dispatch: (a: Action) => void; undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
  resolved: ResolvedRow[]; solution: Solution;
  setUnit: (u: DisplayUnit) => void; belt: string | null; pump: string | null; onGlobal: () => void; onFactory: () => void; onImport: (p: Plan, legacyUnit?: DisplayUnit) => void; onHelp: () => void;
}) {
  const { ix, unit: u } = useApp();
  const name = planTitle(plan, ix);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const setUnit = (p: Partial<DisplayUnit>) => setDisplayUnit({ ...u, ...p });
  const planBlob = (compact: boolean) => {
    const data = compact ? buildPlan(ix, calculationPlan, defaults, resolved, solution, belt, buildDefaults, pump, buildSurface)
      : portablePlan({ ...plan, name, autoName: usesAutomaticName(plan) }, defaults, ix.m);
    return new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  };
  const exportPlan = (compact = false) => {
    const blob = planBlob(compact);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[^\p{L}\p{N}_-]+/gu, "_") || "plan"}${compact ? "-build" : ""}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const openBlueprintBuilder = () => {
    const exportUrl = URL.createObjectURL(planBlob(true));
    const builderUrl = new URL("blueprint-builder/visualizer.html", document.baseURI);
    builderUrl.searchParams.set("engine", "2");
    builderUrl.hash = new URLSearchParams({ plan: exportUrl }).toString();
    const tab = window.open(builderUrl, "_blank");
    if (tab) {
      tab.opener = null;
      setFileError(null);
    } else {
      URL.revokeObjectURL(exportUrl);
      setFileError("Разрешите всплывающие окна для планировщика и снова нажмите «Чертежная».");
    }
  };
  const importPlan = async (f: File) => {
    try {
      const m = migrate(JSON.parse(await f.text()));
      if (!m) throw new Error("неизвестный формат");
      validateModelReferences(m.plan, ix.m);
      setFileError(null);
      onImport(m.legacy ? { ...m.plan, settings: m.legacy.defaults } : m.plan, m.legacy?.unit); // импорт открывается новым паком, текущий не трогаем
    } catch (e) { setFileError("Не удалось открыть план: " + (e as Error).message); }
  };
  return (
    <>
    {fileError && <div role="alert" className="reliability-message bad">{fileError} <button className="btn small" onClick={() => setFileError(null)}>Закрыть</button></div>}
    <header className="header">
      <Brand />
      <input className="plan-name" value={name} aria-label="Название фабрики"
        title="Название фабрики. Очистите поле, чтобы взять название первой цели."
        onChange={(e) => dispatch({ type: "setName", name: e.target.value, coalesce: "plan-name" })}
        onBlur={(e) => { if (!e.target.value.trim()) dispatch({ type: "setName", name: DEFAULT_PLAN_NAME, autoName: true, coalesce: "plan-name" }); }} />
      <div className="seg" title="Как показывать количества">
        <button className={!u.belt && u.time === "s" ? "active" : ""} onClick={() => setUnit({ time: "s", belt: null, pump: null })}>В секунду</button>
        <button className={!u.belt && u.time === "m" ? "active" : ""} onClick={() => setUnit({ time: "m", belt: null, pump: null })}>В минуту</button>
        {belt && (
          <button className={u.belt ? "active" : ""} onClick={() => setUnit({ belt, pump })}
            title={`Предметы — в конвейерах «${ix.m.belts[belt].name.ru}» (${fmt(ix.m.belts[belt].rate)}/с)` + (pump ? `, жидкости — в помпах (${fmt(ix.m.pumps[pump].rate)}/с)` : "") + ". Тип конвейера — в настройках фабрики"}>
            <Icon path={ix.m.belts[belt].icon} size={18} /> Конвейеры
          </button>
        )}
      </div>
      <span role="status" className={"save-state small " + (saveError ? "bad" : "muted")} title={saveError ?? "Фабрики и настройки сохранены в этом браузере"}>{saveError ?? "Сохранено"}</span>
      <div className="header-tools">
        <button className="btn" aria-label="Глобальные" onClick={onGlobal} title="Шаблон настроек для новых фабрик"><Glyph name="settings" /><span>Глобальные</span></button>
        <button className="btn" disabled={!canUndo} onClick={undo} title="Отменить (Ctrl+Z)" aria-label="Отменить"><Glyph name="ccw" /></button>
        <button className="btn" disabled={!canRedo} onClick={redo} title="Повторить (Ctrl+Y)" aria-label="Повторить"><Glyph name="cw" /></button>
        <button className="btn" onClick={() => exportPlan()} title="Сохранить текущую фабрику в файл" aria-label="Экспорт"><Glyph name="export" /><span>Экспорт</span></button>
        <button className="btn" onClick={() => fileRef.current?.click()} title="Открыть фабрику из файла (добавится новой вкладкой)" aria-label="Импорт"><Glyph name="import" /><span>Импорт</span></button>
        <input ref={fileRef} type="file" accept=".json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importPlan(f); e.target.value = ""; }} />
        <button className="btn danger" title="Убрать из фабрики все цели и строки (можно отменить Ctrl+Z)"
          onClick={() => { if (confirm("Очистить фабрику? (можно отменить Ctrl+Z)")) dispatch({ type: "replace", plan: { ...emptyPlan(), name: plan.name, autoName: usesAutomaticName(plan), settings: plan.settings, factory: plan.factory, surface: plan.surface } }); }} aria-label="Очистить"><Glyph name="trash" /><span>Очистить</span></button>
        <button className="btn help-btn" onClick={onHelp} title="Справка: что умеет планировщик и как им пользоваться" aria-label="Справка"><Glyph name="help" size={18} /></button>
      </div>
    </header>
    <div className="factory-bar">
      {children}
      <div className="factory-actions" role="group" aria-label={`Действия фабрики «${name}»`}>
        <button className="btn" onClick={onFactory} title="Настройки активной фабрики"><Glyph name="tune" />Фабрика</button>
        <button className="btn" onClick={() => exportPlan(true)} title="Скачать план с данными для сборки"><Glyph name="export" />Для сборки</button>
        <button className="btn primary" onClick={openBlueprintBuilder} title="Открыть план и запустить автоматическую сборку в новой вкладке">
          <Glyph name="layers" size={18} />Чертежная
        </button>
      </div>
    </div>
    </>
  );
}

/** Строки фабрики по группам в порядке дерева целей; focus — только одна группа. */
function rowGroups(plan: Plan, focus: string | null): { id: string; rows: Plan["rows"] }[] {
  const order = [...targetTree(plan).map(({ t }) => t.id), NO_GROUP];
  const known = new Set(order);
  const by = new Map<string, Plan["rows"]>();
  for (const r of plan.rows) {
    const g = r.owner && known.has(r.owner) ? r.owner : NO_GROUP;
    by.set(g, [...(by.get(g) ?? []), r]);
  }
  return order.filter((id) => (focus === null ? by.has(id) : id === focus)).map((id) => ({ id, rows: by.get(id) ?? [] }));
}

function TargetCard({ t, depth, plan, dispatch, solution, onAuto, flows, focused, onFocus, onFocusId, onSaveTemplate, onInsertTemplate }: {
  t: Target; depth: number; plan: Plan; dispatch: (a: Action) => void; solution: Solution; onAuto: () => void;
  flows: FactoryFlows; focused: boolean; onFocus: () => void; onFocusId: (id: string) => void;
  onSaveTemplate?: () => void; onInsertTemplate?: () => void;
}) {
  const { ix, unit, pickRecipe } = useApp();
  const isFluid = ix.isFluid(t.item);
  const sub = !!t.parent;
  const rate = sub ? flows.subRate[t.id] ?? 0 : t.rate;
  const d = toDisplay(rate, unit, ix.m, isFluid);
  const hasRows = plan.rows.some((r) => r.owner === t.id);
  const notMade = solution.status === "ok" && !sub && (solution.production[t.item] ?? 0) === 0;
  const parentName = sub ? ix.itemName(plan.targets.find((x) => x.id === t.parent)?.item ?? "") : "";
  const kids = subtree(plan, t.id).size - 1;
  // кому уходит предмет подцели (без её собственных строк)
  const to = sub ? flows.groups[t.id]?.outputs.find((o) => o.item === t.item)?.parts.filter((p) => p.party !== t.id) ?? [] : [];
  const remove = () => {
    const ask = !sub && (hasRows || kids > 0);
    const msg = `Убрать цель «${ix.itemName(t.item)}» вместе с её строками${kids ? ` и подцелями (${kids})` : ""}? (можно отменить Ctrl+Z)`;
    if (!ask || confirm(msg)) dispatch({ type: "removeTarget", id: t.id });
  };
  const [more, setMore] = useState(false);
  if (sub) {
    // подцель — одна строка; подробности, автонастройка — под катом
    return (
      <div className={"target sub compact" + (focused ? " focused" : "")} style={{ marginLeft: depth * 14 }}>
        <div className="target-line">
          <button className="caret-btn" onClick={() => setMore(!more)} title={more ? "Свернуть" : "Подробнее: кому уходит, автонастройка"}>{more ? "▾" : "▸"}</button>
          <Icon path={ix.m.items[t.item]?.icon} size={22} />
          <button className="target-name link" onClick={onFocus} title={`${ix.itemName(t.item)}
${focused ? "Показать всю фабрику" : "Работать только с этой подцелью: её строки и потоки"}`}>{ix.itemName(t.item)}</button>
          <span className="spacer" />
          <span className="sub-rate small" title="Сколько нужно потребителям — считается само"><b>{fmt(d.value)}</b><small className="muted">{d.suffix}</small></span>
          <button className="btn ghost danger small" onClick={remove} title={`Вернуть строки в «${parentName}» (подцель исчезнет, расчёт не изменится)`}>⤺</button>
        </div>
        {more && (
          <div className="target-more">
            {to.length > 0 && <Parts item={t.item} parts={to} plan={plan} self={t.id} onFocus={onFocusId} />}
            <div className="target-actions">
              <button className="btn small" onClick={() => pickRecipe(t.item, t.id)} title="Сменить рецепт">Рецепт</button>
              <button className="btn small" onClick={onAuto} title="Выбрать ресурсы — строки цепочки построятся сами">⚡ Автонастройка</button>
              {onSaveTemplate && <button className="btn small" onClick={onSaveTemplate} title="Сохранить эту подцель как шаблон: потом её можно вставить в любую фабрику одной кнопкой">💾 В шаблоны</button>}
            </div>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={"target" + (sub ? " sub" : "") + (focused ? " focused" : "")} style={{ marginLeft: depth * 14 }}>
      <div className="target-top">
        <button className="chip" onClick={() => pickRecipe(t.item, t.id)} title={`${ix.itemName(t.item)}\nКлик — выбрать рецепт`}><Icon path={ix.m.items[t.item]?.icon} size={32} /></button>
        <div className="target-main">
          <button className="target-name link" onClick={onFocus} title={focused ? "Показать всю фабрику" : "Работать только с этой частью фабрики: её строки и потоки"}>
            {ix.itemName(t.item)}
          </button>
          {sub ? (
            <div className="sub-rate" title={`Подцель выделена из «${parentName}». Её выпуск не задаётся: это сколько нужно потребителям`}>
              <b>{fmt(d.value)}</b><small className="muted">{d.suffix}</small> <span className="muted small">— сколько нужно</span>
            </div>
          ) : (
            <RateInput key={`${t.rate}|${unit.time}|${unit.belt}|${unit.pump}`} initial={fmtInput(d.value)} suffix={d.suffix}
              onCommit={(s) => { const p = parseRate(s, unit, ix.m, isFluid); if (p) dispatch({ type: "setTargetRate", id: t.id, rate: p.perSec }); return !!p; }} />
          )}
        </div>
        <button className="btn ghost danger" onClick={remove}
          title={sub ? `Вернуть строки в «${parentName}» (подцель исчезнет, расчёт не изменится)` : "Убрать цель вместе с её строками и подцелями"}><Glyph name={sub ? "ccw" : "close"} size={14} /></button>
      </div>
      {sub && to.length > 0 && <Parts item={t.item} parts={to} plan={plan} self={t.id} onFocus={onFocusId} />}
      {notMade && <div className="bad small">Не производится — выберите рецепт или автонастройку</div>}
      <div className="target-actions">
        <button className="btn small" onClick={onAuto} title="Выбрать ресурсы — строки цепочки построятся сами">⚡ Автонастройка</button>
        {onInsertTemplate && <button className="btn small" onClick={onInsertTemplate} title="Вставить сохранённую подцель (например, контур охлаждения) в эту цель">📋 Из шаблона</button>}
      </div>
    </div>
  );
}

/** Предпочтительные конвейер и помпа: для режима «Конвейеры» и подсчёта конвейеров на ряд. */
function TransportSettings({ belt, pump, onChange }: { belt: string | null; pump: string | null; onChange: (t: { belt: string | null; pump: string | null }) => void }) {
  const { ix } = useApp();
  const pumps = Object.keys(ix.m.pumps ?? {});
  return (
    <div className="transport">
      <div className="transport-row">
        <span className="label">Конвейер</span>
        {beltChoices(ix.m).map((b) => (
          <button key={b} className={"slot" + (b === belt ? " active" : "")} onClick={() => onChange({ belt: b, pump })}
            title={`${ix.m.belts[b].name.ru}: ${fmt(ix.m.belts[b].rate)}/с`}>
            <Icon path={ix.m.belts[b].icon} size={28} />
          </button>
        ))}
        {belt && <span className="muted small">{ix.m.belts[belt].name.ru} — {fmt(ix.m.belts[belt].rate)}/с</span>}
      </div>
      {pumps.length > 1 && (
        <div className="transport-row">
          <span className="label">Помпа</span>
          {pumps.map((p) => (
            <button key={p} className={"slot" + (p === pump ? " active" : "")} onClick={() => onChange({ belt, pump: p })} title={`${ix.m.pumps[p].name.ru}: ${fmt(ix.m.pumps[p].rate)}/с`}>
              <Icon path={ix.m.pumps[p].icon} size={28} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function fmtInput(v: number) {
  return String(parseFloat(v.toPrecision(6)));
}

function RateInput({ initial, suffix, onCommit }: { initial: string; suffix: string; onCommit: (s: string) => boolean }) {
  const [v, setV] = useState(initial);
  const [bad, setBad] = useState(false);
  const commit = () => { if (v.trim() !== initial) setBad(!onCommit(v)); };
  return (
    <span className="rate-input" title="Можно с единицей: 2/с, 150/мин, 1.5к (конвейеры), 0.5п (помпы)">
      <input className={bad ? "bad" : ""} value={v} onChange={(e) => { setV(e.target.value); setBad(false); }}
        onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setV(initial); setBad(false); } }} />
      <span className="muted small">{suffix}</span>
    </span>
  );
}

/** Вкладки фабрик: каждая фабрика — независимый план со своими целями, цепочками и настройками. */
function PackTabs({ packs, active, onSwitch, onAdd, onRemove, onMove, onDuplicate }: {
  packs: PackInfo[]; active: string; onSwitch: (id: string) => void; onAdd: () => void; onRemove: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void; onDuplicate: (p: Plan) => void;
}) {
  const { ix } = useApp();
  const selected = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = selected.current;
    const nav = tab?.parentElement;
    if (!tab || !nav) return;
    const reveal = () => {
      const bounds = nav.getBoundingClientRect();
      const rect = tab.getBoundingClientRect();
      if (rect.left < bounds.left) nav.scrollLeft += rect.left - bounds.left;
      else if (rect.right > bounds.right) nav.scrollLeft += rect.right - bounds.right;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [active, packs.length]);
  return (
    <nav className="packs" aria-label="Фабрики">
      {packs.map(({ id, plan: p }, i) => {
        const on = id === active;
        const name = planTitle(p, ix) || "Без названия";
        return (
          <div key={id} ref={on ? selected : undefined} className={"pack-tab" + (on ? " active" : "")}>
            <button className="pack-main" onClick={() => onSwitch(id)} title={`${name}
целей: ${p.targets.length}, строк: ${p.rows.length}`}>
              <span className="pack-icons">
                {p.targets.slice(0, 3).map((t) => <Icon key={t.id} path={ix.m.items[t.item]?.icon} size={18} />)}
              </span>
              <span className="pack-name">{name}</span>
            </button>
            {on && (
              <span className="pack-actions">
                <button className="btn ghost small" disabled={i === 0} onClick={() => onMove(id, -1)} title="Сдвинуть влево"><Glyph name="left" size={14} /></button>
                <button className="btn ghost small" disabled={i === packs.length - 1} onClick={() => onMove(id, 1)} title="Сдвинуть вправо"><Glyph name="right" size={14} /></button>
                <button className="btn ghost small" onClick={() => onDuplicate(p)} title="Копия фабрики"><Glyph name="copy" size={14} /></button>
                <button className="btn ghost small" title="Удалить фабрику"
                  onClick={() => { if (confirm(`Удалить фабрику «${name}»? Это нельзя отменить.`)) onRemove(id); }}><Glyph name="close" size={14} /></button>
              </span>
            )}
          </div>
        );
      })}
      <button className="btn ghost small pack-add" onClick={onAdd} title="Новая фабрика — независимый план">+ фабрика</button>
    </nav>
  );
}

function ConsumerChoices({ item, plan, onPick }: { item: string; plan: Plan; onPick: (recipe: string) => void }) {
  const { ix, prefs } = useApp();
  const needed = new Set(plan.rows.flatMap(r => ix.recipe(r.recipe).ingredients.map(i => i.name)));
  const all = consumersFor(ix, item).filter(r => !prefs.hidden.includes(r));
  const direct = all.filter(r => new Set(ix.recipe(r).ingredients.map(i => i.name)).size === 1);
  const complex = all.filter(r => !direct.includes(r));
  const option = (rn: string) => <div key={rn}>
    {consumersFor(ix, item, needed).includes(rn) && <span className="good small">↻ Получаем ингредиент фабрики</span>}
    <RecipeOption recipe={rn} inPlan={plan.rows.some(r => r.recipe === rn)} onPick={() => onPick(rn)} />
  </div>;
  return <div className="recipe-list">
    {direct.map(option)}
    {complex.length > 0 && <details><summary>Нужны дополнительные ингредиенты ({complex.length})</summary>{complex.map(option)}</details>}
    {!all.length && <p className="muted">Нет доступных рецептов переработки.</p>}
    <p className="muted small">Выбранный рецепт добавится строкой с обязательной переработкой остатка этого ингредиента. Если строка уже есть, правило включится у неё. Снять правило можно в настройках строки.</p>
  </div>;
}

function Summary({ plan, solution, prev, dispatch, resolved, flows, onFocus }: {
  plan: Plan; solution: Solution; prev: Solution | null; dispatch: (a: Action) => void; resolved: ResolvedRow[];
  flows: FactoryFlows; onFocus: (id: string) => void;
}) {
  const { ix, pickRecipe, pickConsumer, unit } = useApp();

  const needed = new Set(plan.rows.flatMap(r => ix.recipe(r.recipe).ingredients.map(i => i.name)));
  const raw = new Set(plan.raw);
  const sortByRate = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const imports = sortByRate(solution.imports);
  // всё, что в плане не производится, по умолчанию завозится — отдельного «без рецепта» нет
  const rawList = imports;
  const deficit = sortByRate(solution.deficit);
  const surplus = sortByRate(solution.surplus);
  const cycles = Object.entries(solution.cycles).sort((a, b) => b[1].flow - a[1].flow);
  const split = (it: string, source: '@raw' | '@deficit' = '@raw') => {
    const u = externalSupply(flows, it, source);
    return u.length ? <Parts item={it} parts={u} plan={plan} onFocus={onFocus} /> : null;
  };

  return (
    <div className="summary">
      <h2><Glyph name="chart" size={19} />Итоги фабрики</h2>
      <Block title="Продукция">{topTargets(plan).map(t => <Line key={t.id} item={t.item} rate={t.rate} onClick={() => onFocus(t.id)} />)}</Block>
      {deficit.length > 0 && (
        <Block title="Не хватает" tone="bad" hint="Эти предметы производятся в плане, но не в нужном количестве. Добавьте рецепт или пометьте как сырьё.">
          {deficit.map(([it, v]) => {
            const parts = split(it, "@deficit");
            return <Line key={it} item={it} rate={v} prev={prev?.deficit[it]} variant="bad" onClick={() => pickRecipe(it)}
              below={parts && <details className="supply-breakdown"><summary>Куда поступает</summary>{parts}</details>} />;
          })}
        </Block>
      )}
      <Block title="Сырьё и ввоз" hint="Всё, что цепочка не производит сама, — завозится. Клик по значку — выбрать рецепт и делать самим.">
        {rawList.map(([it, v]) => (
          <Line key={it} item={it} rate={v} prev={prev?.imports[it]} onClick={() => pickRecipe(it)} below={split(it)} collapsible
            extra={raw.has(it) ? <button className="btn ghost small" title="Снять пометку «сырьё»" onClick={() => dispatch({ type: "toggleRaw", item: it })}><Glyph name="close" size={14} /></button> : null} />
        ))}
        {!rawList.length && <div className="muted small">—</div>}
      </Block>
      {cycles.length > 0 && (
        <details className="summary-details"><summary>Циклы ({cycles.length})</summary><Block title="Циклы ↻" hint="Оборот и постоянная подпитка. Стартовый запас стационарный расчёт не определяет. Подпитка уже включена в сырьё или дефицит.">
          {cycles.map(([it, c]) => {
            const flow = toDisplay(c.flow, unit, ix.m, ix.isFluid(it));
            const mk = toDisplay(c.makeup, unit, ix.m, ix.isFluid(it));
            return (
              <div key={it} className="line">
                <ItemChip item={it} onClick={() => pickRecipe(it)} />
                <span className="line-name small">{ix.itemName(it)}</span>
                <span className="line-num small" title="Сколько ходит по кругу">↻ {fmt(flow.value)}<small>{flow.suffix}</small></span>
                <span className={"line-num small " + (c.makeup > 0 ? "" : "good")} title="Подпитка: сколько добавлять постоянно">
                  {c.makeup > 0 ? <>+{fmt(mk.value)}<small>{mk.suffix}</small></> : "без подпитки"}
                </span>
              </div>
            );
          })}
        </Block></details>
      )}
      <details className="summary-details"><summary>Общие ресурсы и передачи</summary><SharedBlock plan={plan} flows={flows} solution={solution} onFocus={onFocus} /></details>
      {surplus.length > 0 && (
        <Block title="Излишки" hint="Производится больше, чем потребляется: побочные продукты или недогруженные петли.">
          {surplus.map(([it, v]) => <Line key={it} item={it} rate={v} prev={prev?.surplus[it]} onClick={() => pickConsumer?.(it)} extra={consumersFor(ix, it, needed).length ? <span className="good small" title="Есть рецепт переработки в ингредиент фабрики">↻ переработка</span> : null} />)}
        </Block>
      )}
      <Block title="Энергия" hint="Потребление машин с учётом модулей. Маяки не учитываются: один маяк обычно обслуживает несколько машин.">
        <div className="kv"><span>Машины</span><b>{fmtPower(solution.power.electric)}</b></div>
        {solution.power.fuel > 0 && <div className="kv"><span>Топливо (тепло)</span><b>{fmtPower(solution.power.fuel)}</b></div>}
      </Block>
      <details className="summary-details"><summary>Состав зданий</summary><BuildingTotals plan={plan} solution={solution} resolved={resolved} /></details>
      {solution.status === "ok" && (
        solution.residual < 1e-9
          ? <div className="check good" title="Все уравнения баланса (производство − потребление = цель) выполнены точно, погрешность меньше одной миллиардной">✓ Баланс сошёлся точно</div>
          : <div className="check bad" title="Решатель не смог точно свести баланс — числа могут быть неточны">⚠ Баланс сведён неточно (погрешность {solution.residual.toExponential(1)})</div>
      )}
    </div>
  );
}

/**
 * Общие промежуточные продукты: предмет делает одна часть фабрики, а тратят несколько.
 * Сколько его всего и сколько уходит на каждую цель/подцель (сталь → наука, печи).
 */
function SharedBlock({ plan, flows, solution, onFocus }: { plan: Plan; flows: FactoryFlows; solution: Solution; onFocus: (id: string) => void }) {
  const { pickRecipe } = useApp();
  if (plan.targets.length < 2) return null;
  // итог — сумма долей (нетто по строке): у рецептов, которые возвращают часть ингредиента
  // (карты данных с вероятностью 40%), брутто-расход решения больше, и доли с ним не сходились
  const total = (u: { amount: number }[]) => u.reduce((a, x) => a + x.amount, 0);
  const shared = Object.entries(flows.usage)
    .filter(([it, u]) => u.length > 1 && (solution.production[it] ?? 0) > 0)
    .sort((a, b) => total(b[1]) - total(a[1]));
  if (!shared.length) return null;
  return (
    <Block title="Общие ресурсы" hint="Промежуточные продукты, которые тратят несколько целей и подцелей: сколько всего и сколько на каждую.">
      {shared.map(([it, u]) => (
        <Line key={it} item={it} rate={total(u)} onClick={() => pickRecipe(it)}
          below={<Parts item={it} parts={u} plan={plan} onFocus={onFocus} />} />
      ))}
    </Block>
  );
}

function BuildingTotals({ plan, solution, resolved }: { plan: Plan; solution: Solution; resolved: ResolvedRow[] }) {
  const { ix } = useApp();
  const totals = new Map<string, number>();
  for (const cfg of resolved) {
    const res = solution.rows[cfg.id];
    if (!res || res.machines <= 0) continue;
    const row = plan.rows.find((r) => r.id === cfg.id);
    const n = machinesToBuild(res.machines, row?.lanes);
    totals.set(cfg.machine, (totals.get(cfg.machine) ?? 0) + n);
  }
  if (!totals.size) return null;
  return (
    <Block title="Здания">
      <div className="machine-totals">
        {[...totals].map(([mn, n]) => (
          <span key={mn} className="amount" title={ix.machine(mn).name.ru}><Icon path={ix.machine(mn).icon} size={28} /> ×{n}</span>
        ))}
      </div>
    </Block>
  );
}

function Block({ title, children, tone, hint }: { title: string; children: React.ReactNode; tone?: "bad" | "warn"; hint?: string }) {
  return (
    <div className={"block " + (tone ?? "")}>
      <h3 title={hint}>{title}{hint && <span className="muted"> ⓘ</span>}</h3>
      {children}
    </div>
  );
}

function Line({ item, rate, prev, variant, onClick, extra, below, collapsible }: {
  item: string; rate: number; prev?: number; variant?: "bad" | "warn"; onClick?: () => void;
  extra?: React.ReactNode; below?: React.ReactNode; collapsible?: boolean;
}) {
  const { ix, unit } = useApp();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const d = toDisplay(rate, unit, ix.m, ix.isFluid(item));
  const p = prev !== undefined ? toDisplay(prev, unit, ix.m, ix.isFluid(item)).value : undefined;
  const line = (
    <div className="line">
      <ItemChip item={item} onClick={onClick} variant={variant} />
      <span className="line-name small">{ix.itemName(item)}</span>
      <span className="line-num">{fmt(d.value)}<small>{d.suffix}</small><Delta value={d.value} prev={p} /></span>
      {collapsible && below && (
        <button type="button" className="btn ghost supply-toggle" title="Куда поступает"
          aria-label={`Куда поступает «${ix.itemName(item)}»`} aria-expanded={expanded} aria-controls={detailsId}
          onClick={() => setExpanded(!expanded)}>
          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
        </button>
      )}
      {extra}
    </div>
  );
  return below ? <div className="line-wrap">{line}{collapsible
    ? <div id={detailsId} className="supply-breakdown" hidden={!expanded}>{below}</div>
    : below}</div> : line;
}
