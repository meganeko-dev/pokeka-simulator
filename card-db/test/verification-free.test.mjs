import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createEngine,loadSources,runIn} from '../../tools/selfplay/engine-host.mjs';

const sources=loadSources();
function setup(){
  const {win:w}=createEngine(sources);
  const nodes={}, data=new Map(), dummy=w.document;
  const el=id=>nodes[id]??={
    value:'',selectedIndex:0,dataset:{},add(){},focus(){},select(){},
    replaceChildren(){},classList:{contains:()=>false,toggle(){},add(){},remove(){}}
  };
  w.document=new Proxy(dummy,{get:(t,k)=>k==='getElementById'?(id=>id==='logBody'?null:/^(free|verify|screenVerify)/.test(id)?el(id):dummy.getElementById(id)):t[k]});
  w.document.createElement=()=>({classList:{toggle(){}},append(){},setAttribute(){}});
  w.Option=class {};
  w.DOMException=DOMException;
  w.location.search='?verify=1';
  w.localStorage={
    get length(){return data.size;},key:i=>Array.from(data.keys())[i],
    getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)
  };
  const access=w.POKEKA_VERIFY_ACCESS={
    checkedAt:()=>null,allowed:()=>true,recheck:async()=>true,
    freeLibrary:()=>w.createFreeLibrary('fixture',access.allowed)
  };
  for(const name of ['verify-scenarios','verify-free','verify-queue-ui','verify-mode'])
    runIn(w,readFileSync(new URL('../../js/'+name+'.js',import.meta.url),'utf8'));
  el('verifyList').append=()=>{};
  el('verifyEntry').onclick();
  const example=()=>JSON.parse(JSON.stringify(w.VERIFY_SCENARIOS[0]));
  const click=id=>el(id).onclick();
  return {w,el,click,example,data,access};
}

test('自由検証の開始・乱数・やり直し・記録分離・キュー下書き',async()=>{
  const {w,el,click,example,data}=setup();
  const before=JSON.stringify(w.store);
  await click('freeFill');
  const input=el('freeInput').value;
  assert.deepEqual(JSON.parse(input),example());
  await click('freeDraft');
  const draft=JSON.parse(el('freeOutput').value);
  assert.equal(draft.scenario.id,'draft');
  assert.ok(draft.warnings.length);
  assert.equal(draft.origin.type,'free-mode');
  w.validateQueueItem({...draft,id:'vq-test',checkVersion:1,schemaVersion:1,related:['test'],target:'kadabra-decline'},[{id:'vq-test'}]);
  assert.equal(await w.startScenario(draft.scenario),false);
  await click('freeStart');
  assert.ok(w.S,el('freeStatus').textContent);
  assert.equal(w.S.verify.source,'free');
  assert.equal(w.S.recordSaved,true);
  const first=JSON.stringify(w.S.you),rng=w._rngState;
  const move=w.legalMoves(w.S,'you').find(m=>m.legal && m.type==='evolve');
  assert.ok(w.applyMove(w.S,move).ok);
  assert.ok(w.S.pending);
  assert.ok(await runIn(w,'verification.restart()'));
  assert.equal(JSON.stringify(w.S.you),first);
  assert.equal(w._rngState,rng);
  w.handleDraw();
  assert.equal(w.nextMatchCtx,null);
  assert.equal(w.buildActionsFileText(),'');
  runIn(w,'verification.leave()');
  assert.equal(el('freeInput').value,input);
  assert.equal(JSON.stringify(w.store),before);
  assert.equal(data.size,0);
});

test('不正な型・カード・フィールド・入力上限を拒否。盤面と乱数は維持',async()=>{
  const {w,el,click,example,data}=setup();
  const d=example();
  await click('freeFill');
  await click('freeStart');
  assert.equal(w.S.verify.source,'free');
  const before=JSON.stringify(w.S),rng=w._rngState;
  for (const text of ['{',' '.repeat(65536)+'{}','"あ"'.repeat(24000),'{"__proto__":{}}',
    '{"you":{"constructor":{}}}','{"prototype":0}','['.repeat(14)+']'.repeat(14),
    ...[{title:'x'.repeat(501)},{checks:Array(21).fill('x')},{recordSaved:false},{verify:{}},{pending:{}},{phase:'cpu'},
      ...[{hand:['未登録カード']},{hand:Array(601).fill('ケーシィ')},{active:'ハイパーボール'},
        {active:{name:'ケーシィ',dmg:999}},{active:{name:'ケーシィ',conditions:['どく']}},
        {prizes:[]},{flags:{attachedTurn:1}},{deckRest:{ケーシィ:600}},{deckRest:{ケーシィ:-1}}]
        .map(you=>({you:{...d.you,...you}}))].map(p=>JSON.stringify({...d,...p}))]){
    el('freeInput').value=text;
    await click('freeStart');
    assert.equal(el('freeStatus').dataset.error,'true');
    assert.equal(JSON.stringify(w.S),before);
    assert.equal(w._rngState,rng);
  }
  assert.equal(data.size,0);
});

test('利用者別の新規保存・破損時の再検査・容量制限と削除',async()=>{
  const {w,el,click,data}=setup();
  await click('freeFill');
  await click('freeSave');
  await click('freeSave');
  assert.equal(data.size,2);
  const lib=w.createFreeLibrary('fixture',()=>true);
  assert.equal(w.createFreeLibrary('other',()=>true).list().entries.length,0);
  const current=el('freeInput').value;
  const k=Array.from(data.keys())[1];
  data.set(k,JSON.stringify({...JSON.parse(current),verify:false}));
  await click('freeLoad');
  assert.equal(el('freeInput').value,current);
  assert.equal(el('freeStatus').dataset.error,'true');
  await click('freeDelete');
  assert.equal(data.size,1);
  assert.equal(el('freeInput').value,current);
  const large=JSON.stringify({...JSON.parse(current),checks:Array(20).fill('あ'.repeat(500))});
  for(let i=0;i<17;i++)lib.save(large);
  assert.throws(()=>lib.save(large),/上限/);
  const alt=w.createFreeLibrary('other',()=>true);
  for(let i=0;i<30;i++)alt.save(current);
  assert.throws(()=>alt.save(current),/上限/);
});

test('許可が失効した開始と保存を拒否し、ホームに戻ると入力を消去',async()=>{
  const {w,el,click,data,access}=setup();
  await click('freeFill');
  await click('freeDraft');
  access.recheck=async()=>false;
  const before=w.S;
  await click('freeSave');
  await click('freeStart');
  assert.equal(w.S,before);
  assert.equal(data.size,0);
  await click('verifyHome');
  assert.equal(el('freeInput').value,'');
  assert.equal(el('freeOutput').value,'');
});
