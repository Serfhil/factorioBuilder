import { preferredBelt, preferredPump } from "./units";
import { fitsSurface } from "./resolve";
import type { BuildDefaultKey, BuildDefaults, Model, Surface } from "./types";

export const buildOptions = [
  { key: "belt", label: "Конвейерное семейство", fallback: "express-transport-belt", used: "belts" },
  { key: "pipe", label: "Труба", fallback: "pipe", used: "pipes" },
  { key: "underground_pipe", label: "Подземная труба", fallback: "pipe-to-ground", used: "underground_pipes" },
  { key: "pump", label: "Насос", fallback: "pump", used: "pumps" },
  { key: "tank", label: "Резервуар", fallback: "storage-tank", used: "tanks" },
  { key: "pole", label: "Опора ЛЭП", fallback: "medium-electric-pole", used: "poles" },
  { key: "inserter", label: "Манипулятор", fallback: "fast-inserter", used: "inserters" },
  { key: "lamp", label: "Лампа", fallback: "small-lamp", used: "lamps" },
  { key: "tile", label: "Наземное покрытие", fallback: "refined-concrete", used: "tiles" },
] as const satisfies readonly { key: BuildDefaultKey; label: string; fallback: string; used: string }[];

export function buildDefaultChoices(model: Model, key: BuildDefaultKey, surface?: Surface): string[] {
  return Object.entries(model.buildEntities ?? {}).flatMap(([name, entity]) => {
    if (!entity.items?.length || entity.role !== key) return [];
    if (!fitsSurface(entity.placement, surface)) return [];
    if (key === "belt" && entity.category !== "transport-belt") return [];
    if (key === "tile" && (entity.placement !== "ground" || entity.variant_of || name === "landfill")) return [];
    return [name];
  });
}

export function resolveBuildDefaults(model: Model, prefs: BuildDefaults, belt: string | null, pump: string | null, surface?: Surface) {
  return buildOptions.map(option => {
    const choices = buildDefaultChoices(model, option.key, surface);
    const transport = option.key === "belt" ? preferredBelt(model, belt)
      : option.key === "pump" ? preferredPump(model, pump) : null;
    const selected = [...new Set(prefs[option.key] ?? [])].filter(name => choices.includes(name));
    const fallback = [transport, option.fallback].find(candidate => candidate && choices.includes(candidate))
      ?? choices[0];
    return { ...option, choices, names: selected.length ? selected : fallback ? [fallback] : [] };
  });
}
