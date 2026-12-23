import type { ModelIndex } from "./model";

/** Нагрузка на конвейеры по входам и выходам твёрдых предметов. */
export function beltLoadFor(ix: ModelIndex, belt: string | null, flows?: Record<string, number>) {
  const rate = belt ? ix.m.belts[belt]?.rate ?? 0 : 0;
  const items = Object.entries(flows ?? {})
    .filter(([item, flow]) => !ix.isFluid(item) && Math.abs(flow) > 0)
    .map(([item, flow]) => ({ item, belts: rate > 0 ? Math.abs(flow) / rate : 0, out: flow > 0 }))
    .sort((a, b) => b.belts - a.belts);
  return { belt, items, max: items[0]?.belts ?? 0, maxItem: items[0]?.item ?? "" };
}

/** Число рядов, чтобы каждому предмету хватало одного конвейера на ряд. */
export function minLanes(load: ReturnType<typeof beltLoadFor>) {
  return Math.max(1, Math.ceil(load.max - 1e-9));
}
