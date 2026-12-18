import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createEngine,loadSources,runIn} from '../../tools/selfplay/engine-host.mjs';

const sources = loadSources();
function setup() {
  const {win:w,ctrl} = createEngine(sources);
  w.location.search = '?verify=1';
  const dom = new Map(), storage = new Map();
  const el = id => {
    if (!dom.has(id)) dom.set(id,{classList:{contains:()=>false,add(){},remove(){},toggle(){}},
      addEventListener(){},replaceChildren(){this.children=[]},children:[],append(...v){this.children.push(...v)},
      close(){this.open=false}});
    return dom.get(id);
  };
  const dummy=w.document;
  w.document = new Proxy(w.document,{get:(t,k)=>({
    getElementById:id=>/^(board|battleMenu|screenVerify)/.test(id)?el(id):dummy.getElementById(id),
    querySelector:()=>null,
    createElement:tag=>new Proxy(el(Symbol()),{get:(t,k)=>k in t?t[k]:dummy.createElement(tag)[k]})
  })[k] || t[k]});
  w.localStorage={get length(){return storage.size},key:i=>[...storage.keys()][i],
    getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  for (const f of ['scenarios','free','board','access'])
    runIn(w,fs.readFileSync(new URL('../../js/verify-'+f+'.js',import.meta.url),'utf8'));
  let allowed=true;
  const makeLib=()=>w.createVerifyLibrary('board:',()=>allowed,w.boardSummary,true);
  w.POKEKA_VERIFY_ACCESS={allowed:()=>allowed,recheck:async()=>allowed,boardLibrary:makeLib};
  runIn(w,fs.readFileSync(new URL('../../js/verify-mode.js',import.meta.url),'utf8'));
  const start = async (d=w.VERIFY_SCENARIOS[0])=>assert.ok(await w.startScenario(d));
  const codec=runIn(w,'verifyBoard');
  const save=()=>codec.encode(codec.capture(w.S),
    {type:'verify',scenarioId:w.S.verify.scenarioId,title:w.S.verify.title},'確認用');
  const menuSave=()=>{
    el('battleMenu').open=true;
    runIn(w,'verification.menu()');
    el('boardOpen').onclick();
    return el('boardSave').onclick();
  };
  return {w,ctrl,codec,start,save,el,menuSave,makeLib,storage,deny:()=>{allowed=false}};
}

test('組み込み全件の保存と復元で両者の盤面・合法手・乱数状態が一致',async()=>{
  const {w,start,save,codec}=setup();
  for(const d of w.VERIFY_SCENARIOS){
    await start(d);
    const before=JSON.stringify(w.S);
    const raw=save();
    const {state}=codec.read(raw);
    assert.equal(JSON.stringify(w.S),before);
    assert.equal(codec.capture(state),codec.capture(w.S),d.id);
    for (const k of ['you','cpu'])
      assert.equal(JSON.stringify(w.legalMoves(state,k)),JSON.stringify(w.legalMoves(w.S,k)),d.id);
    assert.ok(!raw.includes(w.S.matchId));
  }
});

test('実際の保存・再開・やり直しで乱数0を含む系列と山札が一致。記録は分離',async()=>{
  for(const seed of [0,1,4294967295]){
    const {w,start,el,menuSave,storage}=setup();
    await start();
    const history=JSON.stringify(w.store);
    w.S.rngState=w._rngState=seed;
    await menuSave();
    assert.equal(storage.size,1,el('boardNote').textContent);
    const raw=[...storage.values()][0];
    const next=()=>[w.S.you.deck.pop().name,w.rng()<0.5,w.rng(),Array.from(w.shuffle(w.S.you.deck),c=>c.name),w.S.rngState];
    const expected=next();
    runIn(w,'verification.leave()');
    await el('boardList').children[0].children[2].onclick();
    assert.equal(w.S.rngState,seed);
    assert.equal(w._rngState,seed);
    assert.deepEqual(next(),expected);
    assert.ok(await runIn(w,'verification.restart()'));
    assert.deepEqual(next(),expected);
    assert.equal([...storage.values()][0],raw);
    assert.equal(w.buildActionsFileText(),'');
    w.saveMatchRecord('you',true);
    w.handleDraw();
    assert.equal(w.nextMatchCtx,null);
    assert.equal(JSON.stringify(w.store),history);
  }
});

test('効果選択中・自動進行・きぜつ・未対応状態を拒否。進化後の保存は独立',async()=>{
  const {w,start,save,codec}=setup();
  await start();
  for(const patch of [{pending:{}},{phase:'相手の番'},{koQueue:[{}]},{setupComplete:false},
      {over:true},{unknown:true},{verify:null},{stadium:'ゼロの大空洞',stadiumOwner:'you'}]){
    const copy={...w.S,...patch};
    assert.throws(()=>codec.read(codec.encode(codec.capture(copy),
      {type:'verify',scenarioId:'test',title:'test'},'test')));
  }
  const move=w.legalMoves(w.S,'you').find(m=>m.type==='evolve'&&m.legal);
  assert.ok(w.applyMove(w.S,move).ok);
  assert.throws(save,/選択/);
  const p=w.S.pending;
  assert.ok(w.applyMove(w.S,{type:'resolvePending',player:p.responder,selection:[p.candidates[1].value]}).ok);
  const raw=save();
  const old=JSON.stringify(w.S.you);
  w.S.you.hand.pop();
  assert.equal(JSON.stringify(codec.read(raw).state.you),old);
});

test('使用制限・きぜつ履歴・特殊状態・一時効果を保持し、破損や非互換を拒否',async()=>{
  const {w,start,save,codec}=setup();
  await start();
  Object.assign(w.S.you,{koNames:{at:2,list:[{name:'ケーシィ',cause:'attackDamage'}]},
    koDuringOpponentTurnAtOwnTurns:2,koByAttackDamageDuringOpponentTurnAtOwnTurns:2,
    attachedTurn:true,supporterUsed:true,stadiumUsed:true,__abilityNameUsed:{test:3},usedOncePerGame:{test:true}});
  Object.assign(w.S.you.active,{conditions:['paralyzed'],paralyzedAtOwnTurns:3,noRetreat:true,
    abilityUsed:true,atkBanned:true,dmg:10});
  w.S.turnActions.retreated=true;
  const raw=save();
  assert.equal(codec.capture(codec.read(raw).state),codec.capture(w.S));
  for (const mutate of [d=>d.compatVersion++,d=>d.schemaVersion++,d=>d.state.rngState=-1,
      d=>d.state.you.active.maxhp++,d=>d.state.you.active.name='未登録',d=>d.state.you.active.x=true,
      d=>d.state.you.deck[0].constructor='x',d=>d.state.verify=true,d=>d.state.you.prizes=[]]){
    const data=JSON.parse(raw);
    mutate(data);
    assert.throws(()=>codec.read(JSON.stringify(data)));
  }
  const data=JSON.parse(raw);
  data.catalog.contentHash='a'.repeat(64);
  assert.ok(codec.read(JSON.stringify(data)).changed);
});

test('保存再確認中の盤面変更・対戦切替・二重操作・許可失効',async()=>{
  for (const change of ['board','match','deny','duplicate']){
    const {w,start,menuSave,el,storage,deny}=setup();
    await start();
    let finish;
    w.POKEKA_VERIFY_ACCESS.recheck=()=>new Promise(r=>finish=r);
    const promise=menuSave();
    if(change==='board')w.S.you.deck.pop();
    if(change==='match')w.S.matchId+='new';
    if(change==='deny')deny();
    if(change==='duplicate')await el('boardSave').onclick();
    finish(true);
    await promise;
    assert.equal(storage.size,change==='duplicate'?1:0);
  }
});

test('相手の自動進行が終わった次の自分の番で保存可能。未解決の効果は拒否',async()=>{
  const {w,ctrl,start,save,codec}=setup();
  await start();
  w.execEndTurn();
  assert.throws(save,/自動進行/);
  for(let i=0;i<200 && w.S.phase==='相手の番'&&!w.S.pending;i++) ctrl.queue.shift()();
  assert.equal(w.S.phase,'自分の番');
  w.S.catalogAfterKO=[];
  assert.equal(codec.capture(codec.read(save()).state),codec.capture(w.S));
  w.S.catalogAfterKO.push({});
  assert.throws(save);
});

test('利用者別の保存枠、破損した盤面の削除、件数・容量上限、権限失効',async()=>{
  const {w,start,save,makeLib,storage,deny}=setup();
  await start();
  const raw=save(), lib=makeLib(), other=w.createVerifyLibrary('other:',()=>true,w.boardSummary,true);
  const id=lib.save(raw);
  assert.equal(other.list().entries.length,0);
  assert.equal(other.read(id),null);
  storage.set('board:'+id,'{');
  assert.equal(lib.list().entries[0].title,'読み込めない盤面');
  lib.remove(id);
  for(let i=0;i<30;i++)lib.save(raw);
  assert.throws(()=>lib.save(raw),/上限/);
  assert.equal(lib.list().entries.length,30);
  storage.clear();
  storage.set('board:'+id,'a'.repeat(512*1024));
  assert.throws(()=>lib.save(raw),/上限/);
  deny();
  assert.throws(()=>lib.read(id));
  assert.throws(()=>lib.remove(id));
  assert.throws(()=>lib.save(raw));
});

test('ごうきんビルドのエネルギー分配、カースドボムのサイド取得後も再開可能',async()=>{
  for (const [id,type,name] of [['archaludon','evolve','ブリジュラスex'],['bomb','useAbility','サマヨール']]){
    const {w,start,codec,save}=setup();
    await start(w.VERIFY_SCENARIOS.find(d=>d.id===id));
    const m=w.legalMoves(w.S,'you').find(m=>m.legal && m.type===type && m.cardName===name);
    assert.ok(w.applyMove(w.S,m).ok);
    const picks=id==='archaludon'?[1,0,1]:[0,0,0,0,0,0];
    for(const i of picks){
      const p=w.S.pending;
      if(!p)break;
      assert.ok(w.applyMove(w.S,{type:'resolvePending',player:p.responder,selection:[p.candidates[i].value]}).ok);
    }
    assert.equal(w.S.pending,null);
    const {state}=codec.read(save());
    assert.equal(codec.capture(state),codec.capture(w.S));
    if(id==='archaludon'){
      assert.equal(state.you.active.energies[0].name,'基本鋼エネルギー');
      assert.equal(state.you.bench[0].energies[0].type,w.S.you.bench[0].energies[0].type);
    }else assert.equal(state.you.prizes.length,1);
  }
});

test('ラムダ使用後に保存・再開しても、ファクトリーで2枚引けるのは1回だけ',async()=>{
  const {w,start,menuSave,storage,el}=setup();
  await start(w.VERIFY_SCENARIOS.find(d=>d.id==='pool-factory'));
  const find=(type,name)=>w.legalMoves(w.S,'you').find(m=>m.type===type&&m.legal&&(!name||m.cardName===name));
  const play=m=>assert.ok(w.applyMove(w.S,m).ok);
  play(find('playTrainer','ロケット団のファクトリー'));
  assert.equal(find('useGrantedAction'),undefined);
  play(find('playTrainer','ロケット団のラムダ'));
  const choice=w.S.pending.candidates.find(c=>!c.disabled&&c.label.includes('ポケパッド'));
  play({type:'resolvePending',player:'you',selection:[choice.value]});
  assert.ok(find('useGrantedAction'));
  const before=JSON.stringify(w.S.you.supportersPlayed);
  await menuSave();
  assert.equal(storage.size,1,el('boardNote').textContent);
  runIn(w,'verification.leave()');
  await el('boardList').children[0].children[2].onclick();
  assert.equal(JSON.stringify(w.S.you.supportersPlayed),before);
  assert.ok(w.S.you.supporterUsed);
  const size=w.S.you.hand.length;
  play(find('useGrantedAction'));
  assert.equal(w.S.you.hand.length,size+2);
  assert.equal(find('useGrantedAction'),undefined);
});

test('相手の過去のサポート名も保持し、旧名は正規化、異種カードや不正な番数は拒否',async()=>{
  const {w,start,save,codec}=setup();
  await start();
  w.S.cpu.supportersPlayed={at:w.S.cpu.ownTurns-1,list:['シアノ']};
  const raw=save();
  const data=JSON.parse(raw);
  const played=data.state.cpu.supportersPlayed;
  assert.deepEqual(played,{at:w.S.cpu.ownTurns-1,list:['シアノ']});
  w.CARD_NAME_ALIASES['テスト用旧名']='シアノ';
  played.list=['テスト用旧名'];
  assert.equal(codec.read(JSON.stringify(data)).state.cpu.supportersPlayed.list[0],'シアノ');
  for(const invalid of [[],['ポケパッド'],['ケーシィ'],['未登録']]){
    played.list=invalid;
    assert.throws(()=>codec.read(JSON.stringify(data)));
  }
  played.list=['シアノ'];
  played.at=w.S.cpu.ownTurns+1;
  assert.throws(()=>codec.read(JSON.stringify(data)));
});
