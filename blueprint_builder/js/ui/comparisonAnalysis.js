"use strict";

// Pure data analysis. Coordinates are entity centres, not bounding boxes.
// No rules of the layout generator are applied to the player's blueprint.
function analyzeBlueprintPair(builder, user) {
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const byPosition = (a, b) => a.y - b.y || a.x - b.x;
  const recipe = e => typeof e.recipe === "string" ? e.recipe : e.recipe?.name;
  const encode = JSON.stringify;
  const canonical = value => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
    return value;
  };
  const warnings = new Set();
  const left = builder.document.blueprint, right = user.document.blueprint;

  // Match translation only. Vote with comparable prototypes, limiting repetitive
  // groups (e.g. thousands of belts) to a few representative points.
  function anchors(items) {
    const groups = new Map();
    for (const item of items) {
      const key = encode([item.name, recipe(item)]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item.position);
    }
    for (const positions of groups.values()) positions.sort(byPosition);
    return groups;
  }
  function align() {
    const source = left.entities?.length && right.entities?.length ? "entities" : "tiles";
    const a = anchors(left[source] ?? []), b = anchors(right[source] ?? []);
    const votes = new Map();
    function vote(dx, dy) {
      const key = encode([dx, dy]);
      if (!votes.has(key)) votes.set(key, { dx, dy, votes: 0 });
      votes.get(key).votes++;
    }
    for (const [key, group] of a) {
      const other = b.get(key);
      if (!other) continue;
      if (group.length * other.length <= 64) {
        for (const p of group) for (const q of other) vote(p.x - q.x, p.y - q.y);
      } else {
        for (const fraction of [0, .25, .5, .75, 1]) {
          const p = group[Math.floor((group.length - 1) * fraction)];
          const q = other[Math.floor((other.length - 1) * fraction)];
          vote(p.x - q.x, p.y - q.y);
        }
      }
    }
    const tie = (p, q) => Math.abs(p.dx) + Math.abs(p.dy) - Math.abs(q.dx) - Math.abs(q.dy)
      || p.dy - q.dy || p.dx - q.dx;
    const candidates = [...votes.values()].sort((p, q) => q.votes - p.votes || tie(p, q)).slice(0, 12);
    if (!candidates.some(p => p.dx === 0 && p.dy === 0)) candidates.push({dx: 0, dy: 0});
    for (const offset of candidates) {
      offset.matches = 0;
      for (const [key, group] of a) {
        const other = b.get(key);
        if (!other) continue;
        // Sorted lists preserve their order under translation. Each point is counted once.
        let i = 0;
        for (const q of other) {
          const target = { x: q.x + offset.dx, y: q.y + offset.dy };
          while (i < group.length && byPosition(group[i], target) < 0) i++;
          if (i < group.length && byPosition(group[i], target) === 0) {
            offset.matches++;
            i++;
          }
        }
      }
    }
    candidates.sort((p, q) => q.matches - p.matches || tie(p, q));
    const { dx, dy, matches } = candidates[0];
    const counts = [left[source]?.length ?? 0, right[source]?.length ?? 0];
    if (!matches) warnings.add("Нет общих опорных объектов. Использованы исходные координаты.");
    else if (matches === 1 || 2 * matches < Math.max(...counts))
      warnings.add("Мало совпадений. Проверьте смещение и ориентацию перед разбором различий.");
    if (candidates[1]?.matches === matches) warnings.add("Несколько смещений дают одинаковое число совпадений.");
    return { source, addToUser: [dx, dy], matches, builderCount: counts[0], userCount: counts[1] };
  }

  const alignment = align();
  const changes = [];
  const counts = {};
  function record(kind, action, details) {
    counts[kind][action]++;
    if (action !== "unchanged") changes.push({ kind, action, ...details });
  }
  const emptyCounts = () => ({ unchanged: 0, changed: 0, added: 0, removed: 0 });
  function detail(entry) {
    const { name, direction = 0, quality = "normal" } = entry.props;
    return { index: entry.index, name, direction, recipe: recipe(entry.props), quality };
  }
  for (const kind of ["entities", "tiles"]) {
    counts[kind] = emptyCounts();
    const cells = new Map();
    for (const [side, bp, dx, dy] of [["builder", left, 0, 0], ["user", right, ...alignment.addToUser]]) {
      (bp[kind] ?? []).forEach((item, index) => {
        const { position, entity_number, ...fields } = item;
        const x = position.x + dx, y = position.y + dy, key = encode([x, y]);
        if (!cells.has(key)) cells.set(key, { x, y, builder: [], user: [] });
        if (fields.connections || fields.neighbours)
          warnings.add("Встроенные связи старого формата сравниваются как данные, включая номера объектов.");
        const props = canonical({ direction: 0, quality: "normal", ...fields });
        cells.get(key)[side].push({ index, props, signature: encode(props) });
      });
    }
    for (const cell of [...cells.values()].sort(byPosition)) {
      const at = [cell.x, cell.y];
      // A cell can contain more than one object. Cancel identical records first.
      const remaining = new Map();
      for (const item of cell.user) {
        if (!remaining.has(item.signature)) remaining.set(item.signature, []);
        remaining.get(item.signature).push(item);
      }
      const before = cell.builder.filter(item => {
        if (!remaining.get(item.signature)?.pop()) return true;
        counts[kind].unchanged++;
        return false;
      });
      const after = [...remaining.values()].flat();
      if (before.length === 1 && after.length === 1) {
        const a = before[0], b = after[0];
        const keys = new Set([...Object.keys(a.props), ...Object.keys(b.props)]);
        const fields = [...keys].filter(k => encode(a.props[k]) !== encode(b.props[k])).sort();
        record(kind, "changed", { at, builder: detail(a), user: detail(b), fields });
      } else {
        for (const item of before) record(kind, "removed", { at, builder: detail(item) });
        for (const item of after) record(kind, "added", { at, user: detail(item) });
      }
    }
  }

  // Factorio 2.x wires use local entity numbers. Compare undirected endpoints
  // in the common coordinate system, retaining connector identifiers.
  function wires(bp, [dx, dy]) {
    const ids = new Map();
    for (const e of bp.entities ?? []) {
      if (ids.has(e.entity_number)) ids.set(e.entity_number, null);
      else ids.set(e.entity_number, [e.position.x + dx, e.position.y + dy, e.name]);
    }
    const result = new Map();
    if (!Array.isArray(bp.wires ?? [])) warnings.add("Неизвестный формат проводов.");
    else for (const w of bp.wires ?? []) {
      if (!Array.isArray(w) || w.length !== 4 || !ids.get(w[0]) || !ids.get(w[2])) {
        warnings.add("Есть провода без однозначных концов. Проверьте исходные JSON.");
        continue;
      }
      const key = encode([[...ids.get(w[0]), w[1]], [...ids.get(w[2]), w[3]]].sort((a,b) => compare(encode(a), encode(b))));
      result.set(key, (result.get(key) ?? 0) + 1);
    }
    return result;
  }
  counts.wires = emptyCounts();
  const a = wires(left, [0, 0]), b = wires(right, alignment.addToUser);
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const n = a.get(key) ?? 0, m = b.get(key) ?? 0;
    counts.wires.unchanged += Math.min(n, m);
    for (let j = 0; j < Math.abs(n - m); j++)
      record("wires", n > m ? "removed" : "added", { endpoints: JSON.parse(key) });
  }

  function delta(field) {
    const a = builder.summary[field], b = user.summary[field];
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return Object.fromEntries(keys.map(k => [k, (Object.hasOwn(b,k) ? b[k] : 0) - (Object.hasOwn(a,k) ? a[k] : 0)])
      .filter(([, difference]) => difference));
  }
  return {
    summary: {
      file: "changes.jsonl", lines: changes.length,
      basis: "user − builder. Координаты в системе построителя. К user прибавлено addToUser. Повороты и отражения не компенсируются.",
      references: "index — индекс с нуля в blueprint[kind] соответствующего JSON. Конец провода — [x,y,name,connector].",
      scope: "Сравниваются объекты, тайлы и провода. Служебные поля самого чертежа и производительность не оцениваются.",
      alignment, counts, deltaByName: delta("entitiesByName"), deltaByRecipe: delta("machinesByRecipe"),
      warnings: [...warnings],
    },
    lines: changes.map(change => encode(change) + "\n").join(""),
  };
}

if (typeof module !== "undefined") module.exports = { analyzeBlueprintPair };
