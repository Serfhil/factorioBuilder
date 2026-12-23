import { useMemo, useState } from "react";
import { Icon, Modal, useApp } from "./common";
import { RecipeList } from "./Pickers";
import { autoPick, rankRecipes } from "../core/resolve";
import { plural } from "../core/units";

/**
 * Автонастройка цепочки. Показывает ресурсы, из которых сейчас делается цель. Клик по ресурсу —
 * «делать его самим»: выбирается рецепт, и ресурс заменяется своими ингредиентами.
 * «Применить» добавляет строки для всех раскрытых предметов, а ресурсы помечает сырьём.
 */
export function AutoBuild({ item, existing, onApply, onClose }: {
  item: string;
  existing: Record<string, string>; // предмет → рецепт уже в плане
  onApply: (recipes: string[], resources: string[]) => void;
  onClose: () => void;
}) {
  const { ix, prefs } = useApp();
  const [chosen, setChosen] = useState<Record<string, string>>(() => {
    const init = { ...existing };
    if (!init[item]) {
      const r = autoPick(ix, item, prefs);
      if (r) init[item] = r;
    }
    return init;
  });
  const [pending, setPending] = useState<string | null>(() => (chosen[item] ? null : item));

  // обход от цели по выбранным рецептам: раскрытые предметы и листья-ресурсы
  const { expanded, resources } = useMemo(() => {
    const expanded: string[] = [];
    const resources: string[] = [];
    const seen = new Set<string>();
    const queue = [item];
    while (queue.length) {
      const it = queue.shift()!;
      if (seen.has(it)) continue;
      seen.add(it);
      const rn = chosen[it];
      if (!rn) { if (it !== item) resources.push(it); continue; }
      expanded.push(it);
      for (const ing of ix.recipe(rn).ingredients) if (!seen.has(ing.name)) queue.push(ing.name);
    }
    return { expanded, resources };
  }, [chosen, item, ix]);

  const expand = (it: string) => {
    const r = autoPick(ix, it, prefs);
    if (r) setChosen((c) => ({ ...c, [it]: r }));
    else setPending(it);
  };
  const collapse = (it: string) => setChosen((c) => {
    const n = { ...c };
    delete n[it];
    return n;
  });
  const hasRecipes = (it: string) => {
    const rk = rankRecipes(ix, it, prefs);
    return rk.main.length + rk.byproduct.length > 0;
  };
  const name = (it: string) => ix.itemName(it);
  const newRecipes = expanded.map((it) => chosen[it]).filter((r) => !Object.values(existing).includes(r));

  return (
    <Modal title={<span className="row-gap"><Icon path={ix.m.items[item]?.icon} size={24} /> Автонастройка: {name(item)}</span>} onClose={onClose} wide>
      {pending ? (
        <div>
          <div className="ab-ask">
            <Icon path={ix.m.items[pending]?.icon} size={28} />
            <span>Каким рецептом делать «{name(pending)}»?</span>
            <span className="spacer" />
            {pending !== item && <button className="btn small" onClick={() => setPending(null)}>Отмена</button>}
          </div>
          <RecipeList item={pending} onPick={(r) => { setChosen((c) => ({ ...c, [pending]: r })); setPending(null); }} />
        </div>
      ) : (
        <>
          <div className="ab-section">
            <h3>Ресурсы <span className="muted small">— клик: делать самим (раскрыть на ингредиенты)</span></h3>
            <div className="ab-grid">
              {resources.map((it) => {
                const can = hasRecipes(it);
                return (
                  <button key={it} className="ab-item" disabled={!can} onClick={() => expand(it)}
                    title={can ? `${name(it)}\nКлик — делать самим` : `${name(it)}\nНет рецептов — только добывать/ввозить`}>
                    <Icon path={ix.m.items[it]?.icon} size={32} />
                    <span>{name(it)}</span>
                  </button>
                );
              })}
              {!resources.length && <span className="muted">Всё делается само — ресурсов нет.</span>}
            </div>
          </div>
          <div className="ab-section">
            <h3>Делаем сами <span className="muted small">— клик: вернуть в ресурсы</span></h3>
            <div className="ab-grid">
              {expanded.map((it) => (
                <button key={it} className={"ab-item made" + (existing[it] ? " existing" : "")} onClick={() => (it === item ? setPending(item) : collapse(it))}
                  title={`${name(it)}\nрецепт: ${ix.recipe(chosen[it]).name.ru}${existing[it] ? "\n(уже в плане)" : ""}\n${it === item ? "Клик — сменить рецепт" : "Клик — вернуть в ресурсы"}`}>
                  <Icon path={ix.recipe(chosen[it]).icon} size={32} />
                  <span>{name(it)}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="modal-foot">
            <button className="btn primary" disabled={!expanded.length} onClick={() => onApply(newRecipes, resources)}>
              Применить: добавить {newRecipes.length} {plural(newRecipes.length, "строку", "строки", "строк")}
            </button>
            <span className="muted small">Ресурсы будут помечены как сырьё. Подходящая переработка излишков с одним ингредиентом добавится автоматически (до 40 строк). Остальные варианты доступны в «Излишках».</span>
          </div>
        </>
      )}
    </Modal>
  );
}
