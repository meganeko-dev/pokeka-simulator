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
      // 山札の上の順の違いも見分ける。並べ替えられない盤面（0〜1枚）では1枚足す
      if(new Set(scenario.you.deckTop).size>1) scenario.you.deckTop.reverse();
      else scenario.you.deckTop.push('ケーシィ');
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

function syncFixture(){
  const c=fixture(),item=c.window.VERIFY_QUEUE[0],hash='b'.repeat(64);
  Object.assign(c,{setTimeout,clearTimeout});
  const user=crypto.randomUUID(), remote=new Map();
  const state={epoch:1,active:true,checks:0};
  function table(){
    const filters=[];
    function select(){
      return Array.from(remote.values()).filter(r=>filters.every(f=>f(r)));
    }
    return {
      select(){return this;},order(){return this;},limit(){return this;},
      eq(k,v){filters.push(r=>r[k]===v);return this;},
      gt(k,v){filters.push(r=>r[k]>v);return this;},
      single(){return {data:select()[0]};},
      then(resolve){resolve(state.readError?{error:state.readError}:{data:select()});},
      insert(row){
        if(state.offline) return {error:{code:'offline'}};
        if(remote.has(row.execution_id)) return {error:{code:'23505'}};
        remote.set(row.execution_id,row);
        return state.lost?{error:{code:'offline'}}:{data:null};
      }
    };
  }
  const make=()=>c.createQueueResults(user,()=>state.active,async()=>{
    state.checks++;
    return state.active && !state.denied;
  },table,()=>state.epoch);
  return {c,state,make,item,hash,remote,table,user};
}

test('結果表なしは取得失敗。旧NGを再送しても後続OKを上書きしない',async()=>{
  const {state,make,item,hash,remote}=syncFixture();
  state.offline=true;
  state.readError={code:'PGRST205'};
  const s=make();
  await s.refresh();
  assert.equal(s.status(item,hash),'unknown');
  await s.save(item,hash,'ng','問題');
  assert.match(s.notice,/送信失敗/);
  const reload=make();
  assert.equal(reload.status(item,hash),'ng');
  state.offline=false;
  state.readError=null;
  await reload.save(item,hash,'ok','');
  state.denied=true;
  await reload.retry();
  assert.equal(remote.size,1);
  state.denied=false;
  await reload.retry();
  assert.equal(remote.size,2);
  const final=make();
  await final.refresh();
  assert.equal(final.history(item).length,2);
  assert.equal(final.status(item,hash),'ok');
  assert.match(final.notice,/未送信 0件/);
  assert.equal(state.checks,4);
});

test('応答喪失後は同じ実行の内容を確認して退避を解除。RLS拒否で許可再照合',async()=>{
  const {state,make,item,hash,remote,user}=syncFixture();
  state.lost=true;
  const s=make();
  await s.save(item,hash,'ok','');
  assert.match(s.notice,/未送信 1件/);
  await s.retry();
  assert.equal(remote.size,1);
  assert.match(s.notice,/未送信 0件/);
  assert.ok(!s.describe(s.history(item)[0]).includes(user));
  state.readError={code:'42501'};
  await s.refresh();
  assert.equal(state.checks,3);
});

test('旧世代の取得結果を破棄し、破損した退避データを未実行にしない',async()=>{
  const {state,make,item,hash,c,user}=syncFixture();
  await make().save(item,hash,'ok','');
  const reload=make();
  const request=reload.refresh();
  state.epoch++;
  await request;
  assert.equal(reload.history(item).length,0);
  c.localStorage.setItem('pokeka_queue_v1:unknown:https://localhost:'+user+':bad','{');
  assert.equal(make().status(item,hash),'unknown');
});
