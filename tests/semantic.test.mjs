import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context); throw error; }
}});
const { semanticSupplement, semanticText } = await import('../web/lib/semantic-candidates.ts');
const { inspectActivity } = await import('../web/lib/query.ts');
const v = (score=1) => [score,...Array(511).fill(0)];
const fact = value => ({value,quote:value,source:'官网'});
const item = (id, schedule, extra={})=>({id,kind:'活动',category:'讲座',title:id,summary:'',organizer:'南大',date:'2026-12-20',needsSignup:false,schedule,...extra});
const criteria = {date:'2026-12-26',dateEnd:'',campus:'仙林',afterTime:'14:00',category:'讲座',keywords:['脑机接口'],weekday:null,count:4};
const goodSchedule={date:fact('2026-12-26'),campus:fact('仙林'),start:fact('15:00')};
const items=[item('exact',goodSchedule),item('valid',goodSchedule),item('wrong campus',{...goodSchedule,campus:fact('鼓楼')}),item('wrong date',{...goodSchedule,date:fact('2026-12-25')}),item('too early',{...goodSchedule,start:fact('10:00')}),item('unknown',{date:fact('2026-12-26')}),item('wrong category',goodSchedule,{category:'文体'}),item('回顾',goodSchedule),item('stale',goodSchedule),item('low',goodSchedule)];
const rows = items.map(x=>({id:x.id,text:x.id==='stale'?'old content':semanticText(x),vector:v(x.id==='low'?0.5:1)}));
test('semantic supplements only confirmed hard constraints and never replaces exact results',()=>{
 const base=[{item:items[0],fit:inspectActivity(items[0],{...criteria,keywords:[]})}];
 const extra=semanticSupplement(items,criteria,base,rows,v());
 assert.deepEqual(extra.map(x=>x.item.id),['valid']);
 assert.equal(extra[0].semantic,true);
});
test('semantic search only expands topical queries, at most three within eight results',()=>{
 const unconstrained={...criteria,date:'',campus:'',afterTime:'',category:'',keywords:['example']};
 assert.equal(semanticSupplement(items,{...unconstrained,keywords:[]},[],rows,v()).length,0);
 assert.equal(semanticSupplement(items,unconstrained,[],rows,v()).length,3);
 assert.equal(semanticSupplement(items,unconstrained,Array(8).fill({item:items[0]}),rows,v()).length,0);
 assert.equal(semanticSupplement(items,unconstrained,[],rows,[1]).length,0);
});
