import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright-core";

// Проверяем с диска в отдельном контексте, без буфера обмена и сохранений.
const browser = await chromium.launch({channel:"chrome"}).catch(()=>chromium.launch({channel:"msedge"}));
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  const el = id=>page.locator("#"+id);
  for (const folder of ["../../blueprint_builder","dist/blueprint-builder"]) {
    await page.goto(pathToFileURL(resolve(folder,"visualizer.html")).href);
    await el("file").setInputFiles("../../blueprint_builder/Чертежи/fluid-example-build.json");
    await el("overview").click();
    await page.waitForFunction(()=>document.querySelector("#assemblyWork").hidden &&
      document.querySelector("#appliedScenarioList").textContent.includes("Планировщик 0.2"));
    assert.match(await el("appliedScenarioList").textContent(),/Жидкостные сети/);
    await el("export").click();
    await page.waitForFunction(()=>!document.querySelector("#copyExchange").disabled);
    const encoded = await el("exchange").inputValue();
    const {blueprint} = JSON.parse(inflateSync(Buffer.from(encoded.slice(1),"base64")));
    assert.equal(blueprint.entities.filter(e=>e.recipe==="fluid-port-test").length,2);
    console.log(folder, blueprint.entities.length, "объектов");
  }
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
