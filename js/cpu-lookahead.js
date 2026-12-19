/* ================= CPU 強化 第1段階: 盤面評価＋1手先読み =================
   仕様（PRD「CPU 現状」/ TDD 14.3 の今後の強化段階の最初の項目）:
   「合法手を試し適用して評価する方式」。ルールベースのヒューリスティクス
   （index.html の cpuChooseAction）の判断のうち、次の2つの段で先読みする。
     - エネルギー手貼り: 手札のエネルギー（名前ごと）× 自分の場の各ポケモンを候補にする
     - ワザ: 使えるワザそれぞれと、「にげて入れ替えてから続ける」各にげ先を候補にする
   各候補は、仮の盤面に適用したあと、その番の残りをヒューリスティクスで最後まで
   進め（ロールアウト）、番の終わりの盤面を evalBoard で評価して比べる。
   ヒューリスティクスの手は、ほかの候補が余裕幅（attachMargin／attackMargin）を
   超えて上回るときだけ置き換える。評価関数の細かな差で、ヒューリスティクスが
   持つ知識（進化先に貼る等）を覆さないためである。にげは retreatMargin を
   超えて上回るときだけ選ぶ。それ以外の段（たね・進化・特性・グッズ・サポート等）は
   従来どおりヒューリスティクスが決める。
   検証（2026-12-12、CPU同士の自己対戦。旧組み込み3デッキの3組×20シード×先後入れ替え）:
   先読みあり側が 120 戦 71 勝（59%）。仮の盤面での効果解決の失敗は 0 件。
   1回の判断は数ミリ秒。

   非公開情報の扱い（PRD 3-9 / TDD 第7章）:
   試し適用は実際の対戦状態 S ではなく、CPU 自身の射影ビュー（projectView）
   から作った仮の盤面で行う。相手の手札・両者の山札・サイドの中身は射影の
   時点で伏せられているため、先読みが非公開情報を参照することはない。
   伏せ札に触れる効果（山札を引く等）は伏せ札のまま動かし、効果の解決が
   伏せ札のせいで失敗した場合は、その候補の先読みを諦めてヒューリスティクスの
   判断に戻す。

   副作用の遮断:
   試し適用の間だけ、グローバルの S・乱数状態・ログ・描画・保存・タイマー等を
   退避して差し替え、終わったら必ず元に戻す（例外時も finally で戻す）。
   実際の乱数列を消費しないため、対戦の再現性（rngState）は変わらない。
   コイン判定のあるワザは、固定シードで複数回試した平均で評価する。 */
(function(){
  if(typeof cpuChooseAction!=='function'||typeof projectView!=='function')return;

  /* players: 側ごとの有効／無効（検証用。既定は両側とも有効） */
  var CPU_LOOKAHEAD={enabled:true, players:{you:true, cpu:true}, samples:3, retreatMargin:120, attachMargin:80, attackMargin:40, stats:{sims:0, failures:0}};
  window.CPU_LOOKAHEAD=CPU_LOOKAHEAD;

  function noop(){}
  /* 試し適用中に止める副作用（描画・ログ表示・保存・取り消し履歴・タイマー・番の進行） */
  var STUBS=['renderAll','renderLog','updateCpuAct','toast','snapshotBoard','pushUndo','updateStuck',
    'saveMatchRecord','fitBattle','cpuTurn','cpuRunTurn','showTurnBanner'];
  var GLOBALS=['S','_rngState','logLines','actionNo','lastCpuAction','boardSnapshots','undoStack',
    'selHand','boardSel','attachMode','mcQueue','mcPrevActive','mcSkipPoke','mcSkipNewActive','cpuSeq','cpuTimer'];

  function sandbox(state, fn){
    var savedG={}, savedF={}, savedTimeout=window.setTimeout, savedEnd=window.endGame;
    GLOBALS.forEach(function(n){ if(n in window)savedG[n]=window[n]; });
    STUBS.forEach(function(n){ if(typeof window[n]==='function'){ savedF[n]=window[n]; window[n]=noop; } });
    window.setTimeout=function(){ return 0; };
    window.endGame=function(winner){
      if(window.S.over)return;
      window.S.over=true;
      window.S.__winnerKey=winner==='自分'?'you':'cpu';
    };
    try{
      window.S=state; window.logLines=[]; window.boardSnapshots=[]; window.undoStack=[];
      if('mcQueue' in savedG)window.mcQueue=[];
      if('mcPrevActive' in savedG)window.mcPrevActive={you:state.you.active, cpu:state.cpu.active};
      return fn();
    }catch(e){
      CPU_LOOKAHEAD.stats.failures++;
      return null;
    }finally{
      Object.keys(savedF).forEach(function(n){ window[n]=savedF[n]; });
      window.setTimeout=savedTimeout; window.endGame=savedEnd;
      Object.keys(savedG).forEach(function(n){ window[n]=savedG[n]; });
    }
  }

  /* 射影ビューから、エンジンが動かせる仮の対戦状態を作る（非公開情報は伏せたまま） */
  function simStateFromView(view){
    var st=JSON.parse(JSON.stringify(view));
    st.moveHistory=[]; st.koQueue=[]; st.pendingSeq=0; st.pending=null;
    st.matchId='lookahead'; st.started=true; st.autoSides={you:true, cpu:true};
    if(!st.turnActions)st.turnActions={attacked:false, drawn:true, retreated:false};
    ['you','cpu'].forEach(function(k){
      var sd=st[k];
      sd.prizes=(sd.prizes||[]).map(function(p,i){ return {name:null, kind:'hidden', prizePos:i}; });
    });
    return st;
  }

  function oppOf(k){ return k==='you'?'cpu':'you'; }
  /* 先読みの設定: 方針の lookahead で上書きできる（js/cpu-policy.js。空なら CPU_LOOKAHEAD のまま） */
  function LP(k, name){ return window.cpuLookaheadParam?window.cpuLookaheadParam(k, name):CPU_LOOKAHEAD[name]; }
  function remain(p){ return p?Math.max(0,p.hp-p.dmg):0; }
  function fieldOf(sd){ var a=[]; if(sd.active)a.push(sd.active); return a.concat(sd.bench||[]); }
  function condOf(p){ return (p&&p.conditions)||[]; }
  var COND_VALUE={asleep:55, paralyzed:65, confused:35, poisoned:30, burned:30};

  /* 盤面評価（me から見た良さ）。サイド差を最重視し、ダメージ、
     ワザを使える状態、エネルギー、特殊状態、次の相手の番の脅威を加味する */
  function evalBoard(st, me){
    if(st.over){
      if(st.__winnerKey)return st.__winnerKey===me?1e6:-1e6;
      return 0;
    }
    var my=st[me], op=st[oppOf(me)], s=0;
    if(!my.active)return -5e5;
    if(!op.active)return 5e5;
    s+=(op.prizes.length-my.prizes.length)*1000;
    function pokeTerm(p, sign, isActive){
      var pv=prizeValueOf(p.name), hp=p.hp||1;
      var t=-(p.dmg/hp)*pv*320;                 /* 受けているダメージ */
      t+=pv*60;                                  /* 場にいること自体の価値 */
      t+=(p.energies||[]).length*(isActive?32:26);
      var def=cpuDeficit(p, st, sign>0?me:oppOf(me));
      if(def.deficit===0)t+=isActive?90:35;
      else if(def.deficit===1)t+=isActive?30:12;
      condOf(p).forEach(function(c){ if(isActive)t-=(COND_VALUE[c]||0); });
      return sign*t;
    }
    fieldOf(my).forEach(function(p){ s+=pokeTerm(p, 1, p===my.active); });
    fieldOf(op).forEach(function(p){ s+=pokeTerm(p, -1, p===op.active)*0.85; });
    s+=(my.hand||[]).length*6;
    var deckN=(my.deck||[]).length;
    if(deckN<=3)s-=(4-deckN)*60;
    /* 次の相手の番の脅威: 相手バトル場のワザ（手貼り1枚で届く範囲）で
       自分のバトルポケモンがきぜつするなら、そのサイド分を減点する */
    var threat=0, opA=op.active;
    (pk(opA.name).attacks||[]).forEach(function(a){
      var pool=window.catalogEnergyUnits(st, opA).length, need=attackCostOf(st, oppOf(me), opA, a).length;
      if(need>pool+1)return;
      var est=0;
      try{ est=cpuEstDamage(st, oppOf(me), a, opA, my.active, 'active'); }catch(e){ est=a.dmg||0; }
      if(est>threat)threat=est;
    });
    if(threat>0){
      if(threat>=remain(my.active))s-=prizeValueOf(my.active.name)*450;
      else s-=Math.min(threat, remain(my.active))/(my.active.hp||1)*prizeValueOf(my.active.name)*120;
    }
    return s;
  }

  function sameMove(a, b){ return cpuMoveSig(a)===cpuMoveSig(b); }

  var __origChoose=cpuChooseAction;

  /* 候補手 first を仮の盤面に適用し、その番の残りをヒューリスティクスで
     最後まで進めて（ワザを使うか、することがなくなるまで）盤面を評価する。
     samples 回（コイン判定の乱数を変えて）の平均。失敗時は null */
  function rolloutValue(view, me, first, samples){
    var tot=0, n=0;
    for(var s=0;s<samples;s++){
      var st=simStateFromView(view);
      var v=sandbox(st, function(){
        seedRng(0x5eed+s*7919);
        var mv=JSON.parse(JSON.stringify(first)); mv.auto=true;
        var r=applyMove(window.S, mv);
        if(!r.ok)throw new Error('lookahead move rejected: '+r.reason);
        var blocked={}, steps=0;
        while(!window.S.over&&mv.type!=='attack'&&!mv.__endTurnAfter&&steps<25){
          if(window.S.pending)throw new Error('lookahead stuck on pending');
          var v2=projectView(window.S, me), lg=legalMoves(v2, me);
          mv=__origChoose(v2, lg, me, blocked);
          if(!mv)break;
          mv.auto=true;
          var r2=applyMove(window.S, mv);
          if(!r2.ok){ blocked[cpuMoveSig(mv)]=true; mv={type:'none'}; }
          steps++;
        }
        return evalBoard(window.S, me);
      });
      CPU_LOOKAHEAD.stats.sims++;
      if(v==null)return null;
      tot+=v; n++;
    }
    return n?tot/n:null;
  }

  /* 候補の中から先読みの値が最大のものを返す（同点はヒューリスティクスの順位） */
  /* cands[0] はヒューリスティクスの手。ほかの候補は margin を超えて上回るときだけ
     採用する（評価関数の細かな差でヒューリスティクスの知識を覆さないため） */
  function bestByRollout(view, me, cands, margin){
    var base=null, best=null;
    cands.forEach(function(m, rank){
      var v=rolloutValue(view, me, m, LP(me,'samples'));
      if(v==null)return;
      if(rank===0){ base={m:m, v:v}; return; }
      if(!best||v>best.v)best={m:m, v:v};
    });
    if(!base)return best;
    if(best&&best.v>base.v+(margin||0))return best;
    return base;
  }

  function bump(k){ CPU_LOOKAHEAD.stats[k]=(CPU_LOOKAHEAD.stats[k]||0)+1; }

  /* エネルギー手貼りの候補: 手札のエネルギー（名前ごとに1枚）× 自分の場のポケモン */
  function attachCandidates(view, legal, me, heur, blocked){
    var side=view[me], seen={}, out=[heur];
    /* 手札の順ではなく定義ID の順に並べる（ロールアウトの値が同じときに先の方を選ぶため。WP-1B 軸13） */
    (window.cpuStableHandOrder?window.cpuStableHandOrder(legal):legal).forEach(function(m){
      if(m.type!=='attachEnergy'||!m.legal||blocked[cpuMoveSig(m)])return;
      var card=side.hand[m.handIndex]; if(!card||seen[card.name])return;
      seen[card.name]=true;
      var targets=[]; if(side.active)targets.push({zone:'active', idx:0});
      side.bench.forEach(function(_, i){ targets.push({zone:'bench', idx:i}); });
      targets.forEach(function(t){
        if(window.cpuSpecialAttach(view, me, card.name, t.zone==='active'?side.active:side.bench[t.idx], t.zone)===false)return; /* つけられない、または今はつけない特殊エネルギー */
        var c={type:'attachEnergy', player:me, handIndex:m.handIndex, cardName:m.cardName, target:t};
        if(!(c.handIndex===heur.handIndex&&heur.target&&heur.target.zone===t.zone&&heur.target.idx===t.idx))out.push(c);
      });
    });
    return out;
  }

  window.cpuChooseAction=function(view, legal, playerKey, blocked){
    var mv=__origChoose(view, legal, playerKey, blocked);
    if(!CPU_LOOKAHEAD.enabled||CPU_LOOKAHEAD.players[playerKey]===false||!mv)return mv;
    try{
      if(mv.type==='attachEnergy'&&mv.target){
        var cands=attachCandidates(view, legal, playerKey, mv, blocked);
        if(cands.length<2)return mv;
        var bestA=bestByRollout(view, playerKey, cands, LP(playerKey,'attachMargin'));
        bump('attachDecisions');
        if(CPU_LOOKAHEAD.trace&&bestA&&bestA.m!==mv){
          var nm=function(m){ var sd=view[playerKey]; var p=m.target.zone==='active'?sd.active:sd.bench[m.target.idx]; return m.cardName+'→'+(p&&p.name)+'('+m.target.zone+')'; };
          (CPU_LOOKAHEAD.traceLog=CPU_LOOKAHEAD.traceLog||[]).push({heur:nm(mv), look:nm(bestA.m), vHeur:Math.round(rolloutValue(view, playerKey, mv, LP(playerKey,'samples'))), vLook:Math.round(bestA.v),
            field:[view[playerKey].active].concat(view[playerKey].bench).map(function(p){return p.name+':'+p.energies.length+'e'}).join(' '), opp:view[oppOf(playerKey)].active.name});
        }
        if(bestA&&bestA.m!==mv){ bump('attachChanged'); CPU_LOOKAHEAD.last={kind:'attach', target:bestA.m.target}; return bestA.m; }
        return mv;
      }
      if(mv.type!=='attack')return mv;
      var atkOpts=cpuAttackOptions(view, playerKey, legal).filter(function(o){ return !blocked[cpuMoveSig(o.move)]; });
      if(!atkOpts.length)return mv;
      var cands2=atkOpts.map(function(o){ return o.move; });
      /* にげて入れ替えてからワザ、の候補（にげた後の手はロールアウトが決める） */
      var side=view[playerKey];
      var canRetreat=legal.some(function(m){ return m.type==='retreat'&&m.legal&&!blocked[cpuMoveSig(m)]; });
      var retreats=[];
      if(canRetreat)side.bench.forEach(function(bp, i){
        var rm={type:'retreat', player:playerKey, benchIndex:i};
        if(!blocked[cpuMoveSig(rm)])retreats.push(rm);
      });
      var bestAtk=bestByRollout(view, playerKey, cands2, LP(playerKey,'attackMargin'));
      bump('attackDecisions');
      if(!bestAtk)return mv;
      if(retreats.length){
        var bestR=bestByRollout(view, playerKey, retreats, 0); /* にげ先どうしは最大値で比べる */
        if(bestR&&bestR.v>bestAtk.v+LP(playerKey,'retreatMargin')){
          bump('retreats'); CPU_LOOKAHEAD.last={kind:'retreat', gain:Math.round(bestR.v-bestAtk.v)};
          return bestR.m;
        }
      }
      if(!sameMove(bestAtk.m, mv))bump('attackChanged');
      CPU_LOOKAHEAD.last={kind:'attack', changed:!sameMove(bestAtk.m, mv)};
      return bestAtk.m;
    }catch(e){
      return mv;
    }
  };
  window.cpuEvalBoard=evalBoard;
})();
