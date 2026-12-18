import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createEngine,loadSources,runIn} from '../../tools/selfplay/engine-host.mjs';

const sources = loadSources();
function setup(withFree=false) {
  const {win:w,ctrl} = createEngine(sources);
  w.location.search = '?verify=1';
  const dom = new Map(), storage = new Map();
  const el = id => {
    if (!dom.has(id)) dom.set(id,{classList:{contains:()=>false,add(){},remove(){},toggle(){}},
      value:"",dataset:{},add(){},focus(){},select(){},scrollIntoView(){},
      addEventListener(){},replaceChildren(){this.children=[]},children:[],append(...v){this.children.push(...v)},
      close(){this.open=false}});
    return dom.get(id);
  };
  const dummy=w.document;
  w.document = new Proxy(w.document,{get:(t,k)=>({
    getElementById:id=>/^(board|battleMenu|screenVerify|free|verify)/.test(id)?el(id):dummy.getElementById(id),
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
  if(withFree){
    w.Option=class {};
    w.DOMException=DOMException;
    w.POKEKA_VERIFY_ACCESS.freeLibrary=()=>w.createFreeLibrary('fixture',()=>allowed);
    w.POKEKA_VERIFY_ACCESS.checkedAt=()=>null;
  }
  runIn(w,fs.readFileSync(new URL('../../js/verify-mode.js',import.meta.url),'utf8'));
  if(withFree) el("verifyEntry").onclick();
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

function conversionFixture(){
  const fixture=setup(true);
  const {w,el,makeLib,save}=fixture;
  const transfer=async(draft=false,raw=save(),removed=false)=>{
    const library=makeLib();
    const id=library.save(raw);
    runIn(w,'verification.leave()');
    const row=el('boardList').children.at(-1);
    const button=row.children.find(b=>b.textContent===(draft?'キュー下書きを作成':'自由検証へ取り込む'));
    assert.ok(button,row.children[1].textContent);
    const rng=w._rngState;
    await button.onclick();
    assert.equal(w._rngState,rng);
    assert.equal(library.read(id),removed?null:raw);
    return el('boardMessage').textContent;
  };
  return {...fixture,transfer};
}

test('B-2 組み込み全件を保存し自由検証へ。実際の開始後の山札・合法手・乱数系列が一致',async()=>{
  const {w,el,start,transfer}=conversionFixture();
  for(const def of w.VERIFY_SCENARIOS){
    await start(def);
    w.rng();
    const seed=w.S.rngState;
    const moves=()=>['you','cpu'].map(k=>JSON.stringify(w.legalMoves(w.S,k)));
    const before=moves();
    const decks=['you','cpu'].map(k=>Array.from(w.S[k].deck,c=>c.name));
    assert.equal(await transfer(),'',def.id+' '+el('boardMessage').textContent);
    const input=JSON.parse(el('freeInput').value);
    assert.equal(input.rngSeed,seed);
    for(const [i,k] of ['you','cpu'].entries()){
      assert.deepEqual(input[k].deckTop,decks[i].slice().reverse());
      assert.deepEqual(input[k].deckRest,{});
    }
    await el('freeStart').onclick();
    assert.equal(w.S.verify.source,'free');
    assert.equal(w._rngState,seed);
    assert.deepEqual(moves(),before);
    assert.equal(w.rng(),((seed*1664525+1013904223)>>>0)/4294967296);
  }
});

test('B-2 進化・ドロー後から下書きを作る。識別情報や前の入力を含めず、公開も保存もしない',async()=>{
  const {w,start,transfer,el,storage}=conversionFixture();
  await start();
  const id=w.S.matchId;
  w.S.verify.title='非公開の元タイトル';
  const evolve=w.legalMoves(w.S,'you').find(m=>m.type==='evolve'&&m.legal);
  assert.ok(w.applyMove(w.S,evolve).ok);
  assert.ok(w.applyMove(w.S,{type:'resolvePending',player:'you',selection:[w.S.pending.candidates[1].value]}).ok);
  el('freePurpose').value='前の目的';
  el('freeExpected').value='前の期待';
  assert.equal(await transfer(true),'');
  const raw=el('freeOutput').value, draft=JSON.parse(raw);
  assert.equal(draft.scenario.id,'draft');
  assert.deepEqual(draft.scenario,JSON.parse(el('freeInput').value));
  assert.deepEqual(draft.scenario.you.hand,['基本超エネルギー','ハイパーボール']);
  assert.equal(draft.scenario.you.active.enteredTurnOffset,0);
  assert.equal(draft.scenario.you.active.name,'ユンゲラー');
  assert.ok(draft.steps.length && draft.warnings.length && draft.purpose && draft.expected);
  assert.equal(storage.size,1);
  for(const key of [id,'非公開の元タイトル','確認用','前の目的','前の期待','fixture',...storage.keys()])
    assert.ok(!raw.includes(key));
});

test('B-2 表現できない使用履歴・サイド記憶・特殊状態・一時効果を列挙し、既存の入力を維持',async()=>{
  const {w,start,transfer,el}=conversionFixture();
  await start();
  w.S.prizeInfo.you.memo={names:{基本草エネルギー:6},n:6,atOwnTurns:3};
  w.S.you.active.conditions=['poisoned'];
  w.S.you.active.noRetreat=true;
  w.S.cpu.usedOncePerGame={test:true};
  w.S.you.__abilityNameUsed={test:3};
  w.S.you.koNames={at:2,list:[{name:'ケーシィ',cause:null}]};
  w.S.catalogItemBan={side:'you',stage:1};
  w.S.turnActions.retreated=true;
  w.S.__damageMods=[{ownerKey:'you',ownAtSet:3,filter:{types:['fighting']},
    value:{amount:30,target:'opponentActive'},source:'確認用'}];
  el('freeInput').value='編集中';
  const reason=await transfer(true);
  for (const label of ['サイド','特殊状態','にげる禁止','対戦中1回','同名特性','きぜつ','グッズ','ドロー','ダメージ修正'])
    assert.ok(reason.includes(label),reason);
  assert.equal(el('freeInput').value,'編集中');
  assert.equal(el('freeOutput').value,'');
});

test('B-2 ロケット団のラムダ使用後はサポート名を省略せず、取り込みも下書きも拒否',async()=>{
  const {w,start,transfer,el}=conversionFixture();
  for(const draft of [false,true]){
    await start(w.VERIFY_SCENARIOS.find(d=>d.id==='pool-factory'));
    for (const name of ['ロケット団のファクトリー','ロケット団のラムダ']){
      const move=w.legalMoves(w.S,'you').find(m=>m.legal&&m.type==='playTrainer'&&m.cardName===name);
      assert.ok(w.applyMove(w.S,move).ok);
    }
    const pick=w.S.pending.candidates.find(c=>c.label.includes('ポケパッド'));
    assert.ok(w.applyMove(w.S,{type:'resolvePending',player:'you',selection:[pick.value]}).ok);
    const message=await transfer(draft);
    assert.match(message,/自由検証への変換対象外/);
    assert.match(message,/保存した盤面はそのまま残っています/);
    assert.match(message,/この盤面から再開/);
    assert.match(message,/サポートの使用履歴/);
    assert.equal(el('freeInput').value,'');
    assert.equal(el('freeOutput').value,'');
  }
});

test('B-2 乱数0・範囲外の番・進化時点・2枚組スタジアムを拒否し、保存地点は再開可能',async()=>{
  const {w,start,transfer,el}=conversionFixture();
  for(const [patch,reason] of [
    [s=>s.rngState=0,/乱数状態が0/],
    [s=>s.cpu.ownTurns=601,/番数/],
    [s=>s.you.active.enteredTurn=0,/場に出た番/],
    [s=>Object.assign(s,{stadium:'伝説の溶岩洞（左）',stadiumPartner:'伝説の溶岩洞（右）',stadiumOwner:'you'}),/2枚組/]
  ]){
    await start();
    patch(w.S);
    assert.match(await transfer(),reason);
    await el('boardList').children.at(-1).children[2].onclick();
    assert.equal(w.S.verify.source,'board');
  }
});

test('B-2 置換キャンセル・許可失効・再確認中の保存変更では取り込まない',async()=>{
  for(const mode of ['cancel','deny','changed']){
    const {w,start,el,transfer,storage}=conversionFixture();
    await start();
    el('freeInput').value='入力中';
    w.confirm=()=>mode!=='cancel';
    let checks=0;
    w.POKEKA_VERIFY_ACCESS.recheck=async()=>{
      checks++;
      if(mode==='changed')storage.clear();
      return mode!=='deny';
    };
    const message=await transfer(true,undefined,mode==='changed');
    if(mode==='changed')assert.match(message,/変わりました/);
    assert.equal(checks,1);
    assert.equal(el('freeInput').value,'入力中');
    assert.equal(el('freeOutput').value,'');
  }
});
