import { useMemo, useState } from "react";
import { Icon, Modal, PlacementBadge, useApp } from "./common";
import { rankRecipes } from "../core/resolve";
import { fmt } from "../core/units";

/** Выбор предмета: вкладки групп как в игре + поиск по-русски, по-английски и по внутреннему имени. */
export function ItemPicker({ onPick, onClose, title = "Выберите предмет" }: { onPick: (item: string) => void; onClose: () => void; title?: string }) {
  const { ix } = useApp();
  const [q, setQ] = useState("");
  const all = useMemo(() => Object.keys(ix.m.items)
    .filter((n) => !ix.m.items[n].hidden && (ix.producers.has(n) || ix.consumers.has(n)))
    .sort((a, b) => (ix.itemSortKey(a) < ix.itemSortKey(b) ? -1 : 1)), [ix]);
  const groups = useMemo(() => {
    const g = new Map<string, string[]>();
    for (const n of all) {
      const k = ix.groupOf(n);
      g.set(k, [...(g.get(k) ?? []), n]);
    }
    return [...g.entries()].sort((a, b) => ((ix.m.groups[a[0]]?.order ?? "~") < (ix.m.groups[b[0]]?.order ?? "~") ? -1 : 1));
  }, [all, ix]);
  const [tab, setTab] = useState(() => groups[0]?.[0] ?? "");
  const query = q.trim().toLowerCase();
  const shown = query
    ? all.filter((n) => {
      const it = ix.m.items[n];
      return it.name.ru.toLowerCase().includes(query) || it.name.en.toLowerCase().includes(query) || n.includes(query);
    })
    : groups.find((g) => g[0] === tab)?.[1] ?? [];

  return (
    <Modal title={title} onClose={onClose} wide>
      <input className="search" autoFocus placeholder="Поиск по названию…" value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && shown[0]) onPick(shown[0]); }} />
      {!query && (
        <div className="group-tabs">
          {groups.map(([g]) => (
            <button key={g} className={"group-tab" + (g === tab ? " active" : "")} onClick={() => setTab(g)} title={ix.m.groups[g]?.name.ru ?? g}>
              <Icon path={ix.m.groups[g]?.icon} size={40} />
            </button>
          ))}
        </div>
      )}
      <div className="item-grid">
        {shown.slice(0, 600).map((n) => (
          <button key={n} className="item-cell" onClick={() => onPick(n)} title={ix.m.items[n].name.ru}>
            <Icon path={ix.m.items[n].icon} size={32} />
          </button>
        ))}
        {!shown.length && <div className="muted">Ничего не найдено</div>}
      </div>
    </Modal>
  );
}

/**
 * Список рецептов для предмета: отмеченные ★ — первыми; где предмет побочный — свёрнуто;
 * скрытые вами — отдельно, с возможностью вернуть.
 */
export function RecipeList({ item, inPlan, onPick }: { item: string; inPlan?: Set<string>; onPick: (recipe: string) => void }) {
  const { ix, prefs } = useApp();
  const [showGameHidden, setShowGameHidden] = useState(false);
  const rk = rankRecipes(ix, item, prefs, showGameHidden);
  const gameHiddenCount = rankRecipes(ix, item, prefs, true);
  const extra = gameHiddenCount.main.length + gameHiddenCount.byproduct.length - rk.main.length - rk.byproduct.length;
  const opt = (rn: string) => <RecipeOption key={rn} recipe={rn} inPlan={inPlan?.has(rn)} onPick={() => onPick(rn)} />;
  return (
    <div className="recipe-list">
      {rk.main.map(opt)}
      {!rk.main.length && !rk.byproduct.length && <div className="muted">Нет рецептов — предмет можно только ввозить или добывать.</div>}
      {rk.byproduct.length > 0 && (
        <details open={!rk.main.length}>
          <summary>Получается как побочный продукт ({rk.byproduct.length})</summary>
          <div className="recipe-list">{rk.byproduct.map(opt)}</div>
        </details>
      )}
      {rk.hidden.length > 0 && (
        <details>
          <summary>Скрытые вами ({rk.hidden.length})</summary>
          <div className="recipe-list">{rk.hidden.map(opt)}</div>
        </details>
      )}
      {extra > 0 && (
        <label className="muted small"><input type="checkbox" checked={showGameHidden} onChange={(e) => setShowGameHidden(e.target.checked)} /> показать служебные рецепты игры ({extra})</label>
      )}
    </div>
  );
}

export function RecipeOption({ recipe, inPlan, onPick }: { recipe: string; inPlan?: boolean; onPick: () => void }) {
  const { ix, prefs, toggleStar, toggleHidden } = useApp();
  const r = ix.recipe(recipe);
  const machines = ix.machinesFor(recipe);
  const starred = prefs.starred.includes(recipe), hidden = prefs.hidden.includes(recipe);
  return (
    <div className={"recipe-opt" + (inPlan ? " in-plan" : "") + (hidden ? " is-hidden" : "")} onClick={onPick} role="button" tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && onPick()} title={r.name.ru}>
      <div className="recipe-opt-head">
        <Icon path={r.icon} size={32} />
        <div className="recipe-name">{r.name.ru} {inPlan && <span className="badge any">уже в плане</span>}</div>
        <span className="spacer" />
        <button className={"btn ghost star" + (starred ? " on" : "")} title={starred ? "Убрать из избранных" : "Избранный: показывать первым и выбирать автоматически"}
          onClick={(e) => { e.stopPropagation(); toggleStar(recipe); }}>★</button>
        <button className={"btn ghost" + (hidden ? " on" : "")} title={hidden ? "Вернуть в список" : "Скрыть из предложений"}
          onClick={(e) => { e.stopPropagation(); toggleHidden(recipe); }}>{hidden ? "↺" : "⊘"}</button>
      </div>
      <div className="recipe-io">
        {r.ingredients.map((x, i) => <Amount key={"i" + i} item={x.name} amount={x.amount} />)}
        <span className="arrow">→</span>
        {r.results.map((x, i) => <Amount key={"r" + i} item={x.name} amount={x.amount} p={x.p} />)}
        <span className="recipe-time" title="Время крафта при скорости 1">⏱ {fmt(r.time)} с</span>
      </div>
      <div className="recipe-machines">
        {machines.map((mn) => <Icon key={mn} path={ix.machine(mn).icon} size={24} title={`${ix.machine(mn).name.ru} (скорость ${ix.machine(mn).speed})`} />)}
        {machines[0] && <PlacementBadge placement={mergedPlacement(machines.map((mn) => ix.machine(mn).placement))} />}
      </div>
    </div>
  );
}

/** Выбор рецепта для предмета или «считать сырьём». */
export function RecipePicker({ item, inPlan, isRaw, onPick, onRaw, onClose }: {
  item: string; inPlan: Set<string>; isRaw: boolean;
  onPick: (recipe: string) => void; onRaw: () => void; onClose: () => void;
}) {
  const { ix } = useApp();
  const it = ix.m.items[item];
  return (
    <Modal title={<span className="row-gap"><Icon path={it?.icon} size={24} /> Как получать «{it?.name.ru ?? item}»</span>} onClose={onClose} wide>
      <RecipeList item={item} inPlan={inPlan} onPick={onPick} />
      <div className="modal-foot">
        <button className={"btn" + (isRaw ? " active" : "")} onClick={onRaw}>
          {isRaw ? "✓ Считается сырьём (снять)" : "Считать сырьём / ввозить"}
        </button>
        <span className="muted small">★ — избранный рецепт, ⊘ — скрыть из предложений</span>
      </div>
    </Modal>
  );
}

function Amount({ item, amount, p }: { item: string; amount: number; p?: number }) {
  const { ix } = useApp();
  const it = ix.m.items[item];
  return (
    <span className="amount" title={it?.name.ru ?? item}>
      <Icon path={it?.icon} size={24} />
      <span>{fmt(amount)}{p !== undefined && p < 1 ? <small> ×{fmt(p * 100, 3)}%</small> : null}</span>
    </span>
  );
}

export function mergedPlacement(ps: ("space" | "ground" | "any")[]): "space" | "ground" | "any" {
  if (ps.includes("any") || (ps.includes("space") && ps.includes("ground"))) return "any";
  return ps[0];
}
