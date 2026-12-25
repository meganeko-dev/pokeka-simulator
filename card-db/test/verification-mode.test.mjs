import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createEngine, loadSources, runIn } from '../../tools/selfplay/engine-host.mjs';

const sources = loadSources();
const script = name => fs.readFileSync(new URL('../../js/'+name+'.js', import.meta.url),'utf8');
const names = cards => Array.from(cards, c => c.name);

function setup(queue = false) {
  const {win:w, ctrl} = createEngine(sources);
  w.location.search = '?verify=1';
  w.POKEKA_VERIFY_ACCESS = {allowed:()=>true,recheck:async()=>true};
  // 実際の盤面・選択処理を使い、ブラウザの描画だけを省略する。
  const dummy = w.document;
  const get = id => id === 'screenVerify' ? {classList:{contains:()=>false,toggle(){}}} : dummy.getElementById(id);
  w.document = new Proxy(dummy,{get:(t,k) => k === 'getElementById' ? get : t[k]});
  runIn(w,script('verify-scenarios'));
  if (queue) {
    runIn(w,script('verify-queue'));
    runIn(w,script('verify-queue-ui'));
  }
  runIn(w,script('verify-mode'));
  const start = async id => {
    const def = w.VERIFY_SCENARIOS.find(d=>d.id===id);
    assert.ok(await w.startScenario(def),id);
    return def;
  };
  const move = (type,name) => {
    const choice = w.legalMoves(w.S,'you').find(m=>m.legal && m.type===type &&
      (!name || (type==='attack' ? m.attackName : m.cardName)===name));
    assert.ok(choice,name||type);
    assert.ok(w.applyMove(w.S,choice).ok);
  };
  function select(...indices) {
    const p = w.S.pending;
    assert.ok(Number.isInteger(p.id));
    const selection = indices.map(i=>p.candidates[i].value);
    assert.ok(w.applyMove(w.S,{type:'resolvePending',player:p.responder,selection}).ok);
  }
  // 選べる候補をカード名（またはポケモン名）で選ぶ
  function pick(...labels) {
    const used = new Set();
    select(...labels.map(label => {
      const i = w.S.pending.candidates.findIndex((c,j)=>!used.has(j) && !c.disabled && c.label.includes(label));
      assert.ok(i>=0,label);
      used.add(i);
      return i;
    }));
  }
  // 相手の番（自動）を進める。選択待ちか、自分の番になったら止まる（相手のサイドも画面で人が選ぶ）
  function opponentTurn() {
    for(let i=0;i<200 && w.S.phase==='相手の番' && !w.S.pending;i++) {
      assert.ok(ctrl.queue.length);
      ctrl.queue.shift()();
    }
  }
  const can = (type,name) => w.legalMoves(w.S,'you').some(m=>m.legal && m.type===type &&
    (!name || (type==='attack' ? m.attackName : m.cardName)===name));
  return {w,ctrl,start,move,select,pick,opponentTurn,can};
}

test('全定義をデッキなしで開始・再開始。乱数、山札、定義、初期化を照合', async()=>{
  const {w,start} = setup();
  w.store.decks = [];
  const raw = JSON.stringify(w.VERIFY_SCENARIOS);
  assert.equal(w.VERIFY_SCENARIOS.length,22);
  for (const def of w.VERIFY_SCENARIOS) {
    await start(def.id);
    const first = JSON.stringify(w.S.you);
    const n = w.rng();
    w.S.you.deck.pop();
    await start(def.id);
    assert.equal(JSON.stringify(w.S.you),first);
    assert.equal(w.rng(),n);
    assert.equal(w.S.pendingSeq,0);
    assert.equal(w.S.phase,'自分の番');
    assert.equal(w.boardSnapshots.length,1);
    assert.ok(w.S.recordSaved && w.S.verify);
    assert.match(w.logLines[0].text,/検証モード/);
  }
  assert.equal(JSON.stringify(w.VERIFY_SCENARIOS),raw);
});

test('ユンゲラーとふしぎなアメ経由のフーディン：任意効果、ドロー順、当番の進化不可',async()=>{
  const {w,start,move,select} = setup();
  for (const id of ['kadabra','candy']) {
    for (const yes of [false,true]) {
      const d = await start(id);
      if (id==='candy') {
        move('playTrainer','ふしぎなアメ');
        select(0); select(0);
      } else move('evolve','ユンゲラー');
      assert.match(w.S.pending.catalogLabel,/サイコドロー/);
      const size = w.S.you.deck.length;
      select(yes?1:0);
      assert.deepEqual(names(w.S.you.hand),yes ? Array.from(d.you.deckTop) : []);
      assert.equal(w.S.you.deck.length,size-w.S.you.hand.length);
      assert.equal(w.S.pending,null);
    }
  }
  await start('candy');
  w.S.you.active.enteredTurn = w.S.you.ownTurns;
  assert.equal(w.rareCandyOptions(w.S,'you').length,0);
});

test('ごうきんビルド：同じ対象、分配、途中終了',async()=>{
  const {w,start,move,select} = setup();
  for (const second of [0,1,null]) {
    await start('archaludon');
    move('evolve','ブリジュラスex');
    select(1); select(0);
    if (second===null) select(); else select(second);
    assert.equal(w.S.pending,null);
    assert.equal(w.S.you.active.energies.length,second===0 ? 2 : 1);
    assert.equal(w.S.you.bench[0].energies.length,second===1 ? 1 : 0);
    assert.equal(w.S.you.trash.length,second===null ? 1 : 0);
  }
});

test('カースドボム：両側のサイド・繰り上げと同時勝敗、タイブレークなし',async()=>{
  const {w,start,move,select} = setup();
  for (const draw of [false,true]) {
    await start('bomb');
    if(draw) w.S.you.prizes.length = w.S.cpu.prizes.length = 1;
    move('useAbility','サマヨール');
    for(let i=0;i<6 && w.S.pending;i++) select(0);
    assert.equal(w.S.pending,null);
    assert.equal(w.S.you.prizes.length,draw?0:1);
    assert.equal(w.S.cpu.prizes.length,draw?0:1);
    assert.equal(w.S.over,draw);
    assert.equal(w.nextMatchCtx,null);
    if(!draw) {
      assert.equal(w.S.you.active.name,'ドラメシヤ');
      assert.equal(w.S.cpu.active.name,'ケーシィ');
    }
  }
});

test('ロック闘エネルギーの保護対象とブーメランエネルギーの付けなおし',async()=>{
  const {w,start,move,select} = setup();
  await start('rock');
  move('attack','かみくだく');
  assert.ok(w.S.cpu.active.dmg>0);
  assert.deepEqual(names(w.S.cpu.active.energies),['ロック闘エネルギー']);
  await start('rock');
  const other = w.S.cpu.bench[0];
  other.energies = w.S.cpu.active.energies;
  assert.equal(!!w.catalogAttackPrevented(other,'you','effect',w.S.you.active),false);
  await start('boomerang');
  move('attack','リューノバスター');
  select(0,1,2); select(0);
  assert.deepEqual(names(w.S.you.active.energies),['ブーメランエネルギー']);
  assert.deepEqual(names(w.S.you.trash),['基本闘エネルギー','基本闘エネルギー']);
});

test('ハイパーボールのコストと検索後にシアノを使う。選択途中からも再開始できる',async()=>{
  const {w,start,move,select} = setup();
  for (const restart of [true,false]) {
    await start('search');
    move('playTrainer','ハイパーボール');
    select(1,2); select(0);
    assert.equal(w.S.you.hand[0].name,'シアノ');
    move('playTrainer','シアノ');
    assert.equal(w.S.pending.purpose,'catalog:cyrano#a1'); // WP-1B B5: シアノはカタログの効果の選択（旧処理の専用の画面ではない）
    if(restart) await start('search');
    else {
      const selection = w.S.you.deck.filter(c=>c.kind==='pokemon');
      assert.equal(selection.length,3);
      assert.ok(w.applyMove(w.S,{type:'resolvePending',player:'you',selection}).ok);
      assert.equal(w.S.you.hand.length,4);
    }
    assert.equal(w.S.pending,null);
  }
});

test('不正な定義やパラメータなしの直接開始では現在の盤面を保持',async()=>{
  const {w,start} = setup();
  const d = await start('kadabra');
  const before = w.S;
  for(const patch of [{schemaVersion:2},{id:'rock'},{pending:{}},{phase:'cpu'},
    ...[{active:'ハイパーボール'},{active:{name:'ケーシィ',energies:['ユンゲラー']}},{hand:['未登録']},
      {deckRest:{ケーシィ:-1}},{deckRest:{ケーシィ:100000}},{flags:{unsupported:true}}].map(p=>({you:{...d.you,...p}}))]) {
    const bad = {...d,...patch};
    w.VERIFY_SCENARIOS[0] = bad;
    assert.equal(await w.startScenario(bad),false);
    assert.equal(w.S,before);
  }
  w.location.search = '';
  assert.equal(await w.startScenario(w.VERIFY_SCENARIOS[1]),false);
});

test('勝敗・undo・未決着・再開始で保存と完全ログを抑止。通常の引き分けは維持',async()=>{
  const {w,start} = setup();
  w.store.records = [{id:'existing',mode:'cpu',finished:true,winner:'you',myDeckId:'deck',myVer:1}];
  const before = JSON.stringify(w.store);
  const stats = JSON.stringify(w.winStats('deck',1));
  for (const winner of ['自分','相手']) {
    await start('kadabra');
    w.pushUndo();
    w.S.recordSaved = false;
    w.endGame(winner);
    assert.equal(w.buildActionsFileText(),'');
    w.doUndo();
    w.saveMatchRecord(null,false);
    runIn(w,'verification.leave()');
    assert.equal(JSON.stringify(w.store),before);
    assert.equal(JSON.stringify(w.winStats('deck',1)),stats);
  }
  w.S = {seriesId:'normal',matchId:'normal'};
  w.handleDraw();
  assert.equal(w.nextMatchCtx.parentMatchId,'normal');
});

// 相手デッキを増やす計画の実機確認の盤面（docs/opponent-pool-device-check-2026-12-17.md）
test('タケルライコex：きょくらいごうの枚数、ブラッドムーンのコストと次の番、ツールスクラッパー',async()=>{
  const {w,start,move,select,pick,opponentTurn,can} = setup();
  for (const n of [0,3,4]) {
    await start('pool-bolt');
    move('attack','きょくらいごう');
    select(...Array(n).keys());
    assert.equal(w.S.you.trash.length,n);
    assert.equal(w.S.cpu.active.dmg,n*70);
  }
  await start('pool-bloodmoon');
  assert.equal(w.S.you.active.energies.length,3);
  move('attack','ブラッドムーン');
  assert.equal(w.S.cpu.active.dmg,240);
  opponentTurn();
  assert.equal(w.S.phase,'自分の番');
  assert.equal(w.S.you.active.name,'ガチグマ アカツキex');
  assert.equal(can('attack'),false);
  await start('pool-bloodmoon');
  w.S.cpu.prizes = w.S.you.prizes.slice(); // 相手がサイドを取っていなければ足りない
  assert.equal(can('attack'),false);
  await start('pool-scrapper');
  move('playTrainer','ツールスクラッパー');
  assert.equal(w.S.pending.max,2);
  pick('自分の メガガルーラ','相手の メガガルーラ');
  assert.deepEqual(names(w.S.you.trash),['ツールスクラッパー','ふうせん']);
  assert.deepEqual(names(w.S.cpu.trash),['ヒーローマント']);
  assert.equal(w.S.cpu.bench[0].tool.name,'ふうせん');
});

test('メガサメハダーex：よくばるキバの2枚、ハングリージョーの120と270、連携',async()=>{
  const {w,start,move,pick} = setup();
  await start('pool-sharpedo-bite');
  move('attack','よくばるキバ');
  assert.equal(w.S.cpu.active.dmg,70);
  assert.deepEqual(names(w.S.you.hand),['ポケパッド','ハイパーボール']);
  await start('pool-sharpedo-bite');
  move('attack','ハングリージョー');
  assert.equal(w.S.cpu.active.dmg,120);
  await start('pool-sharpedo-combo');
  move('useAbility','シャリタツ');
  assert.deepEqual(names(w.S.pending.candidates.filter(c=>!c.disabled).map(c=>c.value)),['ロケット団のラムダ']);
  pick('ロケット団のラムダ');
  move('playTrainer','ロケット団のラムダ'); pick('くさりもち');
  move('useAbility','ストリンダー'); pick('基本悪エネルギー'); pick('メガサメハダーex');
  move('useAbility','モモワロウex'); pick('メガサメハダーex');
  const a = w.S.you.active;
  assert.deepEqual([a.name,a.dmg,a.energies.length,Array.from(a.conditions)],['メガサメハダーex',20,2,['poisoned']]);
  move('attack','ハングリージョー');
  assert.equal(w.S.cpu.active.dmg,270);
});

test('メガドリュウズex：メタルメーカー、サーチ3種、ほりくずす、マキシマムドリル',async()=>{
  const {w,start,move,pick,select} = setup();
  await start('pool-excadrill-setup');
  move('useAbility','メタング');
  pick('基本鋼エネルギー','基本鋼エネルギー'); pick('ゲノセクトex'); pick('メタング');
  move('useAbility','ゲノセクトex'); pick('メガドリュウズex','メタグロス');
  move('playTrainer','プレシャスキャリー'); pick('モグリュー','ダンバル');
  move('playTrainer','ロケット団のレシーバー'); pick('ロケット団のラムダ');
  assert.equal(w.S.you.active.energies.length,1);
  assert.deepEqual(names(w.S.you.bench),['メタング','モグリュー','ダンバル']);
  assert.equal(w.S.you.bench[0].energies.length,1);
  assert.deepEqual(names(w.S.you.hand).sort(),['メガドリュウズex','メタグロス','ロケット団のラムダ'].sort());
  await start('pool-excadrill-attack');
  move('attack','ほりくずす');
  assert.equal(w.S.cpu.active.dmg,90);
  assert.deepEqual(names(w.S.cpu.trash),['ポケパッド','ハイパーボール']);
  await start('pool-excadrill-attack');
  move('attack','マキシマムドリル');
  assert.equal(w.S.pending.min,3); // HP330がちょうどきぜつし、サイドを3枚取る
  select(0,1,2);
  assert.equal(w.S.you.prizes.length,3);
});

test('ストリンダー：なかまをよぶ、バッドアッパー、デスピリオド、ファクトリー、ハッサク',async()=>{
  const {w,start,move,pick,select,opponentTurn,can} = setup();
  await start('pool-toxel');
  move('attack','なかまをよぶ'); pick('エレズン','マシマシラ');
  assert.deepEqual(names(w.S.you.bench),['メガガルーラex','エレズン','マシマシラ']);
  await start('pool-absol');
  move('useAbility','ストリンダー'); pick('基本悪エネルギー'); pick('アラブルタケ');
  assert.deepEqual([w.S.you.bench[1].dmg,w.S.you.bench[1].energies.length],[20,1]);
  move('attack','デスピリオド');
  assert.equal(w.S.cpu.active,null);
  select(0,1,2);
  assert.equal(w.S.you.prizes.length,3);
  await start('pool-factory');
  move('playTrainer','ロケット団のファクトリー');
  assert.equal(can('useGrantedAction'),false);
  move('playTrainer','ロケット団のラムダ'); pick('ポケパッド');
  move('useGrantedAction');
  assert.equal(w.S.you.hand.length,3);
  assert.equal(can('useGrantedAction'),false);
  await start('pool-hassel');
  assert.equal(can('playTrainer','ハッサク'),false);
  move('endTurn');
  opponentTurn();
  assert.equal(w.S.pending.responder,'cpu'); select(0); // 相手が取るサイド
  assert.equal(w.S.pending.responder,'you'); pick('メガガルーラex');
  opponentTurn();
  assert.equal(w.S.phase,'自分の番');
  assert.ok(names(w.S.you.trash).includes('エレズン'));
  const size = w.S.you.hand.length;
  move('playTrainer','ハッサク');
  assert.deepEqual([w.S.pending.candidates.length,w.S.pending.max],[8,3]);
  select(0,1,2);
  assert.equal(w.S.you.hand.length,size-1+3);
});

test('メガルカリオZex：2種類のリオル、特性とワザ、メタグロス、支えるトレーナーズ',async()=>{
  const {w,start,move,select,pick,can} = setup(), SVM = 'リオル（SVM-064）';
  const shown = () => names(w.S.pending.candidates.filter(c=>!c.disabled).map(c=>c.value));
  await start('pool-riolu');
  assert.deepEqual([w.S.you.active.hp,w.S.you.bench[0].hp],[70,80]);
  move('playTrainer','なかよしポフィン');
  assert.deepEqual(shown().sort(),['ダンバル',SVM].sort());
  pick(SVM,'ダンバル');
  assert.equal(w.S.you.bench.length,3);
  assert.equal(w.evolveTargets(w.S.you,'メガルカリオZex').length,2);
  await start('pool-riolu');
  move('attack','でんこうせっか');
  assert.ok([10,30].includes(w.S.cpu.active.dmg));

  for (const [supporter,damage] of [[null,240],['からておうの稽古',280],['コルニの本気',300]]) {
    await start('pool-lucarioz');
    move('useAbility','メガルカリオZex');
    assert.deepEqual(shown().sort(),['からておうの稽古','コルニの本気']);
    pick(supporter || 'からておうの稽古');
    if (supporter) move('playTrainer',supporter);
    move('attack','ダンシングフィスト');
    assert.equal(w.S.cpu.active.dmg, damage, String(supporter));
  }

  await start('pool-metagross');
  move('attack','はねかえす');
  assert.equal(w.S.pending.responder,'cpu'); // 出すポケモンは相手が選ぶ（1人回しなので画面に出る）
  pick('ニャースex');
  assert.equal(w.S.cpu.active.name,'ニャースex');
  assert.equal(w.S.cpu.bench.find(p=>p.name==='メガサメハダーex').dmg,60);
  for (const [picks,damage,left] of [[[0],150,4],[[1,2,3],300,1]]) { // 0番は「使わない」
    await start('pool-metagross');
    move('attack','メタリックハンマー');
    select(...picks);
    assert.deepEqual([w.S.cpu.active.dmg,w.S.you.active.energies.length],[damage,left]);
  }

  await start('pool-lucarioz-support');
  move('playTrainer','ファイトアリーナ');
  move('useGrantedAction');
  assert.deepEqual([w.S.you.active.dmg,w.S.you.bench[0].dmg,w.S.you.bench[1].dmg],[200,10,30]);
  assert.equal(can('useGrantedAction'),false);
  move('playTrainer','タケシのスカウト');
  assert.equal(w.S.pending.candidates.length,2);
  pick('進化'); pick('メガルカリオZex');
  assert.ok(names(w.S.you.hand).includes('メガルカリオZex'));
  await start('pool-lucarioz-support');
  move('playTrainer','ミツルの思いやり');
  if (w.S.pending) pick('メガルカリオZex');
  assert.deepEqual([w.S.you.active.dmg,w.S.you.active.energies.length],[0,0]);
  assert.equal(names(w.S.you.hand).filter(n=>n==='基本鋼エネルギー').length,2);
});

// 全出所共通。新規の確認対象に前提チェックがなければ登録テストを失敗させる。
// 既知不具合は直前の状態までを確認し、修正後の結果はここで要求しない。
test('キュー全件の登録前確認・再開始・対戦履歴の分離',async()=>{
  const {w,move,select} = setup(true);
  const before = JSON.stringify(w.store);
  const checks = {
    'kadabra-decline'(){
      move('evolve','ユンゲラー');
      assert.match(w.S.pending.catalogLabel,/サイコドロー/);
    },
    'candy-blocked'(){
      assert.equal(w.S.you.active.name,'ケーシィ');
      assert.deepEqual(names(w.S.you.hand),['ふしぎなアメ','フーディン']);
      assert.equal(w.rareCandyOptions(w.S,'you').length,0);
    },
    'search-chain'(){
      move('playTrainer','ハイパーボール');
      select(1,2); select(0);
      move('playTrainer','シアノ');
      assert.equal(w.S.pending.purpose,'catalog:cyrano#a1'); // WP-1B B5: シアノはカタログの効果の選択（旧処理の専用の画面ではない）
    },
    'pool-riolu'(){
      assert.deepEqual([w.S.you.active.hp,w.S.you.bench[0].hp],[70,80]);
      assert.equal(w.evolveTargets(w.S.you,'メガルカリオZex').length,2);
      move('playTrainer','なかよしポフィン');
      assert.equal(w.S.pending.candidates.length,2);
    },
    'pool-lucarioz'(){
      move('useAbility','メガルカリオZex');
      assert.equal(w.S.pending.candidates.length,2);
    },
    'pool-metagross'(){
      move('attack','はねかえす');
      assert.equal(w.S.pending.responder,'cpu');
    },
    'pool-lucarioz-support'(){
      move('playTrainer','ファイトアリーナ');
      move('useGrantedAction');
      assert.deepEqual([w.S.you.active.dmg,w.S.you.bench[0].dmg,w.S.you.bench[1].dmg],[200,10,30]);
    }
  };
  for (const item of w.VERIFY_QUEUE) {
    w.validateQueueItem(item,w.VERIFY_QUEUE);
    if(item.kind === 'checklist'){
      assert.ok(sources.html?.includes('id="'+item.target+'"') ||
        fs.readFileSync(new URL('../../index.html',import.meta.url),'utf8').includes('id="'+item.target+'"'));
      continue;
    }
    w.item = item;
    assert.ok(await runIn(w,'verification.startQueue(item)'));
    assert.equal(w.S.verify.queueId,item.id);
    assert.ok(Object.hasOwn(checks,item.target),item.id);
    checks[item.target]();
    assert.ok(await runIn(w,'verification.restart()'));
    assert.equal(w.S.pending,null);
    w.handleDraw();
    assert.equal(w.nextMatchCtx,null);
    assert.equal(w.buildActionsFileText(),'');
    runIn(w,'verification.leave()');
    assert.equal(JSON.stringify(w.store),before);
  }
});

test('キューの重複・種別・必須項目・出所を照合する',async()=>{
  const {w,start}=setup(true);
  const [item]=w.VERIFY_QUEUE;
  assert.throws(()=>w.validateQueueItem(item,[item,item]));
  for(const patch of [{title:''},{steps:[]},{kind:'unknown'},{kind:'checklist'},{scenario:null},{target:''}]){
    const bad={...item,...patch};
    assert.throws(()=>w.validateQueueItem(bad,[bad]));
  }
  await start('kadabra');
  const before=w.S;
  assert.equal(await w.startScenario(item.scenario),false);
  assert.equal(await runIn(w,'verification.startQueue({...VERIFY_QUEUE[0]})'),false);
  assert.equal(w.S,before);
});
