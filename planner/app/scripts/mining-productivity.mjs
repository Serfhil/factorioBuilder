// node scripts/mining-productivity.mjs — при запущенном npm run dev.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (localStorage.getItem("test.mining")) return;
    localStorage.clear();
    localStorage.setItem("test.mining", "1");
    localStorage.setItem("se-planner.help.seen", "1");
    localStorage.setItem("se-planner.plan.v1", JSON.stringify({
      version: 3, name: "Продуктивность добычи", raw: [],
      targets: [{ id: "T", item: "iron-ore", rate: 1, settings: {} }],
      rows: [{ id: "R", recipe: "mine:iron-ore", owner: "T", custom: {
        machine: "electric-mining-drill", modules: [], beacon: { name: null, count: 1, modules: [] },
      } }],
    }));
  });
  await page.goto(process.env.PLANNER_URL ?? "http://localhost:5173/");
  const metric = page.locator(".row-card .metric-value").first();
  await metric.waitFor();
  // Временный индикатор разницы исчезает после перезагрузки.
  const machineCount = () => metric.evaluate(node => {
    const copy = node.cloneNode(true);
    copy.querySelector(".delta")?.remove();
    return copy.textContent;
  });
  const original = await machineCount();
  const field = page.getByRole("spinbutton", { name: "Продуктивность буров, %", exact: true });
  await page.getByTitle("Шаблон настроек для новых фабрик").click();
  await field.fill("25");
  await page.keyboard.press("Escape");
  assert.equal(await machineCount(), original);
  await page.getByTitle("Настройки активной фабрики").click();
  assert.equal(await field.inputValue(), "0");
  await field.fill("100");
  await page.keyboard.press("Escape");
  const boosted = await machineCount();
  assert.notEqual(boosted, original);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("se-planner.prefs.v1")).defaults.miningProductivity), .25);
  await page.reload();
  await metric.waitFor();
  assert.equal(await machineCount(), boosted);

  // Фабрика может явно сбросить бонус до нуля.
  await page.getByTitle("Настройки активной фабрики").click();
  assert.equal(await field.inputValue(), "100");
  await field.fill("0");
  await page.keyboard.press("Escape");
  assert.equal(await machineCount(), original);
  await page.getByTitle("Настройки активной фабрики").click();
  await field.fill("100");
  assert.equal(await field.inputValue(), "100");
  await page.keyboard.press("Escape");
  assert.equal(await machineCount(), boosted);
  assert.deepEqual(errors, []);
  await page.close();
  await context.close();
  console.log("Проверено: продуктивность исследований, личная конфигурация бура, сохранение, независимость от глобального шаблона.");
} finally {
  await browser.close();
}
