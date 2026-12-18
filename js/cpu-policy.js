/* ============================================================
   CPU方針（cpu-policy.js）
   ------------------------------------------------------------
   設計: docs/cpu-policy-design-2026-12-13.md（第9節の追補を含む）

   - CPU_POLICY_BASELINE: 現在のCPUの順序・閾値・表を、そのまま既定値として
     移したもの。既定値のときの挙動は、移す前と同じ（試合ログの一致で確認する）。
   - 対戦で使う方針は window.CPU_POLICIES = { you: 方針, cpu: 方針 } に置く。
     置かれていなければ既定値を使う（画面での対戦は既定値のまま）。
     先読みの仮の盤面でも同じ方針が使われる（このグローバルは先読みで退避しない）。
   - 方針は判断の材料を増やさない。条件の評価器（cpuPolicyCond）は
     projectView のビューだけを受け取る。
   - 読み込み順: index.html の本体 → catalog-engine.js → cpu-lookahead.js → このファイル。
     硬い制約は cpuChooseAction のいちばん外側（先読みより外）で合法手から外す。
   ============================================================ */
(function(){
  var BASELINE={
    id:'baseline',
    /* cpuChooseAction の段の並び。段の名前は index.html の CPU_PHASES と同じ。
       item / supporter は役割で分けられる（item:search / item:other、supporter:draw / supporter:other） */
    phaseOrder:['playBasic','handAbility','evolve','ability','stadium','tool','item','supporter',
                'attachEnergy','gust','energySwitch','grantedAction','switch','attack'],
    /* カードの役割の上書き（名前 → 'draw' / 'search' / 'other'）。無ければ効果プログラムから決める */
    cardRoles:{},
    /* 硬い制約: [{id, source, forbid:{type, cardName?, trainerKind?, targetZone?}, condition}] */
    guards:[],
    /* 攻撃の条件: {id, source, condition}。条件を満たさないときは攻撃しない。null は常に攻撃してよい */
    attackGate:null,
    /* 起動型特性の順と、使う条件（山札の残り枚数） */
    abilityOrder:{'メガガルーラex':0,'キチキギスex':1,'ドロンチ':2,'ノココッチ':3,'オーガポン みどりのめんex':4,'マシマシラ':5,
      'ストリンダー':6,'モモワロウex':10}, /* のせ替えの後にダメカンをのせる。きゃくよせ（既定の9）の後に入れ替える */
    abilityDefaultRank:9,
    abilityMinDeck:{'メガガルーラex':3,'オーガポン みどりのめんex':2,'キチキギスex':4,'ドロンチ':3,
      'メタング':5,'シャリタツ':4,'バチンキー':2,'ストリンダー':3,
      'ゲノセクトex':4,'メガルカリオZex':4,'ダイゴのメタグロスex':4}, /* 第2弾 2a・2b、メガサメハダーex。仮の値（測る対象） */
    noctowlHandMax:7,
    tetsunoMinTotalEnergy:3,
    /* エネルギー手貼りの点数 */
    attachWeights:{missingType:100,missingColorless:45,deficitOne:55,deficitMore:25,active:35,
                   readyActive:12,readyBench:4,prizeValue:5,lowHpThreshold:30,lowHpPenalty:20},
    /* ワザの効果の加点（CPU_ATTACK_EFFECT_BONUS から移した） */
    attackEffectBonus:{'むずむずかふん':60,'ポイズンチェーン':40,'すすりなく':20,'あなをほる':30,'クルーエルアロー':30},
    attackEffectBenchKoBonus:600,
    /* 準備: バトル場に置く優先度（CPU_ACTIVE_PRIORITY から移した）と、ベンチに置く上限 */
    activePriority:{'ナミイルカ':100,'ドラメシヤ':95,'メガガルーラex':90,'ノコッチ':70,'ニャースex':65,'スボミー':5},
    setupBenchMax:5,
    /* きぜつ後の繰り上げ: 'front'（ベンチの先頭）/ 'scored'（残りHP＋ワザが使えるか）/
       'retreatZeroHold'（にげるコスト0のポケモンを先に。いなければ holdFallback の選び方。
       holdFallback が null なら経路ごとの PROMOTE_FALLBACK）。
       経路ごと: attackKO はワザなどのきぜつチェックポイント（index.html）、
       catalogKO は特性・ベンチきぜつの経路（catalog-engine.js）。
       2026-12-13: G-L09 の保留出しを既定にした（P3-02・P3-03 をユーザーが採用。
       docs/experiments/ledger.md）。それまでの既定は attackKO:'front'、catalogKO:'scored'
       （方針 promote-front-scored で再現できる） */
    promote:{attackKO:'retreatZeroHold', catalogKO:'retreatZeroHold', holdFallback:null, leadFirst:null},
    /* promote.leadFirst（2026-12-18、Basic Box行動計画 BB-01。docs/basicbox-play-plan-ab-plan-2026-12-18.md）。
       null なら使わない（既定）。{name, whenOnField:[名前…], paths:['attackKO'], exceptKo:[名前…]} のとき、
       経路が paths のどれかで、きぜつしたポケモンが exceptKo に入っておらず、whenOnField の全部と name が
       ベンチ（バトル場が空いた後の自分の場）にいれば、mode より先に name を出す */
    /* にげる・入れ替え（段 switch の cpuSwitchDecision）。2026-12-13、指針の後半（G-L09 後半）。
       mode: 'baseline'（今の判断）/ 'holdSwap'（保留出しの直後の番だけ swapWhen と targetOrder で判断）。
       swapWhen: 'attackerReady'（攻撃できる入れ替え先がいれば）/ 'always'（いなければ残りHPが最大のもの）/ 'never'。
       targetOrder: 'maxDamage'（推定ダメージ最大。今の選び方）/ 'koFirst'（相手をきぜつさせられるものを優先）。
       holdExceptions: バトル場がこの名前のときは、入れ替え先で相手をきぜつさせられるときだけ入れ替える。
       先読みの「にげてから続ける」には当てない。仕様は docs/cpu-retreat-rule-spec-2026-12-13.md */
    retreat:{mode:'baseline', swapWhen:'attackerReady', targetOrder:'maxDamage', holdExceptions:[], leaveActive:null, leadSwap:null},
    /* retreat.leadSwap（2026-12-18、BB-03 の後半）。null なら使わない（既定）。{name, whenOnField:[名前…], untilOwnTurn, ability, minDeck} のとき、
       自分の番の数が untilOwnTurn 以下で、name がベンチにいてバトル場にいない、whenOnField が全部自分の場にいる、
       この番まだ ability（おつかいダッシュ）を使っておらず山札が minDeck 枚以上なら、name をバトル場に出す入れ替えをする */
    /* searchPriority（2026-12-18、BB-03 の前半）。null なら使わない（既定）。{names:[名前…], untilOwnTurn, bonus} のとき、
       自分の番の数が untilOwnTurn 以下なら、山札のサーチ先の選択（ハイパーボール・シアノの専用処理と、効果プログラムのサーチ cpuSearchAuto。index.html の cpuSearchPriorityBonus）で、自分の場にも手札にもない names のカードに
       bonus を足す（同じ名前は1枚だけ） */
    searchPriority:null,
    /* retreat.leaveActive（2026-12-18、Basic Box行動計画 BB-02）。null なら使わない（既定）。{names:[名前…]} のとき、
       バトル場がそのどれかで、ベンチにワザを使えて推定ダメージが0より大きいポケモンがいれば入れ替える
       （入れ替え先の選び方は今の判断と同じ）。段 switch は特性の段より後なので、おつかいダッシュを使った後になる */
    /* 攻撃者の順序の近似（2026-12-14、docs/cpu-attacker-priority-design-2026-12-13.md）。
       attackerPriority: カード名 → 優先度（0〜1）。空なら加点なし。
       attackerPriorityBonus: 優先度1のときの加点の大きさ。判断ごとに今の点数の尺度に合わせる。
         attach: エネルギー手貼りの対象の点数（attachWeights の尺度。タイプが合う100、あと1個55、バトル場35）
         switch: 段 switch の入れ替え先の推定ダメージ（入れ替えるかどうかの判断には使わない。推定ダメージの上限程度＝
                 ドラパルトexのHP 320 に近い300。相手をきぜつさせられる入れ替え先があるときは、その中から選ぶ）
         promote: 繰り上げで保留（にげるコスト0）がいないときの点数（点数の経路は残りHP＋ワザが使えれば200。
                  先頭の経路では、優先度のあるポケモンがいればその中で最大のもの、同じなら並びが前のもの） */
    attackerPriority:{'リーリエのピッピex':1}, /* P3-06A 採用（2026-12-14、docs/p3-06-review-2026-12-14.md）。全デッキ共通 */
    attackerPriorityBonus:{attach:60, 'switch':300, promote:200},
    /* attackerPriorityEarly（2026-12-19、DP-01）。null なら使わない（既定）。
       {map:{カード名:優先度}, kinds:['attach' など], whileOppLacks:[名前…]} のとき、相手の場（バトル場とベンチ）に
       whileOppLacks のどれもいない間は、kinds の判断で attackerPriority の代わりに map を使う
       （map にない attackerPriority のカード、たとえばピッピexの加点はその間はなくなる）。相手の場にいるときは今のまま */
    attackerPriorityEarly:null,
    /* G-L08 サイド落ち確認（2026-12-14、docs/cpu-prize-check-gatea-review-2026-12-14.md）。use が真のときだけ、
       サーチで確定したサイドの記憶を、サーチ先の選び方とベンチに出す順に使う（例A・Bだけ）。既定は使わない。
       lastCopyBonus: 例A（山札に残る最後の1枚で、ほかの写しがサイド）の加点。cpuCardUseScore の尺度（進化先で進化元が場にいる90、たね70）
       deadBasicPenalty: 例B（進化先がすべてサイドのたね）の減点。進化元の加点25と、ベンチの空きの70を打ち消す大きさ */
    prizeCheck:{use:false, lastCopyBonus:60, deadBasicPenalty:80},
    /* 先攻・後攻: コインに勝ったときに選ぶ。'first' / 'second' */
    chooseFirst:'first',
    /* 先読みの設定の上書き（空なら js/cpu-lookahead.js の CPU_LOOKAHEAD のまま） */
    lookahead:{}
  };
  window.CPU_POLICY_BASELINE=BASELINE;

  /* ---------- デッキ別の既定（2026-12-18、docs/basicbox-bb-01-review-2026-12-18.md） ----------
     測ったデッキだけに当てる既定の上書き。デッキは60枚の中身（カード名を読み替えた後の名前ごとの枚数）が
     cards とちょうど同じときだけ一致とみなす（1枚でも違えば当てない。測っていないリストの動きを変えないため）。
     rules は方針ファイルの param 規則と同じ形（target は既定の方針の項目、value はその値）。
     - 画面の対戦（window.CPU_POLICIES なし）: newGame で各側のデッキに一致する項目を探し、既定に重ねて使う。
     - 自己対戦: 方針を解決するとき（tools/selfplay/policy.mjs）に、既定の次・方針ファイルの規則の前に重ねる。 */
  var DECK_DEFAULTS=[
    {id:'basicbox-v3', name:'Basic Box（採用リスト）',
     source:'BB-01・BB-01R（採用 2026-12-18、museレビュー docs/basicbox-bb-01-review-2026-12-18.md）、BB-03・BB-03R（採用 2026-12-19、docs/basicbox-bb-03-review-2026-12-18.md）',
     cards:{"アカマツ":4,"アンフェアスタンプ":1,"エネルギーつけかえ":4,"オーガポン いどのめんex":1,"オーガポン みどりのめんex":2,"カプ・コケコex":1,"ガラスのラッパ":1,"キチキギスex":1,"コライドンex":1,"シアノ":2,"スペシャルレッドカード":1,"ゼロの大空洞":3,"タケルライコex":1,"テツノイサハex":1,"ニャースex":3,"ハイパーボール":4,"パオジアン":1,"ファイアローex":1,"ボスの指令":2,"メガガルーラex":4,"ラティアスex":2,"リーリエのピッピex":2,"基本水エネルギー":1,"基本草エネルギー":6,"基本超エネルギー":3,"基本闘エネルギー":2,"基本雷エネルギー":2,"夜のタンカ":2,"暗号マニアの解読":1},
     rules:[{id:'D-BB01', target:'promote.leadFirst',
       value:{name:'メガガルーラex', whenOnField:['ラティアスex'], paths:['attackKO'], exceptKo:['メガガルーラex']}},
      {id:'D-BB03-1', target:'searchPriority',
       value:{names:['メガガルーラex','ラティアスex'], untilOwnTurn:2, bonus:1000}},
      {id:'D-BB03-2', target:'retreat.leadSwap',
       value:{name:'メガガルーラex', whenOnField:['ラティアスex'], untilOwnTurn:2, ability:'おつかいダッシュ', minDeck:3}}]}
  ];
  window.CPU_DECK_DEFAULTS=DECK_DEFAULTS;
  /* cards: [{name, count}]（デッキの書き方）または [{name}]（1枚ずつ）。一致した項目の rules を返す（なければ空） */
  function deckCounts(cards){
    var o={};
    (cards||[]).forEach(function(c){
      var n=(typeof normalizeCardName==='function')?normalizeCardName(c.name):c.name;
      o[n]=(o[n]||0)+(c.count==null?1:c.count);
    });
    return o;
  }
  function sameCounts(a, b){
    var ka=Object.keys(a), kb=Object.keys(b);
    return ka.length===kb.length&&ka.every(function(k){ return a[k]===b[k]; });
  }
  window.cpuDeckDefaultEntry=function(cards){
    var c=deckCounts(cards);
    for(var i=0;i<DECK_DEFAULTS.length;i++)if(sameCounts(c, DECK_DEFAULTS[i].cards))return DECK_DEFAULTS[i];
    return null;
  };
  function applyRules(base, rules){
    var o=JSON.parse(JSON.stringify(base));
    (rules||[]).forEach(function(r){
      var ks=r.target.split('.'), x=o;
      for(var i=0;i<ks.length-1;i++){ if(x[ks[i]]==null||typeof x[ks[i]]!=='object')x[ks[i]]={}; x=x[ks[i]]; }
      x[ks[ks.length-1]]=JSON.parse(JSON.stringify(r.value));
    });
    return o;
  }
  /* 画面の対戦で使う、各側のデッキ別の既定（newGame で決める）。一致しなければ null（既定のまま） */
  var deckPolicies={you:null, cpu:null};
  window.cpuSetDeckDefaults=function(cardsBySide){
    ['you','cpu'].forEach(function(k){
      var e=window.cpuDeckDefaultEntry(cardsBySide[k]);
      deckPolicies[k]=e?applyRules(BASELINE, e.rules):null;
      if(deckPolicies[k])deckPolicies[k].id='baseline+'+e.id;
    });
  };

  /* 判断が変わった回数の記録（自己対戦の集計用。実際の対戦の状態だけ数える）。newGame で 0 に戻す */
  function emptyTrace(){ var z=function(){ return {you:{applied:0, changed:0}, cpu:{applied:0, changed:0}}; }; return {searchPriority:z(), attackerEarly:z()}; }
  window.CPU_TRACE=emptyTrace();
  window.cpuResetTrace=function(){ window.CPU_TRACE=emptyTrace(); };

  function cpuPolicyFor(playerKey){
    var ps=window.CPU_POLICIES;
    return (ps&&ps[playerKey])||deckPolicies[playerKey]||BASELINE;
  }
  window.cpuPolicyFor=cpuPolicyFor;

  /* ---------- カードの役割（draw / search / other） ----------
     効果プログラムに自分の draw があれば 'draw'、なければ searchDeck があれば 'search'、どちらもなければ 'other'。
     自動判定は近似（例: 暗号マニアの解読は山札の上に置くサーチで、手札は増えない）。方針の cardRoles で上書きする */
  var roleCache={};
  function walkSteps(steps, out){
    (steps||[]).forEach(function(st){
      if(!st||typeof st!=='object')return;
      /* 相手が引く draw（owner: 'opponent'。スペシャルレッドカード等）は自分のドローに数えない */
      out.push(st.op==='draw'&&st.owner==='opponent'?'drawOpponent':st.op);
      ['steps','then','else','body'].forEach(function(k){ if(Array.isArray(st[k]))walkSteps(st[k], out); });
      ['options','branches'].forEach(function(k){
        if(Array.isArray(st[k]))st[k].forEach(function(o){ if(o&&Array.isArray(o.steps))walkSteps(o.steps, out); });
      });
    });
  }
  function autoCardRole(name){
    if(roleCache[name])return roleCache[name];
    var snap=window.CATALOG_SNAPSHOT, role='other';
    if(snap){
      var def=snap.definitions.find(function(d){return d.name===name});
      if(def){
        var ops=[];
        (def.actions||[]).forEach(function(id){
          var a=snap.actions.find(function(x){return x.id===id});
          if(a&&a.effectProgram)walkSteps(a.effectProgram.steps, ops);
        });
        if(ops.indexOf('draw')>=0)role='draw';
        else if(ops.indexOf('searchDeck')>=0)role='search';
      }
    }
    roleCache[name]=role;
    return role;
  }
  window.cpuAutoCardRole=autoCardRole;
  window.cpuCardRole=function(name, pol){
    var o=pol&&pol.cardRoles&&pol.cardRoles[name];
    return o||autoCardRole(name);
  };

  /* ---------- 条件の評価器（ビューだけ） ----------
     条件: {all:[...]} / {any:[...]} / {not:条件} /
           {metric:名前, who:'self'|'opp', atLeast?, atMost?, eq?, name?, maxDeficit?}
     metric: prizesLeft, handCount, deckCount, benchCount, ownTurns, readyAttackers,
             activeCanAttack, hasOnField, activeName, isFirstPlayer, stadium, oppActiveKoReachable,
             activeHeldPromotion（2026-12-13。バトル場が保留出しで出たポケモンで、その直後の番か） */
  function metricValue(view, playerKey, c, legal){
    var me=playerKey, op=playerKey==='you'?'cpu':'you';
    var sd=view[c.who==='opp'?op:me];
    switch(c.metric){
      case 'prizesLeft': return sd.prizes.length;
      case 'handCount': return sd.hand.length;
      case 'deckCount': return sd.deck.length;
      case 'benchCount': return sd.bench.length;
      case 'ownTurns': return sd.ownTurns||0;
      case 'readyAttackers':{
        var md=c.maxDeficit!=null?c.maxDeficit:0;
        return [sd.active].concat(sd.bench).filter(function(p){
          return p&&!p.hidden&&cpuDeficit(p,view,c.who==='opp'?op:me).deficit<=md;
        }).length;
      }
      case 'activeCanAttack': return c.who==='opp'?null:cpuAttackOptions(view, me, legal||[]).length>0;
      case 'oppActiveKoReachable': return cpuAttackOptions(view, me, legal||[]).some(function(o){return o.ko});
      case 'hasOnField': return [sd.active].concat(sd.bench).some(function(p){return p&&p.name===c.name});
      case 'activeName': return sd.active?sd.active.name:null;
      case 'isFirstPlayer': return view.firstPlayer===(c.who==='opp'?op:me);
      case 'stadium': return view.stadium||null;
      /* バトル場のポケモンが保留出しで出たもので、出た後の最初の自分の番まで（出たのが自分の番の途中なら、その番の残りも含む） */
      case 'activeHeldPromotion': return !!(sd.active&&sd.active.heldPromotion!=null&&(sd.ownTurns||0)<=sd.active.heldPromotion+1);
    }
    throw new Error('方針の条件: 知らない metric '+c.metric);
  }
  function cpuPolicyCond(view, playerKey, c, legal){
    if(c==null)return true;
    if(c.all)return c.all.every(function(x){return cpuPolicyCond(view, playerKey, x, legal)});
    if(c.any)return c.any.some(function(x){return cpuPolicyCond(view, playerKey, x, legal)});
    if(c.not)return !cpuPolicyCond(view, playerKey, c.not, legal);
    var v=metricValue(view, playerKey, c, legal);
    if(c.atLeast!=null&&!(v>=c.atLeast))return false;
    if(c.atMost!=null&&!(v<=c.atMost))return false;
    if(c.eq!==undefined&&v!==c.eq)return false;
    if(c.atLeast==null&&c.atMost==null&&c.eq===undefined&&typeof v==='boolean')return v;
    if(c.atLeast==null&&c.atMost==null&&c.eq===undefined&&c.name!=null&&c.metric!=='hasOnField')return v===c.name;
    return true;
  }
  window.cpuPolicyCond=cpuPolicyCond;

  /* ---------- 硬い制約: 合法手から外す（先読みより外側） ---------- */
  function guardMatches(f, m){
    if(!f||m.type!==f.type)return false;
    if(f.cardName!=null&&m.cardName!==f.cardName)return false;
    if(f.trainerKind!=null&&m.trainerKind!==f.trainerKind)return false;
    if(f.targetZone!=null&&!(m.target&&m.target.zone===f.targetZone)&&m.targetZone!==f.targetZone)return false;
    return true;
  }
  function activeGuards(pol, view, playerKey, legal){
    var out=[];
    (pol.guards||[]).forEach(function(g){ if(cpuPolicyCond(view, playerKey, g.condition, legal))out.push(g); });
    if(pol.attackGate&&!cpuPolicyCond(view, playerKey, pol.attackGate.condition, legal)){
      out.push({id:pol.attackGate.id||'attackGate', forbid:{type:'attack'}});
    }
    return out;
  }
  window.cpuActiveGuards=activeGuards;
  if(typeof window.cpuChooseAction==='function'){
    var __innerChoose=window.cpuChooseAction;
    window.cpuChooseAction=function(view, legal, playerKey, blocked){
      var pol=cpuPolicyFor(playerKey);
      if((!pol.guards||!pol.guards.length)&&!pol.attackGate)return __innerChoose(view, legal, playerKey, blocked);
      var gs=activeGuards(pol, view, playerKey, legal);
      if(!gs.length)return __innerChoose(view, legal, playerKey, blocked);
      var legal2=legal.map(function(m){
        if(!m.legal)return m;
        var g=gs.find(function(x){return guardMatches(x.forbid, m)});
        if(!g)return m;
        var c={}; for(var k in m)c[k]=m[k];
        c.legal=false; c.reason='方針の制約（'+g.id+'）';
        return c;
      });
      return __innerChoose(view, legal2, playerKey, blocked);
    };
  }

  /* ---------- きぜつ後の繰り上げ ----------
     path: 'attackKO' / 'catalogKO'。scoreFn(bp) は経路ごとの今の点数（catalogKO の既定） */
  function pickScored(bench, scoreFn){
    var bestIx=0, best=-1e9;
    bench.forEach(function(bp,i){ var s=scoreFn(bp); if(s>best){best=s; bestIx=i;} });
    return bestIx;
  }
  /* 攻撃者の順序の加点（attackerPriority × attackerPriorityBonus[kind]） */
  function attackerEarly(pol, view, key){
    var e=pol&&pol.attackerPriorityEarly; if(!e||!view||!key)return null;
    var opp=view[key==='you'?'cpu':'you']; if(!opp)return null;
    var on=[opp.active].concat(opp.bench||[]).some(function(p){ return p&&(e.whileOppLacks||[]).indexOf(p.name)>=0; });
    return on?null:e;
  }
  /* view・key を渡したときだけ attackerPriorityEarly を見る（渡さなければ今までどおり） */
  function cpuAttackerBonus(pol, name, kind, view, key){
    var ap=pol&&pol.attackerPriority;
    var e=attackerEarly(pol, view, key);
    if(e&&(e.kinds||[]).indexOf(kind)>=0)ap=e.map;
    if(!ap)return 0;
    var v=ap[name]; if(!v)return 0;
    var b=pol.attackerPriorityBonus||BASELINE.attackerPriorityBonus;
    return v*(b[kind]||0);
  }
  window.cpuAttackerBonus=function(playerKey, name, kind, view){ return cpuAttackerBonus(cpuPolicyFor(playerKey), name, kind, view, playerKey); };
  window.cpuAttackerEarlyActive=function(playerKey, view, kind){ var e=attackerEarly(cpuPolicyFor(playerKey), view, playerKey); return !!(e&&(e.kinds||[]).indexOf(kind)>=0); };
  /* 保留出しで、にげるコスト0のポケモンがいないときの経路ごとの選び方（G-L09 を既定にする前の既定） */
  var PROMOTE_FALLBACK={attackKO:'front', catalogKO:'scored'};
  window.cpuPromoteIndex=function(playerKey, bench, path, scoreFn, info){
    if(!bench.length)return -1;
    var pol=cpuPolicyFor(playerKey), pr=pol.promote||{};
    var lf=pr.leadFirst;
    if(lf&&lf.name&&(lf.paths||['attackKO']).indexOf(path)>=0&&!(info&&info.koName&&(lf.exceptKo||[]).indexOf(info.koName)>=0)){
      var names=bench.map(function(bp){ return bp&&bp.name; });
      var li=names.indexOf(lf.name);
      if(li>=0&&(lf.whenOnField||[]).every(function(n){ return names.indexOf(n)>=0; }))return li;
    }
    var mode=pr[path]||BASELINE.promote[path];
    function byMode(md){
      if(md==='scored'&&scoreFn)return pickScored(bench, function(bp){ return scoreFn(bp)+cpuAttackerBonus(pol, bp.name, 'promote'); });
      /* front。攻撃者の順序の加点があれば、加点の最大のもの（同じなら並びが前） */
      var bi=0, bb=0;
      bench.forEach(function(bp,i){ var v=cpuAttackerBonus(pol, bp.name, 'promote'); if(v>bb){bb=v; bi=i;} });
      return bi;
    }
    if(mode==='retreatZeroHold'){
      var st=(typeof S!=='undefined')?S:null;
      for(var i=0;i<bench.length;i++){
        var rc=window.catalogRetreatCost?window.catalogRetreatCost(st, playerKey, bench[i]):1;
        if(rc===0)return i;
      }
      return byMode(pr.holdFallback||PROMOTE_FALLBACK[path]||'front');
    }
    return byMode(mode);
  };

  /* ---------- 保留出しの印（指針の後半、2026-12-13 ゲートA） ----------
     繰り上げで保留出し（retreatZeroHold で、にげるコスト0のポケモン）を選んだとき、出したポケモンに
     heldPromotion＝そのときの持ち主の番数（ownTurns）を付ける。条件の語彙 activeHeldPromotion が
     「保留出しの直後の番か」をこの印で判定する。繰り上げは公開の情報で、自分の場のポケモンの印なので、
     判断の材料に非公開の情報は増えない。ログには書かない。
     cpuPromoteIndex には副作用を持たせない（自己対戦の記録が比べる相手の方針で呼び直すため）。
     呼び出し側（繰り上げを実際に行う2か所）が、選んだポケモンを出す直前にこれを呼ぶ。 */
  window.cpuNoteHeldPromotion=function(playerKey, poke, path, sideOwnTurns){
    if(!poke)return;
    if(poke.heldPromotion!=null)delete poke.heldPromotion;
    var pol=cpuPolicyFor(playerKey), pr=pol.promote||{};
    var mode=pr[path]||BASELINE.promote[path];
    if(mode!=='retreatZeroHold')return;
    var st=(typeof S!=='undefined')?S:null;
    var rc=window.catalogRetreatCost?window.catalogRetreatCost(st, playerKey, poke):1;
    if(rc===0)poke.heldPromotion=sideOwnTurns||0;
  };
  /* にげる・入れ替えでバトル場を離れたら印を消す */
  window.cpuClearHeldPromotion=function(poke){ if(poke&&poke.heldPromotion!=null)delete poke.heldPromotion; };

  /* ---------- 先攻・後攻（コインに勝った側が選ぶ） ---------- */
  window.cpuChooseFirstFor=function(winnerKey){
    var pol=cpuPolicyFor(winnerKey);
    var other=winnerKey==='you'?'cpu':'you';
    return pol.chooseFirst==='second'?other:winnerKey;
  };

  /* ---------- 先読みの設定 ---------- */
  window.cpuLookaheadParam=function(playerKey, name){
    var pol=cpuPolicyFor(playerKey);
    if(pol.lookahead&&pol.lookahead[name]!=null)return pol.lookahead[name];
    return window.CPU_LOOKAHEAD?window.CPU_LOOKAHEAD[name]:undefined;
  };
})();
