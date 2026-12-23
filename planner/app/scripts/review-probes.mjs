import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
const out = '../review-artifacts';
const browser = await chromium.launch({channel:'msedge'});
const results=[];
async function probe(name, fn) { try { results.push({name, result:await fn()}); } catch(e) { results.push({name,error:e.message}); } console.log(JSON.stringify(results.at(-1))); }
async function pageFor(plan, prefs) {
 const context=await browser.newContext({viewport:{width:1600,height:1000}});
 const page=await context.newPage(); page.setDefaultTimeout(5000);
 await page.addInitScript(({plan,prefs})=>{if(localStorage.getItem('review.init'))return;localStorage.setItem('review.init','1');localStorage.setItem('se-planner.help.seen','1');if(plan)localStorage.setItem('se-planner.plan.v1',JSON.stringify(plan));if(prefs)localStorage.setItem('se-planner.prefs.v1',JSON.stringify(prefs));},{plan,prefs});
 await page.goto('http://127.0.0.1:5173');await page.locator('.header').waitFor();return page;
}
const plan={version:3,name:'Ревью — шестерни',raw:[],targets:[{id:'T',item:'iron-gear-wheel',rate:1,settings:{}}],rows:[{id:'R',recipe:'iron-gear-wheel',owner:'T',custom:null}]};
try {
 const p=await pageFor(plan);
 await probe('desktop',async()=>{await p.screenshot({path:`${out}/desktop.png`,fullPage:true});return {text:await p.locator('body').innerText()};});
 await probe('rate invalid and units',async()=>{const input=p.locator('.rate-input input');await input.fill('-5');await input.press('Enter');const invalid=await input.getAttribute('class');await input.fill('150/мин');await input.press('Enter');return {invalid,stored:JSON.parse(await p.evaluate(()=>localStorage.getItem('se-planner.project.v1'))).packs[0].plan.targets[0].rate};});
 await probe('keyboard modal isolation',async()=>{await p.getByText('+ Добавить цель',{exact:true}).click();const before=await p.locator('.modal').count();await p.locator('.modal-head button').focus();await p.keyboard.press('Shift+Tab');const focused=await p.evaluate(()=>({tag:document.activeElement.tagName,text:document.activeElement.textContent,inModal:!!document.activeElement.closest('.modal')}));await p.keyboard.press('Escape');return {before,focused};});
 await probe('responsive',async()=>{const a=[];for(const width of [1366,1100,768,390]){await p.setViewportSize({width,height:900});await p.screenshot({path:`${out}/width-${width}.png`,fullPage:true});a.push(await p.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth})));}await p.setViewportSize({width:1600,height:1000});return a;});
 await probe('export depends on globals',async()=>{await p.getByRole('button',{name:/Глобальные/}).click();await p.locator('.modal .settings .set-row').nth(1).locator('.slot').first().click();await p.locator('.popover .slot:has([data-icon$="/speed-module-3"])').first().click();await p.keyboard.press('Escape');const before=await p.locator('.row-card .metric').first().innerText();const stored=JSON.parse(await p.evaluate(()=>localStorage.getItem('se-planner.project.v1'))).packs[0].plan;const other=await pageFor(stored);const after=await other.locator('.row-card .metric').first().innerText();return {before,after,exportedPlan:stored};});
 await probe('malformed import',async()=>{const bad=await pageFor(plan);const errors=[];bad.on('pageerror',e=>errors.push(e.message));await bad.locator('input[type=file]').setInputFiles({name:'broken.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({version:3,name:'broken',targets:null,rows:[],raw:[]}))});await bad.waitForTimeout(700);await bad.screenshot({path:`${out}/malformed-import.png`});return {errors,body:await bad.locator('body').innerText(),persisted:await bad.evaluate(()=>localStorage.getItem('se-planner.project.v1'))};});
} finally { writeFileSync(`${out}/probes.json`,JSON.stringify(results,null,2));await browser.close(); }
