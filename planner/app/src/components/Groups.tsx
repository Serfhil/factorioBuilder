import { Icon, useApp } from "./common";
import { NO_GROUP, type FactoryFlows, type ItemFlow, type Part } from "../core/groups";
import type { Plan } from "../core/types";
import { fmt, toDisplay } from "../core/units";

/** Подпись стороны потока: цель/подцель по её предмету, или сырьё, нехватка, цель фабрики, излишек. */
export function usePartyName(plan: Plan) {
  const { ix } = useApp();
  return (party: string, self?: string): string => {
    if (party === self) return "свои строки";
    if (party === "@raw") return "сырьё / ввоз";
    if (party === "@deficit") return "не хватает";
    if (party === "@goal") return "цель фабрики";
    if (party === "@surplus") return "излишек";
    if (party === NO_GROUP) return "без цели";
    const t = plan.targets.find((x) => x.id === party);
    return t ? ix.itemName(t.item) : party;
  };
}

/** Количество в выбранных единицах. */
function Amount({ item, v }: { item: string; v: number }) {
  const { ix, unit } = useApp();
  const d = toDisplay(v, unit, ix.m, ix.isFluid(item));
  return <span className="line-num small">{fmt(d.value)}<small>{d.suffix}</small></span>;
}

/** Разбивка «сколько и куда/откуда» под строкой итогов; клик по группе — перейти к ней. */
export function Parts({ item, parts, plan, self, onFocus }: {
  item: string; parts: Part[]; plan: Plan; self?: string; onFocus: (id: string) => void;
}) {
  const name = usePartyName(plan);
  return (
    <div className="parts">
      {parts.map((p) => {
        const isGroup = !p.party.startsWith("@") && p.party !== self && p.party !== NO_GROUP;
        return (
          <div key={p.party} className="part">
            <span className="part-arrow">↳</span>
            {isGroup
              ? <button className="link small" onClick={() => onFocus(p.party)} title="Показать эту подсистему">{name(p.party, self)}</button>
              : <span className={"small " + (p.party === "@deficit" ? "bad" : "muted")}>{name(p.party, self)}</span>}
            <span className="spacer" />
            <Amount item={item} v={p.amount} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Потоки выбранной цели/подцели: что она получает со стороны (и откуда) и что отдаёт (и кому).
 * Так подсистему можно планировать отдельно и видеть, как она сходится с остальной фабрикой.
 */
export function GroupPanel({ id, plan, flows, onFocus }: { id: string; plan: Plan; flows: FactoryFlows; onFocus: (id: string) => void }) {
  const { ix, pickRecipe, pickConsumer } = useApp();
  const gf = flows.groups[id];
  if (!gf) return null;
  const list = (title: string, hint: string, rows: ItemFlow[], empty: string) => (
    <div className="gp-col">
      <h3 title={hint}>{title} <span className="muted">ⓘ</span></h3>
      {rows.map((f) => (
        <div key={f.item} className="gp-item">
          <div className="line">
            <button className="chip icon-only" onClick={() => title === 'Отдаёт' && plan.targets.find(t => t.id === id)?.item !== f.item ? pickConsumer?.(f.item, id) : pickRecipe(f.item, id)} title={ix.itemName(f.item)}><Icon path={ix.m.items[f.item]?.icon} size={24} /></button>
            <span className="line-name small">{ix.itemName(f.item)}</span>
            <Amount item={f.item} v={f.total} />
          </div>
          <Parts item={f.item} parts={f.parts} plan={plan} self={id} onFocus={onFocus} />
        </div>
      ))}
      {!rows.length && <div className="muted small">{empty}</div>}
    </div>
  );
  // под катом: по умолчанию свёрнуто, в заголовке — сколько позиций
  return (
    <details className="group-details">
      <summary>
        <span>Получает: {gf.inputs.length}</span>
        <span className="muted">·</span>
        <span>Отдаёт: {gf.outputs.length}</span>
        <span className="muted small">— откуда и куда идут ресурсы этой части фабрики</span>
      </summary>
      <div className="group-panel">
        {list("Получает", "Что эта часть фабрики берёт со стороны: из других целей и подцелей, из сырья. Своё внутреннее производство сюда не входит.", gf.inputs, "ничего — всё делает сама")}
        {list("Отдаёт", "Что эта часть фабрики производит для других: кому и сколько. «Свои строки» — сколько расходует сама.", gf.outputs, "ничего не отдаёт")}
      </div>
    </details>
  );
}
