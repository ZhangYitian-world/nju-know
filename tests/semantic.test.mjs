import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context); throw error; }
}});
const { semanticSupplement, semanticText, eligibleSemanticIds } = await import('../web/lib/semantic-candidates.ts');
const { inspectActivity } = await import('../web/lib/query.ts');
const { semanticSearch, EMBEDDING_MODEL } = await import('../search-worker/index.js');
const fact = value => ({value,quote:value,source:'官网'});
const item = (id, schedule, extra={})=>({id,kind:'活动',category:'讲座',title:id,summary:'',organizer:'南大',date:'2026-12-20',needsSignup:false,schedule,...extra});
const criteria={date:'2026-12-26',dateEnd:'',campus:'仙林',afterTime:'14:00',category:'讲座',keywords:['脑机接口'],weekday:null,count:4};
const goodSchedule={date:fact('2026-12-26'),campus:fact('仙林'),start:fact('15:00')};
const items=[item('exact',goodSchedule),item('valid',goodSchedule),item('wrong campus',{...goodSchedule,campus:fact('鼓楼')}),item('wrong date',{...goodSchedule,date:fact('2026-12-25')}),item('too early',{...goodSchedule,start:fact('10:00')}),item('unknown',{date:fact('2026-12-26')}),item('wrong category',goodSchedule,{category:'文体'}),item('回顾',goodSchedule),item('stale',goodSchedule)];
const hits=items.map(x=>({id:x.id,text:x.id==='stale'?'old content':semanticText(x),score:0.8}));
test('known and unknown hard conditions cannot be bypassed by semantic responses',()=>{
  const base=[{item:items[0],fit:inspectActivity(items[0],{...criteria,keywords:[]})}];
  assert.deepEqual(eligibleSemanticIds(items,criteria,base),['valid','stale']);
  assert.deepEqual(semanticSupplement(items,criteria,base,hits).map(x=>x.item.id),['valid']);
});
test('no topic, no semantic search; at most three additions and no duplicate or stale hits',()=>{
  const c={...criteria,date:'',campus:'',afterTime:'',category:''};
  assert.equal(eligibleSemanticIds(items,{...c,keywords:[]},[]).length,0);
  assert.equal(semanticSupplement(items,c,[],[hits[0],hits[0],...hits]).length,3);
  assert.equal(semanticSupplement(items,c,Array(8).fill({item:items[0]}),hits).length,0);
});
const vector = (x=1,y=0) => [x,y,...Array(1022).fill(0)];
test('server embeds published data, uses a corpus cache, only ranks allowed IDs, and refuses unrelated results',async()=>{
  const rows=[{id:'a',text:'a-doc'},{id:'b',text:'b-doc'},{id:'c',text:'c-doc'}];
  let calls=0, fetches=0;
  const env={ AI:{run:async(model,{text})=>{
    assert.equal(model,EMBEDDING_MODEL);calls++;
    return {data:text.map(t => t==='b-doc'?vector(0,1):t==='c-doc'?vector(.4,.9):vector())};
  }}};
  const cacheMap=new Map();
  const cache={match:async k=>cacheMap.get(k.url)?.clone(),put:async (k,v)=>cacheMap.set(k.url,v.clone())};
  const fetcher=async url=>{assert.equal(url,'https://njuknow.zhangyitian.com/semantic-corpus.json');fetches++;return Response.json({rows})};
  const r=await semanticSearch('query',['a','b','c'],env,null,'https://search.example',fetcher,cache);
  assert.deepEqual(r.hits.map(x=>x.id),['a']);
  assert.equal(calls,2);
  const r2=await semanticSearch('query',['b','c'],env,null,'https://search.example',fetcher,cache);
  assert.equal(r2.hits.length,0);
  assert.equal(calls,3); // query only; corpus vectors reused
  assert.equal(fetches,2);
});
test('invalid corpus/model output fails closed; no semantic matches without allowed IDs',async()=>{
  const env={AI:{run:async()=>({data:[[1,2]]})}};
  assert.deepEqual((await semanticSearch('x',[],env,null,'https://search.example')).hits,[]);
  await assert.rejects(semanticSearch('x',['a'],env,null,'https://search.example',async()=>Response.json({rows:[{id:'a',text:'a'}]}),null));
});
