import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
const browser = await chromium.launch({ channel: 'msedge' });
const plan = { version: 3, name: 'Надёжность', raw: [], targets: [{ id: 'T', item: 'iron-gear-wheel', rate: 1, settings: {} }], rows: [{ id: 'R', recipe: 'iron-gear-wheel', owner: 'T', custom: null }] };
async function open(setup = {}) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  await context.addInitScript(({plan, setup}) => {
    if (localStorage.getItem('reliability.init')) return;
    localStorage.setItem('reliability.init', '1');
    localStorage.setItem('se-planner.help.seen', '1');
    localStorage.setItem('se-planner.plan.v1', JSON.stringify(plan));
    if (setup.prefs) localStorage.setItem('se-planner.prefs.v1', JSON.stringify(setup.prefs));
    if (setup.broken) {
      localStorage.setItem('se-planner.project.v1', JSON.stringify({ packs: [{ id: 'bad', plan: { ...plan, targets: null } }] }));
      localStorage.setItem('se-planner.project.v1.backup', JSON.stringify({ active: 'ok', packs: [{ id: 'ok', plan }] }));
    }
    if (setup.quota) Storage.prototype.setItem = function () { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };
  }, { plan, setup });
  const page = await context.newPage(); page.setDefaultTimeout(10000);
  await page.goto('http://127.0.0.1:5173'); return page;
}
const file = data => ({ name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
try {
  const p = await open(); await p.locator('.row-card').waitFor();
  const before = await p.evaluate(() => localStorage.getItem('se-planner.project.v1'));
  for (const invalid of [{ ...plan, targets: null }, { ...plan, rows: [{ ...plan.rows[0], recipe: 'missing-recipe' }] }, { ...plan, targets: [{ ...plan.targets[0], parent: 'T' }] }]) {
    await p.locator('input[type=file]').setInputFiles(file(invalid));
    await p.getByRole('alert').waitFor(); assert.equal(await p.locator('.row-card').count(), 1);
    assert.equal(await p.evaluate(() => localStorage.getItem('se-planner.project.v1')), before);
    await p.getByRole('alert').getByRole('button', { name: 'Закрыть' }).click();
  }
  console.log('✓ Повреждённые файлы и неизвестный рецепт отвергаются, действующий проект сохранён');
  const prefs = { defaults: { miningProductivity: 0.5, module: 'speed-module-3', moduleFallback: null, beacon: { name: null, count: 1, module: null }, machines: {} } };
  const source = await open({ prefs }); await source.locator('.row-card').waitFor();
  const metric = await source.locator('.row-card .metric').first().innerText();
  const downloadPromise = source.waitForEvent('download'); await source.getByRole('button', { name: 'Экспорт', exact: true }).click();
  const download = await downloadPromise; const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
  assert.equal(exported.settings.module, 'speed-module-3');
  const receiver = await open(); await receiver.locator('.header').waitFor();
  await receiver.locator('input[type=file]').setInputFiles(file(exported));
  await receiver.waitForFunction(() => document.querySelectorAll('.pack-tab').length === 2);
  assert.equal(await receiver.locator('.row-card .metric').first().innerText(), metric);
  console.log('✓ Настоящий экспорт/импорт в чистый контекст сохраняет расчёт');
  const blocked = await open({ quota: true }); await blocked.locator('.header').waitFor();
  assert.match(await blocked.getByRole('status').innerText(), /не сохранена/);
  const rescue = blocked.waitForEvent('download'); await blocked.getByRole('button', { name: 'Экспорт', exact: true }).click(); await (await rescue).path();
  console.log('✓ Ошибка localStorage видна, экспорт остаётся доступен');
  const recovery = await open({ broken: true }); await recovery.getByRole('button', { name: 'Восстановить предыдущее сохранение' }).waitFor();
  assert.ok(await recovery.evaluate(() => localStorage.getItem('se-planner.project.v1').includes('null')));
  await recovery.getByRole('button', { name: 'Восстановить предыдущее сохранение' }).click(); await recovery.locator('.row-card').waitFor();
  assert.equal(await recovery.locator('.plan-name').inputValue(), plan.name);
  assert.ok(await recovery.evaluate(() => localStorage.getItem('se-planner.project.v1.failed')));
  console.log('✓ Повреждённое сохранение не затирается, предыдущая фабрика восстанавливается');
} finally {
  for (const context of browser.contexts()) {
    await context.close();
  }
  await browser.close();
}
