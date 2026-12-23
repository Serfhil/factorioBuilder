import { Glyph } from "./Glyph";
import { SurfaceEditor } from "./SurfaceEditor";
import { useEffect, useState } from "react";
import { Delta, Flash, Icon, ItemChip, ModuleGrid, PlacementBadge, Popover, useApp } from "./common";
import { Stepper } from "./Settings";
import { modulesForBeacon, modulesForMachine, netPerCraft } from "../core/effects";
import { mainProduct } from "../core/solver";
import { machinesToBuild } from "../core/machine-count";
import { beltLoadFor, minLanes } from "../core/belt-load";
import type { BeaconConfig, ResolvedRow, Row, RowResult, Slot } from "../core/types";
import { fmt, fmtPower, plural, toDisplay } from "../core/units";
import type { Action } from "../state";

const resize = (slots: Slot[], n: number): Slot[] => Array.from({ length: n }, (_, i) => slots[i] ?? null);

export function RowCard({ factorySurface, buildSurface, row, cfg, res, prev, dispatch, index, total, ownerName, onExtract, raw }: {
  factorySurface?: Row['surface'];
  buildSurface?: Row['surface'];
  row: Row; cfg: ResolvedRow; res: RowResult | undefined; prev: RowResult | undefined;
  dispatch: (a: Action) => void; index: number; total: number; ownerName: string | null;
  onExtract?: () => void; // выделить строку (с её личной цепочкой) в подцель
  raw: string[];
}) {
  const { ix, belt, pickRecipe, pickConsumer, unit, subItems } = useApp();
  const [open, setOpen] = useState(false);
  const [lanesAnchor, setLanesAnchor] = useState<HTMLElement | null>(null);
  const recipe = ix.recipe(cfg.recipe);
  const machine = ix.machine(cfg.machine);
  const surface = buildSurface ?? row.surface ?? factorySurface;
  const incompatible = surface && machine.placement !== 'any' && machine.placement !== surface.kind;
  const beacon = cfg.beacon.name ? ix.m.beacons[cfg.beacon.name] : null;
  const count = res?.machines ?? 0;
  const zero = res && res.crafts === 0;

  // основной продукт строки и его выпуск
  const flows = Object.entries(res?.flows ?? {});
  const main = mainProduct(ix.m, cfg.recipe, cfg.mainProduct) ?? recipe.results[0]?.name;
  const defaultMain = mainProduct(ix.m, cfg.recipe);
  const net = netPerCraft(recipe, res?.productivity ?? 0);
  const products = [...new Set(recipe.results.map((r) => r.name))];
  const mainRate = res?.flows[main] ?? 0;
  const mainDisp = toDisplay(Math.max(0, mainRate), unit, ix.m, ix.isFluid(main));
  const inputs = flows.filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]);
  const outputs = flows.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);

  // любое изменение настройки в строке делает её «своей»
  const edit = (patch: Partial<NonNullable<Row["custom"]>>) =>
    dispatch({ type: "setCustom", id: row.id, custom: { machine: cfg.machine, modules: cfg.modules, beacon: cfg.beacon, ...patch } });
  const setBeacon = (b: Partial<BeaconConfig>) => edit({ beacon: { ...cfg.beacon, ...b } });

  const lanes = row.lanes && row.lanes > 0 ? row.lanes : null;
  const need = machinesToBuild(count, lanes ?? undefined);
  const perLane = lanes ? need / lanes : 0;
  const beltLoad = beltLoadFor(ix, belt, res?.flows);
  const overLane = lanes ? beltLoad.max / lanes : 0; // конвейеров на ряд у самого загруженного предмета

  return (
    <div className={"row-card" + (zero ? " unused" : "")}>
      <div className="row-head">
        <div className="row-title">
          <div className="row-recipe">
            <Icon path={ix.m.items[main]?.icon ?? recipe.icon} size={36} title={ix.m.items[main]?.name.ru ?? recipe.name.ru} />
            <div className="row-flows">
              <div className="flow-group">{inputs.map(([it, v]) => {
                const sub = subItems.get(it);
                return <ItemChip key={it} item={it} rate={-v} variant="in" fromSub={sub && sub.id !== row.owner ? sub.name : undefined} onClick={() => pickRecipe(it, row.owner)} />;
              })}</div>
              <span className="arrow">→</span>
              <div className="flow-group">{outputs.map(([it, v]) => <ItemChip key={it} item={it} rate={v} variant="out" primary={it === main} onClick={() => it === main ? pickRecipe(it, row.owner) : pickConsumer?.(it, row.owner)} />)}</div>
            </div>
          </div>
          {surface && <span className={"small " + (incompatible ? "bad" : "muted")}>{surface.name || (surface.kind === 'space' ? 'Космос' : 'Планета')}{incompatible ? ' — машину здесь строить нельзя' : ''}</span>}
          {(ownerName || row.custom || row.legacySettings) && (
            <div className="owner">
              {ownerName && <>цепочка: {ownerName}</>}
              {row.legacySettings && <span className="badge custom" title="Перенесено из старого плана. Сбросьте в настройках строки.">из прежней цели</span>}
              {row.custom && (buildSurface && row.custom.machine !== cfg.machine
                ? <span className="badge custom" title="Сохранённая машина будет использоваться при возвращении на совместимую поверхность">машина подобрана</span>
                : <span className="badge custom" title="Машина, модули или маяк заданы в самой строке и не берутся из настроек фабрики">своя настройка</span>)}
            </div>
          )}
        </div>

        <div className="metric" title="Сколько машин нужно: точное значение и сколько ставить (округление вверх)">
          <span className="metric-label">Машин</span>
          <Flash value={count} className="metric-value">
            {lanes ? (
              <>{lanes} {plural(lanes, "ряд", "ряда", "рядов")} × {perLane} <small className="muted">= {need}</small></>
            ) : (
              <>{need} <small className="muted">({fmt(count, 4)})</small></>
            )}
            <Delta value={count} prev={prev?.machines} />
            <Icon path={machine.icon} size={22} title={machine.name.ru} />
          </Flash>
        </div>
        <div className="metric" title="Сколько основного продукта выпускает строка">
          <span className="metric-label">Выпуск</span>
          <Flash value={mainRate} className="metric-value">
            {fmt(mainDisp.value)}<small className="muted">{mainDisp.suffix}</small>
            <Delta value={mainDisp.value} prev={prev?.flows[main] !== undefined ? toDisplay(Math.max(0, prev.flows[main]), unit, ix.m, ix.isFluid(main)).value : undefined} />
            <Icon path={ix.m.items[main]?.icon} size={22} title={ix.m.items[main]?.name.ru ?? recipe.name.ru} />
          </Flash>
        </div>

        <div className="row-tools">
          <div className="row-layout-actions">
          {!onExtract && <span className="extract-placeholder" />}
          {onExtract && <button className="btn small" onClick={onExtract}
            title={`Выделить «${ix.itemName(main)}» в подцель: эта строка и строки, работающие только на неё, станут отдельной подсистемой. Её выпуск посчитается сам — сколько нужно потребителям`}>⇲ подцель</button>}
          <button className={"btn small" + (lanes ? " active" : "")} onClick={(e) => setLanesAnchor(e.currentTarget)} title="Кратность: разбить машины на ряды">▦ ряды</button>
          </div>
          <button className={"btn ghost row-config-toggle" + (open ? " active" : "")} onClick={() => setOpen(!open)} title="Настройки строки" aria-label="Настройки строки" aria-expanded={open} aria-controls={`row-config-${row.id}`}><Glyph name="tune" /></button>
          <button className="btn ghost" disabled={index === 0} onClick={() => dispatch({ type: "moveRow", id: row.id, dir: -1 })} title="Выше"><Glyph name="up" /></button>
          <button className="btn ghost" disabled={index === total - 1} onClick={() => dispatch({ type: "moveRow", id: row.id, dir: 1 })} title="Ниже"><Glyph name="down" /></button>
          <button className="btn ghost danger" onClick={() => dispatch({ type: "removeRow", id: row.id })} title="Удалить строку"><Glyph name="close" /></button>
        </div>
      </div>

      {open && (
        <div className="row-body" id={`row-config-${row.id}`}>
          {row.consume && <div className="row-section">
            <span className="good small">Перерабатывать весь остаток: {ix.itemName(row.consume)}</span>
            <button className="btn small" onClick={() => dispatch({ type: 'setConsume', id: row.id, item: undefined })}>Снять обязательную переработку</button>
          </div>}
          {buildSurface ? <p className="muted small">Действует поверхность из раздела «Фабрика → Для сборки».</p>
            : <SurfaceEditor inherit value={row.surface} onChange={surface => dispatch({ type: "setSurface", row: row.id, surface })} />}
          {products.length > 1 && (
            <div className="row-section row-product-choice">
              <label>
                <span className="label">Основной продукт</span>
                <select aria-label="Основной продукт" value={row.mainProduct === main ? row.mainProduct : ""}
                  onChange={(e) => dispatch({ type: "setMainProduct", id: row.id, item: e.target.value || undefined })}>
                  <option value="">Авто: {defaultMain ? ix.itemName(defaultMain) : "не выбран"}</option>
                  {products.map((it) => <option key={it} value={it} disabled={(net.get(it) ?? 0) <= 0}>{ix.itemName(it)}</option>)}
                </select>
              </label>
              <span className="muted small">Подсветка и показатель выпуска. В расчёте участвуют все выходы.</span>
            </div>
          )}
          <div className="row-section row-import-rules">
            <div className="label">Ввоз продуктов</div>
            <div className="muted small">Добываемое сырьё из побочных выходов по умолчанию можно довозить. Снимите разрешение, чтобы производить его внутри. Правило общее для продукта во всей фабрике.</div>
            {products.filter((it) => (net.get(it) ?? 0) > 0).map((it) => (
              <label key={it} className="row-import-rule">
                <input type="checkbox" checked={raw.includes(it)} aria-label={`Разрешить ввоз: ${ix.itemName(it)}`}
                  onChange={(e) => dispatch({ type: "setImportAllowed", item: it, allowed: e.target.checked })} />
                <Icon path={ix.m.items[it]?.icon} size={20} title={ix.itemName(it)} />
                <span>{ix.itemName(it)}</span><span className="muted small">— разрешить ввоз</span>
              </label>
            ))}
          </div>
          <div className="row-config-summary">
            <Icon path={machine.icon} size={22} title={machine.name.ru} />
            <span className="mini-slots">{cfg.modules.filter(Boolean).slice(0, 8).map((m, i) => <Icon key={i} path={ix.m.modules[m!]?.icon} size={16} title={ix.m.modules[m!]?.name.ru} />)}</span>
            {beacon && <span className="mini-slots"><Icon path={beacon.icon} size={18} title={beacon.name.ru} />×{cfg.beacon.count}</span>}
            <span className="muted small">⚙ {fmt(res?.speed ?? machine.speed, 4)} · ⊕ +{fmt((res?.productivity ?? 0) * 100, 4)}% · ⚡ {fmtPower(res?.power ?? 0)}</span>
          </div>
          <div className="row-section">
            <div className="label">Машина <PlacementBadge placement={machine.placement} /></div>
            <div className="machine-list">
              {ix.machinesFor(cfg.recipe).map((mn) => (
                <button key={mn} className={"slot machine" + (mn === cfg.machine ? " active" : "")}
                  title={ix.machine(mn).name.ru}
                  onClick={() => edit({ machine: mn, modules: resize(cfg.modules, ix.machine(mn).moduleSlots) })}>
                  <Icon path={ix.machine(mn).icon} size={28} />
                </button>
              ))}
            </div>
          </div>
          {machine.moduleSlots > 0 && machine.usesModules && (
            <div className="row-section">
              <div className="label">Модули</div>
              <SlotRow slots={resize(cfg.modules, machine.moduleSlots)} allowed={modulesForMachine(ix.m, machine, recipe)} onChange={(modules) => edit({ modules })} />
            </div>
          )}
          {machine.usesBeacons && (
            <div className="row-section">
              <div className="label">Маяк</div>
              <div className="beacon-line">
                <button className={"slot" + (!beacon ? " active" : "")} onClick={() => setBeacon({ name: null })} title="Без маяка">∅</button>
                {Object.keys(ix.m.beacons).map((bn) => (
                  <button key={bn} className={"slot" + (bn === cfg.beacon.name ? " active" : "")}
                    title={ix.m.beacons[bn].name.ru}
                    onClick={() => setBeacon({ name: bn, modules: resize(cfg.beacon.modules, ix.m.beacons[bn].moduleSlots) })}>
                    <Icon path={ix.m.beacons[bn].icon} size={28} />
                  </button>
                ))}
                {beacon && <Stepper value={cfg.beacon.count} onChange={(count) => setBeacon({ count })} title="Маяков на одну машину" />}
              </div>
              {beacon && (
                <SlotRow slots={resize(cfg.beacon.modules, beacon.moduleSlots)} allowed={modulesForBeacon(ix.m, beacon, recipe)} onChange={(modules) => setBeacon({ modules })} small />
              )}
            </div>
          )}
          {(row.custom || row.legacySettings) && (
            <div className="row-section">
              <div className="label">&nbsp;</div>
              <button className="btn small" onClick={() => dispatch({ type: "setCustom", id: row.id, custom: null })}
                title="Снова брать машину, модули и маяк из настроек фабрики">↺ как в фабрике</button>
            </div>
          )}
        </div>
      )}

      {res && res.warnings.length > 0 && <ul className="warnings">{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
      {lanes && overLane > 1 + 1e-9 && beltLoad.belt && (
        <ul className="warnings"><li>Ряд не помещается на один конвейер: {fmt(overLane, 3)} к. ({ix.itemName(beltLoad.maxItem)}) — увеличьте число рядов</li></ul>
      )}

      {lanesAnchor && <LanesPopover anchor={lanesAnchor} onClose={() => setLanesAnchor(null)} count={count} row={row} dispatch={dispatch} load={beltLoad} />}
    </div>
  );
}

type BeltLoad = ReturnType<typeof beltLoadFor>;

/** Кратность: число рядов → сколько машин в ряд, чтобы выпуск был не меньше нужного; конвейеров на ряд. */
function LanesPopover({ anchor, onClose, count, row, dispatch, load }: {
  anchor: HTMLElement; onClose: () => void; count: number; row: Row; dispatch: (a: Action) => void; load: BeltLoad;
}) {
  const { ix } = useApp();
  const auto = minLanes(load);
  const [max, setMax] = useState(Math.max(10, row.lanes ?? 0, auto));
  const n = row.lanes ?? auto;
  const set = (v: number) => dispatch({ type: "setLanes", id: row.id, lanes: Math.max(1, Math.round(v)), coalesce: `lanes:${row.id}` });
  // по умолчанию — столько рядов, чтобы каждому ряду хватало одного конвейера
  useEffect(() => { if (!row.lanes) set(auto); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const per = Math.ceil(count / n - 1e-9);
  const over = load.items.filter((x) => x.belts / n > 1 + 1e-9);
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <div className="lanes">
        <div className="lanes-title">Кратность — разбить на ряды</div>
        <div className="lanes-row">
          <span>Рядов</span>
          <input type="number" min={1} value={n} onChange={(e) => set(Number(e.target.value) || 1)} className="num" />
          <input type="range" min={1} max={max} value={Math.min(n, max)} onChange={(e) => set(Number(e.target.value))} />
          <span className="muted small">до</span>
          <input type="number" min={1} value={max} onChange={(e) => setMax(Math.max(1, Number(e.target.value) || 1))} className="num" title="Верхняя граница ползунка" />
        </div>
        <div className="lanes-result">
          {n} {plural(n, "ряд", "ряда", "рядов")} × <b>{per}</b> {plural(per, "машина", "машины", "машин")} = {n * per}
          <span className="muted small"> (нужно {fmt(count, 4)}, запас {fmt(n * per - count, 3)})</span>
        </div>
        {load.belt && load.items.length > 0 && (
          <div className="lanes-belts" title={`Сколько конвейеров «${ix.m.belts[load.belt].name.ru}» нужно одному ряду по каждому предмету. Тип конвейера — в настройках фабрики`}>
            <div className="row-gap small"><Icon path={ix.m.belts[load.belt].icon} size={18} /> Конвейеров на ряд</div>
            {load.items.map((x) => (
              <div key={x.item} className={"lanes-belt" + (x.belts / n > 1 + 1e-9 ? " bad" : "")}>
                <Icon path={ix.m.items[x.item]?.icon} size={18} />
                <span className="small">{ix.itemName(x.item)}{x.out ? " (выход)" : ""}</span>
                <span className="spacer" />
                <b>{fmt(x.belts / n, 3)}</b><small className="muted"> к.</small>
              </div>
            ))}
            {over.length > 0 && (
              <div className="bad small">⚠ Один ряд не помещается на конвейер — нужно рядов не меньше {auto}</div>
            )}
          </div>
        )}
        <div className="popover-foot">
          <button className="btn small" onClick={() => { dispatch({ type: "setLanes", id: row.id, lanes: undefined }); onClose(); }}>Убрать кратность</button>
          {n !== auto && <button className="btn small" onClick={() => set(auto)} title="Наименьшее число рядов, при котором каждому ряду хватает одного конвейера">по конвейеру: {auto}</button>}
          <span className="spacer" />
          <button className="btn small primary" onClick={onClose}>Готово</button>
        </div>
      </div>
    </Popover>
  );
}

/** Ряд слотов модулей. Клик по слоту — сетка модулей; «во все слоты» — сразу во все. ПКМ — очистить слот. */
function SlotRow({ slots, allowed, onChange, small }: { slots: Slot[]; allowed: string[]; onChange: (s: Slot[]) => void; small?: boolean }) {
  const { ix } = useApp();
  const [open, setOpen] = useState<{ i: number; el: HTMLElement } | null>(null);
  const [all, setAll] = useState(true);
  const set = (i: number, v: Slot) => onChange(slots.map((s, j) => (all || j === i ? v : s)));
  return (
    <div className={"slot-row" + (small ? " small" : "")}>
      {slots.map((s, i) => (
        <button key={i} className={"slot" + (s ? " filled" : "")}
          onClick={(e) => setOpen({ i, el: e.currentTarget })}
          onContextMenu={(e) => { e.preventDefault(); onChange(slots.map((x, j) => (j === i ? null : x))); }}
          title={s ? ix.m.modules[s]?.name.ru : "Пустой слот"}>
          {s ? <Icon path={ix.m.modules[s]?.icon} size={small ? 22 : 26} /> : null}
        </button>
      ))}
      {slots.some(Boolean) && <button className="btn ghost small" onClick={() => onChange(slots.map(() => null))} title="Очистить все слоты">очистить</button>}
      {open && (
        <Popover anchor={open.el} onClose={() => setOpen(null)}>
          <label className="popover-head small">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> во все слоты
          </label>
          <ModuleGrid options={allowed} value={slots[open.i]} onPick={(m) => { set(open.i, m); setOpen(null); }} />
        </Popover>
      )}
    </div>
  );
}
