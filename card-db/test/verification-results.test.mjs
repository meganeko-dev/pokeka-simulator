import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function fixture(){
  const data = new Map();
  const ctx = {
    window:{},crypto,TextEncoder,location:{origin:'https://localhost'},document:{querySelector:()=>null},
    CATALOG_SNAPSHOT:{contentHash:'a'.repeat(64)},
    localStorage:{
      get length(){return data.size;},key:i=>Array.from(data.keys())[i],getItem:k=>data.get(k),
      setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)
    }
  };
  for(const script of ['verify-scenarios','verify-queue','verify-results'])
    runInNewContext(readFileSync(new URL('../../js/'+script+'.js',import.meta.url),'utf8'),ctx);
  return ctx;
}

test('版・対象・カード定義・盤面・手順と順序を照合。省略値と関連追記を正規化',async()=>{
  const c=fixture();
  for(const item of c.window.VERIFY_QUEUE){
    const hash = p=>c.queueHash({...item,...p},'catalog');
    const before = await hash({});
    for(const change of [{checkVersion:2},{schemaVersion:2},{target:'other'},{steps:item.steps.slice().reverse()},{expected:'changed'}])
      assert.notEqual(await hash(change),before);
    assert.notEqual(await c.queueHash(item,'new'),before);
    assert.equal(await hash({related:['new']}),before);
    if(item.scenario){
      const scenario=structuredClone(item.scenario);
      scenario.you.flags={supporterUsed:false};
      scenario.you.deckRest=Object.fromEntries(Object.entries(scenario.you.deckRest).reverse());
      assert.equal(await hash({scenario}),before);
      scenario.you.deckTop.reverse();
      assert.notEqual(await hash({scenario}),before);
    }
  }
});

test('本人別の退避、NGメモ、再実行、旧版、許可取消、容量超過',async()=>{
  const c=fixture(), item=c.window.VERIFY_QUEUE[0], hash='f'.repeat(64);
  const user=crypto.randomUUID();
  let allow=true;
  const make=(id=user)=>c.createQueueResults(id,()=>true,async()=>allow);
  const s=make();
  await assert.rejects(s.save(item,hash,'ng','  '));
  await s.save(item,hash,'ng','再現');
  assert.equal(make().status(item,hash),'ng');
  assert.equal(make(crypto.randomUUID()).history(item).length,0);
  await s.save(item,hash,'ok','');
  assert.equal(make().status(item,hash),'ok');
  assert.equal(make().history(item).length,2);
  assert.equal(s.status(item,'new'),'pending');
  allow=false;
  assert.equal(await s.save(item,hash,'ng','再現'),false);
  assert.equal(s.history(item).length,2);
  allow=true;
  c.localStorage.setItem=()=>{throw Error()};
  await s.save(item,hash,'ng','再現');
  assert.match(s.notice,/保存できません/);
  assert.equal(s.history(item).length,3);
});
