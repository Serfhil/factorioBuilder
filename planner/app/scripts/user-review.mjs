import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({channel:'msedge'});
const plan = {version:3,name:'Излишки и поверхности',raw:['water','se-vitamelange'],
 targets:[{id:'T',item:'se-vitamelange-bloom',rate:1,settings:{}},{id:'G',item:'iron-gear-wheel',rate:1,settings:{}}],
 rows:['se-vitamelange-bloom','se-vitamelange-nugget','iron-gear-wheel'].map(recipe=>({id:recipe,recipe,owner:recipe==='iron-gear-wheel'?'G':'T',custom:null}))};
async function open(){const ctx=await browser.newContext({viewport:{width:1600,height:1000}});const p=await ctx.newPage();p.setDefaultTimeout(8000);await p.addInitScript(plan=>{if(localStorage.getItem('review.ready'))return;localStorage.setItem('review.ready','1');localStorage.setItem('se-planner.help.seen','1');localStorage.setItem('se-planner.plan.v1',JSON.stringify(plan));},plan);await p.goto('http://127.0.0.1:5173');await p.locator('.row-card').first().waitFor();return p;}
try {
 const p=await open();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 const surplus=p.locator('.block').filter({has:p.locator('h3',{hasText:'Излишки'})});
 await surplus.locator('.line:has([data-icon="item/stone"]) .good').waitFor();
 await surplus.locator('.chip:has([data-icon="item/stone"])').click();
 await p.locator('.modal').getByText(/Переработка:/).waitFor();
 assert.ok(await p.locator('.modal details:not([open])').count());
 await p.locator('.modal .recipe-opt').filter({has:p.locator('.recipe-opt-head > [data-icon="recipe/sand"], .recipe-opt-head > [data-icon="item/sand"]')}).first().click();
 await p.locator('.chip.in.produced:has([data-icon="item/sand"])').first().waitFor();
 const x=await p.locator('.row-card').evaluateAll(cards=>cards.map(c=>c.querySelector('.metric').getBoundingClientRect().x));
 assert.ok(Math.max(...x)-Math.min(...x)<1,JSON.stringify(x));
 await p.screenshot({path:'../review-artifacts/user-review-plan.png',fullPage:true});
 console.log('✓ Переработка из излишков, свёрнутые сложные рецепты, подсветка ингредиента и выравнивание машин');
 await p.getByRole('button',{name:'Фабрика',exact:true}).click();
 await p.getByRole('combobox',{name:'Тип поверхности',exact:true}).selectOption('ground');
 await p.getByRole('textbox',{name:'Название поверхности',exact:true}).fill('Наувис');await p.keyboard.press('Escape');
 assert.ok(await p.locator('.row-title').filter({hasText:'Наувис'}).count());
 await p.reload();await p.locator('.row-card').first().waitFor();assert.ok(await p.locator('.row-title').filter({hasText:'Наувис'}).count());
 await p.screenshot({path:'../review-artifacts/user-review-surface.png',fullPage:true});
 console.log('✓ Планетные машины выбираются, поверхность сохраняется после перезагрузки');
 const auto=await open();await auto.locator('.target').first().getByRole('button',{name:'⚡ Автонастройка',exact:true}).click();await auto.locator('.modal-foot .btn.primary').click();
 await auto.locator('.row-card .row-recipe > [data-icon="item/sand"]').waitFor();
 console.log('✓ Автонастройка добавляет переработку побочного камня в песок');
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
