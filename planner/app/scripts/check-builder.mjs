import { chromium } from "playwright-core";
import { preview } from "vite";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
  const context = await browser.newContext();
  context.setDefaultTimeout(15000);
  const shot = async (tab, name) => {
    if (process.argv[2]) await tab.screenshot({path: process.argv[2] + "/" + name + ".png"});
  };
  const page = await context.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".modal-back").waitFor();
  await shot(page, "help");
  await page.keyboard.press("Escape");
  await shot(page, "empty");
  await page.getByText("+ Добавить цель", { exact: true }).click();
  await page.locator(".search").fill("iron-gear-wheel");
  await page.keyboard.press("Enter");
  await page.locator(".row-card").first().waitFor();
  async function downloadJson(button,tab=page) {
    const [download] = await Promise.all([tab.waitForEvent("download"), button.click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  const build = () => downloadJson(page.getByTitle("Скачать план с данными для сборки"));
  const save = () => downloadJson(page.getByTitle("Сохранить текущую фабрику в файл"));
  const settings = page.getByTitle("Настройки активной фабрики");
  const productivity = page.getByLabel("Продуктивность буров, %");
  const close = () => page.getByTitle("Закрыть (Esc)").click();
  const assembly = () => page.locator(".global-sections").getByText("Для сборки").click();
  const tabs = page.locator(".pack-main");
  assert.equal(await page.locator(".target-actions").getByText(/Настройки/).count(), 0);
  const original = await save();
  await page.getByTitle("Шаблон настроек для новых фабрик").click();
  await productivity.fill("25");
  await assembly();
  await page.getByLabel("Тип поверхности").selectOption("ground");
  await page.locator('[data-category="belt"] input:not(:checked)').first().check();
  await close();
  assert.deepEqual(await save(), original);
  await page.locator(".pack-add").click();
  const second = await save();
  assert.equal(second.settings.miningProductivity, .25);
  assert.equal(second.factory.buildSurface.kind, "ground");
  assert.ok(second.factory.buildDefaults.belt.length >= 2);
  await settings.click();
  await productivity.fill("50");
  await close();
  await page.getByTitle("Копия фабрики").click();
  assert.equal((await save()).settings.miningProductivity, .5);
  await settings.click();
  await productivity.fill("75");
  await close();
  await page.reload();
  await tabs.nth(1).click();
  assert.equal((await save()).settings.miningProductivity, .5);
  await tabs.first().click();
  assert.deepEqual(await save(), original);
  await settings.click();
  await assembly();
  await page.getByLabel("Тип поверхности").selectOption("ground");
  await page.getByLabel("Название поверхности").fill("Наувис");
  await shot(page, "settings");
  await close();
  const file = await build();
  assert.equal(file.surface.name, "Наувис");
  assert.equal(file.recipes[0].recipe, "iron-gear-wheel");
  await shot(page, "planner");
  const saved = await save();
  await page.locator('header input[type="file"]').setInputFiles({
    name: "factory.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)),
  });
  await tabs.nth(3).waitFor();
  assert.deepEqual(await build(), file);
  console.log("Проверены шаблон, независимость фабрик, копирование, перезагрузка, перенос и экспорт");
  const launch = page.getByRole("button", { name: /^Черт[её]жная/ });
  assert.equal(await launch.count(), 1);
  assert.equal((await launch.innerText()).trim(), "Чертежная");
  // Сценарная версия по-прежнему читает скачанный файл по прямой ссылке.
  const builder = await context.newPage();
  await builder.goto(new URL("blueprint-builder/visualizer.html", page.url()).href);
  await builder.locator("#file").setInputFiles({
    name: "factory-build.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)),
  });
  await builder.locator("#recipes button").first().waitFor();
  assert.equal(await builder.locator("#recipes button").count(), file.recipes.length);
  assert.equal(new URL(builder.url()).hash, "");
  await builder.waitForLoadState("networkidle");
  assert.match(await builder.locator("#recipes button").first().innerText(), /Железная шестерня/i);
  console.log("План загружен в построитель", await builder.locator("#recipes button").first().innerText());
  await shot(builder, "builder");
  assert.equal(await builder.locator("#engineName").textContent(), "Чертежная 1");
  const [v2] = await Promise.all([
    context.waitForEvent("page"),
    launch.click(),
  ]);
  await v2.locator("#recipes button").first().waitFor();
  assert.equal(new URL(v2.url()).hash, "");
  assert.equal(new URL(v2.url()).searchParams.get("engine"), "2");
  assert.equal(await v2.locator("#engineName").textContent(), "Чертежная 2");
  assert.equal(await v2.locator("#recipes button").count(), file.recipes.length);
  assert.equal(await v2.locator("#overview").getAttribute("aria-pressed"), "true");
  await v2.locator("#assemblyWork").waitFor({state:"hidden"});
  const exportString = async () => {
    await v2.locator("#export").click();
    await v2.locator("#copyExchange:enabled").waitFor();
    return v2.locator("#exchange").inputValue();
  };
  const str = await exportString();
  const doc = JSON.parse(inflateSync(Buffer.from(str.slice(1), "base64")));
  assert.equal(doc.blueprint.entities.filter(e=>e.recipe===file.recipes[0].recipe).length, file.recipes[0].machines);
  const project = await downloadJson(v2.locator("#exportProject"),v2);
  assert.deepEqual(project.plan, file);
  assert.equal(project.settings.engine, 2);
  const setProject = tab=>tab.locator("#projectFile").setInputFiles({
    name:"blueprint-project.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(project))
  });
  await setProject(builder);
  await builder.getByText(/Откройте этот проект/).waitFor();
  await setProject(v2);
  await v2.getByText("Проект импортирован.",{exact:true}).waitFor();
  assert.equal(await exportString(),str);
  console.log("Вторая чертежная получила тот же план, собрала фабрику и восстановила экспорт из проекта");
  for (const tab of [page, builder, v2]) {
    await tab.bringToFront();
    for (const width of (tab === page ? [1600, 1440, 1280, 1101, 1024, 900, 640, 390, 360, 320] : [1280, 900, 390])) {
      await tab.setViewportSize({width, height: 850});
      await tab.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      if (tab === page) {
        const button = await launch.boundingBox();
        assert.ok(button && button.x >= 0 && button.x + button.width <= width, "Кнопка чертежной при ширине " + width);
        const active = await page.locator(".pack-tab.active").boundingBox();
        const nav = await page.locator(".packs").boundingBox();
        assert.ok(active.x >= nav.x - 1 && active.x + active.width <= nav.x + nav.width + 1);
      }
      await shot(tab, (tab === page ? "planner" : tab === builder ? "builder" : "builder2") + "-" + width);
      const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.equal(overflow, 0, tab.url() + " width " + width);
    }
  }
  await page.bringToFront();
  for (const width of [390, 1440]) {
    await page.setViewportSize({width, height: 900});
    await settings.click();
    for (const [label, name] of [["Расчёт", "calculation"], ["Для сборки", "assembly"]]) {
      await page.locator(".global-sections").getByText(label).click();
      const clipped = await page.locator(".modal-body .set-label").evaluateAll(labels =>
        labels.filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent));
      assert.deepEqual(clipped, [], "Подписи настроек при ширине " + width);
      const extra = await page.locator(".modal-body").evaluate(el => el.scrollWidth - el.clientWidth);
      await shot(page, name + "-" + width);
      assert.equal(extra, 0, label + " при ширине " + width);
    }
    await close();
  }
  await v2.bringToFront();
  await v2.setViewportSize({width:1280,height:900});
  const inputFile=name=>fileURLToPath(new URL("../../../blueprint_builder/Чертежи/test-fixtures/"+name+"-build.json",import.meta.url));
  await v2.locator("#file").setInputFiles(inputFile("rocket-control"));
  await v2.locator('#recipes button[value="rocket-control-unit"]').waitFor();
  await v2.locator("#assemblyWork").waitFor({state:"hidden",timeout:60000});
  const rocket=JSON.parse(inflateSync(Buffer.from((await exportString()).slice(1),"base64")));
  assert.equal(rocket.blueprint.entities.filter(e=>e.recipe==="rocket-control-unit").length,8);
  await v2.locator("#recipes button").first().click();
  await v2.locator("#export:enabled").waitFor();
  await v2.locator("#overview").click();
  await shot(v2,"synthesis");
  await v2.locator("#file").setInputFiles(inputFile("dense/beacon-single"));
  await v2.locator('#recipes button[value="iron-gear-wheel"]').waitFor();
  await v2.locator("#assemblyWork").waitFor({state:"hidden",timeout:60000});
  const gears=JSON.parse(inflateSync(Buffer.from((await exportString()).slice(1),"base64")));
  const ends=gears.blueprint.entities.filter(e=>e.name==="infinity-chest");
  assert.equal(ends.length,3);
  assert.equal(ends.filter(e=>e.infinity_settings.filters?.[0]?.name==="iron-plate").length,2);
  assert.equal(ends.filter(e=>e.infinity_settings.remove_unfiltered_items).length,1);
  console.log("Для 80 пластин/с и 40 шестерёнок/с в экспорте два входа и один выход");
  if (process.argv[3]) {
    await v2.locator("#file").setInputFiles(process.argv[3]);
    await v2.locator("#recipes button").nth(1).waitFor();
    await v2.locator("#assemblyWork").waitFor({state:"hidden",timeout:120000});
    assert.match(await v2.locator("#status").innerText(),/Показано размещение блоков/);
    assert.ok(await v2.locator("#export").isDisabled());
    assert.ok(await v2.locator("#compare").isDisabled());
    await shot(v2,"unfinished");
    await v2.locator("#retryAssembly").click();
    await v2.locator("#cancelAssembly").click();
    assert.match(await v2.locator("#status").innerText(),/отменён/);
    console.log("Проверены диагностика, блокировка экспорта и отмена поиска");
  }
  await context.close();
} finally {
  await browser?.close();
  server.httpServer.close();
}
