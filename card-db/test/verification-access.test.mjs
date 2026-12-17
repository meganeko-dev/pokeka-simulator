import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../js/verify-access.js',import.meta.url),'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const requests = [];
  const timers = new Set();
  const ctx = {
    location:{search:'?verify=1'}, URLSearchParams,
    setTimeout(fn){ timers.add(fn); return fn; },
    clearTimeout(fn){ timers.delete(fn); }
  };
  runInNewContext(source,ctx);
  let id = null;
  const client = {
    from(table) {
      assert.equal(table,'verify_allowed_users');
      return {
        select(column){ assert.equal(column,'user_id'); return this; },
        eq(column,value){ assert.equal(column,'user_id'); this.subject=value; return this; },
        maybeSingle(){
          return new Promise((resolve,reject)=>requests.push({
            allow:()=>resolve({data:{user_id:this.subject}}), resolve, reject
          }));
        }
      };
    }
  };
  const gate = ctx.createVerifyAccess(client,()=>id,()=>{});
  return {ctx,requests,timers,view:gate.view,
    change:async(value,recovery=false)=>{id=value;gate.changed(recovery);await flush();}};
}

test('未ログイン、再設定中、URLなし、許可外、表なし、通信失敗を拒否',async()=>{
  const {view,change,ctx,requests} = fixture();
  await change(null);
  assert.equal(view.status,'guest');
  await change('test',true);
  assert.equal(view.status,'denied');
  ctx.location.search='';
  await change('test');
  assert.equal(requests.length,0);
  ctx.location.search='?verify=1';
  for(const result of [{data:null},{data:{user_id:'other'}},{error:{message:'missing table'}},null]){
    await change('test');
    assert.equal(view.status,'checking');
    assert.equal(await view.recheck(),false);
    if(result) requests.at(-1).resolve(result); else requests.at(-1).reject(new Error('offline'));
    await flush();
    assert.equal(view.status,'denied');
  }
});

test('ログアウト・別アカウント・同一アカウント再ログイン後の古い応答は無効',async()=>{
  const {view,change,requests} = fixture();
  await change('first');
  await change(null);
  requests[0].allow();
  await flush();
  assert.equal(view.status,'guest');
  await change('first');
  await change('second');
  requests[2].resolve({data:null});
  requests[1].allow();
  await flush();
  assert.equal(view.status,'denied');
  await change('first');
  await change(null);
  await change('first');
  requests[3].allow();
  await flush();
  assert.equal(view.status,'checking');
  requests[4].allow();
  await flush();
  assert.ok(view.allowed());
});

test('毎回の再確認、許可取り消し、タイムアウト後の遅延応答',async()=>{
  const {view,change,requests,timers} = fixture();
  await change('test');
  requests[0].allow();
  await flush();
  const start = view.recheck();
  await flush();
  requests[1].allow();
  assert.equal(await start,true);
  const restart = view.recheck();
  await flush();
  requests[2].resolve({data:null});
  assert.equal(await restart,false);
  await change('test');
  for (const timer of timers) timer();
  await flush();
  requests[3].allow();
  await flush();
  assert.equal(view.status,'denied');
  assert.equal(timers.size,0);
});

test('クラウド送信は記録自身の検証属性で拒否し、通常対戦だけを送信する',async()=>{
  const {createEngine,loadSources,runIn} = await import('../../tools/selfplay/engine-host.mjs');
  const {win:w} = createEngine(loadSources());
  const sent = [];
  const session = {user:{id:crypto.randomUUID()}};
  w.POKEKA_SUPABASE = {url:'mock',anonKey:'mock'};
  w.supabase = {createClient:()=>({
    auth:{getSession:async()=>({data:{session}}),onAuthStateChange(){}},
    from(table){
      return {
        select(){return this;},eq(){return Promise.resolve({data:[]});},
        upsert:async()=>({}),insert:async row=>{sent.push([table,row.log_text]);return {};},
      };
    }
  })};
  runIn(w,readFileSync(new URL('../../js/cloud-sync.js',import.meta.url),'utf8'));
  await flush();
  const before = JSON.stringify(w.store.records);
  w.pushHistoryRecord({matchPhase:'verify',log:'verify'});
  w.pushHistoryRecord({verify:{scenarioId:'test'},log:'verify'});
  assert.equal(JSON.stringify(w.store.records),before);
  assert.deepEqual(sent,[]);
  w.pushHistoryRecord({matchPhase:'normal',log:'normal'});
  assert.deepEqual(sent,[['matches','normal']]);
});

test('実機確認の記録は本人・シナリオ・カード定義別。ログアウト後は読み書きできない',async()=>{
  const {view,change,ctx,requests} = fixture();
  const storage = new Map();
  ctx.CATALOG_SNAPSHOT = {contentHash:'v1'};
  ctx.localStorage = {
    getItem:key=>storage.get(key)??null,
    setItem:(key,value)=>storage.set(key,value),
    removeItem:key=>storage.delete(key)
  };
  const login = async subject => {
    await change(subject);
    requests.at(-1).allow();
    await flush();
  };
  const def = {id:'search',checks:['シアノ']};
  const date = new Date().toISOString();
  const first = crypto.randomUUID();
  await login(first);
  assert.equal(view.checkedAt(def),null);
  view.saveCheck(def,date);
  assert.equal(view.checkedAt(def),date);
  assert.equal(view.checkedAt({...def,checks:['更新']}),null);
  ctx.CATALOG_SNAPSHOT.contentHash = 'v2';
  assert.equal(view.checkedAt(def),null);
  ctx.CATALOG_SNAPSHOT.contentHash = 'v1';
  await change(null);
  assert.equal(view.checkedAt(def),null);
  assert.throws(()=>view.saveCheck(def,null));
  await login(crypto.randomUUID());
  assert.equal(view.checkedAt(def),null);
  await login(first);
  assert.equal(view.checkedAt(def),date);
  view.saveCheck(def,null);
  assert.equal(view.checkedAt(def),null);
  assert.equal(storage.size,0);
});
