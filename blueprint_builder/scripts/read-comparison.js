"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { analyzeBlueprintPair } = require("../js/ui/comparisonAnalysis");

function readComparison(folder, args = []) {
  const json = file => JSON.parse(fs.readFileSync(path.join(folder, file), "utf8"));
  const meta = json("comparison.json");
  if (meta.format !== "factorio-comparison" || ![1, 2].includes(meta.version))
    throw Error("Неизвестный формат сравнения.");
  const sides = ["builder", "user"];
  const cache = {};
  // Only read the fixed local filenames. Paths inside a saved manifest are data.
  function doc(side) {
    return cache[side] ??= json(side + ".json");
  }
  let lines;
  if (meta.version === 1) {
    const [a,b] = sides.map(side => ({document: doc(side), summary: meta[side]}));
    const analysis = analyzeBlueprintPair(a,b);
    meta.diff = analysis.summary;
    lines = analysis.lines;
  }
  if (!args.length) return meta;
  const options = { skip: 0, limit: 30 };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--changes") options.changes = true;
    else if (arg === "--near") {
      const [x,y,r] = [Number(args[++i]), Number(args[++i]), Number(args[++i])];
      if (![x,y,r].every(Number.isFinite) || r < 0) throw Error("Формат: --near X Y радиус");
      options.near = { x, y, r };
    } else if (arg === "--name" && args[i+1]) options.name = args[++i];
    else if (arg === "--limit" || arg === "--skip") {
      const n = Number(args[++i]);
      if (!Number.isSafeInteger(n) || n < 0 || (arg === "--limit" && (n < 1 || n > 200)))
        throw Error("Задайте --skip от 0 и --limit от 1 до 200.");
      options[arg.slice(2)] = n;
    } else throw Error("Неизвестный параметр: " + arg);
  }
  const { near, name, skip, limit } = options;
  function matches([x,y], prototype) {
    return (!name || name === prototype) && (!near || (Math.abs(x-near.x) <= near.r && Math.abs(y-near.y) <= near.r));
  }
  const records = [];
  let total = 0;
  function take() {
    total++;
    return total > skip && total <= skip + limit;
  }
  function entry(side, kind, index, item) {
    const [dx,dy] = side === "user" ? meta.diff.alignment.addToUser : [0,0];
    const at = [item.position.x + dx, item.position.y + dy];
    return { side, kind, index, at, original: item };
  }
  if (options.changes || (!near && !name)) {
    lines ??= fs.readFileSync(path.join(folder, "changes.jsonl"), "utf8");
    for (const line of lines.split("\n")) {
      if (!line) continue;
      const change = JSON.parse(line);
      const include = change.kind === "wires"
        ? change.endpoints.some(([x,y,n]) => matches([x,y], n))
        : sides.some(side => change[side] && matches(change.at, change[side].name));
      if (include && take()) records.push(change);
    }
  } else {
    // Interleave the two layouts spatially, so a page can show both sides.
    const hits = [];
    for (const side of sides) {
      const bp = doc(side).blueprint;
      for (const kind of ["entities", "tiles"]) {
        (bp[kind] ?? []).forEach((item,index) => {
          const row = entry(side, kind, index, item);
          if (matches(row.at, item.name)) hits.push(row);
        });
      }
    }
    hits.sort((a,b) => a.at[1]-b.at[1] || a.at[0]-b.at[0]);
    total = hits.length;
    records.push(...hits.slice(skip, skip+limit));
  }
  return { total, skip, nextSkip: total > skip+limit ? skip+limit : null,
    addToUser: meta.diff.alignment.addToUser, warnings: meta.diff.warnings, records };
}

if (require.main === module) {
  try {
    if (!process.argv[2]) throw Error("Укажите папку сравнения и при необходимости --changes, --near X Y R, --name, --skip, --limit.");
    console.log(JSON.stringify(readComparison(process.argv[2], process.argv.slice(3))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { readComparison };
