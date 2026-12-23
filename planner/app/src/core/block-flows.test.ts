import { expect, it } from 'vitest';
import { blockFlows, externalSupply, type FactoryFlows, type ItemFlow } from './groups';
import type { Plan } from './types';
const flow = (amount:number, party:string):ItemFlow=>({item:'water',total:amount,parts:[{party,amount}]});
const plan:Plan={version:3,name:'blocks',raw:[],rows:[],targets:[['A',undefined],['C','A'],['G','C'],['X',undefined]].map(([id,parent])=>({id:id!,parent,item:'water',rate:0,settings:{}}))};
const flows:FactoryFlows={usage:{},subRate:{},groups:{
 A:{inputs:[flow(10,'@raw')],outputs:[{item:'water',total:10,parts:[{party:'C',amount:7},{party:'@goal',amount:3}]}]},
 C:{inputs:[flow(7,'A')],outputs:[{item:'water',total:7,parts:[{party:'G',amount:5},{party:'@surplus',amount:2}]}]},
 G:{inputs:[flow(5,'C')],outputs:[flow(5,'X')]},X:{inputs:[flow(5,'G')],outputs:[]}
}};
it('граница включает потомков, скрывает внутренние передачи и сохраняет внешние выходы',()=>{
 const b=blockFlows(plan,flows,'A');
 expect(b.inputs).toEqual([flow(10,'@raw')]);
 expect(b.outputs[0].total).toBe(10);
 expect(b.outputs[0].parts).toEqual([{party:'@goal',amount:3},{party:'@surplus',amount:2},{party:'X',amount:5}]);
 const child=blockFlows(plan,flows,'C');expect(child.inputs).toEqual([flow(7,'A')]);expect(child.outputs[0].total).toBe(7);
});
it('разбивка внешнего ввоза не считает внутреннее потребление повторно',()=>{
 expect(externalSupply(flows,'water','@raw')).toEqual([{party:'A',amount:10}]);
 expect(externalSupply(flows,'water','@deficit')).toEqual([]);
});
