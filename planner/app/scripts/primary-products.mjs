// Проверка выбора основного продукта в Edge/Chrome при запущенном npm run dev.
// node scripts/primary-products.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "msedge" }).catch(() => chromium.launch({ channel: "chrome" }));
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Изолированный контекст: пользовательские фабрики не затрагиваются.
  await page.addInitScript(() => {
    if (localStorage.getItem("test.primary.initialized")) return;
    localStorage.clear();
    localStorage.setItem("test.primary.initialized", "1");
    localStorage.setItem("se-planner.help.seen", "1");
    localStorage.setItem("se-planner.plan.v1", JSON.stringify({
      version: 3, name: "Проверка основных продуктов", raw: [],
      targets: [
        { id: "t1", item: "uranium-238", rate: 100, settings: {} },
        { id: "t2", item: "uranium-235", rate: 1, settings: {} },
      ],
      rows: [{ id: "r1", recipe: "uranium-processing", owner: "t1", custom: null }],
    }));
  });
  await page.goto("http://localhost:5173/");
  const card = page.locator(".row-card");
  const select = card.getByRole("combobox", { name: "Основной продукт" });
  await card.waitFor();
  assert.equal(await select.count(), 0);
  await card.getByRole("button", { name: "Настройки строки", exact: true }).click();
  await select.waitFor();
  const saved = () => page.evaluate(() => {
    const project = JSON.parse(localStorage.getItem("se-planner.project.v1"));
    return project.packs.find((p) => p.id === project.active).plan;
  });
  await select.selectOption("uranium-238");
  assert.equal((await saved()).rows[0].mainProduct, "uranium-238");
  assert.ok(!(await saved()).raw.includes("uranium-238"));
  assert.equal(await card.locator(".row-recipe > .icon").getAttribute("data-icon"), "item/uranium-238");
  assert.equal(await card.locator(".primary-product").count(), 1);
  assert.equal(await card.locator(".primary-product .icon").getAttribute("data-icon"), "item/uranium-238");
  const primaryColor = await card.locator(".primary-product").evaluate((e) => getComputedStyle(e).backgroundColor);
  const secondaryColor = await card.locator(".chip.out:not(.primary-product)").evaluate((e) => getComputedStyle(e).backgroundColor);
  assert.notEqual(primaryColor, secondaryColor);
  // Без разрешения ввоза оба изотопа производятся внутри фабрики.
  assert.equal(await page.locator("aside.panel").last().locator(".chip:has([data-icon='item/uranium-235'])").count(), 0);
  assert.match(await card.locator(".metric").first().textContent(), /1715/);
  assert.equal(await page.locator(".row-card .recipe-name").count(), 0);

  // Выбор сохраняется при отмене/повторе, перезагрузке и экспорте.
  await select.selectOption("uranium-235");
  assert.match(await card.locator(".metric").first().textContent(), /1715/);
  await select.blur();
  await page.keyboard.press("Control+z");
  assert.equal(await select.inputValue(), "uranium-238");
  await page.keyboard.press("Control+y");
  assert.equal(await select.inputValue(), "uranium-235");
  assert.equal(await card.locator(".primary-product .icon").getAttribute("data-icon"), "item/uranium-235");
  const import235 = card.locator(".row-import-rule:has([data-icon='item/uranium-235']) input");
  assert.equal(await import235.isChecked(), false);
  await import235.check();
  assert.ok((await saved()).raw.includes("uranium-235"));
  assert.match(await card.locator(".metric").first().textContent(), /1209/);
  assert.equal(await page.locator("aside.panel").last().locator(".chip:has([data-icon='item/uranium-235'])").count(), 1);
  // Смена подсветки не сбрасывает разрешение ввоза.
  await select.selectOption("uranium-238");
  assert.equal(await import235.isChecked(), true);
  assert.match(await card.locator(".metric").first().textContent(), /1209/);
  await select.selectOption("uranium-235");
  await card.getByRole("button", { name: "Настройки строки", exact: true }).click();
  assert.equal(await select.count(), 0);
  assert.equal(await card.locator(".primary-product").count(), 1);
  await page.reload();
  await card.getByRole("button", { name: "Настройки строки", exact: true }).click();
  await select.waitFor();
  assert.equal(await select.inputValue(), "uranium-235");
  assert.equal(await import235.isChecked(), true);
  assert.equal(await card.locator(".row-recipe > .icon").getAttribute("data-icon"), "item/uranium-235");
  // Читаем экспортируемый Blob без системного диалога скачивания.
  await page.evaluate(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith("blob:")) {
        window.exportedPlan = fetch(this.href).then((res) => res.json());
      } else click.call(this);
    };
  });
  await page.getByRole("button", { name: "Экспорт", exact: true }).click();
  const exported = await page.evaluate(() => window.exportedPlan);
  assert.equal(exported.rows[0].mainProduct, "uranium-235");
  assert.ok(exported.raw.includes("uranium-235"));

  // Импорт также сохраняет отдельное правило ввоза.
  await page.locator("header input[type='file']").setInputFiles({
    name: "factory.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(exported)),
  });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("se-planner.project.v1")).packs.length === 2);
  if (!(await select.count())) await card.getByRole("button", { name: "Настройки строки", exact: true }).click();
  assert.equal(await select.inputValue(), "uranium-235");
  assert.equal(await import235.isChecked(), true);
  await import235.uncheck();
  assert.match(await card.locator(".metric").first().textContent(), /1715/);
  assert.equal(await page.locator("aside.panel").last().locator(".chip:has([data-icon='item/uranium-235'])").count(), 0);

  // Возврат к прежнему автоматическому выбору доступен.
  await select.selectOption("");
  assert.equal((await saved()).rows[0].mainProduct, undefined);
  assert.deepEqual(errors, []);
  await page.close();
  await context.close();
  console.log("Проверено: независимая подсветка продукта, разрешение/отмена ввоза, загрузка машин, отмена/повтор, сохранение, экспорт/импорт и возврат к авто.");
} finally {
  await browser.close();
}
