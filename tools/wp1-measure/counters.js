/* WP-1 計測専用（docs/cpu-ml-wp1-speed-report-2026-12-19.md）。エンジンの挙動は変えない。
   エンジンを読み込んだ後に実行し、判断が起きる関数を外から包んで回数と候補数を数える。
   先読みの仮の盤面（S.matchId==='lookahead'）の呼び出しは「仮想」として別に数える。
   包むのはグローバルの名前で呼ばれる関数だけ。変数に取っておいた参照からの呼び出しは数えられない。 */
(function(){
  var C=window.__wp1={real:{}, look:{}, hist:{}, names:{}};
  function real(){ return !(window.S&&window.S.matchId==='lookahead'); }
  /* 結果の受け渡し: 自己対戦の記録 T.legacy（試合の後に out.legacyTrainer として返る）に __wp1 として載せる */
  function link(){ var T=window.__spTrace; if(T&&T.legacy&&T.legacy.__wp1!==C)T.legacy.__wp1=C; }
  function inc(k,n){ link(); var b=real()?C.real:C.look; b[k]=(b[k]||0)+(n==null?1:n); }
  function hist(k,v){ if(!real())return; var h=C.hist[k]||(C.hist[k]={}); h[v]=(h[v]||0)+1; }
  function nameInc(k,n){ if(!real())return; var h=C.names[k]||(C.names[k]={}); h[n]=(h[n]||0)+1; }
  function wrap(name, fn){
    var f=window[name]; if(typeof f!=='function'){ C.missing=(C.missing||[]).concat([name]); return; }
    window[name]=function(){ inc('call:'+name); if(fn)try{ fn.apply(this, arguments); }catch(e){ inc('hookError:'+name); } return f.apply(this, arguments); };
  }
  function sideOf(st,k){ return st&&st[k]; }
  /* 1. 番の行動の判断。候補は legal の手。対象まで広げた数も数える（手貼り×付けられる対象、進化×進化元、にげる×ベンチ） */
  wrap('cpuChooseAction', function(view, legal, pk){
    var L=(legal||[]).filter(function(m){ return m.legal; });
    hist('action.legal', L.length);
    var st=window.S, side=sideOf(st,pk), exp=0;
    L.forEach(function(m){
      if(m.type==='attachEnergy'&&side){ var c=side.hand[m.handIndex]; exp+=allPokesOf(side).filter(function(x){ return !c||window.catalogCanAttachEnergy(c.name,x.p); }).length; }
      else if(m.type==='evolve'&&side){ exp+=Math.max(1, evolveTargets(side,m.cardName).length); }
      else if(m.type==='retreat'&&side){ exp+=Math.max(1, side.bench.length); }
      else exp+=1;
    });
    hist('action.expanded', exp);
    if(real()){ C.real['action.legalSum']=(C.real['action.legalSum']||0)+L.length; C.real['action.expandedSum']=(C.real['action.expandedSum']||0)+exp; }
  });
  /* 2. カタログ効果の選択（CPUは pending を作らずにここで決まる）。catalog-engine.js の即時関数の中の関数は、
     measure.mjs が読み込み時に足す包みから __wp1Hook(name, args, result) で知らせる */
  window.__wp1Hook=function(name, a, r){
    inc('call:'+name);
    if(name==='requestSelection'){
      var ctx=a[0], spec=a[1]||{};
      var n=(spec.candidates||[]).length, max=spec.max==null?1:spec.max, min=spec.min==null?0:spec.min;
      var forced=n===0||(min>=Math.min(n,max)&&n<=max); /* 候補を全部取るしかない、または候補なし */
      inc(forced?'select.forced':'select.choice');
      hist('select.cands', n);
      hist('select.max', max);
      nameInc(forced?'select.forcedByAction':'select.choiceByAction', (ctx&&ctx.actionName)||'?');
      if(!forced)inc(spec.auto?'select.choice.scored':'select.choice.firstN');
      if(spec.ordered)inc('select.ordered');
      if(r===true)inc('select.suspended');
    }
    if(name==='cpuDeclineOptional')inc(r?'optional.declined':'optional.used');
  };
  /* 4. 繰り上げ、サイド、準備 */
  wrap('cpuPromoteIndex', function(pk, bench){ hist('promote.cands', (bench||[]).length); });
  wrap('takePrizesAtPositions', function(k, pos){ hist('prize.count', (pos||[]).length); });
  wrap('cpuChooseFirstFor'); wrap('cpuPlaceSide'); wrap('cpuPlace'); wrap('cpuExtraAllowance');
  wrap('doSetupPlaceAuto'); wrap('finishPlacement');
  /* 5. にげる・入れ替え・引きずり出し・支払い */
  wrap('cpuSwitchDecision'); wrap('cpuGustTarget');
  wrap('payRetreatCost', function(p, side, cost){ if(cost>0)hist('retreatPay.units', (p&&p.energies||[]).length+'/'+cost); });
  /* 6. 手札コスト、サイドの記憶を使う並べ替え */
  wrap('catalogPayHandCostAndRun'); wrap('cpuPrizeOrder');
  /* 7. pending（自己対戦では両側とも自動なので本来は0） */
  wrap('setPending', function(p){ nameInc('pending.kind', p&&p.kind); });
  /* 8. 合法手・観測・適用の回数 */
  wrap('legalMoves', function(st){ if(!(st&&st.matchId==='lookahead')&&!real())inc('legalMoves.viewInLook'); });
  wrap('projectView');
  wrap('applyMove', function(st, mv){ nameInc('apply.type', mv&&mv.type); });
  wrap('execAutoMove');
  wrap('shuffle');
})();
