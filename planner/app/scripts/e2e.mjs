// Сквозная проверка интерфейса в локальном Edge/Chrome (нужен запущенный `npm run dev`).
//   node scripts/e2e.mjs [папка-для-скриншотов]
import { chromium } from "playwright-core";

const out = process.argv[2] ?? ".";
const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
const errors = [];
const newPage = async (init) => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.addInitScript(() => localStorage.setItem("se-planner.help.seen", "1"));
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("dialog", (d) => { if (d.type() !== "prompt") void d.accept(); }); // подтверждения удаления; ввод — в самом шаге
  page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
  await page.goto(process.env.PLANNER_URL ?? "http://localhost:5173/");
  await page.waitForSelector(".header", { timeout: 20000 });
  return page;
};
const step = async (name, fn) => {
  try { const r = await fn(); console.log("✓", name, r ?? ""); } catch (e) { console.log("✗", name, "—", e.message.split("\n")[0]); errors.push(name); }
};
const expectText = async (loc, re) => {
  const t = await loc.textContent({ timeout: 3000 });
  if (!re.test(t ?? "")) throw new Error(`ожидалось ${re}, получено «${t}»`);
  return "";
};

const page = await newPage();

await step("цель через поиск (единственный рецепт выбирается сам)", async () => {
  await page.click("text=+ Добавить цель");
  await page.fill(".search", "se-astronomic-science-pack-1");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".row-card", { timeout: 5000 });
});

await step("подписи «Машин» и «Выпуск» на строке", async () => {
  await expectText(page.locator(".row-card .metric").first(), /Машин/);
  await expectText(page.locator(".row-card .metric").nth(1), /Выпуск/);
});

await step("меню модулей в настройках фабрики целиком на экране, без прокрутки", async () => {
  await page.click(".factory-actions >> text=Фабрика");
  await page.locator(".modal .settings .set-row").nth(1).locator(".slot").first().click();
  const pop = page.locator(".popover");
  const box = await pop.boundingBox();
  const vp = page.viewportSize();
  if (!box || box.width < 250 || box.x < 0 || box.y < 0 || box.x + box.width > vp.width || box.y + box.height > vp.height) throw new Error("меню вне экрана или узкое: " + JSON.stringify(box));
  const scroll = await pop.evaluate((e) => [e.scrollHeight > e.clientHeight, e.scrollWidth > e.clientWidth]);
  if (scroll[0] || scroll[1]) throw new Error("у меню полосы прокрутки");
  const asideScroll = await page.locator("aside.panel").first().evaluate((e) => e.scrollHeight > e.clientHeight);
  if (asideScroll) throw new Error("панель целей получила прокрутку");
  return `(${Math.round(box.width)}×${Math.round(box.height)})`;
});

await step("строка использует модуль скорости из настроек фабрики", async () => {
  await page.locator(".popover .slot:has([data-icon$='/speed-module-3'])").first().click();
  await page.keyboard.press("Escape");
  for (const card of await page.locator(".row-card").all()) {
    if (!(await card.locator(".row-body").count())) await card.locator(".row-config-toggle").click();
  }
  const n = await page.locator(".row-card .row-config-summary .mini-slots .icon").count();
  if (!n) throw new Error("модули не появились в строке");
  if (await page.locator(".badge.custom").count()) throw new Error("строка стала «своей» без правки");
  return `(${n} модулей в строке)`;
});

await step("автонастройка: раскрыть ресурс и применить", async () => {
  await page.click("text=⚡ Автонастройка");
  await page.waitForSelector(".ab-grid");
  for (let i = 0; i < 2; i++) {
    const res = page.locator(".ab-section").first().locator(".ab-item:not(:disabled)").first();
    if (!(await res.count())) break;
    await res.click();
    if (await page.locator(".ab-ask").count()) await page.locator(".recipe-opt").first().click();
  }
  const btn = page.locator(".modal-foot .btn.primary");
  const label = await btn.textContent();
  await btn.click();
  return `(${label})`;
});

await step("правка строки делает её «своей», ↺ возвращает", async () => {
  const card = page.locator(".row-card").first();
  if (!(await card.locator(".row-body").count())) await card.locator(".row-config-toggle").click();
  await card.locator(".row-body .beacon-line .slot").nth(1).click();
  await card.locator(".badge.custom").waitFor({ timeout: 2000 });
});
await step("кнопка ↺ как в фабрике", async () => {
  const card = page.locator(".row-card").first();
  if (!(await card.locator(".row-body").count())) await card.locator(".row-config-toggle").click();
  await card.locator(".row-body .beacon-line .slot").nth(2).click();
  await card.locator("text=↺ как в фабрике").click();
  if (await card.locator("text=↺ как в фабрике").count()) throw new Error("не сбросилось");
});

await step("кратность: по умолчанию — не больше конвейера на ряд; перегруз — предупреждение", async () => {
  const card = page.locator(".row-card").first();
  await card.locator("text=▦ ряды").click();
  await page.locator(".lanes-belts").waitFor({ timeout: 3000 });
  const vals = await page.locator(".lanes-belt b").allTextContents();
  const worst = Math.max(...vals.map((v) => (v.startsWith("<") ? 0.001 : parseFloat(v.replace(",", ".")))));
  if (!(worst <= 1)) throw new Error("по умолчанию на ряд больше конвейера: " + vals.join(" "));
  await page.keyboard.press("Escape");
  return `(макс. ${worst} к. на ряд)`;
});

await step("кратность: 3 ряда", async () => {
  const card = page.locator(".row-card").first();
  await card.locator("text=▦ ряды").click();
  await page.locator(".lanes .num").first().fill("3");
  await page.locator(".lanes input[type=range]").fill("3");
  await expectText(card.locator(".metric").first(), /3 ряда ×/);
  await page.locator(".lanes >> text=Готово").click();
  return await card.locator(".metric").first().textContent();
});

await step("★ и ⊘ в выборе рецепта", async () => {
  await page.locator(".row-card .row-flows .chip").first().click();
  await page.waitForSelector(".recipe-opt");
  const before = await page.locator(".modal .recipe-opt").count();
  await page.locator(".modal .recipe-opt").first().locator("text=⊘").click();
  await page.locator(".modal >> text=Скрытые вами").waitFor({ timeout: 2000 });
  const restore = page.locator(".modal .recipe-opt.is-hidden").first().locator("text=↺");
  if (!(await restore.isVisible())) await page.click(".modal >> text=Скрытые вами");
  await restore.click();
  await page.keyboard.press("Escape");
  return `(вариантов было ${before})`;
});

await step("единицы: в секунду, в минуту, конвейеры", async () => {
  await page.click(".seg button:has-text('В секунду')");
  if (!/\/с/.test(await page.locator(".row-flows").first().textContent())) throw new Error("нет /с");
  await page.click(".seg button:has-text('Конвейеры')");
  const txt = await page.locator(".row-flows").first().textContent();
  if (!/к\./.test(txt) && !/п\./.test(txt)) throw new Error("нет единиц к./п.: " + txt);
  await page.click(".seg button:has-text('В минуту')");
});

await step("предпочтительный конвейер — в настройках фабрики, режим «Конвейеры» его берёт", async () => {
  await page.click(".seg button:has-text('Конвейеры')");
  await page.getByTitle("Настройки активной фабрики").click();
  await page.locator(".transport .slot").first().click(); // жёлтый конвейер
  await page.keyboard.press("Escape");
  const title = await page.locator(".seg button:has-text('Конвейеры')").getAttribute("title");
  if (!/15\/с/.test(title ?? "")) throw new Error("режим не взял выбранный конвейер: " + title);
  await page.click(".seg button:has-text('В минуту')");
  return "";
});

await step("отмена и повтор", async () => {
  await page.evaluate(() => (document.activeElement)?.blur());
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+y");
});

await step("возврат воды в том же рецепте (1000 → 990) — не цикл, в ввозе только нетто", async () => {
  await page.click("text=+ Добавить цель");
  await page.fill(".search", "se-pressure-containment-data");
  await page.keyboard.press("Enter");
  if (await page.locator(".modal .recipe-opt").count()) await page.locator(".modal .recipe-opt").first().click();
  await page.locator(".block .line:has([data-icon$='/se-space-water'])").first().waitFor({ timeout: 3000 });
  if (await page.locator(".block:has-text('Циклы') .line:has([data-icon$='/se-space-water'])").count()) throw new Error("вода попала в «Циклы»");
  return await page.locator(".block .line:has([data-icon$='/se-space-water'])").first().textContent();
});

await step("значки в итогах одной ширины (бейдж ↻ не раздвигает)", async () => {
  const w = await page.locator(".summary .line .chip").evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().width)))]);
  if (w.length !== 1) throw new Error("ширины: " + w.join(", "));
  return `(${w[0]} px)`;
});

await step("проверка баланса", async () => expectText(page.locator(".check"), /сошёлся точно/));

await step("изменение глобального шаблона сохраняет оборудование активной фабрики", async () => {
  const rows = page.locator(".row-card");
  const before = await rows.allTextContents();
  await page.getByTitle("Шаблон настроек для новых фабрик").click();
  await page.locator(".modal .settings .set-row").nth(1).locator(".slot").first().click();
  await page.locator(".popover .slot:has([data-icon$='/efficiency-module-3'])").first().click();
  await page.keyboard.press("Escape");
  if (JSON.stringify(before) !== JSON.stringify(await rows.allTextContents())) throw new Error("Изменилась фабрика");
});

await step("удаление цели удаляет её строки", async () => {
  const before = await page.locator(".row-card").count();
  await page.locator(".target").last().locator(".target-top .btn.danger").click();
  const after = await page.locator(".row-card").count();
  if (after >= before) throw new Error(`строк было ${before}, стало ${after}`);
  return `(${before} → ${after})`;
});
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/02-plan.png`, fullPage: true });
console.log("строк:", await page.locator(".row-card").count(), "| циклов:", await page.locator(".block:has-text('Циклы') .line").count());

await step("фабрики: новая фабрика пустая, переключение возвращает цели, всё переживает перезагрузку", async () => {
  const name0 = await page.locator(".plan-name").inputValue();
  const targets0 = await page.locator(".target").count();
  await page.click(".pack-add");
  if (await page.locator(".target").count() !== 0) throw new Error("новый пак не пустой");
  await page.fill(".plan-name", "Второй пак");
  await page.click("text=+ Добавить цель");
  await page.fill(".search", "iron-gear-wheel");
  await page.keyboard.press("Enter");
  if (await page.locator(".modal .recipe-opt").count()) await page.locator(".modal .recipe-opt").first().click();
  await page.locator(".target").first().waitFor();
  await page.locator(".pack-tab .pack-main", { hasText: name0 }).click();
  if (await page.locator(".target").count() !== targets0) throw new Error("первый пак изменился");
  await page.reload();
  await page.waitForSelector(".header");
  const tabs = await page.locator(".pack-tab").count();
  if (tabs !== 2) throw new Error("вкладок после перезагрузки: " + tabs);
  await page.locator(".pack-tab .pack-main", { hasText: "Второй пак" }).click();
  const t = await page.locator(".target").count();
  if (t !== 1) throw new Error("целей во втором паке: " + t);
  await page.screenshot({ path: `${out}/03-packs.png` });
  return `(вкладок ${tabs})`;
});

await step("подцель: выделение строки, темп считается сам, потоки и общий ресурс", async () => {
  await page.click(".pack-add");
  await page.fill(".plan-name", "Подцели");
  await page.click("text=+ Добавить цель");
  await page.fill(".search", "engine-unit");
  await page.keyboard.press("Enter");
  if (await page.locator(".modal .recipe-opt").count()) await page.locator(".modal .recipe-opt").first().click();
  await page.locator(".target").first().waitFor();
  // шестерни для двигателя — строка, которую выделим
  await page.locator(".row-card .flow-group .chip:has([data-icon$='/iron-gear-wheel'])").first().click();
  if (await page.locator(".modal .recipe-opt").count()) await page.locator(".modal .recipe-opt").first().click();
  const gear = page.locator(".row-card:has(.row-recipe > [data-icon='item/iron-gear-wheel'])");
  await gear.waitFor();
  await gear.locator("text=⇲ подцель").click();
  const sub = page.locator(".target.sub");
  await sub.waitFor({ timeout: 3000 });
  const rate = (await sub.locator(".sub-rate").textContent()) ?? "";
  if (!/\d/.test(rate)) throw new Error("нет темпа подцели: " + rate);
  await page.locator(".block-summary").getByText("Продукция и получатели", { exact: true }).waitFor();
  await page.locator(".block-breadcrumbs").getByText("Вся фабрика", { exact: true }).click();
  await page.locator(".subgoal-card .block-preview:has-text('Отдаёт') .line-num").waitFor();
  // шаблон: сохранить подцель и вставить в другую цель
  page.once("dialog", (d) => d.accept("Шестерни (шаблон)"));
  await sub.locator(".caret-btn").click();
  await sub.locator("text=💾 В шаблоны").click();
  // граф: подцель видна узлом
  await page.click("h2 .seg button:has-text('Граф')");
  await page.locator(".gnode.group.sub").first().waitFor({ timeout: 3000 });
  // весь экран: открывается поверх, перетаскивание двигает граф, Esc закрывает
  await page.click("text=⛶ На весь экран");
  const g = page.locator(".graph-full .graph");
  const before = await g.getAttribute("style");
  await page.mouse.move(700, 500); await page.mouse.down(); await page.mouse.move(500, 400, { steps: 6 }); await page.mouse.up();
  if ((await g.getAttribute("style")) === before) throw new Error("граф не сдвинулся");
  await page.keyboard.press("Escape");
  if (await page.locator(".graph-full").count()) throw new Error("весь экран не закрылся");
  await page.click("h2 .seg button:has-text('Строки')");
  // ⤺ возвращает строки в цель, подцель исчезает
  await sub.locator(".btn.danger").click();
  if (await page.locator(".target.sub").count()) throw new Error("подцель не убралась");
  if (!(await page.locator(".row-card:has(.row-recipe > [data-icon='item/iron-gear-wheel'])").count())) throw new Error("строка потерялась");
  // вставка шаблона возвращает подцель: строка шестерён уже есть, поэтому подцель появится пустой — проверяем саму вставку
  await page.locator(".target:not(.sub)").first().locator("text=📋 Из шаблона").click();
  await page.locator(".template-main").first().click();
  await page.locator(".target.sub").first().waitFor({ timeout: 3000 });
  return `(темп ${rate.trim()})`;
});

// миграция плана 0.1
const old = {
  version: 1, name: "старый", raw: [], unit: { time: "h", belt: null }, machineDefaults: {},
  targets: [{ id: "t1", item: "electronic-circuit", rate: 1 }],
  rows: [{ id: "r1", recipe: "electronic-circuit", machine: "assembling-machine-2", modules: [null, null], beacon: { name: null, count: 1, modules: [] } }],
};
const p2 = await newPage(`localStorage.setItem("se-planner.plan.v1", ${JSON.stringify(JSON.stringify(old))})`);
await step("миграция плана 0.1 → 0.2", async () => {
  await p2.waitForSelector(".row-card");
  const t = await p2.locator(".plan-name").inputValue();
  if (t !== "старый") throw new Error("имя: " + t);
});

console.log(errors.length ? "ОШИБКИ:\n" + errors.join("\n") : "ошибок в консоли нет");
await browser.close();
process.exit(errors.length ? 1 : 0);
