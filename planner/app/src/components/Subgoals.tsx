import { Glyph } from "./Glyph";
import { Icon, useApp } from './common';
import { Parts } from './Groups';
import { blockFlows, subtree, type FactoryFlows, type ItemFlow } from '../core/groups';
import type { Plan, Solution } from '../core/types';
import { fmt, fmtPower, toDisplay } from '../core/units';

function Quantity({item, amount}:{item:string;amount:number}) {
 const {ix,unit}=useApp(), d=toDisplay(amount,unit,ix.m,ix.isFluid(item));
 return <span className="line-num small">{fmt(d.value)}<small>{d.suffix}</small></span>;
}

export function BlockCard({id,plan,flows,solution,onFocus}:{id:string;plan:Plan;flows:FactoryFlows;solution:Solution;onFocus:(id:string)=>void}) {
 const {ix}=useApp(), target=plan.targets.find(t=>t.id===id)!;
 const boundary=blockFlows(plan,flows,id), ids=subtree(plan,id);
 const rows=plan.rows.filter(r=>r.owner && ids.has(r.owner));
 const deficit=boundary.inputs.filter(f=>f.parts.some(p=>p.party==='@deficit')).length;
 const imports=boundary.inputs.filter(f=>f.parts.some(p=>p.party==='@raw')).length;
 const output=boundary.outputs.find(f=>f.item===target.item);
 const amount=output?.parts.filter(p=>p.party!=='@surplus').reduce((s,p)=>s+p.amount,0)??0;
 const preview=(title:string,items:ItemFlow[]) => <div className="block-preview"><span className="muted small">{title}</span>{items.slice(0,3).map(f=><span key={f.item} title={ix.itemName(f.item)}><Icon path={ix.m.items[f.item]?.icon} size={20}/><Quantity item={f.item} amount={f.total}/></span>)}{items.length>3&&<span className="muted small">ещё {items.length-3}</span>}{!items.length&&<span className="muted small">—</span>}</div>;
 return <article className="subgoal-card" data-block={id}>
  <div className="subgoal-card-head"><Icon path={ix.m.items[target.item]?.icon} size={30}/><button className="link block-name" onClick={()=>onFocus(id)}>{ix.itemName(target.item)}</button><Quantity item={target.item} amount={amount}/></div>
  <div className="small muted">{rows.length} строк{ids.size>1?` · вложенных блоков: ${ids.size-1}`:''} · <span className={deficit?'bad':imports?'':'good'}>{solution.status!=='ok'?'Нет расчёта':!amount?'Нет выпуска':deficit?`Дефицитов: ${deficit}`:imports?`Нужен ввоз: ${imports}`:'Обеспечена'}</span></div>
  {preview('Получает',boundary.inputs)}{preview('Отдаёт',boundary.outputs)}
  <button className="btn small" onClick={()=>onFocus(id)}>Открыть блок →</button>
 </article>;
}

export function Breadcrumbs({plan,id,onFocus}:{plan:Plan;id:string|null;onFocus:(id:string|null)=>void}) {
 const {ix}=useApp(), chain=[];let t=plan.targets.find(t=>t.id===id);const seen=new Set<string>();
 while(t&&!seen.has(t.id)){seen.add(t.id);chain.unshift(t);t=plan.targets.find(p=>p.id===t!.parent);}
 return <nav className="block-breadcrumbs" aria-label="Путь к блоку"><button className="link" onClick={()=>onFocus(null)}>Вся фабрика</button>{chain.map(t=><span key={t.id}> / <button className="link" aria-current={t.id===id?'page':undefined} onClick={()=>onFocus(t.id)}>{ix.itemName(t.item)}</button></span>)}</nav>;
}

export function BlockSummary({id,plan,flows,solution,onFocus}:{id:string;plan:Plan;flows:FactoryFlows;solution:Solution;onFocus:(id:string)=>void}) {
 const {ix,pickRecipe,pickConsumer}=useApp(), b=blockFlows(plan,flows,id), ids=subtree(plan,id);
 const primary=plan.targets.find(t=>t.id===id)!.item;
 const name=ix.itemName(primary);
 const render=(title:string,items:ItemFlow[],output=false)=><section className="block"><h3>{title}</h3>{items.map(f=><div key={f.item} className="line-wrap"><div className="line"><button className="chip icon-only" title={ix.itemName(f.item)} onClick={()=>output && plan.targets.find(t=>t.id===id)?.item!==f.item?pickConsumer?.(f.item,id):pickRecipe(f.item,id)}><Icon path={ix.m.items[f.item]?.icon} size={24}/></button><span className="line-name small">{ix.itemName(f.item)}</span><Quantity item={f.item} amount={f.total}/></div><Parts item={f.item} parts={f.parts} plan={plan} onFocus={onFocus}/></div>)}{!items.length&&<span className="muted small">—</span>}</section>;
 const select=(party:(s:string,item:string)=>boolean)=>b.outputs.flatMap(f=>{const parts=f.parts.filter(p=>party(p.party,f.item));return parts.length?[{...f,parts,total:parts.reduce((s,p)=>s+p.amount,0)}]:[];});
 const products=select((p,item)=>p==='@goal'||(item===primary&&p!=='@surplus'));
 const transfers=select((p,item)=>!p.startsWith('@')&&item!==primary);
 const surplus=select(p=>p==='@surplus');
 const rows=plan.rows.filter(r=>r.owner&&ids.has(r.owner));
 const power=rows.reduce((s,r)=>s+(solution.rows[r.id]?.power??0),0);
 return <div className="summary block-summary"><h2><Glyph name="chart" size={19} />Итоги блока</h2><p className="small">{name}<br/><span className="muted">С учётом вложенных подцелей</span></p>
  {solution.status!=='ok'&&<p className="bad small">Расчёт недоступен</p>}
  {render('Входы и источники',b.inputs)}
  {products.length>0&&render('Продукция и получатели',products)}
  {transfers.length>0&&render('Побочные продукты другим блокам',transfers,true)}
  {surplus.length>0?render('Остаётся излишком',surplus,true):<p className="good small">Излишков нет</p>}
  <div className="kv"><span>Энергия машин</span><b>{fmtPower(power)}</b></div><p className="muted small">{rows.length} строк · без энергии маяков</p>
 </div>;
}
