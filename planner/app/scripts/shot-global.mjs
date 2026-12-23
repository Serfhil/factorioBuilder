// Скриншот окна глобальных настроек: node scripts/shot-global.mjs <файл.png>
import { chromium } from "playwright-core";
const b = await chromium.launch({ channel: "msedge" });
const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
await p.addInitScript(() => localStorage.setItem("se-planner.help.seen", "1"));
await p.goto("http://localhost:5173/"); await p.waitForSelector(".header");
await p.click("text=Глобальные");
await p.waitForSelector(".modal .settings");
console.log(await p.evaluate(() => {
  const m = document.querySelector(".modal"), body = document.querySelector(".modal-body"), list = document.querySelector(".set-machines-list");
  const w = (e) => e && [e.clientWidth, e.scrollWidth];
  return JSON.stringify({ modal: w(m), body: w(body), list: w(list), rows: list?.children.length });
}));
await p.screenshot({ path: process.argv[2] });
await b.close();
