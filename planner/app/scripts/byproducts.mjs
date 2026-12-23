// node scripts/byproducts.mjs — при запущенном npm run dev.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "msedge" }).catch(() => chromium.launch({ channel: "chrome" }));
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (localStorage.getItem("test.byproducts")) return;
    localStorage.clear();
    localStorage.setItem("test.byproducts", "1");
    localStorage.setItem("se-planner.help.seen", "1");
    localStorage.setItem("se-planner.plan.v1", JSON.stringify({
      version: 3, name: "Камень из витамеланжа", raw: ["water", "se-vitamelange"],
      targets: [{ id: "T", item: "se-vitamelange-bloom", rate: 1, settings: {} }],
      rows: ["se-vitamelange-bloom", "se-vitamelange-nugget", "sand"].map((recipe) => ({ id: recipe, recipe, owner: "T", custom: null })),
    }));
  });
  await page.goto("http://localhost:5173/");
  const card = page.locator(".row-card:has(.row-recipe > [data-icon='item/se-vitamelange-nugget'])");
  await card.getByRole("button", { name: "Настройки строки", exact: true }).click();
  const stone = card.locator(".row-import-rule:has([data-icon='item/stone']) input");
  const importedStone = page.locator(".summary .chip:has([data-icon='item/stone'])");
  const saved = () => page.evaluate(() => {
    const p = JSON.parse(localStorage.getItem("se-planner.project.v1"));
    return p.packs.find((x) => x.id === p.active).plan;
  });
  assert.equal(await stone.isChecked(), true);
  assert.ok(!(await saved()).raw.includes("stone"));
  assert.equal(await importedStone.count(), 1);
  const machines = await card.locator(".metric").first().textContent();
  await stone.uncheck();
  assert.ok((await saved()).produce.includes("stone"));
  assert.equal(await importedStone.count(), 0);
  assert.notEqual(await card.locator(".metric").first().textContent(), machines);
  await page.reload();
  await card.getByRole("button", { name: "Настройки строки", exact: true }).click();
  assert.equal(await stone.isChecked(), false);
  await stone.check();
  assert.ok(!(await saved()).produce.includes("stone"));
  assert.equal(await importedStone.count(), 1);
  assert.equal(await card.locator(".metric").first().textContent(), machines);
  assert.deepEqual(errors, []);
  await page.close();
  await context.close();
  console.log("Проверено: автоматический довоз побочного камня, запрет ввоза, сохранение запрета и восстановление загрузки витамеланжа.");
} finally {
  await browser.close();
}
