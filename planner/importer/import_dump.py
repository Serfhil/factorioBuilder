"""Импортёр: data-raw-dump.json (Factorio 2.1) → компактная модель для планировщика.

Запуск (из корня проекта):
    python -I importer/import_dump.py

Читает:
    data/data-raw-dump.json         — дамп прототипов (--dump-data)
    app/public/icons/                          — дамп иконок (--dump-icon-sprites)
    локализацию игры и включённых модов (ru, en)
Пишет:
    app/public/model.json
    app/public/atlas/               — атлас иконок (importer/build_atlas.py)
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DUMP = ROOT / "data" / "data-raw-dump.json"
ICONS = ROOT / "app" / "public" / "icons"
OUT = ROOT / "app" / "public" / "model.json"

APPDATA = Path(os.environ.get("APPDATA", ""))
MODS_DIR = APPDATA / "Factorio" / "mods"
GAME_DATA_CANDIDATES = [
    Path(r"C:\Program Files (x86)\Steam\steamapps\common\Factorio\data"),
    Path(r"C:\Program Files\Factorio\data"),
]
LANGS = ["ru", "en"]
EXCLUDE_PREFIXES = ("creative-mod_",)

MACHINE_TYPES = ["assembling-machine", "furnace", "rocket-silo"]

BUILD_ROLES = {
    "assembling-machine": ("crafting-machine", "machine"),
    "furnace": ("smelting-machine", "furnace"),
    "rocket-silo": ("rocket-silo", "machine"),
    "mining-drill": ("mining-drill", "machine"),
    "beacon": ("beacon", "beacon"),
    "transport-belt": ("transport-belt", "belt"),
    "underground-belt": ("underground-belt", "belt"),
    "splitter": ("splitter", "belt"),
    "lane-splitter": ("lane-splitter", "belt"),
    "loader": ("loader", "belt"),
    "loader-1x1": ("loader-1x1", "belt"),
    "pipe": ("pipe", "pipe"),
    "pipe-to-ground": ("pipe-to-ground", "underground_pipe"),
    "pump": ("pump", "pump"),
    "storage-tank": ("storage-tank", "tank"),
    "lamp": ("lamp", "lamp"),
    "electric-pole": ("electric-pole", "pole"),
    "inserter": ("inserter", "inserter"),
}

BUILD_FIELDS = {
    "module_slots": "module_slots",
    "supply_area_distance": "supply_distance",
    "maximum_wire_distance": "wire_reach",
    "max_distance": "max_distance",
    "pickup_position": "pickup_position",
    "insert_position": "insert_position",
    "rotation_speed": "rotation_speed",
    "extension_speed": "extension_speed",
    "bulk": "bulk",
    "filter_count": "filter_count",
    "speed": "speed",
    "pumping_speed": "pumping_speed",
    "related_transport_belt": "related_transport_belt",
    "related_underground_belt": "related_underground_belt",
    "collision_mask": "collision_mask",
    "surface_conditions": "surface_conditions",
    "energy_usage": "energy_usage",
    "vector_to_place_result": "vector_to_place_result",
    "resource_searching_radius": "resource_searching_radius",
    "tile_buildability_rules": "tile_buildability_rules",
}

# ---------------------------------------------------------------- локализация


def parse_cfg(text: str, out: dict[str, str]) -> None:
    section = ""
    for raw in text.splitlines():
        line = raw.strip().lstrip("\ufeff")
        if not line or line[0] in ";#":
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
            continue
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[f"{section}.{k}" if section else k] = v


def load_locale() -> dict[str, dict[str, str]]:
    loc: dict[str, dict[str, str]] = {lang: {} for lang in LANGS}
    # игра
    game_data = next((p for p in GAME_DATA_CANDIDATES if p.exists()), None)
    if game_data:
        for mod_dir in ["core", "base", "elevated-rails"]:
            for lang in LANGS:
                d = game_data / mod_dir / "locale" / lang
                if d.exists():
                    for f in d.glob("*.cfg"):
                        parse_cfg(f.read_text(encoding="utf-8", errors="replace"), loc[lang])
    else:
        print("ВНИМАНИЕ: папка data игры не найдена, названия базовой игры будут из имён")
    # моды (только включённые, самая свежая версия)
    enabled: set[str] = set()
    ml = MODS_DIR / "mod-list.json"
    if ml.exists():
        enabled = {m["name"] for m in json.loads(ml.read_text(encoding="utf-8"))["mods"] if m["enabled"]}
    latest: dict[str, Path] = {}
    for z in MODS_DIR.glob("*.zip") if MODS_DIR.exists() else []:
        m = re.match(r"^(.*)_(\d+(?:\.\d+)*)\.zip$", z.name)
        if not m or m.group(1) not in enabled:
            continue
        name, ver = m.group(1), tuple(int(x) for x in m.group(2).split("."))
        prev = latest.get(name)
        if prev is None or ver > prev[0]:
            latest[name] = (ver, z)  # type: ignore[assignment]
    for name, (_, z) in sorted(latest.items()):  # type: ignore[misc]
        try:
            with zipfile.ZipFile(z) as zf:
                for info in zf.infolist():
                    parts = info.filename.split("/")
                    if len(parts) == 4 and parts[1] == "locale" and parts[2] in LANGS and parts[3].endswith(".cfg"):
                        parse_cfg(zf.read(info).decode("utf-8", errors="replace"), loc[parts[2]])
        except zipfile.BadZipFile:
            print("ВНИМАНИЕ: не читается", z.name)
    return loc


class Localizer:
    def __init__(self, loc: dict[str, dict[str, str]]):
        self.loc = loc

    def key(self, lang: str, key: str) -> str | None:
        return self.loc[lang].get(key)

    def resolve(self, lang: str, ls, depth: int = 0) -> str | None:
        """Разрешает LocalisedString: строку-ключ или [ключ, параметры...]."""
        if depth > 8:
            return None
        if isinstance(ls, (int, float)):
            return str(ls)
        if isinstance(ls, str):
            return ls
        if not isinstance(ls, list) or not ls:
            return None
        head, params = ls[0], ls[1:]
        if head == "":
            parts = [self.resolve(lang, p, depth + 1) for p in params]
            return None if any(p is None for p in parts) else "".join(parts)  # type: ignore[arg-type]
        if head == "?":
            for p in params:
                r = self.resolve(lang, p, depth + 1)
                if r is not None:
                    return r
            return None
        tmpl = self.key(lang, head)
        if tmpl is None:
            return None
        resolved = [self.resolve(lang, p, depth + 1) or "" for p in params]
        return self.substitute(lang, tmpl, resolved, depth)

    def substitute(self, lang: str, s: str, params: list[str], depth: int) -> str:
        def repl_param(m):
            i = int(m.group(1)) - 1
            return params[i] if 0 <= i < len(params) else ""

        s = re.sub(r"__(\d+)__", repl_param, s)

        def repl_ref(m):
            kind, name = m.group(1).lower(), m.group(2)
            section = {"item": "item-name", "entity": "entity-name", "fluid": "fluid-name",
                       "tile": "tile-name", "control": None}.get(kind)
            if not section:
                return name
            v = self.key(lang, f"{section}.{name}")
            return self.substitute(lang, v, [], depth + 1) if v and depth < 8 else name

        s = re.sub(r"__([A-Z_]+?)__([a-zA-Z0-9_\-]+)__", repl_ref, s)
        s = re.sub(r"\[[a-z\-]+=[^\]]*\]", "", s)  # rich text
        return s.replace("\\n", " ").strip()


def pretty(name: str) -> str:
    n = re.sub(r"^se-", "", name).replace("-", " ")
    return n[:1].upper() + n[1:]


# ---------------------------------------------------------------- утилиты


def energy_watts(s) -> float:
    """'150kW' → 150000. Мощность в ваттах (J/tick в дампе даётся как W)."""
    if s is None:
        return 0.0
    m = re.match(r"^([\d.eE+\-]+)\s*([kMGTPEZY]?)([WJ])$", str(s))
    if not m:
        return 0.0
    mult = {"": 1, "k": 1e3, "M": 1e6, "G": 1e9, "T": 1e12, "P": 1e15, "E": 1e18, "Z": 1e21, "Y": 1e24}[m.group(2)]
    return float(m.group(1)) * mult


def result_probability(r: dict) -> float:
    if "probability" in r:
        return float(r["probability"])
    for key in ("shared_probability", "independent_probability"):
        if key in r:
            p = r[key]
            if isinstance(p, (int, float)):
                return float(p)
            if isinstance(p, dict):
                if "min" in p or "max" in p:
                    return float(p.get("max", 1)) - float(p.get("min", 0))
                if "probability" in p:
                    return float(p["probability"])
            raise ValueError(f"Неизвестный формат вероятности: {r}")
    return 1.0


def excluded(name: str) -> bool:
    return name.startswith(EXCLUDE_PREFIXES)


def placement(proto: dict) -> str:
    """'space' — только космос, 'ground' — только планета, 'any' — везде."""
    layers = (proto.get("collision_mask") or {}).get("layers") or {}
    g, s = bool(layers.get("ground_tile")), bool(layers.get("space_tile"))
    if g and not s:
        return "space"
    if s and not g:
        return "ground"
    return "any"


def icon_path(kind_dirs: list[str], name: str) -> str | None:
    for k in kind_dirs:
        if (ICONS / k / f"{name}.png").exists():
            return f"{k}/{name}"
    return None


# ---------------------------------------------------------------- основной импорт


def build_catalog(d: dict, items: dict, production_entities: set[str]) -> dict:
    entities = {}
    placed_by: dict[str, list[str]] = {}
    tile_items: dict[str, tuple[str, dict]] = {}
    for prototypes in d.values():
        for name, proto in prototypes.items():
            if not isinstance(proto, dict) or "stack_size" not in proto or name not in items or items[name]["hidden"]:
                continue
            if proto.get("place_result"):
                placed_by.setdefault(proto["place_result"], []).append(name)
            tile = proto.get("place_as_tile")
            if tile and tile.get("result"):
                tile_items[tile["result"]] = (name, tile)

    for kind, (category, role) in BUILD_ROLES.items():
        for name, proto in d.get(kind, {}).items():
            if name not in production_entities and (name not in placed_by or proto.get("hidden")):
                continue
            collision = proto.get("collision_box")
            box = collision or proto.get("selection_box") or [[0, 0], [1, 1]]
            entity = {
                "category": category, "role": role,
                "size": {
                    "w": proto.get("tile_width") or max(1, math.ceil(box[1][0] - box[0][0])),
                    "h": proto.get("tile_height") or max(1, math.ceil(box[1][1] - box[0][1])),
                },
                "placement": placement(proto),
            }
            if collision:
                entity["collision_box"] = collision
            if proto.get("selection_box"):
                entity["selection_box"] = proto["selection_box"]
            if name in placed_by:
                entity["items"] = placed_by[name]
            else:
                entity["placeable"] = False
            entity.update({dst: proto[src] for src, dst in BUILD_FIELDS.items() if src in proto})
            if role in {"machine", "furnace", "beacon"}:
                entity.setdefault("module_slots", 0)
            boxes = proto.get("fluid_boxes") or []
            if proto.get("fluid_box"):
                boxes = [*boxes, proto["fluid_box"]]
            if proto.get("output_fluid_box"):
                boxes = [*boxes, proto["output_fluid_box"]]
            if boxes:
                entity["fluid_boxes"] = [
                    {key: box[key] for key in ("production_type", "filter", "volume", "pipe_connections",
                                               "minimum_temperature", "maximum_temperature") if key in box}
                    for box in boxes
                ]
                if "fluid_boxes_off_when_no_fluid_recipe" in proto:
                    entity["fluid_boxes_off_when_no_fluid_recipe"] = proto["fluid_boxes_off_when_no_fluid_recipe"]
            entities[name] = entity

    for name, (item, condition) in tile_items.items():
        tile = d.get("tile", {}).get(name)
        if not tile or tile.get("hidden"):
            continue
        entities[name] = {
            "category": "tile", "role": "tile", "size": {"w": 1, "h": 1},
            "items": [item], "placement": "ground" if not name.startswith("se-space") else "space",
            "place_as_tile": condition,
            **{key: tile[key] for key in ("collision_mask", "next_direction", "walking_speed_modifier") if key in tile},
        }
        variant = tile.get("next_direction")
        if variant and variant not in tile_items and variant in d["tile"]:
            entities[variant] = {**entities[name], "next_direction": name, "variant_of": name}
    for name, entity in entities.items():
        if entity["category"] != "transport-belt":
            continue
        family = [name]
        underground = entity.get("related_underground_belt")
        if underground in entities:
            family.append(underground)
        for other, p in entities.items():
            if p["category"] not in {"splitter", "lane-splitter", "loader", "loader-1x1"}:
                continue
            matching_belt = other.replace("splitter", "transport-belt")
            if matching_belt in entities and matching_belt != other:
                # Мод может унаследовать ссылку на базовую ленту от исходного прототипа.
                if matching_belt == name:
                    family.append(other)
            elif p.get("related_transport_belt") == name and p.get("speed") == entity.get("speed"):
                family.append(other)
        suffix = name.removesuffix("-transport-belt") if name != "transport-belt" else ""
        if "-transport-belt-" in name:
            suffix = name.replace("-transport-belt-", "-")
        loader = f"{suffix}-loader" if suffix else "loader"
        family.extend(other for other in (loader, "aai-" + loader)
                      if other in entities and entities[other].get("speed") == entity.get("speed") and other not in family)
        entity["family"] = family
    return entities


def main(*, build_atlas: bool = True) -> int:
    print("Читаю дамп…")
    d = json.loads(DUMP.read_text(encoding="utf-8"))
    print("Читаю локализацию…")
    L = Localizer(load_locale())
    warnings: list[str] = []

    def names(proto: dict, keys: list[str], fallback_name: str) -> dict:
        out = {}
        for lang in LANGS:
            v = None
            if "localised_name" in proto:
                v = L.resolve(lang, proto["localised_name"])
            for k in keys:
                if v:
                    break
                v = L.resolve(lang, [k])
            out[lang] = v or pretty(fallback_name)
        return out

    # группы / подгруппы
    groups = {n: {"order": g.get("order", ""), "name": names(g, [f"item-group-name.{n}"], n),
                  "icon": icon_path(["item-group"], n)}
              for n, g in d.get("item-group", {}).items() if not excluded(n)}
    subgroups = {n: {"group": s.get("group"), "order": s.get("order", "")}
                 for n, s in d.get("item-subgroup", {}).items() if not excluded(n)}

    # предметы: все прототипы с stack_size + жидкости
    items: dict[str, dict] = {}
    for t, protos in d.items():
        for n, p in protos.items():
            if not isinstance(p, dict) or "stack_size" not in p or excluded(n):
                continue
            if p.get("parameter"):
                continue
            keys = [f"item-name.{n}"]
            if p.get("place_result"):
                keys.append(f"entity-name.{p['place_result']}")
            if p.get("place_as_equipment_result"):
                keys.append(f"equipment-name.{p['place_as_equipment_result']}")
            items[n] = {
                "type": "item", "name": names(p, keys, n),
                "subgroup": p.get("subgroup", "other"), "order": p.get("order", ""),
                "stack": p.get("stack_size"), "icon": icon_path(["item"], n),
                "hidden": bool(p.get("hidden")),
            }
    for n, p in d.get("fluid", {}).items():
        if excluded(n) or p.get("parameter"):
            continue
        items[n] = {
            "type": "fluid", "name": names(p, [f"fluid-name.{n}"], n),
            "subgroup": p.get("subgroup", "fluid"), "order": p.get("order", ""),
            "icon": icon_path(["fluid"], n), "hidden": bool(p.get("hidden")),
            "defaultTemperature": p.get("default_temperature"),
        }

    # машины
    machines: dict[str, dict] = {}
    for t in MACHINE_TYPES:
        for n, p in d.get(t, {}).items():
            if excluded(n):
                continue
            er = p.get("effect_receiver") or {}
            es = p.get("energy_source") or {}
            machines[n] = {
                "kind": t, "name": names(p, [f"entity-name.{n}"], n),
                "categories": p.get("crafting_categories", []),
                "speed": float(p.get("crafting_speed", 1)),
                "energy": energy_watts(p.get("energy_usage")) * 60 if str(p.get("energy_usage", "")).endswith("J") else energy_watts(p.get("energy_usage")),
                "energySource": es.get("type", "electric"),
                "moduleSlots": int(p.get("module_slots", 0)),
                "allowedEffects": p.get("allowed_effects", ["speed", "productivity", "consumption", "pollution", "quality"]),
                "allowedModuleCategories": p.get("allowed_module_categories"),
                "baseEffect": er.get("base_effect", {}),
                "usesModules": er.get("uses_module_effects", True),
                "usesBeacons": er.get("uses_beacon_effects", True),
                "placement": placement(p),
                "fixedRecipe": p.get("fixed_recipe"),
                "hidden": bool(p.get("hidden")),
                "icon": icon_path(["item", "entity"], n),
                "order": p.get("order", ""),
            }

    # буры: машина, у которой «рецепт» — добыча ресурса. Категории — «mining:<категория ресурса>»,
    # скорость — mining_speed: крафтов/сек одного бура = mining_speed / mining_time (как у сборщика).
    for n, p in d.get("mining-drill", {}).items():
        if excluded(n):
            continue
        er = p.get("effect_receiver") or {}
        es = p.get("energy_source") or {}
        base = dict(er.get("base_effect", {}))
        if p.get("base_productivity"):
            base["productivity"] = base.get("productivity", 0) + float(p["base_productivity"])
        allowed = p.get("allowed_effects", ["speed", "productivity", "consumption", "pollution", "quality"])
        machines[n] = {
            "kind": "mining-drill", "name": names(p, [f"entity-name.{n}"], n),
            "categories": ["mining:" + c for c in p.get("resource_categories", ["basic-solid"])],
            "speed": float(p.get("mining_speed", 1)),
            "energy": energy_watts(p.get("energy_usage")),
            "energySource": es.get("type", "electric"),
            "moduleSlots": int(p.get("module_slots", 0) or 0),
            "allowedEffects": allowed if isinstance(allowed, list) else [],
            "allowedModuleCategories": p.get("allowed_module_categories"),
            "baseEffect": base,
            "usesMiningProductivity": p.get("uses_force_mining_productivity_bonus", True),
            "usesModules": er.get("uses_module_effects", True),
            "usesBeacons": er.get("uses_beacon_effects", True),
            "placement": placement(p),
            "fixedRecipe": None,
            "hidden": bool(p.get("hidden")),
            "icon": icon_path(["item", "entity"], n),
            "order": p.get("order", ""),
        }

    # модули
    modules = {}
    for n, p in d.get("module", {}).items():
        if excluded(n) or p.get("hidden"):
            continue
        modules[n] = {"name": items.get(n, {}).get("name") or names(p, [f"item-name.{n}"], n),
                      "category": p.get("category"), "tier": p.get("tier", 0),
                      "effect": {k: float(v) for k, v in (p.get("effect") or {}).items()},
                      "icon": icon_path(["item"], n), "order": p.get("order", "")}

    # маяки
    beacons = {}
    for n, p in d.get("beacon", {}).items():
        if excluded(n) or p.get("hidden"):
            continue
        beacons[n] = {"name": names(p, [f"entity-name.{n}"], n),
                      "effectivity": float(p.get("distribution_effectivity", 1)),
                      "profile": [float(x) for x in p.get("profile", [1])],
                      "counter": p.get("beacon_counter", "total"),
                      "moduleSlots": int(p.get("module_slots", 0)),
                      "allowedEffects": p.get("allowed_effects", []),
                      "allowedModuleCategories": p.get("allowed_module_categories"),
                      "energy": energy_watts(p.get("energy_usage")),
                      "icon": icon_path(["item", "entity"], n)}

    # белты: speed в тайлах/тик → предметов/сек = speed * 480 (2 полосы)
    belts = {n: {"name": names(p, [f"entity-name.{n}"], n), "rate": float(p["speed"]) * 480,
                 "icon": icon_path(["item", "entity"], n)}
             for n, p in d.get("transport-belt", {}).items() if not excluded(n) and "speed" in p}

    # помпы: pumping_speed в ед./тик → ед./сек
    pumps = {n: {"name": names(p, [f"entity-name.{n}"], n), "rate": float(p["pumping_speed"]) * 60,
                 "icon": icon_path(["item", "entity"], n)}
             for n, p in d.get("pump", {}).items() if not excluded(n) and "pumping_speed" in p and not p.get("hidden")}

    # рецепты
    categories_with_machines = {c for m in machines.values() if not m["hidden"] for c in m["categories"]}
    recipes = {}
    for n, r in d.get("recipe", {}).items():
        if excluded(n) or r.get("parameter"):
            continue
        cats = r.get("categories") or ([r["category"]] if "category" in r else ["crafting"])
        ings = []
        for i in r.get("ingredients", []):
            e = {"name": i["name"], "amount": float(i["amount"])}
            if "fluidbox_index" in i:
                e["fluidbox_index"] = i["fluidbox_index"]
            if i.get("type") == "fluid":
                for k_src, k_dst in [("minimum_temperature", "minT"), ("maximum_temperature", "maxT"), ("temperature", "T")]:
                    if k_src in i:
                        e[k_dst] = i[k_src]
            ings.append(e)
        ress = []
        for x in r.get("results", []):
            if "amount" in x:
                amt = float(x["amount"])
            else:
                amt = (float(x["amount_min"]) + float(x["amount_max"])) / 2
            p = result_probability(x)
            e = {"name": x["name"], "amount": amt, "p": p,
                 "ignoredByProd": float(x.get("ignored_by_productivity", 0)),
                 "extra": float(x.get("extra_count_fraction", 0))}
            if "fluidbox_index" in x:
                e["fluidbox_index"] = x["fluidbox_index"]
            if "temperature" in x:
                e["T"] = x["temperature"]
            ress.append(e)
        for e in ings + ress:
            if e["name"] not in items:
                warnings.append(f"рецепт {n}: неизвестный предмет {e['name']}")
        main = r.get("main_product")
        if not main and len(ress) == 1:
            main = ress[0]["name"]
        name_keys = [f"recipe-name.{n}"]
        if main and main in items:
            src = "fluid-name" if items[main]["type"] == "fluid" else "item-name"
            name_keys.append(f"{src}.{main}")
        nm = names(r, name_keys, n)
        if main and main in items:
            for lang in LANGS:  # если у рецепта нет своего имени — берём имя продукта
                if nm[lang] == pretty(n):
                    nm[lang] = items[main]["name"][lang]
        recipes[n] = {
            "name": nm, "categories": cats,
            "time": float(r.get("energy_required", 0.5)),
            "ingredients": ings, "results": ress, "main": main,
            "allowProductivity": bool(r.get("allow_productivity", False)),
            "allowSpeed": r.get("allow_speed", True),
            "allowConsumption": r.get("allow_consumption", True),
            "maxProductivity": float(r.get("maximum_productivity", 3)),
            "allowedModuleCategories": r.get("allowed_module_categories"),
            "hidden": bool(r.get("hidden")),
            "hasMachine": any(c in categories_with_machines for c in cats),
            "icon": icon_path(["recipe"], n) or (icon_path(["item", "fluid"], main) if main else None),
            "subgroup": r.get("subgroup") or (items[main]["subgroup"] if main in items else "other"),
            "order": r.get("order") or (items[main]["order"] if main in items else ""),
        }

    # добыча: каждый ресурс — рецепт «Добыча: <ресурс>» для буров его категории. Месторождения
    # (запас, выход нефти) не моделируем: считаем номинал — сколько буров нужно на нужный поток.
    # Жидкость для добычи (серная кислота для урана): fluid_amount задан на 10 циклов добычи.
    categories_with_machines = {c for m in machines.values() if not m["hidden"] for c in m["categories"]}
    for n, r in d.get("resource", {}).items():
        mn = r.get("minable") or {}
        if excluded(n) or not mn:
            continue
        cat = "mining:" + r.get("category", "basic-solid")
        ress = []
        if "results" in mn:
            for x in mn["results"]:
                amt = float(x["amount"]) if "amount" in x else (float(x["amount_min"]) + float(x["amount_max"])) / 2
                ress.append({"name": x["name"], "amount": amt, "p": result_probability(x), "ignoredByProd": 0.0, "extra": 0.0})
        elif "result" in mn:
            ress.append({"name": mn["result"], "amount": float(mn.get("count", 1)), "p": 1.0, "ignoredByProd": 0.0, "extra": 0.0})
        ress = [x for x in ress if x["name"] in items]
        if not ress:
            continue
        ings = []
        if mn.get("required_fluid") and mn["required_fluid"] in items:
            ings.append({"name": mn["required_fluid"], "amount": float(mn.get("fluid_amount", 0)) / 10})
        main = ress[0]["name"]
        nm = {lang: ("Добыча: " if lang == "ru" else "Mining: ") + items[main]["name"][lang] for lang in LANGS}
        recipes["mine:" + n] = {
            "name": nm, "categories": [cat],
            "time": float(mn.get("mining_time", 1)),
            "ingredients": ings, "results": ress, "main": main,
            "allowProductivity": True, "allowSpeed": True, "allowConsumption": True, "maxProductivity": 3.0,
            "allowedModuleCategories": None,
            "hidden": False,
            "hasMachine": cat in categories_with_machines,
            "icon": icon_path(["item", "fluid"], main),
            "subgroup": items[main]["subgroup"], "order": "0[mining]-" + items[main]["order"],
            "mining": True,
        }

    model = {
        "meta": {"source": "data-raw-dump.json", "factorio": "2.1", "langs": LANGS, "fluidbox_indices": True},
        "groups": groups, "subgroups": subgroups, "items": items, "recipes": recipes,
        "machines": machines, "modules": modules, "beacons": beacons, "belts": belts, "pumps": pumps,
        "buildEntities": build_catalog(d, items, set(machines) | set(beacons)),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(model, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    no_icon = [n for n, i in items.items() if not i["icon"] and not i["hidden"]]
    ru_missing = [n for n, i in items.items() if i["name"]["ru"] == pretty(n) and not i["hidden"]]
    print(f"Готово: {OUT}  ({OUT.stat().st_size // 1024} КБ)")
    print(f"  предметов/жидкостей {len(items)}, рецептов {len(recipes)}, машин {len(machines)}, "
          f"модулей {len(modules)}, маяков {len(beacons)}, белтов {len(belts)}, помп {len(pumps)}")
    print(f"  без иконки: {len(no_icon)}, без русского имени: {len(ru_missing)} {ru_missing[:8]}")
    print(f"  предупреждений: {len(warnings)} {warnings[:5]}")
    if not build_atlas or not ICONS.is_dir():
        return 0
    # атлас иконок — отдельным процессом без -I: ему нужен Pillow из пользовательских пакетов
    import subprocess
    if subprocess.call([sys.executable, str(ROOT / "importer" / "build_atlas.py")]) != 0:
        print("  атлас иконок не собран (нужен Pillow: pip install pillow) — интерфейс возьмёт отдельные PNG")
    return 0


if __name__ == "__main__":
    sys.exit(main())
