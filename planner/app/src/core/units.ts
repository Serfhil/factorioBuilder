import type { DisplayUnit, Model, TimeUnit } from "./types";

export const TIME_FACTOR: Record<TimeUnit, number> = { s: 1, m: 60 };
export const TIME_LABEL: Record<TimeUnit, string> = { s: "/с", m: "/мин" };
export const BELT_SUFFIX = " к."; // конвейеры
export const PUMP_SUFFIX = " п."; // помпы

export interface ParsedRate {
  perSec: number;
}

const SUF_SEC = ["s", "sec", "с", "сек"];
const SUF_MIN = ["m", "min", "м", "мин"];
const SUF_BELT = ["b", "belt", "belts", "к", "конв", "конвейер", "конвейера", "конвейеров", "б", "белт", "белта", "белтов"];
const SUF_PUMP = ["p", "pump", "pumps", "п", "помп", "помпа", "помпы"];

/**
 * Разбор ввода количества: «2.5», «2,5/s», «150/м», «1.5к» (конвейеры), «0.5п» (помпы, для жидкостей).
 * Без суффикса — в текущей единице отображения для этого типа предмета.
 */
export function parseRate(input: string, unit: DisplayUnit, model: Model, isFluid: boolean): ParsedRate | null {
  const s = input.trim().toLowerCase().replace(",", ".");
  const m = s.match(/^([0-9]*\.?[0-9]+(?:e[-+]?\d+)?)\s*\/?\s*([a-zа-яё]*)\.?$/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (!isFinite(v) || v < 0) return null;
  const suf = m[2];
  if (SUF_SEC.includes(suf)) return { perSec: v };
  if (SUF_MIN.includes(suf)) return { perSec: v / 60 };
  if (SUF_BELT.includes(suf)) {
    const belt = unit.belt ?? fastest(model.belts);
    return isFluid || !belt ? null : { perSec: v * model.belts[belt].rate };
  }
  if (SUF_PUMP.includes(suf)) {
    const pump = unit.pump ?? fastest(model.pumps);
    return !isFluid || !pump ? null : { perSec: v * model.pumps[pump].rate };
  }
  if (suf === "") {
    if (!isFluid && unit.belt) return { perSec: v * model.belts[unit.belt].rate };
    if (isFluid && unit.pump && model.pumps[unit.pump]) return { perSec: v * model.pumps[unit.pump].rate };
    return { perSec: v / TIME_FACTOR[unit.time] };
  }
  return null;
}

function fastest(map: Record<string, { rate: number }>): string | null {
  return Object.entries(map ?? {}).sort((a, b) => b[1].rate - a[1].rate)[0]?.[0] ?? null;
}

/** Уникальные типы конвейеров по скорости (цветные конвейеры SE одинаковые — берём первый). */
export function beltChoices(model: Model): string[] {
  const seen = new Set<number>();
  return Object.entries(model.belts)
    .sort((a, b) => a[1].rate - b[1].rate)
    .filter(([, b]) => (seen.has(b.rate) ? false : (seen.add(b.rate), true)))
    .map(([n]) => n);
}

/** Предпочтительный конвейер: выбранный в глобальных настройках, иначе экспресс, иначе самый быстрый. */
export function preferredBelt(model: Model, chosen: string | null): string | null {
  if (chosen && model.belts[chosen]) return chosen;
  if (model.belts["express-transport-belt"]) return "express-transport-belt";
  const list = beltChoices(model);
  return list[list.length - 1] ?? null;
}

/** Предпочтительная помпа: выбранная, иначе первая. */
export function preferredPump(model: Model, chosen: string | null): string | null {
  if (chosen && model.pumps?.[chosen]) return chosen;
  return Object.keys(model.pumps ?? {})[0] ?? null;
}

/** Значение в выбранной единице отображения. */
export function toDisplay(perSec: number, unit: DisplayUnit, model: Model, isFluid: boolean): { value: number; suffix: string } {
  if (!isFluid && unit.belt && model.belts[unit.belt]) return { value: perSec / model.belts[unit.belt].rate, suffix: BELT_SUFFIX };
  if (isFluid && unit.pump && model.pumps?.[unit.pump]) return { value: perSec / model.pumps[unit.pump].rate, suffix: PUMP_SUFFIX };
  return { value: perSec * TIME_FACTOR[unit.time], suffix: TIME_LABEL[unit.time] };
}

/**
 * Аккуратное форматирование: не больше 4 значащих цифр и не точнее тысячных; меньше 0,001 —
 * так и пишем «<0,001» (такие доли машины или предмета в игре не имеют смысла).
 */
export function fmt(v: number, digits = 4): string {
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a < 0.001) return (v < 0 ? "−" : "") + "<0,001";
  if (a >= 1e6) return (v / 1e6).toFixed(2).replace(/\.?0+$/, "").replace(".", ",") + "M";
  if (a >= 1e4) return Math.round(v).toLocaleString("ru-RU");
  return parseFloat(v.toPrecision(digits)).toLocaleString("ru-RU", { maximumFractionDigits: 3 });
}

export function fmtPower(w: number): string {
  const a = Math.abs(w);
  if (a >= 1e9) return fmt(w / 1e9, 4) + " ГВт";
  if (a >= 1e6) return fmt(w / 1e6, 4) + " МВт";
  if (a >= 1e3) return fmt(w / 1e3, 4) + " кВт";
  return fmt(w, 4) + " Вт";
}

/** «1 ряд», «2 ряда», «5 рядов». */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}
