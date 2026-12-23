import { Glyph } from "./Glyph";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createContext, useContext } from "react";
import type { ModelIndex } from "../core/model";
import type { DisplayUnit, RecipePrefs } from "../core/types";
import { fmt, toDisplay } from "../core/units";
import { atlasStyle } from "../core/atlas";

export interface Ctx {
  ix: ModelIndex;
  unit: DisplayUnit;
  pickConsumer?: (item: string, owner?: string | null) => void;
  pickRecipe: (item: string, owner?: string | null) => void;
  prefs: RecipePrefs;
  toggleStar: (recipe: string) => void;
  toggleHidden: (recipe: string) => void;
  cycles: Set<string>;
  belt: string | null; // предпочтительный конвейер (для конвейеров на ряд)
  produced?: Set<string>;
  subItems: Map<string, { id: string; name: string }>; // предмет → подцель, которая его делает
}
export const AppCtx = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppCtx);

export function Icon({ path, size = 32, title, className }: { path: string | null | undefined; size?: number; title?: string; className?: string }) {
  if (!path) return <span className={"icon icon-missing " + (className ?? "")} style={{ width: size, height: size }} title={title}>?</span>;
  const bg = atlasStyle(path, size);
  if (bg) return <span className={"icon " + (className ?? "")} role="img" aria-label={title} title={title} data-icon={path} style={{ width: size, height: size, ...bg }} />;
  return <img className={"icon " + (className ?? "")} src={`/icons/${path}.png`} width={size} height={size} alt={title ?? ""} title={title} data-icon={path} loading="lazy" draggable={false} />;
}

/** Значок предмета с количеством; клик — выбрать рецепт для него. ↻ — предмет ходит по кругу. */
export function ItemChip({ item, rate, onClick, variant, title, fromSub, primary }: {
  item: string; rate?: number; onClick?: () => void; variant?: "in" | "out" | "warn" | "bad"; title?: string;
  fromSub?: string; // ингредиент делает подцель — другой фон и подсказка
  primary?: boolean;
}) {
  const { ix, unit, cycles, produced } = useApp();
  const it = ix.m.items[item];
  const disp = rate !== undefined ? toDisplay(rate, unit, ix.m, ix.isFluid(item)) : null;
  const cyc = cycles.has(item);
  return (
    <button className={`chip ${variant ?? ""}${disp ? "" : " icon-only"}${fromSub ? " from-sub" : ""}${primary ? " primary-product" : ""}${variant === "in" && produced?.has(item) ? " produced" : ""}`} onClick={onClick} type="button"
      aria-label={primary ? `Основной продукт: ${it?.name.ru ?? item}` : undefined}
      title={(title ?? `${it?.name.ru ?? item}`) + (variant === 'in' && produced?.has(item) ? '\nЕсть производящая строка в фабрике' : '') + (fromSub ? `\n⇲ делает подцель «${fromSub}»` : "") + (cyc ? "\n↻ ходит по кругу — закладывается один раз" : "")}>
      {/* ↻ — бейдж поверх угла значка: ширина чипа от него не зависит, значки в списках ровные */}
      <span className="chip-ico">
        <Icon path={it?.icon} size={24} />
        {cyc && <span className="cyc">↻</span>}
      </span>
      {disp && <span className="chip-num">{fmt(disp.value)}<small>{disp.suffix}</small></span>}
    </button>
  );
}

export function Modal({ title, onClose, children, wide, className }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; className?: string }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"modal" + (wide ? " wide" : "") + (className ? " " + className : "")} role="dialog" aria-modal="true">
        <div className="modal-head">
          <span>{className?.includes("global") && <Glyph name="settings" size={20} />}{title}</span>
          <button className="btn ghost" onClick={onClose} title="Закрыть (Esc)"><Glyph name="close" size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

/**
 * Всплывающее меню. Рисуется поверх страницы (портал в body, position: fixed), чтобы его не обрезали
 * панели с прокруткой; открывается под якорем или над ним, если снизу не хватает места.
 */
export function Popover({ anchor, onClose, children }: { anchor: HTMLElement; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const el = ref.current;
      const w = el?.offsetWidth ?? 300, h = el?.scrollHeight ?? 200;
      const below = window.innerHeight - r.bottom - 8, above = r.top - 8;
      const up = h > below && above > below;
      const maxH = Math.max(120, up ? above : below);
      setPos({
        left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)),
        top: up ? Math.max(8, r.top - 4 - Math.min(h, maxH)) : r.bottom + 4,
        maxH,
      });
    };
    place();
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={ref} className="popover" style={{ left: pos?.left ?? -9999, top: pos?.top ?? 0, maxHeight: pos?.maxH, visibility: pos ? "visible" : "hidden" }}>
      {children}
    </div>,
    document.body,
  );
}

/** Подсветка изменения числа: показывает дельту и коротко мигает. */
export function Delta({ value, prev, digits = 3 }: { value: number; prev: number | undefined; digits?: number }) {
  if (prev === undefined) return null;
  const d = value - prev;
  if (Math.abs(d) < 1e-9 * Math.max(1, Math.abs(value))) return null;
  return <span key={`${prev}->${value}`} className={"delta " + (d > 0 ? "up" : "down")}>{d > 0 ? "+" : "−"}{fmt(Math.abs(d), digits)}</span>;
}

/** Обёртка, которая вспыхивает, когда значение изменилось — чтобы пересчёт был заметен. */
export function Flash({ value, children, className }: { value: number | string; children: ReactNode; className?: string }) {
  const prev = useRef(value);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (prev.current !== value) { prev.current = value; setTick((t) => t + 1); }
  }, [value]);
  return <span key={tick} className={(className ?? "") + (tick ? " flash" : "")}>{children}</span>;
}

export function PlacementBadge({ placement }: { placement: "space" | "ground" | "any" }) {
  if (placement === "space") return <span className="badge space" title="Только в космосе">космос</span>;
  if (placement === "ground") return <span className="badge ground" title="Только на поверхности планеты">планета</span>;
  return <span className="badge any" title="Можно строить и в космосе, и на планете">везде</span>;
}

/** Сетка модулей: по ряду на тип (скорость, продуктивность, эффективность), по возрастанию уровня. */
export function ModuleGrid({ options, value, onPick, allowEmpty = true }: {
  options: string[]; value?: string | null; onPick: (m: string | null) => void; allowEmpty?: boolean;
}) {
  const { ix } = useApp();
  const byCat = new Map<string, string[]>();
  for (const mn of options) {
    const c = ix.m.modules[mn]?.category ?? "?";
    byCat.set(c, [...(byCat.get(c) ?? []), mn]);
  }
  for (const list of byCat.values()) list.sort((a, b) => ix.m.modules[a].tier - ix.m.modules[b].tier);
  return (
    <div className="module-grid">
      {allowEmpty && (
        <div className="module-grid-row">
          <button className={"slot" + (value === null ? " active" : "")} onClick={() => onPick(null)} title="Без модуля">∅</button>
        </div>
      )}
      {[...byCat].map(([cat, list]) => (
        <div key={cat} className="module-grid-row">
          {list.map((mn) => (
            <button key={mn} className={"slot" + (mn === value ? " active" : "")} onClick={() => onPick(mn)}
              title={`${ix.m.modules[mn].name.ru}\n${effectText(ix.m.modules[mn].effect)}`}>
              <Icon path={ix.m.modules[mn].icon} size={26} />
            </button>
          ))}
        </div>
      ))}
      {!options.length && <div className="muted small">Нет подходящих модулей</div>}
    </div>
  );
}

/** Выбор одного модуля (или «нет») — для настроек цепочки. */
export function ModuleSelect({ value, options, onChange, title }: { value: string | null; options: string[]; onChange: (m: string | null) => void; title: string }) {
  const { ix } = useApp();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button className={"slot" + (value ? " filled" : "")} title={`${title}: ${value ? ix.m.modules[value]?.name.ru : "нет"}`} onClick={(e) => setAnchor(e.currentTarget)}>
        {value ? <Icon path={ix.m.modules[value]?.icon} size={26} /> : <span className="muted">∅</span>}
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <ModuleGrid options={options} value={value} onPick={(m) => { onChange(m); setAnchor(null); }} />
        </Popover>
      )}
    </>
  );
}

const EFFECT_RU: Record<string, string> = { speed: "скорость", productivity: "продуктивность", consumption: "энергия", pollution: "загрязнение", quality: "качество" };
export function effectText(e: Record<string, number | undefined>) {
  return Object.entries(e).filter(([, v]) => v).map(([k, v]) => `${EFFECT_RU[k] ?? k}: ${v! > 0 ? "+" : ""}${Math.round(v! * 100)}%`).join("\n");
}
