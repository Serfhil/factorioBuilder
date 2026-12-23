import { chromium } from 'playwright-core';
import {readFileSync,writeFileSync} from 'node:fs';
const browser=await chromium.launch({channel:'msedge'});
try {
 const ctx=await browser.newContext({viewport:{width:1600,height:1000}}),p=await ctx.newPage();p.setDefaultTimeout(15000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(()=>{localStorage.setItem('se-planner.help.seen','1');window.reviewTasks=[];new PerformanceObserver(l=>window.reviewTasks.push(...l.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({entryTypes:['longtask']});});
 await p.goto('http://127.0.0.1:5173');await p.locator('.header').waitFor();
 await p.locator('input[type=file]').setInputFiles('../review-artifacts/large-plan.json');await p.locator('.row-card').first().waitFor();
 await p.screenshot({path:'../review-artifacts/large-plan.png'});
 const initial=await p.locator('.summary').innerText();const rows=await p.locator('.row-card').count();
 await p.evaluate(()=>{window.reviewTasks=[];});
 const rate=p.locator('.rate-input input').first();await rate.fill('120');const start=Date.now();await rate.press('Enter');await p.screenshot({path:'../review-artifacts/large-plan-120.png'});const updateWallMs=Date.now()-start;
 const updateTasks=await p.evaluate(()=>window.reviewTasks);
 await p.locator('h2 .seg button:has-text("Граф")').click();await p.screenshot({path:'../review-artifacts/large-graph.png'});
 await p.getByText('⛶ На весь экран',{exact:true}).click();await p.screenshot({path:'../review-artifacts/large-graph-full.png'});await p.keyboard.press('Escape');
 await p.getByRole('button',{name:/Глобальные/}).click();await p.screenshot({path:'../review-artifacts/global-settings.png'});
 writeFileSync('../review-artifacts/large-ui.json',JSON.stringify({rows,initial,updateWallMs,updateTasks,errors},null,2));
 console.log(JSON.stringify({rows,updateWallMs,updateTasks,errors}));
} finally {await browser.close();}
