import { chromium } from "playwright-core";
import { preview, createServer } from "vite";
import { pathToFileURL } from "node:url";
import { comparisons } from "../comparisons.ts";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import assert from "node:assert/strict";

const output = resolve("../../output");
const temp = await mkdtemp(join(output, ".comparison-test-"));
const server = await preview({
  configFile: false, plugins: [comparisons(temp)], preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  context.setDefaultTimeout(12000);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const el = id => page.locator("#" + id);
  const url = server.resolvedUrls.local[0] + "blueprint-builder/visualizer.html";
  await page.goto(url);
  assert.ok(await el("compare").isDisabled());
  await el("file").setInputFiles("../../blueprint_builder/Чертежи/fluid-example-build.json");
  async function exportString() {
    await el("export").click();
    await page.waitForFunction(() => !document.getElementById("copyExchange").disabled);
    return el("exchange").inputValue();
  }
  const other = await exportString();
  await el("turnRight").click();
  const current = await exportString();
  assert.notEqual(current, other);
  await el("compare").click();
  await el("copyBuilder").click();
  assert.equal(await el("builderString").inputValue(), current);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), current);
  await el("userString").fill("0invalid");
  await el("saveComparison").click();
  await page.locator("#comparisonStatus.error").waitFor();
  assert.deepEqual(await readdir(temp), []);
  await el("userString").fill(other);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await el("saveComparison").click();
  await page.getByText("Сохранено в output/comparisons/", { exact: false }).waitFor();
  const dirs = await readdir(temp);
  assert.equal(dirs.length, 1);
  const dir = join(temp, dirs[0]);
  const text = file => readFile(join(dir, file), "utf8");
  const json = async file => JSON.parse(await text(file));
  const index = await json("comparison.json");
  assert.equal(index.version, 2);
  assert.equal((await readdir(dir)).length, 8);
  const changes = (await text(index.diff.file)).trim().split("\n").map(JSON.parse);
  assert.equal(index.diff.lines, changes.length);
  assert.ok(changes.length > 0);
  assert.equal(index.context.recipe.name, index.view.recipe);
  for (const [side, value] of [["builder", current], ["user", other]]) {
    assert.equal(await text(index[side].string), value);
    const document = await json(index[side].blueprint);
    assert.deepEqual(document, JSON.parse(inflateSync(Buffer.from(value.slice(1), "base64")).toString()));
    assert.equal(index[side].entityCount, document.blueprint.entities.length);
  }
  assert.deepEqual(await json(index.plan), (await json(index.project)).plan);
  await el("closeComparison").click();
  await page.reload();
  await el("projectFile").setInputFiles(join(dir, index.project));
  await page.getByText("Проект импортирован.", { exact: true }).waitFor();
  await el("compare").click();
  await el("copyBuilder").click();
  assert.equal(await el("builderString").inputValue(), current);
  await page.setViewportSize({ width: 390, height: 820 });
  await el("userString").fill(current);
  assert.ok(await el("compareDialog").evaluate(e => e.scrollWidth === e.clientWidth));
  await el("saveComparison").click();
  await page.getByText("Сохранено в output/comparisons/", { exact: false }).waitFor();
  assert.equal((await readdir(temp)).length, 2);
  const same = (await readdir(temp)).find(name => name !== dirs[0]);
  assert.equal(await readFile(join(temp, same, "changes.jsonl"), "utf8"), "");
  assert.equal(await text("builder.txt"), current);
  const dev = await createServer({ server: { host: "127.0.0.1", port: 0, open: false, hmr: false } });
  try {
    await dev.listen();
    const base = dev.resolvedUrls.local[0] + "blueprint-builder/";
    await page.goto(base + "visualizer.html");
    assert.equal(await page.locator("#compare").count(), 1);
    assert.deepEqual(await (await fetch(base + "comparisons")).json(), {storage: "output/comparisons"});
    await el("file").setInputFiles(join(dir, "plan.json"));
    await el("compare").click();
    await el("copyBuilder").click();
    assert.match(await el("comparisonHint").innerText(), /output\/comparisons/);
  } finally {
    await dev.close();
  }
  // Test standalone HTML with the sandboxed file system instead of invoking a native picker.
  await page.goto(pathToFileURL(resolve("../../blueprint_builder/visualizer.html")).href);
  await el("file").setInputFiles(join(dir, "plan.json"));
  await el("compare").click();
  await page.waitForFunction(() => !document.getElementById("copyBuilder").disabled);
  assert.match(await el("comparisonHint").innerText(), /Выберите папку/);
  assert.equal(await el("builderString").inputValue(), other);
  // Chromium does not grant OPFS access to file: origins. Run the same picker branch on localhost.
  await page.route("**/blueprint-builder/comparisons", route => route.fulfill({ status: 404 }));
  await page.goto(url);
  await page.evaluate(() => { window.showDirectoryPicker = () => navigator.storage.getDirectory(); });
  await el("file").setInputFiles(join(dir, "plan.json"));
  await el("compare").click();
  await el("userString").fill(other);
  await el("saveComparison").click();
  await page.waitForFunction(() => !document.getElementById("userString").readOnly);
  assert.match(await el("comparisonStatus").innerText(), /Сохранено в/);
  assert.equal(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const folder of root.values()) {
      const file = await folder.getFileHandle("user.txt");
      return (await file.getFile()).text();
    }
  }), other);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("Проверены копирование, отказ при повреждении, 8 файлов, содержимое обеих сторон, повторный импорт и раздельная запись.");
} finally {
  await browser?.close();
  server.httpServer.close();
  if (temp.startsWith(join(output, ".comparison-test-"))) await rm(temp, { recursive: true, force: true });
}
