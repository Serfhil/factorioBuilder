import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const plan={version:3,name:'Обзор блоков',raw:[],targets:[
 {id:'T',item:'engine-unit',rate:1,settings:{}},
 {id:'C',item:'iron-gear-wheel',rate:0,parent:'T',settings:{}},
 {id:'G',item:'iron-plate',rate:0,parent:'C',settings:{}}
],rows:[['engine-unit','T'],['iron-gear-wheel','C'],['iron-plate','G']].map(([recipe,owner])=>({id:recipe,recipe,owner,custom:null}))};
const browser=await chromium.launch({channel:'msedge'});
try{
 const ctx=await browser.newContext({viewport:{width:1600,height:1000}});const p=await ctx.newPage();p.setDefaultTimeout(8000);const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(plan=>{if(localStorage.getItem('blocks.test'))return;localStorage.setItem('blocks.test','1');localStorage.setItem('se-planner.help.seen','1');localStorage.setItem('se-planner.plan.v1',JSON.stringify(plan));},plan);
 await p.goto('http://127.0.0.1:5173');await p.locator('[data-block="C"]').waitFor();
 assert.equal(await p.locator('[data-block="G"]').count(),0);assert.equal(await p.locator('.row-card').count(),1);
 await p.locator('.summary').getByRole('heading',{name:'Итоги фабрики',exact:true}).waitFor();
 await p.screenshot({path:'../review-artifacts/subgoal-overview.png',fullPage:true});
 await p.locator('[data-block="C"]').getByRole('button',{name:'Открыть блок →'}).click();
 await p.locator('.block-summary').waitFor();assert.equal(await p.locator('.row-card').count(),1);await p.locator('[data-block="G"]').waitFor();
 assert.ok((await p.locator('.block-summary').innerText()).includes('Железная руда'));
 assert.ok(!(await p.locator('.block-summary').innerText()).includes('Железная плита')); // internal to the subtree
 await p.screenshot({path:'../review-artifacts/subgoal-focused.png',fullPage:true});
 await p.locator('[data-block="G"]').getByRole('button',{name:'Открыть блок →'}).click();
 assert.equal(await p.locator('.block-breadcrumbs [aria-current="page"]').innerText(),'Железная плита');
 await p.locator('.block-summary .parts').getByRole('button',{name:'Железная шестерня',exact:true}).click();
 assert.equal(await p.locator('.block-breadcrumbs [aria-current="page"]').innerText(),'Железная шестерня');
 await p.locator('.block-breadcrumbs').getByRole('button',{name:'Вся фабрика'}).click();
 assert.equal(await p.locator('.block-summary').count(),0);await p.locator('[data-block="C"]').waitFor();
 assert.deepEqual(errors,[]);console.log('✓ Карточки блоков, вложенность, границы поддерева, контекстная сводка, переходы по получателю и возврат к фабрике');
}finally{await browser.close();}
