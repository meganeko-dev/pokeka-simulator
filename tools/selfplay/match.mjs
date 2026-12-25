// 1試合の実行（設計メモ 第3・4・6・8・15節）。
// 実行環境は試合ごとに新しく作る（engine-host.mjs の createEngine）。
import { createEngine, runIn, sha256 } from "./engine-host.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed, tiebreakSeed } from "./setup.mjs";

/**
 * ログ一致の比較用の正規化（ゲートBレビュー 2026-12-13）。対戦開始時の release 固定の行にある
 * snapshot_hash は、カタログ（スナップショット）を作り直すたびに変わり、判断や盤面とは関係がない。
 * その値だけを伏せた行で比べる。ほかの行・ほかの値（catalog_hash など）は変えない。
 * カード中身のハッシュ（content_hash、CLI 1.11.0）も、宣言を足すたびに変わるので行から取り除く。
 * 伏せ字ではなく取り除くのは、content_hash が無かった頃の記録と同じ値（logHashNorm）になるようにするため。
 */
export const LOG_NORMALIZATION = "snapshot_hash+content_hash-v2";
export function normalizeLogForCompare(lines) {
  return lines.map((t) => (/release を固定しました/.test(t) ? t.replace(/ \/ content_hash=(?:[0-9a-f]+…?|不明)/g, "").replace(/snapshot_hash=[0-9a-f]+…?/g, "snapshot_hash=*") : t));
}

export const DEFAULT_LIMITS = {
  turnLimit: 80,          // S.turn の上限
  actionLimit: 3000,      // 1試合の行動（実盤面への applyMove）の上限
  turnActionLimit: 200,   // 1番の行動の上限
  timerLimit: 200000,     // タイマーの処理回数の上限
  timeLimitMs: 10000,     // 1試合の実行時間（同じスレッドの中ではタイマー処理の合間でだけ確認できる。確実な停止は worker 側で行う）
  stuckPendingPumps: 200, // 選択待ちが残ったまま進まない処理回数
  maxTiebreaks: 2,
};

const REASON_ORDER = ["prizes", "noPokemon", "deckOut", "tiebreakPrizes"];

export class StopMatch extends Error {
  constructor(reason, detail) { super(reason + (detail ? ": " + detail : "")); this.reason = reason; this.detail = detail; }
}

// 実行環境の中の関数を包む。lookahead の仮の盤面（S.matchId==='lookahead'）での呼び出しは数えない。
export const WRAPPERS = `
(function(){
  var T=window.__spTrace={checkups:0, startDraws:0, attacks:0, realMoves:0, lookMoves:0, legacy:{}, ended:null, drawn:null, moveTypes:{you:{},cpu:{}}};
  function real(){ return !(window.S&&window.S.matchId==='lookahead'); }
  var pc=window.pokemonCheck;
  window.pokemonCheck=function(){ if(real()&&S&&!S.over&&S.setupComplete)T.checkups++; return pc.apply(this, arguments); };
  var dc=window.drawCards;
  window.drawCards=function(side,who,n,why){ if(real()&&why==='ターン開始')T.startDraws++; return dc.apply(this, arguments); };
  var am=window.applyMove;
  window.applyMove=function(st,mv){
    /* 保留出しの直後の番に「にげる」で入れ替えた回数（CLI 1.7.0）。印はにげると消えるので、適用の前に見る */
    var heldRet=null;
    if(mv&&mv.type==='retreat'&&st&&st.matchId!=='lookahead'&&mv.player&&st[mv.player]){
      var hs=st[mv.player], ha=hs.active;
      if(ha&&ha.heldPromotion!=null&&(hs.ownTurns||0)<=ha.heldPromotion+1)heldRet=mv.player;
    }
    /* 最初の攻撃者（CLI 1.9.0）。攻撃したバトル場のポケモンの名前。攻撃の後はきぜつなどで変わりうるので、適用の前に見る */
    var atkName=null;
    if(mv&&mv.type==='attack'&&st&&st.matchId!=='lookahead'&&mv.player&&st[mv.player]&&st[mv.player].active)atkName=st[mv.player].active.name;
    if(st&&st.matchId!=='lookahead'&&st.setupComplete&&T.prizeRel.you==null&&st.prizeInfo)['you','cpu'].forEach(function(k){
      var info=st.prizeInfo[k], pr={}; (st[k].prizes||[]).forEach(function(c){ if(c&&c.name)pr[c.name]=(pr[c.name]||0)+1; });
      var list=info.list, isPoke=function(n){ return !!window.PK[n]; };
      var relA=Object.keys(pr).some(function(n){ return isPoke(n)&&list[n]>=2; });
      var relB=Object.keys(list).some(function(n){ var d=window.PK[n]; if(!d||d.evolvesFrom)return false;
        var ev=Object.keys(list).filter(function(m){ var e=window.PK[m]; return e&&e.evolvesFrom===window.officialCardName(n); });
        return ev.length>0&&ev.every(function(m){ return (pr[m]||0)>=list[m]; }); });
      T.prizeRel[k]={relA:relA, relB:relB};
    });
    if(mv&&mv.player&&st&&st.matchId!=='lookahead'&&st.setupComplete&&T.activeTurns&&T.activeTurns[mv.player]&&st[mv.player]){
      var ow=st[mv.player].ownTurns||0;
      if(ow!==T.lastOwnTurn[mv.player]&&st[mv.player].active&&((mv.player==='you')===(st.phase==='自分の番'))){ T.lastOwnTurn[mv.player]=ow; var an=st[mv.player].active.name, at=T.activeTurns[mv.player]; at[an]=(at[an]||0)+1; }
    }
    /* 起動型特性を使ったカードの名前（CLI 1.12.0）。適用の前に見る */
    var abName=null;
    if(mv&&mv.type==='useAbility'&&st&&st.matchId!=='lookahead'&&mv.player&&st[mv.player]){ var as=st[mv.player]; var ap=mv.zone==='active'?as.active:as.bench[mv.idx]; abName=ap&&ap.name; }
    var r=am.apply(this, arguments);
    if(abName&&r&&r.ok&&T.abilityUses&&T.abilityUses[mv.player]){ var au=T.abilityUses[mv.player]; au[abName]=(au[abName]||0)+1; }
    if(r&&r.ok&&mv&&mv.type==='attack'&&st&&st.matchId!=='lookahead'&&mv.player&&T.promoToAttack&&T.promoToAttack[mv.player]){
      var own=(st[mv.player]&&st[mv.player].ownTurns)||0;
      T.promoToAttack[mv.player].forEach(function(q){ if(q.d==null)q.d=own-q.at; });
    }
    if(heldRet&&r&&r.ok&&T.switches[heldRet])T.switches[heldRet].heldRetreats++;
    if(atkName&&r&&r.ok&&T.firstAttacker&&T.firstAttacker[mv.player]==null)T.firstAttacker[mv.player]=atkName;
    /* 最初の攻撃の番（CLI 1.8.0、P3-05）。攻撃した側の何番目の自分の番か（ownTurns） */
    if(r&&r.ok&&mv&&mv.type==='attack'&&st&&st.matchId!=='lookahead'&&mv.player&&T.firstAttack&&T.firstAttack[mv.player]==null)T.firstAttack[mv.player]=(st[mv.player]&&st[mv.player].ownTurns)||0;
    if(st&&st.matchId==='lookahead'){ T.lookMoves++; return r; }
    if(r&&r.ok){ T.realMoves++; if(mv&&mv.type==='attack')T.attacks++; var who=(mv&&mv.player)||(S&&S.phase==='相手の番'?'cpu':'you'); var t=(mv&&mv.type)||'?'; var m=T.moveTypes[who]||(T.moveTypes[who]={}); m[t]=(m[t]||0)+1; if(window.__spOnMove)window.__spOnMove(); }
    return r;
  };
  function conds(){
    var y={prizes:S.you.prizes.length===0, noPokemon:!S.cpu.active&&!S.cpu.bench.length, tiebreakPrizes:S.matchPhase==='tiebreak'&&S.you.prizes.length<S.cpu.prizes.length};
    var c={prizes:S.cpu.prizes.length===0, noPokemon:!S.you.active&&!S.you.bench.length, tiebreakPrizes:S.matchPhase==='tiebreak'&&S.cpu.prizes.length<S.you.prizes.length};
    return {you:y, cpu:c};
  }
  function list(o){ return Object.keys(o).filter(function(k){return o[k]}); }
  var eg=window.endGame;
  window.endGame=function(winner){
    if(real()&&S&&!S.over){
      var key=winner==='自分'?'you':'cpu', loser=key==='you'?'cpu':'you', c=conds(), rs=list(c[key]);
      if(!rs.length&&S[loser].deck.length===0)rs=['deckOut'];
      T.ended={winner:key, reasons:rs.length?rs:['unknown'], matchPhase:S.matchPhase};
    }
    return eg.apply(this, arguments);
  };
  var hd=window.handleDraw;
  window.handleDraw=function(){
    if(real()){ var c=conds(); T.drawn={you:list(c.you), cpu:list(c.cpu), matchPhase:S.matchPhase}; }
    return hd.apply(this, arguments);
  };
  /* 古いトレーナー処理（カタログで処理できなかったとき）に入った回数（第15.5節）。
     WP-1B B5: 以前は js/catalog-engine.js の関数の中の変数（__origApplyTrainer）を外から包もうとしていて、
     その変数は外から見えないので、一度も数えていなかった。エンジンの口（__legacyTrainerTap）で数える */
  window.__legacyTrainerTap=function(name, who){ if(real()){ T.legacy[name]=(T.legacy[name]||0)+1; } };
  /* きぜつ後の繰り上げ（CLI 1.4.0、P3-02）。経路（attackKO / catalogKO）ごとに、回数と、ベンチに
     2匹以上いた回数、既定の方針（CPU_POLICY_BASELINE）なら違うポケモンを選んでいた回数を数える。
     既定の方針の選択は、同じ引数で方針だけ外して呼び直して求める（盤面も乱数も変えない）。
     CLI 1.6.0: --promo-ref を付けたときは、既定の代わりにその方針（window.__spPromoRef）で呼び直す。
     項目名は diffFromBaseline のまま（比べた相手は meta.json の promoRef に記録） */
  T.promotions={you:{}, cpu:{}};
  if(typeof window.catalogPrizesForKO==='function'){
    var cpk=window.catalogPrizesForKO;
    window.catalogPrizesForKO=function(ko, cause, sideKey){
      var n=cpk.apply(this, arguments);
      if(real()&&ko&&T.koPrizes&&T.koPrizes[sideKey]){ var kp=T.koPrizes[sideKey]; kp[ko.name]=(kp[ko.name]||0)+n; }
      return n;
    };
  }
  /* 先読みの仮の盤面での繰り上げ（CLI 1.5.0）。先読みは相手の繰り上げも、その相手の方針で予想する。
     処置の方針が相手の先読みを通じて相手の判断を変える経路を数える */
  T.lookPromotions={you:{}, cpu:{}};
  if(typeof window.cpuPromoteIndex==='function'){
    var cpi=window.cpuPromoteIndex;
    window.cpuPromoteIndex=function(pk, bench, path, scoreFn, info){
      var r=cpi.apply(this, arguments);
      if(!real()&&bench&&bench.length&&T.lookPromotions[pk]){
        var sv=window.CPU_POLICIES, bl=r;
        try{ window.CPU_POLICIES=window.__spPromoRef||null; bl=cpi(pk, bench, path, scoreFn, info); } finally { window.CPU_POLICIES=sv; }
        var lo=T.lookPromotions[pk], le=lo[path]||(lo[path]={n:0, diffFromBaseline:0});
        le.n++; if(bl!==r)le.diffFromBaseline++;
      }
      if(real()&&bench&&bench.length&&T.promotions[pk]){
        var saved=window.CPU_POLICIES, base=r;
        try{ window.CPU_POLICIES=window.__spPromoRef||null; base=cpi(pk, bench, path, scoreFn, info); } finally { window.CPU_POLICIES=saved; }
        var o=T.promotions[pk], e=o[path]||(o[path]={n:0, multi:0, diffFromBaseline:0});
        e.n++; if(bench.length>1)e.multi++; if(base!==r)e.diffFromBaseline++;
        /* CLI 1.12.0: 繰り上げから、その側の次の攻撃までの自分の番の数（BB-01 の過程指標）。攻撃しなければ d は null のまま */
        var ps=window.S&&window.S[pk];
        if(ps&&T.promoToAttack[pk]){ T.promoToAttack[pk].push({path:path, name:bench[r]&&bench[r].name, diff:base!==r, at:ps.ownTurns||0, d:null}); }
      }
      return r;
    };
  }
  /* 入れ替えの判断（CLI 1.7.0、P3-04。段 switch の cpuSwitchDecision）。呼ばれた回数 n、保留出しの直後の盤面で
     呼ばれた回数 held、比べる相手の方針（既定、または --promo-ref）なら違う判断（入れ替える／入れ替えない、
     入れ替え先）だった回数 diffFromBaseline、保留出しの直後の番に「にげる」で入れ替えた回数 heldRetreats。
     先読みの仮の盤面での呼び出しは lookSwitches に分ける */
  T.switches={you:{n:0, held:0, diffFromBaseline:0, heldRetreats:0}, cpu:{n:0, held:0, diffFromBaseline:0, heldRetreats:0}};
  T.lookSwitches={you:{n:0, diffFromBaseline:0}, cpu:{n:0, diffFromBaseline:0}};
  if(typeof window.cpuSwitchDecision==='function'){
    var csd=window.cpuSwitchDecision;
    window.cpuSwitchDecision=function(view, pk, legal){
      var r=csd.apply(this, arguments);
      var sv=window.CPU_POLICIES, b=r;
      try{ window.CPU_POLICIES=window.__spPromoRef||null; b=csd(view, pk, legal); } finally { window.CPU_POLICIES=sv; }
      var dif=(r?r.idx:-1)!==(b?b.idx:-1);
      if(!real()){ var lo=T.lookSwitches[pk]; if(lo){ lo.n++; if(dif)lo.diffFromBaseline++; } return r; }
      var o=T.switches[pk];
      if(o){
        o.n++; if(dif)o.diffFromBaseline++;
        var sd=view&&view[pk], a=sd&&sd.active;
        if(a&&a.heldPromotion!=null&&(sd.ownTurns||0)<=a.heldPromotion+1)o.held++;
      }
      return r;
    };
  }
  /* 攻撃開始の条件（attackGate、CLI 1.8.0、P3-05）。実際の盤面の cpuChooseAction（いちばん外側）で、その側の方針に
     attackGate があり、条件を満たさず、合法な攻撃があった回数 closed。そのうち、比べる相手の方針（既定、または
     --promo-ref）なら攻撃を選んでいた回数 stopped（攻撃が止まった回数）と、選んだ手が違った回数 changed（攻撃が
     合法でなくなると、段 switch などほかの段の判断も変わりうるため。stopped を含む）。比べる相手の選択は、方針だけ差し替えて
     呼び直して求める（閉じていて攻撃が合法なときだけ呼び直す）。先読みの中のロールアウトは段の判断を直接呼ぶので、
     この外側を通らない（制約は先読みより外側でだけ効く） */
  T.firstAttack={you:null, cpu:null};
  T.promoToAttack={you:[], cpu:[]};
  /* CLI 1.13.0（BB-02 の過程指標）: 自分の番の最初の手のときにバトル場にいたポケモン（名前ごとの番の数）と、
     きぜつしたポケモンごとに相手に取られたサイドの枚数（取れる枚数で頭打ちする前の値） */
  T.activeTurns={you:{}, cpu:{}}; T.lastOwnTurn={you:-1, cpu:-1};
  T.koPrizes={you:{}, cpu:{}};
  T.abilityUses={you:{}, cpu:{}};
  T.firstAttacker={you:null, cpu:null};
  /* G-L08（CLI 1.10.0）: 判断に関わるカードがサイドにあったか。準備が終わった最初の実際の手の時点で、実際のサイドから数える。
     記録だけで、判断には使わない（CPUの判断は S.prizeInfo の記憶だけを読む）。
     relA: リストに2枚以上あるポケモンの写しが1枚以上サイドにある（例Aが起きうる）
     relB: 進化先（リストにある、そのたねから進化するカード）の写しがすべてサイドにあるたねポケモンがいる（例Bが起きうる） */
  T.prizeRel={you:null, cpu:null};
  T.gate={you:{closed:0, stopped:0, changed:0}, cpu:{closed:0, stopped:0, changed:0}};
  if(typeof window.cpuChooseAction==='function'&&typeof window.cpuPolicyCond==='function'){
    var cca=window.cpuChooseAction;
    window.cpuChooseAction=function(view, legal, pk, blocked){
      var r=cca.apply(this, arguments);
      if(!real()||!T.gate[pk])return r;
      var pol=window.cpuPolicyFor?window.cpuPolicyFor(pk):null;
      if(!pol||!pol.attackGate)return r;
      if(window.cpuPolicyCond(view, pk, pol.attackGate.condition, legal))return r;
      var atk=(legal||[]).some(function(m){ return m.type==='attack'&&m.legal&&!(blocked&&blocked[cpuMoveSig(m)]); });
      if(!atk)return r;
      T.gate[pk].closed++;
      var sv=window.CPU_POLICIES, b=null;
      try{ window.CPU_POLICIES=window.__spPromoRef||null; b=cca(view, legal, pk, blocked); } finally { window.CPU_POLICIES=sv; }
      if(b&&b.type==='attack'&&!(r&&r.type==='attack'))T.gate[pk].stopped++;
      if((r?cpuMoveSig(r):'')!==(b?cpuMoveSig(b):''))T.gate[pk].changed++;
      return r;
    };
  }
  /* エネルギー手貼りの判断（CLI 1.9.0、攻撃者の順序）。段 attachEnergy の選んだ手（対象）が、比べる相手の方針
     （既定、または --promo-ref）の点数なら違った回数。同じ段を、方針だけ差し替えた文脈で呼び直して求める。
     先読みは、この段の判断を、ほかの対象のロールアウトの値が余裕幅を超えて上回るときだけ置き換える（その置き換えは数えない）。
     先読みの中（ロールアウト）の呼び出しは lookAttaches に分ける */
  T.attaches={you:{n:0, diffFromBaseline:0}, cpu:{n:0, diffFromBaseline:0}};
  T.lookAttaches={you:{n:0, diffFromBaseline:0}, cpu:{n:0, diffFromBaseline:0}};
  if(window.CPU_PHASES&&typeof window.CPU_PHASES.attachEnergy==='function'){
    var cae=window.CPU_PHASES.attachEnergy;
    window.CPU_PHASES.attachEnergy=function(c, role){
      var r=cae.apply(this, arguments);
      var pk=c&&c.playerKey; if(!pk||!T.attaches[pk])return r;
      var ref=(window.__spPromoRef&&window.__spPromoRef[pk])||window.CPU_POLICY_BASELINE;
      var c2={}; for(var k in c)c2[k]=c[k]; c2.pol=ref;
      var sv=window.CPU_POLICIES, b=r;
      try{ window.CPU_POLICIES=window.__spPromoRef||null; b=cae.call(this, c2, role); } finally { window.CPU_POLICIES=sv; }
      var sig=function(m){ return m?(m.handIndex+':'+(m.target?m.target.zone+m.target.idx:'')):''; };
      var o=real()?T.attaches[pk]:T.lookAttaches[pk];
      o.n++; if(sig(r)!==sig(b))o.diffFromBaseline++;
      return r;
    };
  }
  /* finalizeSetup が予約する先攻CPUの1ターン目は、CLIが自分で始める（第15.1節） */
  window.cpuFirstTurn=function(){};
})();
`;

function boardSummary(S) {
  if (!S) return null;
  const side = (sd) => sd && {
    active: sd.active && { name: sd.active.name, dmg: sd.active.dmg, energies: (sd.active.energies || []).length, conditions: sd.active.conditions || [] },
    bench: (sd.bench || []).map((p) => ({ name: p.name, dmg: p.dmg, energies: (p.energies || []).length })),
    hand: (sd.hand || []).length, deck: (sd.deck || []).length, prizes: (sd.prizes || []).length, trash: (sd.trash || []).length,
    ownTurns: sd.ownTurns,
  };
  return { turn: S.turn, phase: S.phase, over: S.over, matchPhase: S.matchPhase, pending: S.pending && S.pending.kind, you: side(S.you), cpu: side(S.cpu) };
}

/**
 * 1試合を回す。
 * cfg = {
 *   loaded, seed, matchId,
 *   decks: { you: deckObj, cpu: deckObj },       // deckObj は tools/selfplay/decks/*.json の形
 *   lookahead: { you: bool, cpu: bool }, lookaheadConfig: {samples,...} | null,
 *   policies: { you: 解決済みの方針, cpu: 解決済みの方針 } | null（tools/selfplay/policy.mjs）,
 *   first: null | 'you' | 'cpu',
 *   limits, onProgress(summary)                    // 番の境目ごとに呼ぶ（worker が親へ送る）
 *   traceTurns: bool                               // 番ごとの不変条件の記録（テスト用）
 *   beforeTurn(win, info)                          // 各番の直前に呼ぶ（テスト用。盤面を作るため）
 * }
 */
export function playMatch(cfg) {
  const limits = { ...DEFAULT_LIMITS, ...(cfg.limits || {}) };
  const t0 = Date.now();
  const { win, ctrl } = createEngine(cfg.loaded);
  // 判断環境（tools/decision-env、WP-1B B1）が影の記録を付けるための口。無ければ何もしない
  if (cfg.onEngine) cfg.onEngine(win, ctrl);
  installSetupHelpers(win);
  runIn(win, WRAPPERS, "selfplay-wrappers.js");
  const T = win.__spTrace;

  // デッキを保存領域の代わりに渡す（newGame は battleCtx と getDeck からデッキを取る）
  win.__spDecks = {
    __you: { id: "__you", name: cfg.decks.you.name, versions: [{ ver: 1, cards: cfg.decks.you.cards }] },
    __cpu: { id: "__cpu", name: cfg.decks.cpu.name, versions: [{ ver: 1, cards: cfg.decks.cpu.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  if (win.CPU_LOOKAHEAD) {
    win.CPU_LOOKAHEAD.players = { you: !!(cfg.lookahead && cfg.lookahead.you), cpu: !!(cfg.lookahead && cfg.lookahead.cpu) };
    if (cfg.lookaheadConfig) Object.assign(win.CPU_LOOKAHEAD, cfg.lookaheadConfig);
  }
  // 側ごとの方針（解決済み）。無ければエンジンの既定（CPU_POLICY_BASELINE）が使われる
  if (cfg.policies) {
    runIn(win, "window.CPU_POLICIES=" + JSON.stringify({ you: cfg.policies.you || null, cpu: cfg.policies.cpu || null }) + ";"
      + "if(!window.CPU_POLICIES.you)delete window.CPU_POLICIES.you; if(!window.CPU_POLICIES.cpu)delete window.CPU_POLICIES.cpu;");
  }

  // 繰り上げの記録で比べる相手の方針（CLI 1.6.0、--promo-ref）。無ければ既定（CPU_POLICY_BASELINE）
  if (cfg.promoRef) {
    runIn(win, "window.__spPromoRef=" + JSON.stringify({ you: cfg.promoRef.you, cpu: cfg.promoRef.cpu }) + ";");
  }

  const out = {
    matchId: cfg.matchId, seed: cfg.seed, segments: [], winner: null, reasons: [], primary: null,
    tiebreaks: 0, status: "ok", failure: null, turns: 0, actions: 0, timerCalls: 0, legacyTrainer: {},
    turnTrace: cfg.traceTurns ? [] : undefined,
  };
  let seg = null;
  let totalActions = 0, turnActions = 0, consecutivePending = 0;

  const checkTime = () => {
    if (Date.now() - t0 > limits.timeLimitMs) throw new StopMatch("timeLimit");
  };
  win.__spOnMove = () => {
    totalActions++; turnActions++;
    if (totalActions > limits.actionLimit) throw new StopMatch("actionLimit");
    if (turnActions > limits.turnActionLimit) throw new StopMatch("turnActionLimit");
  };
  const pumpOne = () => {
    const q = ctrl.queue;
    ctrl.queue = [];
    for (const f of q) {
      ctrl.timerCalls++;
      if (ctrl.timerCalls > limits.timerLimit) throw new StopMatch("timerLimit");
      f();
      if (cfg.onPump) cfg.onPump(win); // 判断環境のループ検出（WP-1B B1）。無ければ何もしない
      if (T.drawn) return; // 引き分け: 残りの処理は捨ててタイブレークへ（下の startSegment）
    }
    checkTime();
  };

  const startSegment = (segSeed, k) => {
    const engineSeed = setNewGameSeed(ctrl, segSeed);
    win.newGame();
    const setup = runSetup(win, ctrl, cfg.first || null);
    seg = { index: k, seed: segSeed, engineSeed, matchPhase: win.S.matchPhase, ...setup, turns: 0, prizeLog: [], result: null };
    out.segments.push(seg);
  };

  try {
    startSegment(cfg.seed, 0);
    for (;;) {
      // ---- 1つの区間（本戦／タイブレーク）の番を回す ----
      let cur = seg.firstPlayer;
      let firstTurnOfSegment = true;
      let segmentEnded = false;
      while (!segmentEnded) {
        if (cfg.beforeTurn) {
          cfg.beforeTurn(win, { segment: seg.index, turnInSegment: seg.turns, side: cur });
          if (win.S.over || T.drawn) break;
        }
        const S = win.S;
        if (S.turn > limits.turnLimit) throw new StopMatch("turnLimit", "S.turn=" + S.turn);
        const opts = { delay: 0, transition: "none" };
        if (firstTurnOfSegment) { opts.firstTurn = true; if (cur === "you") opts.skipDraw = true; }
        else if (cur === "cpu") opts.incrementTurn = true;
        const before = cfg.traceTurns && {
          side: cur, firstTurn: !!opts.firstTurn, turnBefore: S.turn,
          ownBefore: { you: S.you.ownTurns, cpu: S.cpu.ownTurns }, checkups0: T.checkups, draws0: T.startDraws, attacks0: T.attacks,
        };
        const prizesBefore = { you: S.you.prizes.length, cpu: S.cpu.prizes.length };
        const logN = win.logLines.length;
        turnActions = 0; consecutivePending = 0;
        win.cpuRunTurn(cur, opts);
        // 番が終わる（"…の番が終了" のログ）か、試合が終わるまでタイマーを処理する
        for (;;) {
          if (win.S.over || T.drawn) break;
          const ended = win.logLines.slice(logN).some((l) => /の番が終了/.test(l.text));
          if (ended && !ctrl.queue.length) break;
          if (!ctrl.queue.length) {
            if (win.S.pending) throw new StopMatch("stuckPending", win.S.pending.kind);
            throw new StopMatch("stuckIdle", "番が終わらないまま処理がなくなった");
          }
          if (win.S.pending) { if (++consecutivePending > limits.stuckPendingPumps) throw new StopMatch("stuckPending", win.S.pending.kind); }
          else consecutivePending = 0;
          pumpOne();
        }
        const S2 = win.S;
        for (const k of ["you", "cpu"]) {
          const taken = prizesBefore[k] - (S2[k] ? S2[k].prizes.length : prizesBefore[k]);
          if (taken > 0 && S2 === S) seg.prizeLog.push({ turn: S.turn, side: k, n: taken });
        }
        if (before && S2 === S) {
          out.turnTrace.push({
            ...before, segment: seg.index, turnAfter: S.turn,
            ownAfter: { you: S.you.ownTurns, cpu: S.cpu.ownTurns },
            checkups: T.checkups - before.checkups0, startDraws: T.startDraws - before.draws0, attacked: T.attacks - before.attacks0 > 0,
            over: !!S.over,
          });
          delete out.turnTrace[out.turnTrace.length - 1].checkups0;
          delete out.turnTrace[out.turnTrace.length - 1].draws0;
          delete out.turnTrace[out.turnTrace.length - 1].attacks0;
        }
        seg.turns++;
        out.turns++;
        if (cfg.onProgress) cfg.onProgress({ matchId: cfg.matchId, segment: seg.index, turns: out.turns, board: boardSummary(win.S), logTail: win.logLines.slice(-40).map((l) => l.text) });
        if (S2.over || T.drawn) segmentEnded = true;
        firstTurnOfSegment = false;
        cur = cur === "you" ? "cpu" : "you";
      }
      // ---- 区間の結果 ----
      if (T.drawn) {
        seg.result = { draw: true, conditions: T.drawn };
        T.drawn = null;
        if (out.tiebreaks >= limits.maxTiebreaks) {
          out.winner = null; out.reasons = ["draw"]; out.primary = "draw";
          break;
        }
        out.tiebreaks++;
        // 本番では handleDraw がタイマーで newGame を予約する。CLIは残りの処理を捨て、
        // 決まった計算で作ったシードで newGame を呼ぶ（第15.2節）
        ctrl.queue = [];
        win.stopCpuTimer();
        startSegment(tiebreakSeed(cfg.seed, out.tiebreaks), out.tiebreaks);
        if (win.S.matchPhase !== "tiebreak") throw new StopMatch("exception", "タイブレークに入らなかった");
        continue;
      }
      const e = T.ended;
      if (!e) throw new StopMatch("exception", "S.over なのに終了理由が記録されていない");
      seg.result = e;
      out.winner = e.winner;
      out.reasons = e.reasons;
      out.primary = REASON_ORDER.find((r) => e.reasons.includes(r)) || "unknown";
      if (out.primary === "unknown") { out.status = "failed"; out.failure = { reason: "unknownResult" }; }
      break;
    }
  } catch (err) {
    out.status = "failed";
    out.failure = err instanceof StopMatch
      ? { reason: err.reason, detail: err.detail || null }
      : { reason: "exception", detail: String(err && err.stack || err).split("\n").slice(0, 6).join("\n") };
    out.failure.at = { segment: seg && seg.index, turn: win.S && win.S.turn, phase: win.S && win.S.phase, setupStep: win.S && win.S.setup && win.S.setup.step };
    out.failureLog = Array.from((win.logLines || []).slice(-400), (l) => l.text);
    out.failureBoard = boardSummary(win.S);
  }
  out.actions = T.realMoves;
  out.lookaheadMoves = T.lookMoves;
  out.moveTypes = T.moveTypes;
  out.timerCalls = ctrl.timerCalls;
  out.legacyTrainer = T.legacy;
  out.promotions = T.promotions;
  out.lookPromotions = T.lookPromotions;
  out.switches = T.switches;
  out.lookSwitches = T.lookSwitches;
  out.gate = T.gate;
  out.firstAttack = T.firstAttack;
  out.firstAttacker = T.firstAttacker;
  out.promoToAttack = T.promoToAttack;
  out.activeTurns = T.activeTurns;
  out.searchPriority = win.CPU_TRACE ? JSON.parse(JSON.stringify(win.CPU_TRACE.searchPriority)) : null;
  out.koPrizes = T.koPrizes;
  out.abilityUses = T.abilityUses;
  out.attaches = T.attaches;
  out.prizeCheck = (function(){ var o={}; ['you','cpu'].forEach(function(k){
    var info=win.S&&win.S.prizeInfo&&win.S.prizeInfo[k];
    o[k]={memoSets: info?info.sets:0, firstSetAt: info?info.firstSetAt:null, applied: info?info.stats.applied:0, changed: info?info.stats.changed:0,
      relA: T.prizeRel[k]?T.prizeRel[k].relA:null, relB: T.prizeRel[k]?T.prizeRel[k].relB:null};
  }); return o; })();
  out.lookAttaches = T.lookAttaches;
  out.ms = Date.now() - t0;
  const fullLog = Array.from(win.logLines || [], (l) => l.text); // 実行環境の配列ではなく、こちら側の配列にする
  out.logHash = sha256(fullLog.join("\n")); // 再生のときにログ全体の一致を確かめる
  out.logHashNorm = sha256(normalizeLogForCompare(fullLog).join("\n")); // --compare-logs で使う（snapshot_hash を伏せる）
  if (cfg.keepLog) out.log = fullLog;
  return out;
}
