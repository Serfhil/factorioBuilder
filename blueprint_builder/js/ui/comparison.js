"use strict";

// Both sources use the same Factorio 0 + Base64(zlib(JSON)) format.
async function decodeComparisonBlueprint(value) {
  if (!value.startsWith("0")) throw Error("Нужна строка чертежа Factorio, начинающаяся с 0.");
  if (value.length > 16 * 1024 * 1024) throw Error("Строка чертежа превышает 16 МБ.");
  let document;
  try {
    const binary = atob(value.slice(1));
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 64 * 1024 * 1024) {
        await reader.cancel();
        throw new RangeError();
      }
      chunks.push(part.value);
    }
    document = JSON.parse(await new Blob(chunks).text());
  } catch (error) {
    if (error instanceof RangeError) throw Error("Распакованный чертёж превышает 64 МБ.");
    throw Error("Не удалось прочитать чертёж. Скопируйте строку целиком из Factorio.");
  }
  const bp = document?.blueprint;
  if (!bp || document.blueprint_book || bp.item !== "blueprint")
    throw Error("Выберите один чертёж. Книги и планировщики не поддерживаются.");
  const entities = bp.entities ?? [], tiles = bp.tiles ?? [];
  if (!Array.isArray(entities) || !Array.isArray(tiles) || !(entities.length || tiles.length))
    throw Error("В чертеже нет объектов или тайлов.");
  const names = new Map(), recipes = new Map();
  for (const items of [entities, tiles]) {
    for (const item of items) {
      if (typeof item?.name !== "string" || !item.name ||
          !Number.isFinite(item.position?.x) || !Number.isFinite(item.position?.y))
        throw Error("Проверьте имена и координаты объектов в чертеже.");
      if (items === tiles) continue;
      names.set(item.name, (names.get(item.name) || 0) + 1);
      const recipe = typeof item.recipe === "string" ? item.recipe : item.recipe?.name;
      if (typeof recipe === "string") recipes.set(recipe, (recipes.get(recipe) || 0) + 1);
    }
  }
  const sorted = map => Object.fromEntries([...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return {
    document,
    summary: { label: bp.label ?? null, version: bp.version, entityCount: entities.length, tileCount: tiles.length,
      entitiesByName: sorted(names), machinesByRecipe: sorted(recipes) },
  };
}

async function comparisonFiles(snapshot, userString) {
  const pretty = value => JSON.stringify(value, null, 2) + "\n";
  const builder = await decodeComparisonBlueprint(snapshot.value);
  const user = await decodeComparisonBlueprint(userString);
  const project = JSON.parse(snapshot.project);
  const { summary: diff, lines } = analyzeBlueprintPair(builder, user);
  const focus = project.plan.recipes.find(row => row.recipe === snapshot.view.recipe);
  const index = {
    format: "factorio-comparison", version: 2, createdAt: new Date().toISOString(),
    view: snapshot.view, project: "blueprint-project.json", plan: "plan.json",
    context: {
      surface: project.plan.surface ?? null, research: project.settings.research ?? "auto",
      targets: (project.plan.targets ?? []).map(({product, item, rate, unit, parent}) => ({product: product ?? item, rate, unit, parent})),
      recipe: focus && { name: focus.recipe, machine: focus.equipment?.machine,
        machines: focus.machines, rows: focus.lanes, fullRecipeFlowsPerSecond: focus.flows },
    },
    diff,
    builder: { source: "построитель", string: "builder.txt", blueprint: "builder.json", ...builder.summary },
    user: { source: "пользователь", string: "user.txt", blueprint: "user.json", ...user.summary },
  };
  // The index is written last so a partial folder is never mistaken for a ready pair.
  return {
    "builder.txt": snapshot.value, "user.txt": userString,
    "builder.json": pretty(builder.document), "user.json": pretty(user.document),
    "plan.json": pretty(project.plan), "blueprint-project.json": snapshot.project,
    "changes.jsonl": lines,
    "comparison.json": pretty(index),
  };
}

async function writeComparisonFolder(parent, files) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
  const name = stamp + "Z_" + crypto.randomUUID();
  const dir = await parent.getDirectoryHandle(name, { create: true });
  for (const [file, data] of Object.entries(files)) {
    const handle = await dir.getFileHandle(file, { create: true });
    const stream = await handle.createWritable();
    try {
      await stream.write(data);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
  }
  return parent.name + "/" + name;
}

function installComparison(capture) {
  const el = id => document.getElementById(id);
  const dialog = el("compareDialog"), form = el("comparisonForm"), status = el("comparisonStatus");
  const input = el("userString"), source = el("builderString");
  const save = el("saveComparison"), copy = el("copyBuilder"), close = el("closeComparison");
  let snapshot, generation = 0, saving = false, local = false;
  const notify = (message, error = false) => {
    status.classList.toggle("error", error);
    status.textContent = message;
  };
  const endpoint = new URL("./comparisons", location.href);
  async function hasLocalServer() {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return false;
    try {
      const response = await fetch(endpoint, { cache: "no-store" });
      return response.ok && (await response.json()).storage === "output/comparisons";
    } catch { return false; }
  }
  el("compare").onclick = async () => {
    const token = ++generation;
    form.reset();
    source.value = "";
    input.value = "";
    el("comparisonView").textContent = "";
    save.disabled = copy.disabled = true;
    dialog.showModal();
    notify("Готовлю строку и проект…");
    try {
      const [current, available] = await Promise.all([capture(), hasLocalServer()]);
      if (generation !== token) return;
      snapshot = current;
      local = available;
      el("comparisonView").textContent = current.view.title + " · " + current.view.variant;
      el("comparisonHint").textContent = local
        ? "Проект, обе строки, расшифровки и список различий сохранятся в новой папке в output/comparisons/."
        : "Выберите папку при сохранении. В ней появится отдельная папка с проектом, планом, строками и расшифровками.";
      source.value = current.value;
      copy.disabled = false;
      save.disabled = !input.value.trim();
      notify("");
      input.focus();
    } catch (error) {
      if (generation === token) notify(error.message, true);
    }
  };
  close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => { generation++; snapshot = null; source.value = input.value = ""; };
  input.oninput = () => {
    save.disabled = !snapshot || !input.value.trim();
    if (snapshot) notify("");
  };
  copy.onclick = async () => {
    source.focus();
    source.select();
    try {
      await navigator.clipboard.writeText(source.value);
      notify("Строка скопирована.");
      input.focus();
    } catch { notify("Строка выделена. Нажмите Ctrl+C."); }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!snapshot || saving || save.disabled) return;
    const userString = input.value.trim();
    saving = save.disabled = copy.disabled = close.disabled = input.readOnly = true;
    notify("Проверяю чертежи…");
    try {
      if (!local && !window.showDirectoryPicker)
        throw Error("Для записи в папку откройте построитель через run.bat или в Chrome либо Edge.");
      const parent = local ? null : await window.showDirectoryPicker({ mode: "readwrite" });
      const files = await comparisonFiles(snapshot, userString);
      notify("Сохраняю сравнение…");
      let path;
      if (local) {
        const response = await fetch(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(files),
        });
        const result = await response.json();
        if (!response.ok || !result.path) throw Error(result.error || "Папка не создана. Проверьте запуск через run.bat.");
        path = result.path;
      } else {
        path = await writeComparisonFolder(parent, files);
      }
      const { diff } = JSON.parse(files["comparison.json"]);
      notify("Сохранено в " + path + "\nИзменений в changes.jsonl: " + diff.lines +
        (diff.warnings.length ? " · Проверьте предупреждения в comparison.json." : ""));
    } catch (error) {
      save.disabled = false;
      const reason = {
        AbortError: "Сохранение отменено.",
        NotAllowedError: "Нет разрешения на запись. Выберите доступную папку.",
        SecurityError: "Браузер запретил запись. Откройте построитель через run.bat.",
        QuotaExceededError: "Недостаточно места для записи сравнения.",
      }[error.name];
      notify(reason || error.message, true);
    } finally {
      saving = copy.disabled = close.disabled = input.readOnly = false;
    }
  };
}
