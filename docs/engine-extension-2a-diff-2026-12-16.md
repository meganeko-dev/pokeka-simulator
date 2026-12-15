# エンジン拡張 第2弾 2a: 差分

作成: Claude Code（2026-12-16）。ゲートBのレビュー用。報告書は `docs/engine-extension-2a-report-2026-12-16.md`。

- **範囲:** `d988fa2`（`main` から分かれた点）から `c6c5761`（コードの最後のコミット）まで。
- **省いたもの:** `js/catalog-snapshot.js`。`card-db/seed/decks-3-seed.json` から自動で作るファイルで、差分が約2MBあるため。
- 手で編集しない。コードを直したら、このファイルは古くなる。全体は `git diff d988fa2 c6c5761` で出せる。

## コミット

- `658aa1e` Pin the list of declared effects the engine does not run
- `1fcb776` Count through one function in damage, cost, effect steps and the CPU estimate
- `e2b2452` Add board counts, perCount amounts, draw-until and bound counts in damage formulas
- `99d096b` Extend looking at the top of the deck: filters, optional picks, binding, shuffling and discarding the rest
- `06673be` Estimate damage from the attack's own steps instead of a special case for one attack
- `e47a0bd` Declare and connect the Mega Rayquaza ex deck's actions; ask before optional effects that have no choice of their own
- `a822c9b` Declare and connect the remaining 32 actions of extension 2a
- `c6c5761` Show counted damage the way cards print it, and tidy the deck-look dialog text

## エンジンとCPU

### `js/catalog-engine.js`

~~~~diff
diff --git a/js/catalog-engine.js b/js/catalog-engine.js
index 1c0c46d..4fa136b 100644
--- a/js/catalog-engine.js
+++ b/js/catalog-engine.js
@@ -230,36 +230,83 @@ window.energyType=function(name){
 };
 
 /* ---------- 段階B: ダメージ式の評価（本体 calcAttackDamage から呼ばれる） ---------- */
-function countForFormula(cnt, attSide, defSide){
-  if(!cnt)return 0;
-  if(cnt.kind==='pokemonInZone'){
-    var n=0;
-    function addSide(side){
-      if(cnt.zone==='bench')n+=side.bench.length;
-      else { if(side.active)n+=1; n+=side.bench.length; }
+/* 数え方（count）をすべてここで数える: ダメージ式、ワザのコストの軽減、効果の手順、CPUの見積もり（cpuEstDamage）。
+   actorKey は効果を使う側。state には CPU の view（知りうる情報だけ）も渡せる。
+   side は 'self'（actorKey の側。省略時）／'opponent'／'both'。
+   opts.source: 発生源（攻撃する）ポケモン、opts.defender: 相手のバトルポケモンの代わりに見るポケモン、
+   opts.target: 効果を受けている1匹、opts.vars: 手順の中で束縛した数、opts.card: 使ったカード自身。
+   検証器の COUNT_KINDS／DAMAGE_COUNT_KINDS と同じ種類を扱う（card-db/test/extension-2a-counts.test.mjs で照合する） */
+var CAT_COUNT_KINDS=['fixed','upTo','all','any','variable','perCount','prizesTaken','cardsInZone','pokemonInZone',
+  'damageCounters','attachedEnergy','attachedEnergyOnActive','retreatCost'];
+window.CAT_COUNT_KINDS=CAT_COUNT_KINDS.slice();
+/* エネルギー1枚を何個と数えるか。今はどれも1個（2個ぶんの特殊エネルギーは第3弾の energyProvision で、ここだけを直す） */
+function energyUnits(){ return 1; }
+function energyCountOf(p, types){
+  var ts=types&&types.map(catType);
+  return (p?normalizeAttachedEnergies(p):[]).reduce(function(n,e){ return n+(!ts||ts.indexOf(e.type)>=0?energyUnits(e):0); },0);
+}
+function countSides(state, actorKey, side){
+  return (side==='both'?[actorKey,oppKeyOf(actorKey)]:[side==='opponent'?oppKeyOf(actorKey):actorKey])
+    .map(function(k){ return sideOfKey(state, k); }).filter(Boolean);
+}
+/* on: 'source'／'defender'／'target' の1匹か、side・zone・filter の全員 */
+function countPokes(state, actorKey, spec, opts){
+  if(spec.on==='source')return opts.source?[opts.source]:[];
+  if(spec.on==='target')return opts.target?[opts.target]:[];
+  if(spec.on==='defender'){ var d=opts.defender||(sideOfKey(state, oppKeyOf(actorKey))||{}).active; return d?[d]:[]; }
+  return countSides(state, actorKey, spec.side).reduce(function(out,sd){
+    return out.concat(spec.zone==='bench'?sd.bench:spec.zone==='active'?(sd.active?[sd.active]:[]):sidePokesArr(sd));
+  },[]).filter(function(p){ return pokeMatchesFilter(p, spec.filter, state); });
+}
+var catCountWarned={};
+function catalogCount(state, actorKey, spec, opts){
+  if(!spec)return 0;
+  opts=opts||{};
+  function add(list, fn){ return list.reduce(function(n,x){ return n+fn(x); },0); }
+  switch(spec.kind){
+    case 'fixed': case 'upTo': return spec.value||0;
+    case 'all': case 'any': return Infinity; /* all は候補の全量（選ぶ余地が無い）、any は0枚以上を好きなだけ */
+    case 'variable': return (opts.vars&&opts.vars[spec.ref])||0;
+    case 'perCount': return (spec.base||0)+(spec.per||0)*catalogCount(state, actorKey, spec.of, opts);
+    case 'prizesTaken': return add(countSides(state, actorKey, spec.side), function(sd){ return Math.max(0, RULE_PARAMS.prizeCount-(sd.prizes||[]).length); });
+    case 'cardsInZone': { /* 相手の手札は枚数だけが公開情報なので、filter は付けられない（検証器で拒否する） */
+      var n=add(countSides(state, actorKey, spec.side), function(sd){
+        var pool=spec.zone==='discard'?sd.trash:sd.hand;
+        return (spec.filter?pool.filter(function(c){ return c&&c.name&&cardMatchesFilter(c, spec.filter); }):pool).length;
+      });
+      return Math.max(0, n-(spec.excludeThisCard?1:0)); /* 使ったカードは、効果の前にそのゾーンに入っている */
     }
-    if(cnt.side==='self'||cnt.side==='both')addSide(attSide);
-    if(cnt.side==='opponent'||cnt.side==='both')addSide(defSide);
-    return n;
+    case 'pokemonInZone': return countPokes(state, actorKey, spec, opts).length;
+    case 'damageCounters': return add(countPokes(state, actorKey, spec, opts), function(p){ return Math.floor((p.dmg||0)/10); });
+    case 'attachedEnergy': return add(countPokes(state, actorKey, spec, opts), function(p){ return energyCountOf(p, spec.types); });
+    case 'attachedEnergyOnActive': return add(countSides(state, actorKey, spec.side), function(sd){ return energyCountOf(sd.active); });
+    case 'retreatCost': return add(countPokes(state, actorKey, spec, opts), function(p){
+      return window.catalogRetreatCost(state, spec.on==='source'?actorKey:oppKeyOf(actorKey), p); /* 変わった後の値（裁定は未確認の仮実装） */
+    });
   }
-  if(cnt.kind==='attachedEnergyOnActive'){
-    var m=0;
-    if(cnt.side==='self'||cnt.side==='both')m+=attSide.active?attSide.active.energies.length:0;
-    if(cnt.side==='opponent'||cnt.side==='both')m+=defSide.active?defSide.active.energies.length:0;
-    return m;
+  if(!catCountWarned[spec.kind]){
+    catCountWarned[spec.kind]=true;
+    if(typeof console!=='undefined'&&console.warn)console.warn('知らない数え方を0とした: '+spec.kind);
   }
   return 0;
 }
+/* 数え方を全部知っているか（知らない数え方を含む手順は実行しない） */
+function countSupported(spec){
+  return !spec||typeof spec!=='object'||(CAT_COUNT_KINDS.indexOf(spec.kind)>=0&&(spec.kind!=='perCount'||countSupported(spec.of)));
+}
+window.catalogCount=catalogCount;
 /* ダメージ式の条件（addIfCondition / setIfCondition）が成立しているか。attacker は攻撃するポケモン、
    atk はそのワザ（attachedEnergy の who:"source" と overAttackCost が使う） */
 window.catalogFormulaConditionHolds=function(state, attackerKey, condition, attacker, atk){
   if(!state||!condition)return false;
   return evalDeclaration(state, attackerKey, condition, null, {source:attacker||null, atk:atk||null, attacking:true});
 };
+/* ダメージの前に選んだ枚数（phase: beforeDamage の bindCount）。ダメージ式の count の variable が読む */
+var catAttackVars=null;
 window.evalCatalogDamageFormula=function(formula, base, attSide, defSide, atk){
   var f=formula, notes=[];
   if(f.op==='addPerCount'){
-    var c=countForFormula(f.count, attSide, defSide);
+    var c=catalogCount(S, attSide===S.cpu?'cpu':'you', f.count, {source:attSide.active, defender:defSide.active, vars:catAttackVars});
     notes.push('対象 '+c+' × '+f.per+' 追加');
     return {dmg:base+f.per*c, notes:notes};
   }
@@ -338,16 +385,6 @@ function attackCostEffectsOf(def){
   }
   return def.__attackCostEffects;
 }
-/* 公開情報から数える count（attackCost の reduce）。side はそのポケモンの持ち主基準 */
-function publicCountVal(state, playerKey, cnt){
-  if(!cnt)return 0;
-  if(cnt.kind==='fixed')return cnt.value||0;
-  if(cnt.kind==='prizesTaken'){
-    var ps=sideOfKey(state, cnt.side==='opponent'?oppKeyOf(playerKey):playerKey);
-    return Math.max(0, RULE_PARAMS.prizeCount-((ps&&ps.prizes)||[]).length);
-  }
-  return 0;
-}
 window.catalogAttackCost=function(state, sideKey, poke, atk){
   var printed=(atk&&atk.cost)||[];
   state=state||S;
@@ -371,7 +408,7 @@ window.catalogAttackCost=function(state, sideKey, poke, atk){
       if(e.condition&&!evalDeclaration(state, sideKey, e.condition, null, {source:poke}))return;
       if(op==='set')cost=(v.energyTypes||[]).map(catType);
       else if(op==='add')cost=cost.concat((v.energyTypes||[]).map(catType));
-      else for(var n=publicCountVal(state, sideKey, v.count); n>0; n--){
+      else for(var n=catalogCount(state, sideKey, v.count, {source:poke}); n>0; n--){
         var ix=cost.indexOf(catType(v.energyType)); if(ix<0)break;
         cost.splice(ix,1);
       }
@@ -515,9 +552,14 @@ window.catalogAttackInfo=function(atk){
     if(x.op==='damage'&&!(x.target&&x.target.owner==='self')){
       info.programDamage=true;
       if(x.amount&&x.amount.kind==='perBoundVariable'&&info.perCount==null)info.perCount=x.amount.per||0;
+      if(x.amount&&x.amount.kind==='perCount'&&info.perCount==null){ info.perCount=x.amount.per||0; info.perTarget=true; }
     }
     Object.keys(x).forEach(function(k){ if(k!=='target'&&k!=='amount')scan(x[k]); });
   })(a&&a.effectProgram);
+  /* 選んだ枚数でダメージが決まるワザ（ロケットフェザー）: 選ぶ前は数えられないので、倍率だけを出す。
+     基本のダメージがあるワザ（メタリックハンマー）は、本体が「150+」の形で出す */
+  var fv=atk&&atk.formula;
+  if(fv&&fv.count&&fv.count.kind==='variable'&&!atk.dmg)info.perCount=fv.per||0;
   info.dealsDamage=!!((atk&&atk.dmg)||(atk&&atk.formula)||info.programDamage);
   return info;
 };
@@ -1019,8 +1061,19 @@ var SUPPORTED_OPS=['draw','searchDeck','revealCards','moveCards','shuffleDeck','
   'placeDamageCounters','damage','heal','chooseNumber','coinFlip','if','forEach',
   'repeat','optional','addModifier','lookAtDeck','moveEnergy',
   'applyCondition','removeCondition','swapWithDeckCard'];
-function programSupport(steps){
+/* 手順の中の、知らない数え方（count・times・amount・pick.count） */
+function unsupportedCounts(steps){
   var bad=[];
+  (function walk(ss){ (ss||[]).forEach(function(st){
+    [st.count, st.times, st.pick&&st.pick.count, st.amount&&st.amount.kind==='perCount'?st.amount:null].forEach(function(c){
+      if(c&&typeof c==='object'&&!countSupported(c))bad.push('count:'+c.kind);
+    });
+    walk(st.steps); walk(st.elseSteps);
+  }); })(steps);
+  return bad;
+}
+function programSupport(steps){
+  var bad=unsupportedCounts(steps);
   (function walk(ss){
     (ss||[]).forEach(function(st){
       if(SUPPORTED_OPS.indexOf(st.op)<0)bad.push(st.op);
@@ -1033,11 +1086,9 @@ function programSupport(steps){
   })(steps);
   return bad;
 }
-function countVal(c){
-  if(!c)return 0;
-  if(c.kind==='fixed'||c.kind==='upTo')return c.value||0;
-  if(c.kind==='any'||c.kind==='all')return Infinity; /* all は候補の全量（選ぶ余地が無い）、any は0枚以上を好きなだけ */
-  return 0;
+/* 手順の count。ctx は実行中の効果、target は効果を受けている1匹（perCount の on:'target'） */
+function countVal(c, ctx, target){
+  return catalogCount(S, ctx?ctx.actorKey:'you', c, ctx?{source:ctx.sourcePoke, defender:ctx.targetPoke, vars:ctx.vars, target:target}:null);
 }
 function basicEnergyCardName(type){
   var found=null;
@@ -1116,6 +1167,7 @@ function pokeMatchesFilterImpl(p, filter, effectiveTypes, state){
   }
   return true;
 }
+window.catalogRunProgram=runCatalogProgram; /* 手順を直接動かすテスト用 */
 function runCatalogProgram(ctx, steps, onDone){
   ctx.vars={}; ctx.stack=[{steps:steps, i:0, kind:'seq'}];
   ctx.onDone=onDone||null; ctx.optionalDepth=0;
@@ -1198,7 +1250,7 @@ function requestSelection(ctx, spec){
     return false;
   }
   var cands=spec.candidates.slice(), min=spec.min;
-  if(ctx.optionalDepth>0){ cands=[{value:'__decline__',label:'使わない（任意の効果）'}].concat(cands); min=0; }
+  if(ctx.optionalDepth>0){ cands=[{value:'__decline__',label:'使わない（任意の効果）'}].concat(cands); if(!spec.exact)min=0; } /* exact: 決まった数を選ぶか、使わないか */
   setPending({kind:'catalogPick', purpose:'catalog:'+ctx.actionId, responder:ctx.actorKey,
     min:min, max:spec.max, candidates:cands, catalogLabel:spec.label||ctx.actionName,
     orderLabels:spec.ordered?catOrderLabels(spec.ordered, spec.max):null});
@@ -1250,8 +1302,9 @@ function showCatDlg(){
   if(dlg.open&&catDlgId===p.id)return;
   catDlgId=p.id; catDlgSel=[];
   document.getElementById('catalogDlgTitle').textContent=(p.catalogLabel||'カードを選ぶ');
-  document.getElementById('catalogDlgNote').textContent=(p.min===p.max?p.min+'つ選んでください':'0〜'+p.max+'つ選べます')
+  document.getElementById('catalogDlgNote').textContent=(p.max===0?'選べるカードがありません。確かめたら「決定」を押してください':p.min===p.max?p.min+'つ選んでください':p.min+'〜'+p.max+'つ選べます')
     +(p.orderLabels?'。選んだ順に並びます（'+p.orderLabels.map(function(l,i){return (i+1)+'つ目＝'+l}).join('、')+'）':'');
+  document.getElementById('catalogDlgOpts')._cardSelTab=null; /* 前の選択で開いたタブを引き継がない */
   renderCatDlgOpts();
   if(!dlg.open)dlg.showModal();
 }
@@ -1259,6 +1312,7 @@ function renderCatDlgOpts(){
   var p=S.pending; if(!p)return;
   var box=document.getElementById('catalogDlgOpts');
   var onToggle=function(cand){
+    if(cand.disabled){ toast('このカードは選べません'); return; }
     var ix=catDlgSel.indexOf(cand.value);
     if(ix>=0)catDlgSel.splice(ix,1);
     else{
@@ -1707,6 +1761,45 @@ function cpuRemainingSteps(ctx){
   });
   return out;
 }
+/* CPUの打点見積もり（index.html の cpuEstDamage）で、ワザの手順から決まる分。盤面は動かさない。
+   view はCPUが知りうる情報だけの盤面。
+   - vars: 選んでトラッシュする枚数（bindCount）の見積もり。ダメージ式の variable が読む
+   - dmg: 選んだ枚数でダメージが決まる手順（きょくらいごう、インフェルノX）。弱点の計算の前に足す
+   - counters: 相手のバトルポケモンにのせるダメカン（ハンドパワー）。ワザのダメージではないので弱点を計算しない */
+window.catalogEstSteps=function(view, actorKey, atk, attacker, target, targetZone){
+  var out={vars:{}, dmg:0, counters:0}, act=atk&&atk.__actionId?CAT_ACTION_BY_ID[atk.__actionId]:null;
+  var steps=act&&act.effectProgram&&act.effectProgram.steps;
+  if(!steps||!target||programSupportBefore(steps).length)return out;
+  var flat=[], choose={}, onActive={};
+  (function walk(ss){ (ss||[]).forEach(function(st){ flat.push(st); walk(st.steps); }); })(steps);
+  flat.forEach(function(st){
+    if(st.op==='chooseCards'&&st.bindCount)choose[st.bindCount]=st;
+    if((st.op==='chooseTarget'||st.op==='choosePokemon')&&st.bind&&st.target&&st.target.owner==='opponent'&&st.target.zone==='active')onActive['$'+st.bind]=true;
+    if(st.op==='forEach'&&onActive[st.items])onActive['$'+st.bind]=true;
+  });
+  var side=sideOfKey(view, actorKey), remain=cpuPokeRemain(target);
+  var mult=(targetZone==='active'&&pk(target.name).weak===pk(attacker.name).type)?RULE_PARAMS.weakMult:1;
+  /* きぜつに足りる分だけを選ぶ前提。足りなければ選べるだけ選ぶ */
+  function picks(ref, base, per){
+    var st=choose[ref]; if(!st||!per)return 0;
+    var from=st.from||{}, pool=[];
+    if(from.owner&&from.owner!=='self')return 0;
+    if(from.zone==='attached')(from.attachedTo==='source'?[attacker]:sidePokesArr(side)).forEach(function(p){ pool=pool.concat(normalizeAttachedEnergies(p)); });
+    else if(from.zone==='hand')pool=side.hand;
+    var avail=pool.filter(function(c){ return c&&c.name&&cardMatchesFilter({name:c.name, kind:c.kind||kindOfName(c.name)}, st.filter); }).length;
+    if(st.count.kind==='fixed')return (avail>=st.count.value&&base*mult<remain&&(base+per*st.count.value)*mult>=remain)?st.count.value:0; /* 全部か、なしか（メタリックハンマー） */
+    return Math.max(0, Math.min(Math.ceil((remain-base*mult)/(per*mult)), avail, countVal(st.count)));
+  }
+  var f=atk.formula;
+  if(f&&f.op==='addPerCount'&&f.count&&f.count.kind==='variable')out.vars[f.count.ref]=picks(f.count.ref, atk.dmg||0, f.per||0);
+  flat.forEach(function(st){
+    if(st.op==='damage'&&st.amount&&st.amount.kind==='perBoundVariable'&&st.target&&st.target.owner==='opponent'&&st.target.zone==='active')
+      out.dmg+=st.amount.per*picks(st.amount.ref, atk.dmg||0, st.amount.per);
+    if(st.op==='placeDamageCounters'&&onActive[st.toPokemon])
+      out.counters+=10*(st.value!=null?st.value:catalogCount(view, actorKey, st.count, {source:attacker, defender:target, target:target}));
+  });
+  return out;
+};
 /* きょくらいごう型（付着エネルギーを任意枚数トラッシュして枚数比例ダメージ）:
    KOに必要な枚数だけ捨てる。KOできない場合は最大2枚までにとどめる。 */
 function cpuEnergyDiscardCountForDamage(ctx, step, candCount){
@@ -1717,12 +1810,15 @@ function cpuEnergyDiscardCountForDamage(ctx, step, candCount){
   cpuRemainingSteps(ctx).forEach(function(st){
     if(st.op==='damage'&&st.amount&&st.amount.kind==='perBoundVariable')per=st.amount.per||per;
   });
+  var vform=act&&act.damage&&act.damage.formula, inFormula=!!(vform&&vform.count&&vform.count.kind==='variable');
+  if(inFormula)per=vform.per||per;
   var atkType=pk(ctx.sourcePoke.name).type;
   var od=pk(opp.active.name), mult=1, resist=0;
   if(od.weak===atkType)mult=RULE_PARAMS.weakMult;
   if(od.resist===atkType)resist=RULE_PARAMS.resistValue;
   var remain=cpuPokeRemain(opp.active);
   function total(n){
+    if(inFormula)return Math.max(0, (base+per*n)*mult-(base+per*n>0?resist:0)); /* 1回のダメージにまとめて計算する */
     var t=Math.max(0, base*mult-(base>0?resist:0));
     if(n>0)t+=Math.max(0, per*n*mult-resist);
     return t;
@@ -1790,6 +1886,10 @@ function cpuChooseCardsAuto(ctx, step, cands, maxC){
     return oppOrdered.slice(0, maxC);
   }
   if(from.zone==='hand'){
+    /* 手札を好きなだけトラッシュして、その枚数でダメージが決まるワザ（ロケットフェザー）: きぜつに足りる枚数だけ。
+       届かないときは2枚まで（きょくらいごう型と同じ線） */
+    var hAct=CAT_ACTION_BY_ID[ctx.actionId], hf=hAct&&hAct.kind==='attack'&&hAct.damage&&hAct.damage.formula;
+    if(step.bindCount&&hf&&hf.count&&hf.count.kind==='variable'&&hf.count.ref===step.bindCount)maxC=Math.min(maxC, cpuEnergyDiscardCountForDamage(ctx, step, items.length));
     /* ハイダイ等、手札を戻す選択: 有用度の低いカードから選ぶ */
     var handOrdered=cpuSortByScore(ctx, items, function(it){return -cpuCardUseScore(ctx, it)});
     return handOrdered.slice(0, maxC);
@@ -1798,6 +1898,20 @@ function cpuChooseCardsAuto(ctx, step, cands, maxC){
   var scored=cpuSortByScore(ctx, items, function(it){return cpuCardUseScore(ctx, it)});
   return scored.slice(0, maxC);
 }
+/* 山札の上から見たカード（fits は条件に合うもの）から、CPUが選ぶ。見たカード以外の山札の中身は使わない */
+function cpuLookAutoPick(ctx, step, fits, minN, maxN){
+  var pick=step.pick||{}, limit=maxN;
+  if(minN<maxN&&pick.to==='hand'){ /* 山札切れを早めない（cpuSearchAuto と同じ線） */
+    var left=actorSideOf(ctx).deck.length;
+    limit=Math.max(minN, left<=2?0:left<=5?Math.min(1, maxN):maxN);
+  }
+  /* 選んだエネルギーを自分につける特性（はしゃのほうこう）: 自分のワザに足りないタイプを先に */
+  var toSelf=!pick.to&&ctx.sourcePoke&&cpuRemainingSteps(ctx).some(function(st){ return st.op==='attachEnergy'&&st.toPokemon==='$self'; });
+  var missing=toSelf?cpuAttackDeficit(ctx.sourcePoke).missing:[];
+  return cpuSortByScore(ctx, fits, function(it){
+    return cpuCardUseScore(ctx, it)+(missing.length&&missing.indexOf(energyType(it.name))>=0?200:0);
+  }).slice(0, limit);
+}
 function cpuSearchAuto(ctx, step, cands, maxN){
   var side=actorSideOf(ctx);
   var destToDeck=cpuRemainingSteps(ctx).some(function(st){
@@ -1828,6 +1942,9 @@ function cpuChoosePokemonAuto(ctx, step, cands, need){
     var remain=cpuPokeRemain(p), prize=prizeValueOf(p.name);
     if(t.owner==='opponent'){
       /* 引きずり出し／ベンチ狙い: KO圏・サイド枚数・育っている個体を優先 */
+      /* 対象のダメカンの数でダメージが決まるワザ（ねくびをかく）: きぜつさせられる → ダメカンの多い順 */
+      var pc=cpuRemainingSteps(ctx).filter(function(st){ return st.op==='damage'&&st.amount&&st.amount.kind==='perCount'; })[0];
+      if(pc){ var pd=pk(p.name).terastal?0:countVal(pc.amount, ctx, p); return (pd>=remain?1000+prize*100:0)+pd; }
       var s=prize*100-remain+p.energies.length*12;
       if(remain<=120)s+=500;
       if(remain<=60)s+=300;
@@ -1860,6 +1977,18 @@ function cpuChoosePokemonAuto(ctx, step, cands, need){
 function cpuDeclineOptional(ctx, step){
   if(humanOperates(ctx.actorKey))return false;
   var steps=step.steps||[];
+  /* 引くだけの効果（スクリューダイブ）: 引いた後に山札が3枚以上残るときだけ使う */
+  if(steps.length&&steps.every(function(st){ return st.op==='draw'&&st.owner!=='opponent'; })){
+    var dsd=actorSideOf(ctx), dn=steps.reduce(function(n,st){ return n+(st.until!=null?Math.max(0, st.until-dsd.hand.length):countVal(st.count, ctx)); },0);
+    return dsd.deck.length<dn+3;
+  }
+  /* 選んだ枚数でダメージが増えるワザ（メタリックハンマー）: トラッシュすればきぜつさせられるときだけ使う（打点見積もりと同じ判断） */
+  var vAct=CAT_ACTION_BY_ID[ctx.actionId], vf=vAct&&vAct.damage&&vAct.damage.formula;
+  if(vf&&vf.count&&vf.count.kind==='variable'&&steps.some(function(st){ return st.bindCount===vf.count.ref; })){
+    var vOpp=sideOfKey(S, oppKeyOf(ctx.actorKey)).active;
+    var vAtk=(pk(ctx.sourcePoke.name).attacks||[]).filter(function(a){ return a.__actionId===ctx.actionId; })[0];
+    return !(vOpp&&vAtk&&window.catalogEstSteps(S, ctx.actorKey, vAtk, ctx.sourcePoke, vOpp, 'active').vars[vf.count.ref]>0);
+  }
   var dmgStep=null, costStep=null;
   (function walk(ss){
     (ss||[]).forEach(function(st){
@@ -1885,8 +2014,9 @@ function execStep(ctx, step){
 var side=actorSideOf(ctx);
 switch(step.op){
 case 'draw':{
-var n=countVal(step.count);
 var key=step.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
+/* until: 手札がその枚数になるように引く（すでに多ければ引かない） */
+var n=step.until!=null?Math.max(0, step.until-sideOfKey(S,key).hand.length):countVal(step.count, ctx);
 if(n>0)drawCards(sideOfKey(S,key), sideLabel(key), n, ctx.actionName+'');
 return null;
 }
@@ -1907,7 +2037,7 @@ var t=(df2&&df2.types&&df2.types.length)?catType(df2.types[0]):energyType(cd.nam
 return !exclTypes[t];
 });
 }
-var maxN=Math.min(countVal(step.count)===Infinity?pool.length:countVal(step.count), pool.length);
+var maxN=Math.min(countVal(step.count, ctx)===Infinity?pool.length:countVal(step.count, ctx), pool.length);
 if(step.limitToBenchSpace){ /* 山札からベンチに出すサーチ: ベンチの空きより多くは選べない（なかよしポフィン） */
 var space=Math.max(0, window.catalogBenchLimit(S, ctx.actorKey)-side.bench.length);
 maxN=Math.min(maxN, space);
@@ -1922,22 +2052,37 @@ auto:function(cands){return cpuSearchAuto(ctx, step, cands, maxN)},
 onPick:function(sel){ if(step.bind)ctx.vars[step.bind]=sel;}})?CAT_SUSPEND:null;
 }
 case 'lookAtDeck':{
-var n2=countVal(step.count);
+/* 山札の上から count 枚を見て、pick に合うカードを選び、残りを remainder の場所へ置く。
+   合うカードが無くても、選ばなくても、残りの処理は必ず行う。
+   pick.to が無ければ、選んだカードは山札に置いたまま pick.bind に束縛する（続く手順でつける） */
+var n2=countVal(step.count, ctx);
 var top=side.deck.slice(Math.max(0, side.deck.length-n2));
-var pickN=step.pick?countVal(step.pick.count):0;
-if(!top.length||pickN<=0)return null;
-return requestSelection(ctx,{label:'山札の上から '+top.length+' 枚を見て、'+pickN+' 枚を手札に加える（'+ctx.actionName+'）',
-min:Math.min(pickN,top.length), max:Math.min(pickN,top.length),
-candidates:top.map(function(cd){return{value:cd, label:cd.name, cardName:cd.name}}),
-auto:function(cands){return cpuSortByScore(ctx, cands.map(function(c){return c.value}), function(it){return cpuCardUseScore(ctx, it)}).slice(0,pickN)},
+if(!top.length)return null;
+var pick=step.pick||{};
+var fits=top.filter(function(cd){ return !!step.pick&&cardMatchesFilter(cd, pick.filter); });
+var maxL=Math.min(step.pick?countVal(pick.count, ctx):0, fits.length);
+var free=step.selectionRequirement==='optional'||(pick.count&&pick.count.kind!=='fixed'); /* 選ばなくてもよい */
+var minL=Math.min(free?(pick.min||0):maxL, maxL);
+return requestSelection(ctx,{label:'山札の上から '+top.length+' 枚を見て、'+(fits.length?maxL+' 枚'+(minL<maxL?'まで':'')+(pick.to==='hand'?(minL<maxL?'手札に加える':'を手札に加える'):(minL<maxL?'選ぶ':'を選ぶ')):'選べるカードがありません')+'（'+ctx.actionName+'）',
+min:minL, max:maxL,
+candidates:top.map(function(cd){return{value:cd, label:cd.name, cardName:cd.name, disabled:fits.indexOf(cd)<0}}), /* 選べないカードも見せる */
+auto:function(){ return cpuLookAutoPick(ctx, step, fits, minL, maxL); },
 onPick:function(sel){
+sel=sel.filter(function(cd){ return fits.indexOf(cd)>=0; }).slice(0, maxL);
 var rest=top.filter(function(cd){return sel.indexOf(cd)<0});
-sel.forEach(function(cd){ removeItem(ctx, cd); side.hand.push(cd);});
+var names=function(cs){ return cs.length?cs.map(function(cd){return cd.name}).join('・'):'なし'; };
+var toHand=pick.to==='hand';
+if(pick.bind)ctx.vars[pick.bind]=sel;
+if(toHand)sel.forEach(function(cd){ removeItem(ctx, cd); side.hand.push(cd);});
 rest.forEach(function(cd){ removeItem(ctx, cd);});
 if(step.remainder==='deckBottom')rest.slice().reverse().forEach(function(cd){ side.deck.unshift(cd);});
+else if(step.remainder==='shuffleToBottom')shuffle(rest.slice()).forEach(function(cd){ side.deck.unshift(cd);});
+else if(step.remainder==='discard')rest.forEach(function(cd){ side.trash.push(cd);});
 else rest.forEach(function(cd){ side.deck.push(cd);});
-clog(sideLabel(ctx.actorKey)+' 山札の上から '+top.length+' 枚を見て '+sel.length+' 枚を手札に加えた');
-clogPrivate(ctx.actorKey, sideLabel(ctx.actorKey)+' 山札の上から見たカード：'+top.map(function(cd){return cd.name}).join('・')+'／手札に加えた：'+(sel.length?sel.map(function(cd){return cd.name}).join('・'):'なし'));
+if(step.remainder==='shuffleIn')shuffle(side.deck);
+clog(sideLabel(ctx.actorKey)+' 山札の上から '+top.length+' 枚を見て '+sel.length+' 枚を'+(toHand?'手札に加えた':'選んだ')+(pick.reveal&&sel.length?'：'+names(sel):''));
+if(step.remainder==='discard'&&rest.length)clog(sideLabel(ctx.actorKey)+' '+names(rest)+' をトラッシュした');
+clogPrivate(ctx.actorKey, sideLabel(ctx.actorKey)+' 山札の上から見たカード：'+names(top)+'／'+(toHand?'手札に加えた：':'選んだ：')+names(sel));
 }})?CAT_SUSPEND:null;
 }
 case 'revealCards':{
@@ -2011,11 +2156,14 @@ case 'chooseCards':{
 var pool2=zoneItems(ctx, step.from).filter(function(it){ return cardMatchesFilter(itemAsCard(it), step.filter);});
 /* 「すべて」: 候補の全量を強制する。選ぶ余地が無いので、選択の画面は出さない */
 if(step.count&&step.count.kind==='all'){ if(step.bind)ctx.vars[step.bind]=pool2; if(step.bindCount)ctx.vars[step.bindCount]=pool2.length; return null; }
-var maxC=countVal(step.count)===Infinity?pool2.length:Math.min(countVal(step.count), pool2.length);
+var maxC=countVal(step.count, ctx)===Infinity?pool2.length:Math.min(countVal(step.count, ctx), pool2.length);
 if(!pool2.length||maxC<=0){ if(step.bind)ctx.vars[step.bind]=[]; if(step.bindCount)ctx.vars[step.bindCount]=0; return null;}
-var minC=step.selectionRequirement==='optional'||step.count.kind==='upTo'||step.count.kind==='any'?0:Math.min(countVal(step.count), pool2.length);
+/* 「のぞむなら、3個トラッシュし」: 足りなければ、その効果は使えない */
+var exactC=step.selectionRequirement==='mandatoryExact'&&step.count&&step.count.kind==='fixed';
+if(exactC&&ctx.optionalDepth>0&&pool2.length<step.count.value){ declineOptional(ctx); return null; }
+var minC=step.selectionRequirement==='optional'||step.count.kind==='upTo'||step.count.kind==='any'?0:Math.min(countVal(step.count, ctx), pool2.length);
 var selSpecC=catSelectionSpec(ctx, step, step.label||('カードを選ぶ（'+ctx.actionName+'）'), maxC);
-return requestSelection(ctx,{label:selSpecC.label, ordered:selSpecC.ordered, min:minC, max:maxC,
+return requestSelection(ctx,{label:selSpecC.label, ordered:selSpecC.ordered, min:minC, max:maxC, exact:exactC,
 candidates:pool2.map(function(it){return{value:it, label:(step.from&&step.from.owner==='both'?sideLabel(ownerKeyOfItem(ctx, it))+'の ':'')+itemLabel(it)}}),
 /* 自動選択（CPU）: 案Bの方針で選ぶ（cpuChooseCardsAuto）。
    資源を移す任意選択は上限まで、付着エネルギーの消費・移動は必要分だけ */
@@ -2038,6 +2186,8 @@ case 'choosePokemon': case 'chooseTarget':{
 var cands=pokeCandidates(ctx, step.target||{});
 if(!cands.length)return null;
 var t2=step.target||{};
+/* selection:"auto"（「相手のバトルポケモンに」など、選ぶ余地が無い対象）: 選択の画面を出さずに全員を束縛する */
+if(t2.selection==='auto'){ if(step.bind)ctx.vars[step.bind]=cands.map(resolvePokeRef).filter(Boolean); return null; }
 var need=Math.min(t2.max||1, cands.length);
 var minP=t2.min!=null?t2.min:need;
 return requestSelection(ctx,{label:step.label||('ポケモンを選ぶ（'+ctx.actionName+'）'), min:Math.min(minP,cands.length), max:need,
@@ -2078,7 +2228,7 @@ clog(''+oldNameMC+' は山札の '+cardMC.name+' と入れ替わった（状態
 return null;
 }
 case 'placeDamageCounters':{
-var counters=step.value!=null?step.value:(step.count&&step.count.kind==='variable'?(ctx.vars[step.count.ref]||0):0);
+var counters=step.value!=null?step.value:countVal(step.count, ctx);
 (resolveBound(ctx, step.toPokemon)).map(resolvePokeRef).filter(Boolean).forEach(function(p){
 if(attackEffectPrevented(ctx, p)){ clog(''+p.name+' はワザの効果を受けないため、ダメカンはのらない（置換／予防効果）'); return; }
 p.dmg+=counters*10;
@@ -2092,6 +2242,7 @@ if(step.amount){
 if(step.amount.kind==='fixed')amount=step.amount.value||0;
 else if(step.amount.kind==='perBoundVariable')amount=(step.amount.per||0)*(ctx.vars[step.amount.ref]||0);
 else if(step.amount.kind==='perDamageCounters')amount=(step.amount.per||0)*(ctx.sourcePoke?Math.floor(ctx.sourcePoke.dmg/10):0);
+/* perCount: 対象1匹ごとに数える（ねくびをかく「そのポケモンにのっているダメカンの数」） */
 }
 var targets3=[];
 if(step.toPokemon)targets3=resolveBound(ctx, step.toPokemon).map(resolvePokeRef).filter(Boolean);
@@ -2101,7 +2252,7 @@ var a3=sideOfKey(S,k3).active; if(a3)targets3=[a3];
 }
 targets3.forEach(function(p){
 if(attackEffectPrevented(ctx, p, 'damage')){ clog(''+p.name+' はワザのダメージを受けない（置換／予防効果）'); return; }
-var loc=locatePoke(p), d=amount;
+var loc=locatePoke(p), d=step.amount&&step.amount.kind==='perCount'?countVal(step.amount, ctx, p):amount;
 if(loc&&loc.zone==='bench'&&pk(p.name).terastal){ clog(''+p.name+' はテラスタルのため、ベンチではワザのダメージを受けない'); return; }
 /* ignoreWeaknessResistance: このダメージは弱点・抵抗力を計算しない（オイルマシンガン） */
 if(!step.ignoreWeaknessResistance&&loc&&loc.zone==='active'&&loc.sideKey!==ctx.actorKey&&ctx.sourcePoke){
@@ -2115,7 +2266,7 @@ clog(''+p.name+' に '+d+' ダメージ（ワザのダメージ）');
 return null;
 }
 case 'heal':{
-var cnt=step.count&&step.count.kind==='variable'?(ctx.vars[step.count.ref]||0):(step.count&&step.count.value||0);
+var cnt=countVal(step.count, ctx);
 (resolveBound(ctx, step.toPokemon)).map(resolvePokeRef).filter(Boolean).forEach(function(p){
 if(step.count&&step.count.kind==='any'){ clog(''+p.name+' のHPをすべて回復した（ダメカン '+(p.dmg/10)+' 個）'); p.dmg=0; return; }
 p.dmg=Math.max(0, p.dmg-cnt*10);
@@ -2138,7 +2289,7 @@ auto:function(cc){return [cc[cc.length-1].value]},
 onPick:function(sel){ ctx.vars[step.bind]=sel[0];}})?CAT_SUSPEND:null;
 }
 case 'coinFlip':{
-var times=countVal(step.count)||1, heads=0, flips=[];
+var times=countVal(step.count, ctx)||1, heads=0, flips=[];
 for(var ci=0;ci<times;ci++){ var h=rng()<0.5; flips.push(h?'オモテ':'ウラ'); if(h)heads++;}
 if(step.bind)ctx.vars[step.bind]={heads:heads, total:times};
 clog('コイン '+times+' 回: '+flips.join('・')+'');
@@ -2154,7 +2305,7 @@ ok=koedOnOpponentPrevTurn(S, koKey2, step.when.cause);
 else if(step.when&&step.when.kind!=='coinHeads'&&step.when.kind!=='pokemonKoedOnOpponentPrevTurn'){
 /* その他の条件（countAtLeast 等）は宣言要件と同じ評価器で判定する
    （例: リーリエの決心「サイドの残り枚数が6枚なら」） */
-ok=evalDeclaration(S, ctx.actorKey, step.when);
+ok=evalDeclaration(S, ctx.actorKey, step.when, null, {source:ctx.sourcePoke||null});
 }
 if(ok)ctx.stack.push({steps:step.steps||[], i:0, kind:'seq'});
 else if(Array.isArray(step.elseSteps)&&step.elseSteps.length)ctx.stack.push({steps:step.elseSteps, i:0, kind:'seq'});
@@ -2169,14 +2320,25 @@ if(step.bind)ctx.vars[step.bind]=items4[0];
 return null;
 }
 case 'repeat':{
-var cnt2=typeof step.times==='number'?step.times:countVal(step.times);
+var cnt2=typeof step.times==='number'?step.times:countVal(step.times, ctx);
 if(cnt2>0)ctx.stack.push({steps:step.steps||[], i:0, kind:'repeat', data:{left:cnt2}});
 return null;
 }
 case 'optional':{
 if(cpuDeclineOptional(ctx, step))return null;
-ctx.stack.push({steps:step.steps||[], i:0, kind:'optional'});
+var optFrame={steps:step.steps||[], i:0, kind:'optional'};
+ctx.stack.push(optFrame);
 ctx.optionalDepth++;
+/* 最初の手順が選択なら、その画面の「使わない」で断れる。選択が無い（引く、ダメージ）か、先に山札を見てしまう効果では、
+   使うかどうかを先に聞く */
+var first=(step.steps||[])[0], asks=['chooseCards','choosePokemon','chooseTarget','searchDeck','chooseNumber','chooseOption'];
+if(first&&asks.indexOf(first.op)<0&&humanOperates(ctx.actorKey)){
+return requestSelection(ctx,{label:'「'+ctx.actionName+'」の効果を使いますか', min:1, max:1, exact:true, candidates:[{value:'__use__', label:'使う'}],
+onPick:function(sel){
+if(!sel.length){ declineOptional(ctx); return; }
+optFrame.kind='seq'; ctx.optionalDepth--; /* 使うと決めた後の選択に「使わない」は出さない */
+}})?CAT_SUSPEND:null;
+}
 return null;
 }
 case 'addModifier':{
@@ -2273,7 +2435,9 @@ var CAT_TRAINER_PROGRAMS=['ボスの指令','リーリエの決心','暗号マ
 'なかよしポフィン','ポケモンいれかえ','大漁ネット','トウコ','ジャッジマン','カウンターキャッチャー',
 'アカマツ','エネルギーつけかえ','夜のタンカ','ガラスのラッパ','スペシャルレッドカード','ハイダイ',
 'クラッシュハンマー','メイのはげまし','ともだちてちょう','シークレットボックス',
-'ファイトゴング','パワープロテイン','ギリー','ミツルの思いやり','ツールスクラッパー'];
+'ファイトゴング','パワープロテイン','ギリー','ミツルの思いやり','ツールスクラッパー',
+/* 第2弾 2a */ 'ぼうけんのランタン','マツバの確信','おいしいおむすび','ポケギア3.0','サーファー','むしとりセット','ロトりぼう',
+'ロケット団のアテナ','ハッサク','探検家の先導'];
 /* HPが0になっているポケモン（最大HPの修正を反映した後） */
 function koReadyPokes(){
 window.catalogRefreshMaxHp(S);
@@ -2352,7 +2516,8 @@ return;
 return __origApplyTrainer(name, whoKey);
 };
 /* ================= 特性のカタログ接続 ================= */
-var CAT_ABILITY_PROGRAMS=['ていさつしれい','にげあしドロー','アドレナブレイン','さかてにとる','たぎるとうし','ルナサイクル']; /* コライドンexはMC版で特性なし（2026-12-12是正） */
+var CAT_ABILITY_PROGRAMS=['ていさつしれい','にげあしドロー','アドレナブレイン','さかてにとる','たぎるとうし','ルナサイクル',
+/* 第2弾 2a */ 'こんじきのほのお','メタルメーカー','きゃくよせ']; /* コライドンexはMC版で特性なし（2026-12-12是正） */
 function watchtowerNegates(p){
 /* 名前は互換のため残す。実体はスタジアムの「特性がなくなる」継続効果の一般判定 */
 return abilityNegatedIn(S, p);
@@ -2381,6 +2546,14 @@ if(ab.name==='たぎるとうし'){
 var tsd=sideOfKey(state,playerKey);
 if(!(tsd.trash||[]).some(function(c){return c.kind==='energy'&&/^基本.*エネルギー$/.test(c.name)}))return {has:true, ok:false, why:'自分のトラッシュに基本エネルギーがありません'};
 }
+/* 「バトル場にいるなら」: 宣言の zoneIs は常に真を返すので、ここで場所を実際に調べる */
+if(ab.name==='きゃくよせ'&&sideOfKey(state,playerKey).active!==p)return {has:true, ok:false, why:'このポケモンがバトル場にいるときだけ使えます'};
+if((ab.name==='きゃくよせ'||ab.name==='メタルメーカー')&&!sideOfKey(state,playerKey).deck.length)return {has:true, ok:false, why:'自分の山札がありません'};
+if(ab.name==='こんじきのほのお'){
+var hsd=sideOfKey(state,playerKey);
+if(!hsd.hand.some(function(c){return c&&c.name==='基本炎エネルギー'})||!hsd.bench.some(function(x){return x.name.indexOf('ヒビキの')>=0}))
+return {has:true, ok:false, why:'手札に基本炎エネルギーがあり、ベンチに「ヒビキのポケモン」がいるときだけ使えます'};
+}
 if(ab.name==='アドレナブレイン'){
 var sd=sideOfKey(state,playerKey);
 var hasDark=sidePokesArr(sd).some(function(x){return normalizeAttachedEnergies(x).some(function(e){return e.type==='dark'});});
@@ -2456,7 +2629,7 @@ clog(''+poke.name+' にダメカン2個（スタジアム効果）');
 var def=CAT_DEF_BY_NAME[poke.name];
 var ab=def&&abilityActionOf(def);
 if(!ab||!ab.trigger||ab.trigger.type!=='on_play')return;
-if(['おくのてキャッチ','ラピッドバーニア','ゆきにしずめる'].indexOf(ab.name)<0)return;
+if(['おくのてキャッチ','ラピッドバーニア','ゆきにしずめる','はしゃのほうこう'].indexOf(ab.name)<0)return;
 var prog=ab.effectProgram&&ab.effectProgram.steps;
 if(!prog||programSupport(prog).length)return;
 /* ゆきにしずめるは自分の側は本体 doAction の組込み処理と等価のため、CPU側のみプログラム接続する */
@@ -2519,7 +2692,7 @@ window.catalogSplitAttackSteps=splitAttackSteps;
 /* beforeDamage ウィンドウ側の対応検査: chooseTarget の phase 指定を許す点だけ
    programSupport と異なる（その他の未対応 op は同じく未接続として扱う） */
 function programSupportBefore(steps){
-var bad=[];
+var bad=unsupportedCounts(steps);
 (function walk(ss){
 (ss||[]).forEach(function(st){
 if(SUPPORTED_OPS.indexOf(st.op)<0)bad.push(st.op);
@@ -2724,7 +2897,9 @@ return;
 if(!target||!loc||loc.sideKey!==defKey||loc.zone!=='bench'){
 /* バトル場が対象（または対象が束縛されなかった）場合は本体の通常経路へ。
    弱点・抵抗力の計算と後段の処理は本体 execAttack / execCpuAttack が行う */
-innerExec(atkIdx);
+catAttackVars=ctx.vars; /* 選んだ枚数をダメージ式へ渡す（メタリックハンマー、ロケットフェザー） */
+window.catalogAttackPaid=true;
+try{ innerExec(atkIdx); }finally{ catAttackVars=null; window.catalogAttackPaid=false; }
 return;
 }
 /* ベンチが対象: 弱点・抵抗力を計算せずにダメージを与える（ダメージ経路。
~~~~

### `index.html`

~~~~diff
diff --git a/index.html b/index.html
index 7b105ac..f9c06d4 100644
--- a/index.html
+++ b/index.html
@@ -689,6 +689,7 @@
   .selcard{padding:0;border:none;background:transparent;cursor:pointer;display:flex;flex-direction:column;gap:2px;min-width:0;min-height:0;font:inherit}
   .selcard .cardface{border:2.5px solid #d6d3c8;box-shadow:0 3px 9px rgba(20,40,25,.12)}
   .selcard.sel .cardface{outline:3.5px solid #f97316;outline-offset:1px;border-color:#f97316}
+  .selcard.dis .cardface{opacity:.45}
   .selcard .selcap{height:20px;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 2px}
   .selcard.sel .selcap{color:#ea580c}
   .seltabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
@@ -1890,7 +1891,10 @@ function renderCardSelectionGrid(box,candidates,opts){
  var activeTab=null;
  if(cats.length>1){
    activeTab=box._cardSelTab;
-   if(cats.indexOf(activeTab)<0)activeTab=cats[0];
+   if(cats.indexOf(activeTab)<0){ /* 選べるカードがある種類を先に開く */
+     var usable=cards.filter(function(c){return !c.cand.disabled});
+     activeTab=cats.filter(function(cat){return usable.some(function(c){return c.cat===cat})})[0]||cats[0];
+   }
    box._cardSelTab=activeTab;
    var tabs=document.createElement('div'); tabs.className='seltabs';
    cats.forEach(function(cat){
@@ -1910,7 +1914,8 @@ function renderCardSelectionGrid(box,candidates,opts){
  var grid=document.createElement('div'); grid.className='selgrid';
  shown.forEach(function(c){
    var b=document.createElement('button'); b.type='button';
-   b.className='selcard'+(isSel(c.cand)?' sel':'');
+   b.className='selcard'+(isSel(c.cand)?' sel':'')+(c.cand.disabled?' dis':'');
+   if(c.cand.disabled)b.setAttribute('aria-disabled','true');
    b.setAttribute('data-card-name',c.name);
    b.setAttribute('aria-label',c.cand.label||c.name);
    b.setAttribute('aria-pressed',isSel(c.cand)?'true':'false');
@@ -1932,6 +1937,7 @@ function attackDamageShort(a){
  var info=attackInfoOf(a), f=a&&a.formula;
  if(info.perCount!=null)return info.perCount+'×';
  if(f&&f.op==='coinFlipTimes')return (f.flips||1)>1?(f.perHeads||0)+'×':String(f.perHeads||0);
+ if(f&&f.op==='addPerCount'&&!a.dmg)return (f.per||0)+'×'; /* カードの印刷と同じ（数だけで決まるワザ） */
  if(f)return (a.dmg||0)+'+';
  if(!info.dealsDamage)return '';
  return String(a.dmg);
@@ -3823,7 +3829,7 @@ function cmdRowHTML(o){
    計算せず、式の説明だけを示す。 */
 function attackDamagePreviewText(a){
  var info=attackInfoOf(a);
- if(info.perCount!=null)return info.perCount+'×（ワザの効果で選んだ枚数ぶん）';
+ if(info.perCount!=null)return info.perCount+(info.perTarget?'×（選んだポケモンについて数えた分）':'×（ワザの効果で選んだ枚数ぶん）');
  if(!info.dealsDamage)return '';
  if(a.formula){
    var f=a.formula;
@@ -4221,7 +4227,8 @@ function placeDamageCounters(poke,count){ if(!poke||count<=0)return 0; var amt=c
 function execAttack(atkIdx){
  var y=S.you,o=S.cpu; if(!y.active||!o.active)return;
  var d=pk(y.active.name); var atk=d.attacks[atkIdx]; if(!atk)return;
- if(!energySufficient(y.active,atk,S,'you')){toast('エネルギーが足りません：必要 '+attackCostOf(S,'you',y.active,atk).map(function(t){return TCHAR[t]}).join('・'));return}
+ /* catalogAttackPaid: エネルギーはワザを選んだときに確かめた。ダメージの前にトラッシュするワザ（メタリックハンマー）で、ここで不足にしない */
+ if(!window.catalogAttackPaid&&!energySufficient(y.active,atk,S,'you')){toast('エネルギーが足りません：必要 '+attackCostOf(S,'you',y.active,atk).map(function(t){return TCHAR[t]}).join('・'));return}
  pushUndo();
  var res=calcAttackDamage(y,o,atk);
  o.active.dmg+=res.dmg;
@@ -4235,7 +4242,7 @@ function execAttack(atkIdx){
 }
 function execCpuAttack(atkIdx){
  var c=S.cpu,y=S.you; if(!c.active||!y.active)return;
- var d=pk(c.active.name); var atk=d.attacks[atkIdx]; if(!atk||!energySufficient(c.active,atk,S,'cpu'))return;
+ var d=pk(c.active.name); var atk=d.attacks[atkIdx]; if(!atk||(!window.catalogAttackPaid&&!energySufficient(c.active,atk,S,'cpu')))return;
  pushUndo();
  var res=calcAttackDamage(c,y,atk);
  y.active.dmg+=res.dmg;
@@ -4362,20 +4369,11 @@ function cpuHandCardUseScore(view,playerKey,card){
 function cpuEstDamage(view,playerKey,atk,attacker,target,targetZone){
  var side=view[playerKey], opp=view[cpuOppKey(playerKey)];
  var dmg=atk.dmg||0, f=atk.formula;
+ /* 選んでトラッシュする枚数や、のせるダメカンの数など、ワザの手順から決まる分 */
+ var steps=window.catalogEstSteps?window.catalogEstSteps(view,playerKey,atk,attacker,target,targetZone):{vars:{},dmg:0,counters:0};
  if(f){
    if(f.op==='addPerCount'&&f.count){
-     var c=0;
-     function addSide(sd){
-       if(f.count.zone==='bench')c+=sd.bench.length;
-       else c+=(sd.active?1:0)+sd.bench.length;
-     }
-     if(f.count.kind==='pokemonInZone'){
-       if(f.count.side==='self'||f.count.side==='both')addSide(side);
-       if(f.count.side==='opponent'||f.count.side==='both')addSide(opp);
-     }else if(f.count.kind==='attachedEnergyOnActive'){
-       if(f.count.side==='self'||f.count.side==='both')c+=side.active?side.active.energies.length:0;
-       if(f.count.side==='opponent'||f.count.side==='both')c+=opp.active?opp.active.energies.length:0;
-     }
+     var c=window.catalogCount?window.catalogCount(view,playerKey,f.count,{source:attacker,defender:target,vars:steps.vars}):0; /* 本番のダメージ計算と同じ数え方 */
      dmg+=(f.per||0)*c;
    }else if(f.op==='coinFlipUntilTails'){
      dmg+=(f.perHeads||0); /* オモテ回数の期待値は1 */
@@ -4388,15 +4386,7 @@ function cpuEstDamage(view,playerKey,atk,attacker,target,targetZone){
      }
    }
  }
- if(atk.n==='きょくらいごう'){
-   /* 付着基本エネルギーを必要分だけ捨てる前提の見積もり */
-   var avail=0;
-   cpuFieldOf(side).forEach(function(x){ x.p.energies.forEach(function(e){ if(/^基本/.test(attachedEnergyName(e)))avail++; }); });
-   var remainT=cpuRemain(target);
-   var mult0=(target&&pk(target.name).weak===pk(attacker.name).type&&targetZone==='active')?RULE_PARAMS.weakMult:1;
-   var needN=Math.max(0,Math.ceil(remainT/(70*mult0)));
-   dmg=70*Math.min(needN,avail);
- }
+ dmg+=steps.dmg;
  if(targetZone==='bench'&&target&&pk(target.name).terastal)dmg=0; /* テラスタルはベンチでワザダメージ無効 */
  if(window.catalogAttackFails&&window.catalogAttackFails(view,playerKey,atk))return 0;
  if(targetZone==='active'&&target&&dmg>0){
@@ -4409,6 +4399,7 @@ function cpuEstDamage(view,playerKey,atk,attacker,target,targetZone){
      if(!metaE.ignoreResistance&&(wrE?wrE.resist:od.resist===atkType))dmg=Math.max(0,dmg-RULE_PARAMS.resistValue);
    }
  }
+ if(targetZone==='active')dmg+=steps.counters; /* ダメカンをのせる効果。弱点・抵抗力は計算しない */
  return dmg;
 }
 /* ワザ効果の加点は方針の attackEffectBonus（js/cpu-policy.js。旧 CPU_ATTACK_EFFECT_BONUS） */
@@ -4527,6 +4518,21 @@ function cpuSupporterScore(view,playerKey,name,legal){
     var hurtMega=cpuFieldOf(side).some(function(x){ return /^メガ/.test(x.p.name)&&/ex$/.test(x.p.name)&&x.p.dmg>=Math.max(120,x.p.hp*0.5); });
     return hurtMega?72:-1;
   }
+  /* 第2弾 2a。点数はどれも仮の値（測る対象。docs/engine-extension-2a-report-2026-12-16.md） */
+  case 'マツバの確信': { /* コスト1枚で、相手のベンチの数ぶん引く */
+    var mcN=opp.bench.length;
+    return (hand<2||mcN<2||deck<=mcN+3)?-1:(hand<=5?35+mcN*8:25);
+  }
+  case 'サーファー': { /* 入れ替えて手札5枚まで引く。バトル場がワザを使えないか、代わりのアタッカーがいるとき */
+    var sfN=5-(hand-1), sfReady=side.bench.some(function(p){return cpuDeficit(p,view,playerKey).deficit===0});
+    return (side.bench.length&&sfN>=2&&deck>sfN+3&&(sfReady||!cpuAttackOptions(view,playerKey,legal).length))?35+sfN*7:-1;
+  }
+  case 'ロケット団のアテナ': { /* 手札5枚（全員がロケット団のポケモンなら8枚）まで引く */
+    var atN=(cpuFieldOf(side).every(function(x){return x.p.name.indexOf('ロケット団の')>=0})?8:5)-(hand-1);
+    return (atN>=2&&deck>atN+3)?Math.min(88,35+atN*8):-1;
+  }
+  case 'ハッサク': return deck>=8?75:-1; /* 8枚から3枚。使用条件（きぜつ）は合法手の側で見る */
+  case '探検家の先導': return deck>=14?45:-1; /* 2枚のために4枚をトラッシュするので、山札が多いときだけ */
   default: return 30;
  }
 }
@@ -4571,6 +4577,17 @@ function cpuItemScore(view,playerKey,name,legal){
     return rcLegal?90:-1;
   }
   case 'ツールスクラッパー': return cpuFieldOf(view[cpuOppKey(playerKey)]).some(function(x){return x.p.tool})?45:-1; /* 相手のどうぐを外す。自分のどうぐだけのときは使わない */
+  case 'ぼうけんのランタン': { /* 基本炎と基本雷を1枚ずつ（仮の点数。測る対象） */
+    var alE=side.hand.filter(function(c){return c.kind==='energy'}).length;
+    return deck>=5?(alE<=2?60:30):-1;
+  }
+  case 'おいしいおむすび': { /* 30＋トラッシュの同名×30 を回復。回復量を無駄にしないとき */
+    var orHeal=30+30*side.trash.filter(function(c){return c.name==='おいしいおむすび'}).length;
+    return (side.active&&side.active.dmg>=orHeal)?50:-1;
+  }
+  case 'ポケギア3.0': return deck>=8?(side.supporterUsed?25:64):-1;
+  case 'ロトりぼう': return deck>=8?(side.supporterUsed?25:50):-1;
+  case 'むしとりセット': return deck>=8?62:-1;
   case 'ファイトゴング': return deck>=4?(benchSpace>0?62:45):-1;
   case 'パワープロテイン': {
     /* この番に闘ポケモンでワザを使えるときだけ（攻撃前に使う） */
~~~~

### `js/cpu-policy.js`

~~~~diff
diff --git a/js/cpu-policy.js b/js/cpu-policy.js
index c85a0f3..53309fb 100644
--- a/js/cpu-policy.js
+++ b/js/cpu-policy.js
@@ -29,7 +29,8 @@
     /* 起動型特性の順と、使う条件（山札の残り枚数） */
     abilityOrder:{'メガガルーラex':0,'キチキギスex':1,'ドロンチ':2,'ノココッチ':3,'オーガポンex（みどりのめん）':4,'マシマシラ':5},
     abilityDefaultRank:9,
-    abilityMinDeck:{'メガガルーラex':3,'オーガポンex（みどりのめん）':2,'キチキギスex':4,'ドロンチ':3},
+    abilityMinDeck:{'メガガルーラex':3,'オーガポンex（みどりのめん）':2,'キチキギスex':4,'ドロンチ':3,
+      'メタング':5,'シャリタツ':4}, /* 第2弾 2a。仮の値（測る対象） */
     noctowlHandMax:7,
     tetsunoMinTotalEnergy:3,
     /* エネルギー手貼りの点数 */
~~~~

## 検証器

### `card-db/src/validator.mjs`

~~~~diff
diff --git a/card-db/src/validator.mjs b/card-db/src/validator.mjs
index 093593d..3f51335 100644
--- a/card-db/src/validator.mjs
+++ b/card-db/src/validator.mjs
@@ -187,6 +187,48 @@ function addError(errors, path, code, message) {
   errors.push({ path, code, message });
 }
 
+// 盤面から数える count（第2弾 2a。docs/engine-extension-2-design-2026-12-16.md）。エンジンの catalogCount と同じ種類。
+// side は self / opponent / both、on は source（発生源）/ defender（相手のバトルポケモン）/ target（効果を受けている1匹）。
+export const BOARD_COUNT_KINDS = new Set([
+  "prizesTaken", "cardsInZone", "pokemonInZone", "damageCounters", "attachedEnergy", "attachedEnergyOnActive", "retreatCost",
+]);
+export const COUNT_KINDS = new Set(["fixed", "upTo", "all", "any", "variable", "perCount", ...BOARD_COUNT_KINDS]);
+
+function validateBoardCount(count, path, errors) {
+  const onAllowed = { damageCounters: ["source", "defender", "target"], attachedEnergy: ["source", "defender"], retreatCost: ["source", "defender"] }[count.kind];
+  if (count.on !== undefined) {
+    if (!onAllowed || !onAllowed.includes(count.on)) {
+      addError(errors, `${path}.on`, "count-on", `${count.kind} の on は ${(onAllowed || ["なし"]).join(" / ")} のいずれかでなければならない（実際: ${String(count.on)}）`);
+    }
+    for (const key of ["side", "zone", "filter"]) {
+      if (count[key] !== undefined) addError(errors, `${path}.${key}`, "count-on", `on と ${key} は同時に使えない`);
+    }
+  } else {
+    if (count.kind === "retreatCost") addError(errors, `${path}.on`, "count-on", "retreatCost には on が必須");
+    if (!["self", "opponent", "both"].includes(count.side)) {
+      addError(errors, `${path}.side`, "damage-count-side", `count.side は self / opponent / both のいずれかでなければならない（実際: ${String(count.side)}）`);
+    }
+    if (["pokemonInZone", "damageCounters", "attachedEnergy"].includes(count.kind) && !["field", "bench", "active"].includes(count.zone)) {
+      addError(errors, `${path}.zone`, "damage-count-zone", `${count.kind} の zone は field / bench / active のいずれかでなければならない（実際: ${String(count.zone)}）`);
+    }
+  }
+  if (count.kind === "cardsInZone") {
+    if (!["hand", "discard"].includes(count.zone)) addError(errors, `${path}.zone`, "damage-count-zone", `cardsInZone の zone は hand / discard のいずれかでなければならない（実際: ${String(count.zone)}）`);
+    // 相手の手札は枚数だけが公開情報
+    if (count.zone === "hand" && count.side !== "self" && count.filter !== undefined) addError(errors, `${path}.filter`, "count-hidden", "相手の手札の中身は数えられない");
+    if (count.excludeThisCard !== undefined && typeof count.excludeThisCard !== "boolean") addError(errors, `${path}.excludeThisCard`, "count-exclude-this", "excludeThisCard は真偽値でなければならない");
+  }
+  if (count.types !== undefined && (count.kind !== "attachedEnergy" || !Array.isArray(count.types) || count.types.length === 0 || count.types.some((t) => typeof t !== "string"))) {
+    addError(errors, `${path}.types`, "count-types", "types は attachedEnergy だけに使える、空でない文字列の配列");
+  }
+  if (count.filter !== undefined) errors.push(...validateFilterExpr(count.filter, `${path}.filter`).errors);
+  const allowed = { prizesTaken: ["side"], cardsInZone: ["side", "zone", "filter", "excludeThisCard"], pokemonInZone: ["side", "zone", "filter"],
+    damageCounters: ["on", "side", "zone", "filter"], attachedEnergy: ["on", "side", "zone", "filter", "types"], attachedEnergyOnActive: ["side"], retreatCost: ["on"] }[count.kind];
+  for (const key of Object.keys(count)) {
+    if (key !== "kind" && !allowed.includes(key)) addError(errors, `${path}.${key}`, "count-key", `${count.kind} の未知のキー: ${key}`);
+  }
+}
+
 export function validateCountSpec(count, path = "count") {
   const errors = [];
   if (!isPlainObject(count)) {
@@ -213,8 +255,17 @@ export function validateCountSpec(count, path = "count") {
         addError(errors, `${path}.ref`, "count-ref", "count.ref は変数名でなければならない");
       }
       break;
+    case "perCount":
+      // base + per × 盤面から数えた数（例: 手札の枚数×2個ぶんのダメカン）
+      if (typeof count.per !== "number" || !(count.per > 0)) addError(errors, `${path}.per`, "count-per", "perCount の per は正の数でなければならない");
+      if (count.base !== undefined && !(Number.isInteger(count.base) && count.base >= 0)) addError(errors, `${path}.base`, "count-base", "perCount の base は0以上の整数でなければならない");
+      if (!isPlainObject(count.of) || !BOARD_COUNT_KINDS.has(count.of.kind)) {
+        addError(errors, `${path}.of`, "count-of", `perCount の of は盤面から数える count（${[...BOARD_COUNT_KINDS].join(" / ")}）でなければならない`);
+      } else validateBoardCount(count.of, `${path}.of`, errors);
+      break;
     default:
-      addError(errors, `${path}.kind`, "count-kind", `未知の count.kind: ${String(count.kind)}`);
+      if (BOARD_COUNT_KINDS.has(count.kind)) validateBoardCount(count, path, errors);
+      else addError(errors, `${path}.kind`, "count-kind", `未知の count.kind: ${String(count.kind)}`);
   }
   return makeResult(errors);
 }
@@ -717,13 +768,15 @@ function validateStep(step, path, context, errors) {
     const amount = step.amount;
     if (!isPlainObject(amount)) {
       addError(errors, `${path}.amount`, "damage-amount", "damage.amount はオブジェクトでなければならない");
-    } else if (!["fixed", "perBoundVariable", "perDamageCounters"].includes(amount.kind)) {
+    } else if (!["fixed", "perBoundVariable", "perDamageCounters", "perCount"].includes(amount.kind)) {
       addError(errors, `${path}.amount.kind`, "damage-amount-kind", `未知の damage.amount.kind: ${String(amount.kind)}`);
     } else {
       if (amount.kind === "fixed" && (typeof amount.value !== "number" || !(amount.value >= 0))) {
         addError(errors, `${path}.amount.value`, "damage-amount-value", "fixed の amount.value は0以上の数でなければならない");
       }
-      if (amount.kind !== "fixed") {
+      if (amount.kind === "perCount") {
+        errors.push(...validateCountSpec(amount, `${path}.amount`).errors);
+      } else if (amount.kind !== "fixed") {
         if (typeof amount.per !== "number" || !(amount.per > 0)) {
           addError(errors, `${path}.amount.per`, "damage-amount-per", `${amount.kind} の amount.per は正の数でなければならない`);
         }
@@ -770,9 +823,34 @@ function validateStep(step, path, context, errors) {
       if (step.pick.to !== undefined && !ZONES.has(step.pick.to)) {
         addError(errors, `${path}.pick.to`, "look-at-deck-pick-to", `lookAtDeck.pick.to は有効なゾーンでなければならない（実際: ${String(step.pick.to)}）`);
       }
+      // エンジンが選んだカードを動かせる行き先は手札だけ。ほかは bind して続く手順で動かす（第2弾 2a）
+      if (ZONES.has(step.pick.to) && step.pick.to !== "hand") {
+        addError(errors, `${path}.pick.to`, "look-at-deck-pick-to", "lookAtDeck.pick.to は hand だけに対応している（ほかは pick.bind で束縛する）");
+      }
+      if (step.pick.to === undefined && step.pick.bind === undefined) {
+        addError(errors, `${path}.pick`, "look-at-deck-pick", "lookAtDeck.pick には to か bind が必須");
+      }
+      if (step.pick.filter !== undefined) errors.push(...validateFilterExpr(step.pick.filter, `${path}.pick.filter`).errors);
+      if (step.pick.reveal !== undefined && typeof step.pick.reveal !== "boolean") {
+        addError(errors, `${path}.pick.reveal`, "look-at-deck-pick", "lookAtDeck.pick.reveal は真偽値でなければならない");
+      }
+      // min: 「3枚まで選ぶ。0枚は選べない」（ハッサク。公式Q&A）のような下限
+      if (step.pick.min !== undefined && !(Number.isInteger(step.pick.min) && step.pick.min >= 1)) {
+        addError(errors, `${path}.pick.min`, "look-at-deck-pick", "lookAtDeck.pick.min は1以上の整数でなければならない");
+      }
+      for (const key of Object.keys(step.pick)) {
+        if (!["count", "to", "filter", "reveal", "bind", "min"].includes(key)) addError(errors, `${path}.pick.${key}`, "look-at-deck-pick", `lookAtDeck.pick の未知のキー: ${key}`);
+      }
+      if (step.pick.bind !== undefined) {
+        if (typeof step.pick.bind !== "string" || !BIND_NAME_PATTERN.test(step.pick.bind)) {
+          addError(errors, `${path}.pick.bind`, "bind-name", "pick.bind は変数名でなければならない");
+        } else if (context.bound.has(step.pick.bind)) {
+          addError(errors, `${path}.pick.bind`, "bind-duplicate", `変数 ${step.pick.bind} が二重に bind されている`);
+        } else context.bound.set(step.pick.bind, "list");
+      }
     }
-    if (step.remainder !== undefined && !["deckTop", "deckBottom", "shuffleIn"].includes(step.remainder)) {
-      addError(errors, `${path}.remainder`, "look-at-deck-remainder", `lookAtDeck.remainder は deckTop / deckBottom / shuffleIn のいずれかでなければならない（実際: ${String(step.remainder)}）`);
+    if (step.remainder !== undefined && !["deckTop", "deckBottom", "shuffleIn", "shuffleToBottom", "discard"].includes(step.remainder)) {
+      addError(errors, `${path}.remainder`, "look-at-deck-remainder", `lookAtDeck.remainder は deckTop / deckBottom / shuffleIn / shuffleToBottom / discard のいずれかでなければならない（実際: ${String(step.remainder)}）`);
     }
   }
 
@@ -803,7 +881,13 @@ function validateStep(step, path, context, errors) {
   }
 
   // op ごとの必須引数と選択指定。
-  if (["draw", "chooseCards", "searchDeck", "coinFlip"].includes(step.op) && step.count === undefined) {
+  // draw の until: 手札がその枚数になるように引く。count とどちらか一方だけを書く。
+  if (step.until !== undefined) {
+    if (step.op !== "draw") addError(errors, `${path}.until`, "draw-until", "until は draw だけに使える");
+    else if (!Number.isInteger(step.until) || step.until < 1) addError(errors, `${path}.until`, "draw-until", "draw の until は正の整数でなければならない");
+    else if (step.count !== undefined) addError(errors, `${path}.until`, "draw-until", "draw の count と until は同時に使えない");
+  }
+  if (["draw", "chooseCards", "searchDeck", "coinFlip"].includes(step.op) && step.count === undefined && !(step.op === "draw" && step.until !== undefined)) {
     addError(errors, `${path}.count`, "count-missing", `${step.op} には count が必須`);
   }
   if (SELECTION_OPS.has(step.op)) {
@@ -1314,8 +1398,8 @@ export function validateContinuousEffect(effect, path = "continuousEffect") {
 // addIfCondition は v1.2.5 で追加（条件を満たす場合のみ固定値を加える）。
 // setIfCondition は 2026-12-16 に追加（条件を満たす場合、ダメージを value にする。例：ビッグバイト）。
 export const DAMAGE_FORMULA_OPS = new Set(["addPerCount", "coinFlipUntilTails", "coinFlipTimes", "addIfCondition", "setIfCondition"]);
-export const DAMAGE_COUNT_KINDS = new Set(["pokemonInZone", "attachedEnergyOnActive"]);
-export const DAMAGE_COUNT_SIDES = new Set(["self", "opponent", "both"]);
+// variable は、phase: "beforeDamage" の手順で選んだ枚数（bindCount）。
+export const DAMAGE_COUNT_KINDS = new Set([...BOARD_COUNT_KINDS, "variable"]);
 
 export function validateDamageFormula(formula, path = "damage.formula") {
   const errors = [];
@@ -1339,12 +1423,8 @@ export function validateDamageFormula(formula, path = "damage.formula") {
       if (!DAMAGE_COUNT_KINDS.has(count.kind)) {
         addError(errors, `${path}.count.kind`, "damage-count-kind", `count.kind は ${[...DAMAGE_COUNT_KINDS].join(" / ")} のいずれかでなければならない（実際: ${String(count.kind)}）`);
       }
-      if (!DAMAGE_COUNT_SIDES.has(count.side)) {
-        addError(errors, `${path}.count.side`, "damage-count-side", `count.side は self / opponent / both のいずれかでなければならない（実際: ${String(count.side)}）`);
-      }
-      if (count.kind === "pokemonInZone" && !ZONES.has(count.zone)) {
-        addError(errors, `${path}.count.zone`, "damage-count-zone", "pokemonInZone の count には有効な zone が必須");
-      }
+      else if (count.on === "target") addError(errors, `${path}.count.on`, "count-on", "ダメージ式では on: target を使えない（defender を使う）");
+      else errors.push(...validateCountSpec(count, `${path}.count`).errors);
     }
   }
   if (formula.op === "coinFlipUntilTails") {
~~~~

## カードの宣言

### `card-db/seed/decks-3-seed.json`

~~~~diff
diff --git a/card-db/seed/decks-3-seed.json b/card-db/seed/decks-3-seed.json
index f161243..5b57b76 100644
--- a/card-db/seed/decks-3-seed.json
+++ b/card-db/seed/decks-3-seed.json
@@ -26531,9 +26531,70 @@
     "period": "turn",
     "scope": "sourceInstance"
    },
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "lookAtDeck",
+      "count": {
+       "kind": "fixed",
+       "value": 4
+      },
+      "pick": {
+       "count": {
+        "kind": "any"
+       },
+       "filter": {
+        "category": "energy",
+        "subCategory": "基本エネルギー",
+        "types": [
+         "metal"
+        ]
+       },
+       "bind": "picked"
+      },
+      "remainder": "shuffleToBottom",
+      "selectionRequirement": "optional",
+      "skipIfNoCandidates": false
+     },
+     {
+      "op": "forEach",
+      "items": "$picked",
+      "bind": "e",
+      "steps": [
+       {
+        "op": "choosePokemon",
+        "bind": "receivers",
+        "target": {
+         "min": 1,
+         "max": 1,
+         "owner": "self",
+         "selection": "byActor",
+         "selectionRequirement": "mandatoryIfCandidates",
+         "skipIfNoCandidates": true,
+         "zone": "field"
+        }
+       },
+       {
+        "op": "forEach",
+        "items": "$receivers",
+        "bind": "receiver",
+        "steps": [
+         {
+          "op": "attachEnergy",
+          "cards": [
+           "$e"
+          ],
+          "toPokemon": "$receiver"
+         }
+        ]
+       }
+      ]
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 メガルカリオZex純メタング型対応で追加。未実装（placeholder）。現行 lookAtDeck は固定枚数を手札へ加え残りを切らずに戻す形のみで、「好きなだけ選んで付ける＋残りを切って下へ」を表せない。拡張案は docs/card-collection-mega-lucario-z-2026-12-13.md。公式ページ本文ではエネルギーアイコンが欠落するため [M] 表記はTCGdexで補った。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck で基本鋼エネルギーを好きなだけ束縛し、残りを切って下へ、1枚ごとにつけ先を選ぶ。以下は宣言前の記録: 2026-12-13 メガルカリオZex純メタング型対応で追加。未実装（placeholder）。現行 lookAtDeck は固定枚数を手札へ加え残りを切らずに戻す形のみで、「好きなだけ選んで付ける＋残りを切って下へ」を表せない。拡張案は docs/card-collection-mega-lucario-z-2026-12-13.md。公式ページ本文ではエネルギーアイコンが欠落するため [M] 表記はTCGdexで補った。"
   },
   {
    "id": "metang#a2",
@@ -26739,12 +26800,55 @@
    ],
    "damage": {
     "base": 150,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "variable",
+      "ref": "trashedCount"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "optional",
+      "steps": [
+       {
+        "op": "chooseCards",
+        "bind": "trashed",
+        "bindCount": "trashedCount",
+        "from": {
+         "owner": "self",
+         "zone": "attached",
+         "attachedTo": "source"
+        },
+        "filter": {
+         "category": "energy",
+         "types": [
+          "metal"
+         ]
+        },
+        "count": {
+         "kind": "fixed",
+         "value": 3
+        },
+        "selectionRequirement": "mandatoryExact",
+        "skipIfNoCandidates": true
+       },
+       {
+        "op": "discard",
+        "cards": "$trashed"
+       }
+      ],
+      "phase": "beforeDamage"
+     }
+    ]
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-13 メガルカリオZex純メタング型対応で追加。追加効果は未実装（placeholder）。任意のエネルギー3個トラッシュと弱点計算前の+150を一体で表す語彙が無く、damage ステップで分けると弱点・抵抗力の計算がずれるため。基本ダメージ150のみ記録。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: ダメージの前に鋼エネルギー3個のトラッシュを選び、枚数（3か0）×50をダメージ式の variable で足す。以下は宣言前の記録: 2026-12-13 メガルカリオZex純メタング型対応で追加。追加効果は未実装（placeholder）。任意のエネルギー3個トラッシュと弱点計算前の+150を一体で表す語彙が無く、damage ステップで分けると弱点・抵抗力の計算がずれるため。基本ダメージ150のみ記録。"
   },
   {
    "id": "genesect-ex#a1",
@@ -27302,9 +27406,62 @@
     "window": "immediate"
    },
    "usageLimit": null,
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "choosePokemon",
+      "bind": "targets",
+      "target": {
+       "min": 1,
+       "max": 1,
+       "owner": "self",
+       "selection": "auto",
+       "selectionRequirement": "mandatoryIfCandidates",
+       "skipIfNoCandidates": true,
+       "zone": "active"
+      }
+     },
+     {
+      "op": "forEach",
+      "items": "$targets",
+      "bind": "t",
+      "steps": [
+       {
+        "op": "heal",
+        "toPokemon": "$t",
+        "count": {
+         "kind": "perCount",
+         "base": 3,
+         "per": 3,
+         "of": {
+          "kind": "cardsInZone",
+          "side": "self",
+          "zone": "discard",
+          "filter": {
+           "name": "おいしいおむすび"
+          },
+          "excludeThisCard": true
+         }
+        }
+       }
+      ]
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 イワパレス対応で追加。未実装（placeholder）。回復量がトラッシュ内の同名カード枚数で変わる可変量で、heal の count は固定値／chooseNumber の数値変数しか取れない。ゾーン内のカード枚数を数える count 語彙が必要。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: heal の count に perCount（3＋3×トラッシュのこのカード。使った1枚をのぞく）。ダメカンがのっていなければ使えない条件を足した。以下は宣言前の記録: 2026-12-13 イワパレス対応で追加。未実装（placeholder）。回復量がトラッシュ内の同名カード枚数で変わる可変量で、heal の count は固定値／chooseNumber の数値変数しか取れない。ゾーン内のカード枚数を数える count 語彙が必要。",
+   "declaration": {
+    "kind": "exists",
+    "target": {
+     "owner": "self",
+     "selection": "auto",
+     "zone": "active",
+     "filter": {
+      "hasDamage": true
+     }
+    }
+   }
   },
   {
    "id": "pokegear-3-0#a1",
@@ -27320,9 +27477,35 @@
     "window": "immediate"
    },
    "usageLimit": null,
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "lookAtDeck",
+      "count": {
+       "kind": "fixed",
+       "value": 7
+      },
+      "pick": {
+       "count": {
+        "kind": "upTo",
+        "value": 1
+       },
+       "filter": {
+        "category": "trainer",
+        "subCategory": "サポート"
+       },
+       "to": "hand",
+       "reveal": true
+      },
+      "remainder": "shuffleIn",
+      "selectionRequirement": "optional",
+      "skipIfNoCandidates": false
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 イワパレス対応で追加。未実装（placeholder）。現行 lookAtDeck は固定枚数を手札へ加え、残りを切らずに上／下へ置く形のみで、(a) サポートだけに絞るフィルタ、(b) 0枚（サポートが無い場合）の扱い、(c) 残りを山札にもどして切る、が表せない。メタルメーカー拡張案の pick フィルタ＋remainder: shuffle と共通の拡張で書ける見込み。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck（7枚、サポート1枚まで、見せる、残りは山札にもどして切る）。以下は宣言前の記録: 2026-12-13 イワパレス対応で追加。未実装（placeholder）。現行 lookAtDeck は固定枚数を手札へ加え、残りを切らずに上／下へ置く形のみで、(a) サポートだけに絞るフィルタ、(b) 0枚（サポートが無い場合）の扱い、(c) 残りを山札にもどして切る、が表せない。メタルメーカー拡張案の pick フィルタ＋remainder: shuffle と共通の拡張で書ける見込み。"
   },
   {
    "id": "xerosics-machinations#a1",
@@ -27783,10 +27966,47 @@
     "base": 0,
     "formula": null
    },
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "chooseTarget",
+      "bind": "targets",
+      "target": {
+       "min": 1,
+       "max": 1,
+       "owner": "opponent",
+       "selection": "auto",
+       "selectionRequirement": "mandatoryIfCandidates",
+       "skipIfNoCandidates": true,
+       "zone": "active"
+      }
+     },
+     {
+      "op": "forEach",
+      "items": "$targets",
+      "bind": "target",
+      "steps": [
+       {
+        "op": "placeDamageCounters",
+        "toPokemon": "$target",
+        "count": {
+         "kind": "perCount",
+         "per": 2,
+         "of": {
+          "kind": "cardsInZone",
+          "side": "self",
+          "zone": "hand"
+         }
+        }
+       }
+      ]
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-unimplemented",
-   "sourceNote": "2026-12-13 フーディン対応で追加。未実装（placeholder）。ワザのダメージではなく効果でダメカンをのせる形式（手札1枚につき2個）。placeDamageCounters の value は固定値のみで、手札枚数を参照する可変量とダメージ式の count 種別（cardsInHand 等）が無い。damage.base は表記なしのため0。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: placeDamageCounters の count に perCount（手札×2個）。ワザのダメージではないので弱点を計算しない。以下は宣言前の記録: 2026-12-13 フーディン対応で追加。未実装（placeholder）。ワザのダメージではなく効果でダメカンをのせる形式（手札1枚につき2個）。placeDamageCounters の value は固定値のみで、手札枚数を参照する可変量とダメージ式の count 種別（cardsInHand 等）が無い。damage.base は表記なしのため0。"
   },
   {
    "id": "smoochum#a1",
@@ -29054,9 +29274,34 @@
      "zone": "bench"
     }
    },
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "chooseTarget",
+      "bind": "target",
+      "target": {
+       "min": 1,
+       "max": 1,
+       "owner": "self",
+       "selection": "byActor",
+       "selectionRequirement": "mandatoryIfCandidates",
+       "skipIfNoCandidates": true,
+       "zone": "bench"
+      }
+     },
+     {
+      "op": "switchActive",
+      "withPokemon": "$target"
+     },
+     {
+      "op": "draw",
+      "until": 5
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 ヤドキング対応で追加。未実装（placeholder）。入れ替えは switchActive で書けるが、「手札が5枚になるように引く」drawUntil 相当の count 種別が無く一体のため宣言しない。公式Q&Aで、ベンチにポケモンがいないときは使えないことを確認し宣言要件に記録。拡張案: draw count kind untilHandSize（value: 5）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: switchActive と、draw の until 5。以下は宣言前の記録: 2026-12-13 ヤドキング対応で追加。未実装（placeholder）。入れ替えは switchActive で書けるが、「手札が5枚になるように引く」drawUntil 相当の count 種別が無く一体のため宣言しない。公式Q&Aで、ベンチにポケモンがいないときは使えないことを確認し宣言要件に記録。拡張案: draw count kind untilHandSize（value: 5）。"
   },
   {
    "id": "night-academy#a1",
@@ -30728,11 +30973,22 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 60,
+     "count": {
+      "kind": "prizesTaken",
+      "side": "opponent"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 Nのゾロアークex対応で追加。未実装（placeholder）。公式カードDB 45914 で文面・悪悪・60×を確認。相手がとったサイド枚数による可変ダメージは damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無い（フーディン「ハンドパワー」と同じ理由）。拡張案: DAMAGE_COUNT_KINDS に prizesTaken（side 指定）を追加し、countForFormula で実装する。damage.base は 0 で記録し、現状は0ダメージになる。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の prizesTaken（相手）×60。以下は宣言前の記録: 2026-12-13 Nのゾロアークex対応で追加。未実装（placeholder）。公式カードDB 45914 で文面・悪悪・60×を確認。相手がとったサイド枚数による可変ダメージは damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無い（フーディン「ハンドパワー」と同じ理由）。拡張案: DAMAGE_COUNT_KINDS に prizesTaken（side 指定）を追加し、countForFormula で実装する。damage.base は 0 で記録し、現状は0ダメージになる。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "ns-reshiram#a1",
@@ -30761,11 +31017,22 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 20,
+     "count": {
+      "kind": "damageCounters",
+      "on": "source"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 Nのゾロアークex対応で追加。未実装（placeholder）。公式カードDB 49261 で文面・炎雷・20×を確認。自分にのっているダメカン数による可変ダメージは damage.formula の count 種別に無い。拡張案: DAMAGE_COUNT_KINDS に damageCountersOnSelf を追加し、countForFormula で実装する（ナイトジョーカーでコピーした場合はゾロアークexにのっているダメカン数で計算する）。damage.base は 0 で記録し、現状は0ダメージになる。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の damageCounters（自分）×20。以下は宣言前の記録: 2026-12-13 Nのゾロアークex対応で追加。未実装（placeholder）。公式カードDB 49261 で文面・炎雷・20×を確認。自分にのっているダメカン数による可変ダメージは damage.formula の count 種別に無い。拡張案: DAMAGE_COUNT_KINDS に damageCountersOnSelf を追加し、countForFormula で実装する（ナイトジョーカーでコピーした場合はゾロアークexにのっているダメカン数で計算する）。damage.base は 0 で記録し、現状は0ダメージになる。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "ns-reshiram#a2",
@@ -30998,11 +31265,27 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
-   },
-   "effectProgram": null,
+    "formula": {
+     "op": "addPerCount",
+     "per": 30,
+     "count": {
+      "kind": "cardsInZone",
+      "side": "opponent",
+      "zone": "discard",
+      "filter": {
+       "category": "energy",
+       "subCategory": "基本エネルギー"
+      }
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 Nのゾロアークex対応で追加。未実装（placeholder）。公式カードDB 48835 で文面を確認、無無コストは TCGdex SV9-016 で補完。相手トラッシュの基本エネルギー枚数による可変ダメージは damage.formula の count 種別に無い。拡張案: DAMAGE_COUNT_KINDS に basicEnergyInDiscard（side 指定）を追加し、countForFormula で実装する。damage.base は 0 で記録し、現状は0ダメージになる。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の cardsInZone（相手のトラッシュの基本エネルギー）×30。以下は宣言前の記録: 2026-12-13 Nのゾロアークex対応で追加。未実装（placeholder）。公式カードDB 48835 で文面を確認、無無コストは TCGdex SV9-016 で補完。相手トラッシュの基本エネルギー枚数による可変ダメージは damage.formula の count 種別に無い。拡張案: DAMAGE_COUNT_KINDS に basicEnergyInDiscard（side 指定）を追加し、countForFormula で実装する。damage.base は 0 で記録し、現状は0ダメージになる。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "ns-darmanitan#a2",
@@ -31427,9 +31710,53 @@
     "window": "immediate"
    },
    "usageLimit": null,
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "optional",
+      "steps": [
+       {
+        "op": "lookAtDeck",
+        "count": {
+         "kind": "fixed",
+         "value": 4
+        },
+        "pick": {
+         "count": {
+          "kind": "upTo",
+          "value": 1
+         },
+         "filter": {
+          "category": "energy",
+          "subCategory": "基本エネルギー"
+         },
+         "bind": "picked"
+        },
+        "remainder": "shuffleToBottom",
+        "selectionRequirement": "optional",
+        "skipIfNoCandidates": false
+       },
+       {
+        "op": "forEach",
+        "items": "$picked",
+        "bind": "e",
+        "steps": [
+         {
+          "op": "attachEnergy",
+          "cards": [
+           "$e"
+          ],
+          "toPokemon": "$self"
+         }
+        ]
+       }
+      ]
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 50536 で文面確認。現行 lookAtDeck は固定枚数を手札へ加え残りを切らずに戻す形のみで、「基本エネルギーのみ1枚まで選んで自分に付ける＋残りを切って下へ」を表せない（メタング「メタルメーカー」と同じ理由）。拡張案: lookAtDeck.pick に filter（基本エネルギー）・任意選択（upTo）・行き先 attachToSource を追加し、remainder に shuffleToBottom（切って下へ）を追加する。現状はベンチに出しても加速が起きない。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck で上から4枚を見て基本エネルギーを1枚まで束縛し、残りを切って下へ（shuffleToBottom）、選んだ1枚を自分につける。使うかどうかは先に選ぶ。「1枚選び」は選ばないことを認めた（ゲートAの回答）。以下は宣言前の記録: 2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 50536 で文面確認。現行 lookAtDeck は固定枚数を手札へ加え残りを切らずに戻す形のみで、「基本エネルギーのみ1枚まで選んで自分に付ける＋残りを切って下へ」を表せない（メタング「メタルメーカー」と同じ理由）。拡張案: lookAtDeck.pick に filter（基本エネルギー）・任意選択（upTo）・行き先 attachToSource を追加し、remainder に shuffleToBottom（切って下へ）を追加する。現状はベンチに出しても加速が起きない。"
   },
   {
    "id": "mega-rayquaza-ex#a2",
@@ -31459,11 +31786,27 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "attachedEnergy",
+      "side": "self",
+      "zone": "field",
+      "types": [
+       "fire",
+       "lightning"
+      ]
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 50536 で文面・50×確認、炎雷無コストと炎／雷エネルギーの指定は TCGdex M6-058 で補完。場全体の特定タイプ付着エネルギー数を数える可変ダメージは damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無い。拡張案: DAMAGE_COUNT_KINDS に attachedEnergyOnField（side・types 指定）を追加し countForFormula で実装する。damage.base は 0 で記録し、現状は0ダメージになる。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の attachedEnergy（自分の場全体の炎と雷）×50。以下は宣言前の記録: 2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 50536 で文面・50×確認、炎雷無コストと炎／雷エネルギーの指定は TCGdex M6-058 で補完。場全体の特定タイプ付着エネルギー数を数える可変ダメージは damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無い。拡張案: DAMAGE_COUNT_KINDS に attachedEnergyOnField（side・types 指定）を追加し countForFormula で実装する。damage.base は 0 で記録し、現状は0ダメージになる。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "reshiram-ex#a1",
@@ -31530,11 +31873,45 @@
    ],
    "damage": {
     "base": 130,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "prizesTaken",
+      "side": "opponent"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "chooseCards",
+      "bind": "energy",
+      "from": {
+       "owner": "self",
+       "zone": "attached",
+       "attachedTo": "source"
+      },
+      "filter": {
+       "category": "energy"
+      },
+      "count": {
+       "kind": "fixed",
+       "value": 1
+      },
+      "selectionRequirement": "mandatoryIfCandidates",
+      "skipIfNoCandidates": true
+     },
+     {
+      "op": "discard",
+      "cards": "$energy"
+     }
+    ]
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 48072 で文面・130＋確認、炎炎無コストは TCGdex SV11W-017 で補完。相手がとったサイド枚数による追加ダメージは damage.formula の count 種別に無い（モモワロウex「イライラバースト」と同じ理由）。拡張案: DAMAGE_COUNT_KINDS に prizesTaken（side 指定）を追加し countForFormula で実装する。damage.base は固定分130で記録し、現状は130ダメージのみで追加分とエネルギー1個トラッシュは処理されない。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の prizesTaken（相手）×50と、自分のエネルギー1個のトラッシュ。以下は宣言前の記録: 2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 48072 で文面・130＋確認、炎炎無コストは TCGdex SV11W-017 で補完。相手がとったサイド枚数による追加ダメージは damage.formula の count 種別に無い（モモワロウex「イライラバースト」と同じ理由）。拡張案: DAMAGE_COUNT_KINDS に prizesTaken（side 指定）を追加し countForFormula で実装する。damage.base は固定分130で記録し、現状は130ダメージのみで追加分とエネルギー1個トラッシュは処理されない。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "iron-thorns-ex#a1",
@@ -31765,9 +32142,21 @@
      "excludeSourceCard": true
     }
    ],
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "draw",
+      "count": {
+       "kind": "pokemonInZone",
+       "side": "opponent",
+       "zone": "bench"
+      }
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 45535 で文面確認。相手ベンチ数ぶん引く可変ドローは draw の count 種別（fixed / upTo / all / any / variable）に無く、ゾーン内ポケモン数を数値束縛する手段も無い（サーファーと同じ理由）。拡張案: draw count kind pokemonInZone（owner・zone 指定）か、choosePokemon の bindCount を追加する。手札1枚トラッシュの使用コストは costs に記録した。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: draw の count に相手のベンチの数。相手のベンチが0匹でも使える扱い（0枚引く）で、使えるかどうかの裁定は未確認。以下は宣言前の記録: 2026-12-13 メガレックウザex対応で追加。未実装（placeholder）。公式カードDB 45535 で文面確認。相手ベンチ数ぶん引く可変ドローは draw の count 種別（fixed / upTo / all / any / variable）に無く、ゾーン内ポケモン数を数値束縛する手段も無い（サーファーと同じ理由）。拡張案: draw count kind pokemonInZone（owner・zone 指定）か、choosePokemon の bindCount を追加する。手札1枚トラッシュの使用コストは costs に記録した。"
   },
   {
    "id": "duskull#a1",
@@ -32506,10 +32895,23 @@
     "base": 100,
     "formula": null
    },
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "optional",
+      "steps": [
+       {
+        "op": "draw",
+        "until": 6
+       }
+      ]
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-14 シロナのガブリアスex対応で追加。未実装（placeholder）。追加効果のみ未実装で、基本ダメージ100のみ記録。公式カードDB 47339 で文面・100ダメージを確認、闘1個はTCGdex SV9a-091で補完。「手札が6枚になるように引く」drawUntil 相当の count 種別が無く、任意（のぞむなら）も含めて宣言できない（サーファーと同じ理由）。拡張案: draw count kind untilHandSize（value: 6）を追加し optional で包む。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: optional の中の draw の until 6。以下は宣言前の記録: 2026-12-14 シロナのガブリアスex対応で追加。未実装（placeholder）。追加効果のみ未実装で、基本ダメージ100のみ記録。公式カードDB 47339 で文面・100ダメージを確認、闘1個はTCGdex SV9a-091で補完。「手札が6枚になるように引く」drawUntil 相当の count 種別が無く、任意（のぞむなら）も含めて宣言できない（サーファーと同じ理由）。拡張案: draw count kind untilHandSize（value: 6）を追加し optional で包む。"
   },
   {
    "id": "cynthias-garchomp-ex#a2",
@@ -32710,12 +33112,27 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 10,
+     "count": {
+      "kind": "damageCounters",
+      "side": "self",
+      "zone": "bench",
+      "filter": {
+       "nameIncludes": "シロナの"
+      }
+     }
+    },
+    "ignoreWeakness": true
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-14 シロナのガブリアスex対応で追加。未実装（placeholder）。公式カードDB 47345 で文面を確認、無1個はTCGdex M2a-208で補完。damage.base は変動ダメージのため0で記録し、現状は0ダメージのワザとしてしか使えない。「ベンチの『シロナのポケモン』全員のダメカン合計×10」を数える count 種別（damageCountersOnBench 相当＋nameIncludes フィルタ）が damage.formula の addPerCount に無く、「弱点だけを計算しない（抵抗力は計算する）」も ignoreWeaknessResistance（両方無視）では表せない。拡張案: addPerCount の count kind に damageCountersInZone（side / zone / filter）を追加し、damage に ignoreWeakness を分離する。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の damageCounters（ベンチの「シロナのポケモン」全員）×10と ignoreWeakness。以下は宣言前の記録: 2026-12-14 シロナのガブリアスex対応で追加。未実装（placeholder）。公式カードDB 47345 で文面を確認、無1個はTCGdex M2a-208で補完。damage.base は変動ダメージのため0で記録し、現状は0ダメージのワザとしてしか使えない。「ベンチの『シロナのポケモン』全員のダメカン合計×10」を数える count 種別（damageCountersOnBench 相当＋nameIncludes フィルタ）が damage.formula の addPerCount に無く、「弱点だけを計算しない（抵抗力は計算する）」も ignoreWeaknessResistance（両方無視）では表せない。拡張案: addPerCount の count kind に damageCountersInZone（side / zone / filter）を追加し、damage に ignoreWeakness を分離する。"
   },
   {
    "id": "cynthias-power-weight#a1",
@@ -32795,12 +33212,22 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 80,
+     "count": {
+      "kind": "prizesTaken",
+      "side": "self"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-14 メタグロス／ゲノセクトex対応で追加。未実装（placeholder）。公式カードDB 48437 で文面・80×を確認、鋼鋼はTCGdex M1L-046で補完。damage.base は変動ダメージのため0で記録し、現状は0ダメージのワザとしてしか使えない。「自分がすでにとったサイドの枚数」を数える count 種別（prizesTaken 相当）が damage.formula の addPerCount に無い（現行は pokemonInZone / attachedEnergyOnActive のみ）。拡張案: addPerCount の count kind に prizesTaken（side）を追加し、エンジンの countForFormula でサイド残り枚数から算出する。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の prizesTaken（自分）×80。以下は宣言前の記録: 2026-12-14 メタグロス／ゲノセクトex対応で追加。未実装（placeholder）。公式カードDB 48437 で文面・80×を確認、鋼鋼はTCGdex M1L-046で補完。damage.base は変動ダメージのため0で記録し、現状は0ダメージのワザとしてしか使えない。「自分がすでにとったサイドの枚数」を数える count 種別（prizesTaken 相当）が damage.formula の addPerCount に無い（現行は pokemonInZone / attachedEnergyOnActive のみ）。拡張案: addPerCount の count kind に prizesTaken（side）を追加し、エンジンの countForFormula でサイド残り枚数から算出する。"
   },
   {
    "id": "mega-mawile-ex#a2",
@@ -33808,11 +34235,25 @@
    ],
    "damage": {
     "base": 70,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "attachedEnergy",
+      "on": "source",
+      "types": [
+       "grass"
+      ]
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 メガフシギバナex／メガメガニウムex対応で追加。未実装（placeholder）。公式カードDB 48734 で文面を確認（［草］アイコンは公式本文抽出で欠落、TCGdex MC-018で補完）。基本ダメージ70のみ記録。damage.formula の count 種別は attachedEnergyOnActive（付着エネルギー総数）のみで、草エネルギーだけを数える filter が無く、宣言すると無色エネルギー等も数えて過大になるため formula は宣言しなかった。拡張案: count に energyTypes filter（草のみ）を追加し、エンジンの countForFormula で付着エネルギーのタイプ（energyProvision の倍化を含む）で数える。現状は草エネルギーをつけていても70ダメージになる（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の attachedEnergy（自分の草）×50。以下は宣言前の記録: 2026-12-14 メガフシギバナex／メガメガニウムex対応で追加。未実装（placeholder）。公式カードDB 48734 で文面を確認（［草］アイコンは公式本文抽出で欠落、TCGdex MC-018で補完）。基本ダメージ70のみ記録。damage.formula の count 種別は attachedEnergyOnActive（付着エネルギー総数）のみで、草エネルギーだけを数える filter が無く、宣言すると無色エネルギー等も数えて過大になるため formula は宣言しなかった。拡張案: count に energyTypes filter（草のみ）を追加し、エンジンの countForFormula で付着エネルギーのタイプ（energyProvision の倍化を含む）で数える。現状は草エネルギーをつけていても70ダメージになる（過小）。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "celebi#a1",
@@ -33937,9 +34378,48 @@
     "window": "immediate"
    },
    "usageLimit": null,
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "lookAtDeck",
+      "count": {
+       "kind": "fixed",
+       "value": 7
+      },
+      "pick": {
+       "count": {
+        "kind": "upTo",
+        "value": 2
+       },
+       "filter": {
+        "or": [
+         {
+          "category": "pokemon",
+          "types": [
+           "grass"
+          ]
+         },
+         {
+          "category": "energy",
+          "subCategory": "基本エネルギー",
+          "types": [
+           "grass"
+          ]
+         }
+        ]
+       },
+       "to": "hand",
+       "reveal": true
+      },
+      "remainder": "shuffleIn",
+      "selectionRequirement": "optional",
+      "skipIfNoCandidates": false
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 メガフシギバナex／メガメガニウムex対応で追加。未実装（placeholder）。公式カードDB 49383 で文面を確認（［草］アイコンは公式本文抽出で欠落、TCGdex SV6-094で補完）。lookAtDeck は固定枚数の pick（filter なし、残りは山札の下か上）しか表せず、「上から7枚の中から条件に合うカードを合計2枚まで選び、残りを山札にもどして切る」形を表せない（ポケギア3.0と同じ課題）。宣言すると誤実行されるため未実装とした。拡張案: lookAtDeck の pick に count upTo と filter（or: 草ポケモン／基本草エネルギー）を追加し、remainder に shuffle を追加してエンジンで解決する。現状は使っても何も起きない（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck（7枚、草ポケモンか基本草エネルギーを合計2枚まで、見せる、残りは山札にもどして切る）。以下は宣言前の記録: 2026-12-14 メガフシギバナex／メガメガニウムex対応で追加。未実装（placeholder）。公式カードDB 49383 で文面を確認（［草］アイコンは公式本文抽出で欠落、TCGdex SV6-094で補完）。lookAtDeck は固定枚数の pick（filter なし、残りは山札の下か上）しか表せず、「上から7枚の中から条件に合うカードを合計2枚まで選び、残りを山札にもどして切る」形を表せない（ポケギア3.0と同じ課題）。宣言すると誤実行されるため未実装とした。拡張案: lookAtDeck の pick に count upTo と filter（or: 草ポケモン／基本草エネルギー）を追加し、remainder に shuffle を追加してエンジンで解決する。現状は使っても何も起きない（過小）。"
   },
   {
    "id": "lanas-aid#a1",
@@ -34386,11 +34866,23 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "cardsInZone",
+      "side": "opponent",
+      "zone": "hand"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ゲッコウガex／メガユキメノコex対応で追加。未実装（placeholder）。公式カードDB 48558 で50×の文面を確認（コスト水はTCGdex M2a-036）。damage formula の count kind は pokemonInZone / attachedEnergyOnActive のみで「相手の手札の枚数」を表せないため、宣言すると誤実行される。基本ダメージは0として記録し、現状は使ってもダメージ0（過小）。拡張案: DAMAGE_COUNT_KINDS に cardsInHand（side: self/opponent/both）を追加し、validator とエンジンのダメージ計算・CPU評価で解決する。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の cardsInZone（相手の手札）×50。以下は宣言前の記録: 2026-12-14 ゲッコウガex／メガユキメノコex対応で追加。未実装（placeholder）。公式カードDB 48558 で50×の文面を確認（コスト水はTCGdex M2a-036）。damage formula の count kind は pokemonInZone / attachedEnergyOnActive のみで「相手の手札の枚数」を表せないため、宣言すると誤実行される。基本ダメージは0として記録し、現状は使ってもダメージ0（過小）。拡張案: DAMAGE_COUNT_KINDS に cardsInHand（side: self/opponent/both）を追加し、validator とエンジンのダメージ計算・CPU評価で解決する。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "mega-froslass-ex#a2",
@@ -34645,11 +35137,48 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 60,
+     "count": {
+      "kind": "variable",
+      "ref": "trashedCount"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "chooseCards",
+      "bind": "trashed",
+      "bindCount": "trashedCount",
+      "from": {
+       "owner": "self",
+       "zone": "hand"
+      },
+      "filter": {
+       "category": "trainer",
+       "subCategory": "サポート",
+       "nameIncludes": "ロケット団"
+      },
+      "count": {
+       "kind": "any"
+      },
+      "selectionRequirement": "optional",
+      "skipIfNoCandidates": true,
+      "phase": "beforeDamage"
+     },
+     {
+      "op": "discard",
+      "cards": "$trashed",
+      "phase": "beforeDamage"
+     }
+    ]
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。公式カードDB 48625 で文面・60×を確認。手札から任意枚数をトラッシュし、その枚数でダメージが決まる形は damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無く、chooseCards の選択枚数を formula へ渡す束縛も無い。拡張案: DAMAGE_COUNT_KINDS に discardedByThisAttack（filter 指定）を追加するか、chooseCards の bind 枚数を参照する perBoundVariable を damage.formula でも使えるようにする。damage.base は0で記録し、現状は0ダメージになる（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: ダメージの前に手札から選んでトラッシュし、枚数×60をダメージ式の variable で計算する。以下は宣言前の記録: 2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。公式カードDB 48625 で文面・60×を確認。手札から任意枚数をトラッシュし、その枚数でダメージが決まる形は damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無く、chooseCards の選択枚数を formula へ渡す束縛も無い。拡張案: DAMAGE_COUNT_KINDS に discardedByThisAttack（filter 指定）を追加するか、chooseCards の bind 枚数を参照する perBoundVariable を damage.formula でも使えるようにする。damage.base は0で記録し、現状は0ダメージになる（過小）。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "team-rockets-honchkrow#a2",
@@ -34744,11 +35273,28 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 20,
+     "count": {
+      "kind": "cardsInZone",
+      "side": "self",
+      "zone": "discard",
+      "filter": {
+       "category": "trainer",
+       "subCategory": "サポート",
+       "nameIncludes": "ロケット団"
+      }
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。文面・20×はTCGdex SV10-082由来の二次情報（公式個別ページID未特定）。トラッシュの特定カード枚数による可変ダメージは damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無い。拡張案: DAMAGE_COUNT_KINDS に cardsInZone（side・zone・filter 指定）を追加し countForFormula で数える。damage.base は0で記録し、現状は0ダメージになる（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の cardsInZone（トラッシュの、名前に「ロケット団」とつくサポート）×20。以下は宣言前の記録: 2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。文面・20×はTCGdex SV10-082由来の二次情報（公式個別ページID未特定）。トラッシュの特定カード枚数による可変ダメージは damage.formula の count 種別（pokemonInZone / attachedEnergyOnActive のみ）に無い。拡張案: DAMAGE_COUNT_KINDS に cardsInZone（side・zone・filter 指定）を追加し countForFormula で数える。damage.base は0で記録し、現状は0ダメージになる（過小）。",
+   "additionalEffectStatus": "confirmed-tcgdex-ast-created"
   },
   {
    "id": "team-rockets-articuno#a1",
@@ -34851,9 +35397,34 @@
     "window": "immediate"
    },
    "usageLimit": null,
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "lookAtDeck",
+      "count": {
+       "kind": "fixed",
+       "value": 4
+      },
+      "pick": {
+       "count": {
+        "kind": "any"
+       },
+       "filter": {
+        "category": "trainer",
+        "subCategory": "サポート"
+       },
+       "to": "hand",
+       "reveal": true
+      },
+      "remainder": "shuffleIn",
+      "selectionRequirement": "optional",
+      "skipIfNoCandidates": false
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。文面はTCGdex SVP-160由来の二次情報（公式個別ページID未特定）。現行 lookAtDeck は固定枚数を手札へ加え、残りを切らずに上／下へ置く形のみで、(a) サポートだけに絞るフィルタ、(b) 好きなだけ（0〜4枚）の選択、(c) 残りを山札にもどして切る、が表せない（ポケギア3.0と同じ理由）。拡張案: lookAtDeck の pick に filter と upTo を追加し、remainder: shuffle を許可する。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck（4枚、サポートを好きなだけ、見せる、残りは山札にもどして切る）。以下は宣言前の記録: 2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。文面はTCGdex SVP-160由来の二次情報（公式個別ページID未特定）。現行 lookAtDeck は固定枚数を手札へ加え、残りを切らずに上／下へ置く形のみで、(a) サポートだけに絞るフィルタ、(b) 好きなだけ（0〜4枚）の選択、(c) 残りを山札にもどして切る、が表せない（ポケギア3.0と同じ理由）。拡張案: lookAtDeck の pick に filter と upTo を追加し、remainder: shuffle を許可する。"
   },
   {
    "id": "miracle-headset#a1",
@@ -35011,10 +35582,45 @@
     "type": "played_from_hand",
     "window": "immediate"
    },
-   "usageLimit": null,
-   "effectProgram": null,
+   "usageLimit": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "if",
+      "when": {
+       "kind": "not",
+       "item": {
+        "kind": "exists",
+        "target": {
+         "owner": "self",
+         "selection": "auto",
+         "zone": "field",
+         "filter": {
+          "not": {
+           "nameIncludes": "ロケット団の"
+          }
+         }
+        }
+       }
+      },
+      "steps": [
+       {
+        "op": "draw",
+        "until": 8
+       }
+      ],
+      "elseSteps": [
+       {
+        "op": "draw",
+        "until": 5
+       }
+      ]
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。公式カードDB 47484 で文面を確認。「手札が5枚（条件で8枚）になるように引く」drawUntil 相当の count 種別が無く（サーファーと同じ理由）、場の全員がロケット団のポケモンかという全称条件も ConditionExpr に無い。拡張案: draw count kind untilHandSize と、fieldAllMatch 条件（filter に全員一致）を追加する。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: if（「ロケット団の」でないポケモンが場にいない）で draw の until 8、ちがえば until 5。以下は宣言前の記録: 2026-12-14 ロケット団のドンカラス対応で追加。未実装（placeholder）。公式カードDB 47484 で文面を確認。「手札が5枚（条件で8枚）になるように引く」drawUntil 相当の count 種別が無く（サーファーと同じ理由）、場の全員がロケット団のポケモンかという全称条件も ConditionExpr に無い。拡張案: draw count kind untilHandSize と、fieldAllMatch 条件（filter に全員一致）を追加する。"
   },
   {
    "id": "team-rockets-apollo#a1",
@@ -35218,11 +35824,22 @@
    ],
    "damage": {
     "base": 80,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 10,
+     "count": {
+      "kind": "damageCounters",
+      "on": "source"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ブリジュラスex対応で追加。未実装（placeholder）。公式カードDB 46773 で文面・80+を確認、鋼鋼無はTCGdex SV8a-112で補完。追加ダメージのみ未実装で、基本ダメージ80のみ記録。「このポケモンにのっているダメカンの数」を数える count 種別が damage.formula の addPerCount に無い（現行は pokemonInZone / attachedEnergyOnActive のみ）。拡張案: addPerCount の count kind に damageCountersOnSelf（発生源ポケモンのダメカン数）を追加し、エンジンのダメージ計算で評価する。現状は追加ダメージなしの80ダメージとして扱われ過小。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の damageCounters（自分）×10。以下は宣言前の記録: 2026-12-14 ブリジュラスex対応で追加。未実装（placeholder）。公式カードDB 46773 で文面・80+を確認、鋼鋼無はTCGdex SV8a-112で補完。追加ダメージのみ未実装で、基本ダメージ80のみ記録。「このポケモンにのっているダメカンの数」を数える count 種別が damage.formula の addPerCount に無い（現行は pokemonInZone / attachedEnergyOnActive のみ）。拡張案: addPerCount の count kind に damageCountersOnSelf（発生源ポケモンのダメカン数）を追加し、エンジンのダメージ計算で評価する。現状は追加ダメージなしの80ダメージとして扱われ過小。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "archaludon-ex#a1",
@@ -35835,9 +36452,46 @@
     "base": 0,
     "formula": null
    },
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "choosePokemon",
+      "bind": "targets",
+      "target": {
+       "min": 1,
+       "max": 1,
+       "owner": "opponent",
+       "selection": "byActor",
+       "selectionRequirement": "mandatoryIfCandidates",
+       "skipIfNoCandidates": true,
+       "zone": "bench"
+      }
+     },
+     {
+      "op": "forEach",
+      "items": "$targets",
+      "bind": "target",
+      "steps": [
+       {
+        "op": "damage",
+        "toPokemon": "$target",
+        "amount": {
+         "kind": "perCount",
+         "per": 20,
+         "of": {
+          "kind": "damageCounters",
+          "on": "target"
+         }
+        }
+       }
+      ]
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ストリンダーバレット対応で追加。未実装（placeholder）。公式カードDB 48626で文面を確認、悪悪はTCGdex M2a-104で補完。対象のダメカン数を数える count 種別がAST語彙に無く、ベンチへの可変ダメージを表せないため未実装とした。拡張案: count に damageCountersOnTarget（対象ポケモンのダメカン数）を追加し、damage op の amount で使えるようにする（ブリジュラスex「レイジングハンマー」等と共通）。現状は0ダメージ（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: 相手のベンチ1匹を選び、damage の amount に perCount（そのポケモンのダメカン×20）。以下は宣言前の記録: 2026-12-14 ストリンダーバレット対応で追加。未実装（placeholder）。公式カードDB 48626で文面を確認、悪悪はTCGdex M2a-104で補完。対象のダメカン数を数える count 種別がAST語彙に無く、ベンチへの可変ダメージを表せないため未実装とした。拡張案: count に damageCountersOnTarget（対象ポケモンのダメカン数）を追加し、damage op の amount で使えるようにする（ブリジュラスex「レイジングハンマー」等と共通）。現状は0ダメージ（過小）。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "brute-bonnet#a1",
@@ -35912,11 +36566,22 @@
    ],
    "damage": {
     "base": 50,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "damageCounters",
+      "on": "defender"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ストリンダーバレット対応で追加。未実装（placeholder）。公式カードDB 49203で文面・50+ダメージを確認、悪悪悪はTCGdex MC-487で補完。相手バトルポケモンのダメカン数を数える count 種別がAST語彙に無く、追加ダメージを表せないため未実装とした。拡張案: count に damageCountersOnTarget を追加し、攻撃ダメージの可変部で使えるようにする（「ねくびをかく」「レイジングハンマー」と共通）。現状は基本50ダメージのみ（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の damageCounters（相手のバトルポケモン）×50。以下は宣言前の記録: 2026-12-14 ストリンダーバレット対応で追加。未実装（placeholder）。公式カードDB 49203で文面・50+ダメージを確認、悪悪悪はTCGdex MC-487で補完。相手バトルポケモンのダメカン数を数える count 種別がAST語彙に無く、追加ダメージを表せないため未実装とした。拡張案: count に damageCountersOnTarget を追加し、攻撃ダメージの可変部で使えるようにする（「ねくびをかく」「レイジングハンマー」と共通）。現状は基本50ダメージのみ（過小）。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "mega-absol-ex#a1",
@@ -36024,9 +36689,31 @@
     "kind": "pokemonKoedOnOpponentPrevTurn"
    },
    "usageLimit": null,
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "lookAtDeck",
+      "count": {
+       "kind": "fixed",
+       "value": 8
+      },
+      "pick": {
+       "count": {
+        "kind": "upTo",
+        "value": 3
+       },
+       "min": 1,
+       "to": "hand"
+      },
+      "remainder": "shuffleIn",
+      "selectionRequirement": "mandatoryIfCandidates",
+      "skipIfNoCandidates": false
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ストリンダーバレット対応で追加。未実装（placeholder）。公式カードDB 45789で文面を確認（0枚選択はできず最低1枚選ぶ旨も公式Q&Aで確認）。使用条件は declaration（pokemonKoedOnOpponentPrevTurn、アンフェアスタンプと共通語彙）で記録したが、本体は lookAtDeck の現行エンジン実装が pick 枚数を固定（min=max）として扱い、remainder: shuffleIn も山札上への未シャッフル戻しになるため、「上から8枚見て1〜3枚選び、残りを戻して切る」を忠実に表せず未実装とした。拡張案: lookAtDeck の pick.count upTo（最低1枚）と remainder: shuffleIn のシャッフル戻しをエンジンで処理する（ポケギア3.0・むしとりセットと共通）。新規トレーナーズは CAT_TRAINER_PROGRAMS 未登録でもある。現状は使っても何も起きない（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck（8枚、3枚まで、残りは山札にもどして切る）。公式Q&Aのとおり最低1枚は選ぶ（pick.min）。以下は宣言前の記録: 2026-12-14 ストリンダーバレット対応で追加。未実装（placeholder）。公式カードDB 45789で文面を確認（0枚選択はできず最低1枚選ぶ旨も公式Q&Aで確認）。使用条件は declaration（pokemonKoedOnOpponentPrevTurn、アンフェアスタンプと共通語彙）で記録したが、本体は lookAtDeck の現行エンジン実装が pick 枚数を固定（min=max）として扱い、remainder: shuffleIn も山札上への未シャッフル戻しになるため、「上から8枚見て1〜3枚選び、残りを戻して切る」を忠実に表せず未実装とした。拡張案: lookAtDeck の pick.count upTo（最低1枚）と remainder: shuffleIn のシャッフル戻しをエンジンで処理する（ポケギア3.0・むしとりセットと共通）。新規トレーナーズは CAT_TRAINER_PROGRAMS 未登録でもある。現状は使っても何も起きない（過小）。"
   },
   {
    "id": "ralts#a1",
@@ -36322,11 +37009,26 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "attachedEnergy",
+      "side": "self",
+      "zone": "field",
+      "types": [
+       "psychic"
+      ]
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 メガサーナイトex対応で追加。未実装（placeholder）。公式カードDB 49986で文面を確認（超アイコンは公式本文抽出で欠落し、TCGdex M2a-226で「超エネルギーの数×50」を補完）、超1個もTCGdexで補完。ダメージ式の count 種別は pokemonInZone／attachedEnergyOnActive のみで、「自分のポケモン全員についている超エネルギーの数」を数える種別が無い（ジャイアントブーケ／ストームエメラルダと同じ理由）。拡張案: count に attachedEnergyInPlay（side＋energyTypes フィルタ）を追加し、damage.formula の addPerCount で使えるようにする。現状は0ダメージ（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の attachedEnergy（自分の場全体の超）×50。以下は宣言前の記録: 2026-12-14 メガサーナイトex対応で追加。未実装（placeholder）。公式カードDB 49986で文面を確認（超アイコンは公式本文抽出で欠落し、TCGdex M2a-226で「超エネルギーの数×50」を補完）、超1個もTCGdexで補完。ダメージ式の count 種別は pokemonInZone／attachedEnergyOnActive のみで、「自分のポケモン全員についている超エネルギーの数」を数える種別が無い（ジャイアントブーケ／ストームエメラルダと同じ理由）。拡張案: count に attachedEnergyInPlay（side＋energyTypes フィルタ）を追加し、damage.formula の addPerCount で使えるようにする。現状は0ダメージ（過小）。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "azs-tranquility#a1",
@@ -37111,9 +37813,30 @@
     "window": "immediate"
    },
    "usageLimit": null,
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "lookAtDeck",
+      "count": {
+       "kind": "fixed",
+       "value": 6
+      },
+      "pick": {
+       "count": {
+        "kind": "fixed",
+        "value": 2
+       },
+       "to": "hand"
+      },
+      "remainder": "discard",
+      "selectionRequirement": "mandatoryIfCandidates",
+      "skipIfNoCandidates": false
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "sourceNote": "2026-12-14 ばけがくれ（ジュペッタ）対応で追加。未実装（placeholder）。公式カードDB 49433で文面を確認。lookAtDeck の remainder 語彙は deckTop / deckBottom / shuffleIn のみで「残りをトラッシュする」を表せず、エンジンも remainder を山札へ戻す処理しか持たない。拡張案: lookAtDeck の remainder に discard を追加し、エンジンで残りをトラッシュへ送る（ポケギア3.0・むしとりセット・ハッサクのlookAtDeck拡張と共通）。新規トレーナーズはエンジンのトレーナーズ実行ホワイトリスト（CAT_TRAINER_PROGRAMS）に未登録のため、アプリ実行にはエンジン側の追加が別途必要。現状は使っても何も起きない（過小）。"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck（6枚、2枚を必ず選ぶ、残りはトラッシュ）。以下は宣言前の記録: 2026-12-14 ばけがくれ（ジュペッタ）対応で追加。未実装（placeholder）。公式カードDB 49433で文面を確認。lookAtDeck の remainder 語彙は deckTop / deckBottom / shuffleIn のみで「残りをトラッシュする」を表せず、エンジンも remainder を山札へ戻す処理しか持たない。拡張案: lookAtDeck の remainder に discard を追加し、エンジンで残りをトラッシュへ送る（ポケギア3.0・むしとりセット・ハッサクのlookAtDeck拡張と共通）。新規トレーナーズはエンジンのトレーナーズ実行ホワイトリスト（CAT_TRAINER_PROGRAMS）に未登録のため、アプリ実行にはエンジン側の追加が別途必要。現状は使っても何も起きない（過小）。"
   },
   {
    "id": "gwynn#a1",
@@ -37926,12 +38649,26 @@
    ],
    "damage": {
     "base": 30,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 20,
+     "count": {
+      "kind": "cardsInZone",
+      "side": "self",
+      "zone": "discard",
+      "filter": {
+       "category": "energy"
+      }
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-14 ソウブレイズex対応で追加。未実装（placeholder）: ダメージ式の count 語彙（validator の DAMAGE_COUNT_KINDS）は pokemonInZone と attachedEnergyOnActive のみで、自分のトラッシュにあるエネルギーの枚数を数える種別が無い。拡張案: count kind にトラッシュ等のゾーン内カード枚数（所有者・ゾーン・フィルタ指定）を追加し、エンジンの式評価に接続する。現状は基礎30のみで、デッキの主火力が大幅に過小評価される。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の cardsInZone（自分のトラッシュのエネルギー）×20。以下は宣言前の記録: 2026-12-14 ソウブレイズex対応で追加。未実装（placeholder）: ダメージ式の count 語彙（validator の DAMAGE_COUNT_KINDS）は pokemonInZone と attachedEnergyOnActive のみで、自分のトラッシュにあるエネルギーの枚数を数える種別が無い。拡張案: count kind にトラッシュ等のゾーン内カード枚数（所有者・ゾーン・フィルタ指定）を追加し、エンジンの式評価に接続する。現状は基礎30のみで、デッキの主火力が大幅に過小評価される。"
   },
   {
    "id": "ceruledge-ex#a2",
@@ -38184,12 +38921,26 @@
    ],
    "damage": {
     "base": 30,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 30,
+     "count": {
+      "kind": "attachedEnergy",
+      "side": "self",
+      "zone": "field",
+      "types": [
+       "grass"
+      ]
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-15 カミツオロチex対応で追加。未実装（placeholder）: ダメージ式の count 種別は pokemonInZone／attachedEnergyOnActive のみで、「自分のポケモン全員についている草エネルギーの数」を数える種別が無い（メガサーナイトex「メガシンフォニア」／メガメガニウムex「ジャイアントブーケ」と同じ理由。メガニウム「おいしげる」の2個ぶん換算も未実装のため二重に不足する）。拡張案: count に attachedEnergyInPlay（side＋energyTypes フィルタ）を追加し、damage.formula の addPerCount で使えるようにする。現状は基礎30のみで、デッキの主火力が大幅に過小評価される。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の attachedEnergy（自分の場全体の草）×30。以下は宣言前の記録: 2026-12-15 カミツオロチex対応で追加。未実装（placeholder）: ダメージ式の count 種別は pokemonInZone／attachedEnergyOnActive のみで、「自分のポケモン全員についている草エネルギーの数」を数える種別が無い（メガサーナイトex「メガシンフォニア」／メガメガニウムex「ジャイアントブーケ」と同じ理由。メガニウム「おいしげる」の2個ぶん換算も未実装のため二重に不足する）。拡張案: count に attachedEnergyInPlay（side＋energyTypes フィルタ）を追加し、damage.formula の addPerCount で使えるようにする。現状は基礎30のみで、デッキの主火力が大幅に過小評価される。"
   },
   {
    "id": "ethans-cyndaquil#a1",
@@ -38361,12 +39112,26 @@
    ],
    "damage": {
     "base": 40,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 60,
+     "count": {
+      "kind": "cardsInZone",
+      "side": "self",
+      "zone": "discard",
+      "filter": {
+       "name": "ヒビキの冒険"
+      }
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-15 ヒビキのバクフーン対応で追加。未実装（placeholder）: ダメージ式の count 種別は pokemonInZone／attachedEnergyOnActive のみで、「自分のトラッシュにある特定カード名の枚数」を数える種別が無い（ソウブレイズex「しんえんほむら」／ばけがくれ系のトラッシュ枚数カウントと同じ課題。名前フィルタ付きゾーン枚数countが必要）。拡張案: damage.formula の addPerCount の count に cardsInZone（side＋zone＋filter）を追加し、エンジンの countForFormula でトラッシュ内の名前一致枚数を数える。現状は基礎40のみで、デッキの主火力が大幅に過小評価される（公式文面では最大280）。",
-   "additionalEffectStatus": "confirmed-official-placeholder"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の cardsInZone（トラッシュの「ヒビキの冒険」）×60。以下は宣言前の記録: 2026-12-15 ヒビキのバクフーン対応で追加。未実装（placeholder）: ダメージ式の count 種別は pokemonInZone／attachedEnergyOnActive のみで、「自分のトラッシュにある特定カード名の枚数」を数える種別が無い（ソウブレイズex「しんえんほむら」／ばけがくれ系のトラッシュ枚数カウントと同じ課題。名前フィルタ付きゾーン枚数countが必要）。拡張案: damage.formula の addPerCount の count に cardsInZone（side＋zone＋filter）を追加し、エンジンの countForFormula でトラッシュ内の名前一致枚数を数える。現状は基礎40のみで、デッキの主火力が大幅に過小評価される（公式文面では最大280）。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "ethans-typhlosion#a2",
@@ -38725,10 +39490,41 @@
     "period": "turn",
     "scope": "sourceInstance"
    },
-   "effectProgram": null,
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": [
+     {
+      "op": "lookAtDeck",
+      "count": {
+       "kind": "fixed",
+       "value": 6
+      },
+      "pick": {
+       "count": {
+        "kind": "upTo",
+        "value": 1
+       },
+       "filter": {
+        "category": "trainer",
+        "subCategory": "サポート"
+       },
+       "to": "hand",
+       "reveal": true
+      },
+      "remainder": "shuffleIn",
+      "selectionRequirement": "optional",
+      "skipIfNoCandidates": false
+     }
+    ]
+   },
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-15 メガサメハダーex対応で追加。未実装（placeholder）: 公式カードDB 48270で文面を確認。現行 lookAtDeck は固定枚数を手札へ加え、残りを切らずに上／下へ置く形のみで、(a) サポートだけに絞るフィルタ、(b) 0枚（サポートが無い場合）の扱い、(c) 残りを山札にもどして切る、が表せない（ポケギア3.0と同じ課題）。加えて「バトル場にいるなら」の宣言条件と特性の実行ホワイトリスト登録もエンジン接続時に必要。拡張案: lookAtDeck.pick に filter（サポート）・任意選択（upTo）を追加し、remainder に shuffle（もどして切る）を追加する。現状は特性を使っても何も起きない（過小）。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: lookAtDeck（6枚、サポート1枚まで、見せる、残りは山札にもどして切る）。「バトル場にいるなら」はエンジンが場所を実際に調べる。以下は宣言前の記録: 2026-12-15 メガサメハダーex対応で追加。未実装（placeholder）: 公式カードDB 48270で文面を確認。現行 lookAtDeck は固定枚数を手札へ加え、残りを切らずに上／下へ置く形のみで、(a) サポートだけに絞るフィルタ、(b) 0枚（サポートが無い場合）の扱い、(c) 残りを山札にもどして切る、が表せない（ポケギア3.0と同じ課題）。加えて「バトル場にいるなら」の宣言条件と特性の実行ホワイトリスト登録もエンジン接続時に必要。拡張案: lookAtDeck.pick に filter（サポート）・任意選択（upTo）を追加し、remainder に shuffle（もどして切る）を追加する。現状は特性を使っても何も起きない（過小）。",
+   "declaration": {
+    "kind": "zoneIs",
+    "who": "source",
+    "zone": "active"
+   }
   },
   {
    "id": "tatsugiri#a2",
@@ -38920,12 +39716,22 @@
    ],
    "damage": {
     "base": 130,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 50,
+     "count": {
+      "kind": "retreatCost",
+      "on": "defender"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-15 メガシャンデラex対応で追加。未実装（placeholder）: 追加効果のみ未実装で、基本ダメージ130のみ記録。公式カードDB 50255で文面・130+ダメージを確認（超超コストは二次情報複数件で補完）。「相手バトルポケモンのにげるエネルギーの数×50」は damage formula の count kind に無く（pokemonInZone / attachedEnergyOnActive のみ）、しかも数えるのは修正後（じゅばくのほのお・ふうせん等）の実効にげるコストのため、宣言すると誤実行される。拡張案: DAMAGE_COUNT_KINDS に retreatCostOfActive（side: opponent、実効値）を追加し、validator とエンジンのダメージ計算・CPU評価で解決する。現状は追加ダメージなしの130（過小）。デッキの主火力のため影響は大きい。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の retreatCost（相手のバトルポケモン）×50。にげるコストは効果で変わった後の値で数える（仮実装。印刷された値かどうかの裁定は未確認）。以下は宣言前の記録: 2026-12-15 メガシャンデラex対応で追加。未実装（placeholder）: 追加効果のみ未実装で、基本ダメージ130のみ記録。公式カードDB 50255で文面・130+ダメージを確認（超超コストは二次情報複数件で補完）。「相手バトルポケモンのにげるエネルギーの数×50」は damage formula の count kind に無く（pokemonInZone / attachedEnergyOnActive のみ）、しかも数えるのは修正後（じゅばくのほのお・ふうせん等）の実効にげるコストのため、宣言すると誤実行される。拡張案: DAMAGE_COUNT_KINDS に retreatCostOfActive（side: opponent、実効値）を追加し、validator とエンジンのダメージ計算・CPU評価で解決する。現状は追加ダメージなしの130（過小）。デッキの主火力のため影響は大きい。"
   },
   {
    "id": "chandelure#a1",
@@ -38993,12 +39799,23 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 30,
+     "count": {
+      "kind": "cardsInZone",
+      "side": "opponent",
+      "zone": "hand"
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "additionalEffectStatus": "confirmed-official-placeholder",
-   "sourceNote": "2026-12-15 メガシャンデラex対応で追加。未実装（placeholder）。公式カードDB 45712で文面・30×ダメージを確認（炎コストは二次情報複数件で補完）。damage formula の count kind は pokemonInZone / attachedEnergyOnActive のみで「相手の手札の枚数」を表せないため、宣言すると誤実行される（メガユキメノコex「うらみぶし」と同じ課題）。基本ダメージは0として記録し、現状は使ってもダメージ0（過小）。拡張案: DAMAGE_COUNT_KINDS に cardsInHand（side: self/opponent/both）を追加する。"
+   "additionalEffectStatus": "confirmed-official-ast-created",
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の cardsInZone（相手の手札）×30。以下は宣言前の記録: 2026-12-15 メガシャンデラex対応で追加。未実装（placeholder）。公式カードDB 45712で文面・30×ダメージを確認（炎コストは二次情報複数件で補完）。damage formula の count kind は pokemonInZone / attachedEnergyOnActive のみで「相手の手札の枚数」を表せないため、宣言すると誤実行される（メガユキメノコex「うらみぶし」と同じ課題）。基本ダメージは0として記録し、現状は使ってもダメージ0（過小）。拡張案: DAMAGE_COUNT_KINDS に cardsInHand（side: self/opponent/both）を追加する。"
   },
   {
    "id": "comfey#a1",
@@ -39403,12 +40220,26 @@
    ],
    "damage": {
     "base": 0,
-    "formula": null
+    "formula": {
+     "op": "addPerCount",
+     "per": 30,
+     "count": {
+      "kind": "pokemonInZone",
+      "side": "self",
+      "zone": "field",
+      "filter": {
+       "nameIncludes": "ロケット団の"
+      }
+     }
+    }
+   },
+   "effectProgram": {
+    "schemaVersion": 1,
+    "steps": []
    },
-   "effectProgram": null,
    "effectStatus": "draft",
-   "sourceNote": "2026-12-15 ロケット団のミュウツーex対応で追加。未実装（placeholder）。公式カードDB 47402で文面・30×を確認、草無コストはTCGdex SV10-009で補完。damage.formula の count 種別 pokemonInZone にはフィルタが無く、エンジンの countForFormula も場の全ポケモンを数えるため、宣言すると非ロケット団のポケモン（リーリエのピッピex等）まで数えて過大になる。拡張案: pokemonInZone の count に filter（nameIncludes 等）を追加し、countForFormula でフィルタ一致のみ数える。damage.base は0で記録し、現状は0ダメージになる（過小）。デッキのサブ火力のため影響は大きい。",
-   "additionalEffectStatus": "confirmed-official-placeholder"
+   "sourceNote": "2026-12-16 エンジン拡張 第2弾 2a（docs/engine-extension-2-design-2026-12-16.md）で宣言した: damage.formula の pokemonInZone（自分の場の「ロケット団の」）×30。以下は宣言前の記録: 2026-12-15 ロケット団のミュウツーex対応で追加。未実装（placeholder）。公式カードDB 47402で文面・30×を確認、草無コストはTCGdex SV10-009で補完。damage.formula の count 種別 pokemonInZone にはフィルタが無く、エンジンの countForFormula も場の全ポケモンを数えるため、宣言すると非ロケット団のポケモン（リーリエのピッピex等）まで数えて過大になる。拡張案: pokemonInZone の count に filter（nameIncludes 等）を追加し、countForFormula でフィルタ一致のみ数える。damage.base は0で記録し、現状は0ダメージになる（過小）。デッキのサブ火力のため影響は大きい。",
+   "additionalEffectStatus": "confirmed-official-ast-created"
   },
   {
    "id": "team-rockets-mimikyu#a1",
~~~~

## テスト

### `card-db/test/ast-conversion.test.mjs`

~~~~diff
diff --git a/card-db/test/ast-conversion.test.mjs b/card-db/test/ast-conversion.test.mjs
index 4c4cfaa..38627d8 100644
--- a/card-db/test/ast-conversion.test.mjs
+++ b/card-db/test/ast-conversion.test.mjs
@@ -256,7 +256,7 @@ test("ていさつしれい: lookAtDeck の pick / remainder が検証を通り
   const program = actionById("drakloak#a2").effectProgram;
   assert.equal(validateEffectProgram(program).ok, true);
   const bad = JSON.parse(JSON.stringify(program));
-  bad.steps[0].remainder = "discard";
+  bad.steps[0].remainder = "nowhere";
   assert.equal(validateEffectProgram(bad).ok, false);
 });
 
~~~~

### `card-db/test/connected-effects.test.mjs`

~~~~diff
diff --git a/card-db/test/connected-effects.test.mjs b/card-db/test/connected-effects.test.mjs
new file mode 100644
index 0000000..feea63d
--- /dev/null
+++ b/card-db/test/connected-effects.test.mjs
@@ -0,0 +1,95 @@
+// 宣言済みなのにエンジンにつながっていない効果の一覧（第2弾 設計メモ「0. 今の不具合」の8、ゲートAの必須修正2）。
+// 一覧に無いものがつながっていなければ失敗する。つないだら、その行を一覧から消す（no-program-actions.test.mjs の
+// UNIMPLEMENTED と同じ運用。効果プログラムも継続効果も無い「未実装」の行動は、そちらの一覧で数える）。
+import { test } from "node:test";
+import assert from "node:assert/strict";
+import fs from "node:fs";
+import { board, SEED } from "./helpers/extension-catalog.mjs";
+
+const ENGINE = fs.readFileSync(new URL("../../js/catalog-engine.js", import.meta.url), "utf8")
+  + fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");
+
+// グッズ・サポート: 使うと「仮置き」と記録され、効果なしで終わる
+const TRAINERS = ["ロケット団のラムダ", "ビワ", "ワンダーパッチ", "せいなるはい", "ヒカリ", "ユカリ", "アクロマの執念",
+  "プライムキャッチャー", "グラジオの決戦", "Nのポイントアップ", "ジプソ", "プレシャスキャリー",
+  "ロケット団のレシーバー", "エネルギーリサイクル", "スイレンのお世話", "ミラクルインカム", "ロケット団のサカキ",
+  "ロケット団のランス", "ポケモンキャッチャー", "AZの安らぎ", "パーフェクトミキサー", "ムク", "エネルギー回収",
+  "ひふきやろう", "ゼイユ", "ヒビキの冒険", "スクランブルスイッチ"];
+// 自分の番に使う特性: 使うための手が出ない
+const ACTIVATED = ["mega-lucario-z-ex#a1", "genesect-ex#a1", "ns-zoroark-ex#a1", "pecharunt-ex#a1",
+  "cynthias-gabite#a1", "mega-venusaur-ex#a1", "toxtricity#a1", "hydrapple-ex#a1", "ethans-quilava#a1", "chandelure#a1",
+  "team-rockets-spidops#a1", "stevens-metagross-ex#a1"];
+// 進化したときの特性: 進化しても発動しない
+const ON_EVOLVE = ["kadabra#a1", "alakazam#a1", "hariyama#a1", "archaludon-ex#a1", "marnies-grimmsnarl-ex#a1"];
+// 常時働く効果: 宣言を読む処理が無い
+const CONTINUOUS = [
+  "cynthias-roserade#a1", "victini#a1", // ワザのダメージの加算
+  "ns-castle#a1", "charmander#a1", "mega-chandelure-ex#a1", // にげるコスト
+  "battle-colosseum#a1", "patrat#a1", // ダメカンの配置・のせ替えの禁止
+  "mega-golurk-ex#a1", // ワザの禁止
+  "jellicent-ex#a1", // グッズ・どうぐの禁止
+  "iron-thorns-ex#a1", "flutter-mane#a1", // ポケモンが相手の特性をなくす
+  "festival-grounds#a1", // スタジアムが特殊状態を防ぐ
+  "grow-grass-energy#a1", // 特殊エネルギーの最大HP
+];
+// 宣言を読む処理があることを確かめた継続効果。この一覧は手で分類する（働きをまとめて調べる方法が無いため）。
+// 新しい宣言は、どちらかの一覧に入れるまで失敗する
+const CONTINUOUS_CONNECTED = ["latias-ex#a1", "lillies-clefairy-ex#a1", "pecharunt#a2", "air-balloon#a1", "surfing-beach#a1",
+  "area-zero-underdepths#a1", "team-rockets-watchtower#a1", "legendary-lava-cave-left#a1", "legendary-lava-cave-right#a1",
+  "bubble-water-energy#a1", "palafin-ex#a2", "lillies-pearl#a1", "jamming-tower#a1", "carbink#a1", "hero-cape#a1",
+  "gravity-mountain#a1", "cynthias-power-weight#a1", "kyurem#a1", "bloodmoon-ursaluna-ex#a1", "nighttime-mine#a1"];
+
+const defOf = (a) => SEED.definitions.find((d) => d.definitionId === a.definitionId);
+const hasProgram = (a) => !!(a && a.effectProgram && (a.effectProgram.steps || []).length);
+
+test("グッズ・サポート: 宣言した効果が動く（動かないものは一覧どおり）", () => {
+  const found = [];
+  for (const d of SEED.definitions) {
+    if (!["グッズ", "サポート"].includes(d.subCategory)) continue;
+    const a = SEED.actions.find((x) => x.definitionId === d.definitionId && x.kind === "trainer_effect");
+    if (!hasProgram(a)) continue;
+    const b = board(["メガガルーラex", "ドロンチ"], ["メガガルーラex", "ドロンチ"], { auto: { you: true }, hand: { you: Array(4).fill("基本草エネルギー") } });
+    b.win.applyTrainer(d.name, "you");
+    b.drain();
+    if (b.log().some((l) => l.includes("仮置き"))) found.push(d.name);
+  }
+  assert.deepEqual(found.sort(), TRAINERS.slice().sort());
+});
+
+test("自分の番に使う特性: 使うための手が出る（出ないものは一覧どおり）", () => {
+  const found = [];
+  for (const a of SEED.actions) {
+    if (a.kind !== "ability" || a.trigger?.type !== "activated" || !hasProgram(a)) continue;
+    const d = defOf(a), b = board([d.name, "ドロンチ"], ["ドロンチ"], { hand: { you: [d.name] } });
+    const onField = b.win.abilityMoveState(b.S, "you", b.S.you.active, "active").has;
+    const fromHand = Array.from(b.win.legalMoves(b.S, "you")).some((m) => m.type === "useHandAbility" && m.abilityName === a.name);
+    if (!onField && !fromHand) found.push(a.id);
+  }
+  assert.deepEqual(found.sort(), ACTIVATED.slice().sort());
+});
+
+test("場に出したとき・進化したとき・ベンチにもどったときの特性: エンジンに接続がある（無いものは一覧どおり）", () => {
+  const found = [];
+  for (const a of SEED.actions) {
+    const t = a.trigger?.type;
+    if (a.kind !== "ability" || !hasProgram(a) || t === "activated" || t === "continuous") continue;
+    if (!ENGINE.includes(a.name) || !ENGINE.includes(`'${t}'`)) found.push(a.id);
+  }
+  assert.deepEqual(found.sort(), ON_EVOLVE.slice().sort());
+});
+
+test("常時働く効果: ワザのダメージや効果を受けない宣言は、実際に働く", () => {
+  for (const a of SEED.actions) {
+    if (!(a.continuousEffects || []).some((e) => e.kind === "replacement")) continue;
+    const d = defOf(a), me = d.category === "energy" ? { n: "メガガルーラex", e: [d.name] } : d.name;
+    const prevents = [board([me, "ドロンチ"], ["メガガルーラex"]), board(["ドロンチ", me], ["メガガルーラex"])]
+      .some((b) => ["damage", "effect"].some((k) => [b.S.you.active, b.S.you.bench[0]].some((p) => b.win.catalogAttackPrevented(p, "cpu", k, b.S.cpu.active))));
+    assert.ok(prevents, a.id);
+  }
+});
+
+test("常時働く効果: ほかの宣言は、確かめた一覧か、つながっていない一覧のどちらか1つにある", () => {
+  // energyProvision（何エネルギーとして数えるか）は除く。2個ぶん・全タイプの扱いは第3弾
+  const rest = SEED.actions.filter((a) => (a.continuousEffects || []).some((e) => e.kind !== "replacement" && e.modify?.field !== "energyProvision")).map((a) => a.id);
+  assert.deepEqual(rest.sort(), [...CONTINUOUS, ...CONTINUOUS_CONNECTED].sort());
+});
~~~~

### `card-db/test/decks-seed.test.mjs`

~~~~diff
diff --git a/card-db/test/decks-seed.test.mjs b/card-db/test/decks-seed.test.mjs
index cbfb6ee..b906dcb 100644
--- a/card-db/test/decks-seed.test.mjs
+++ b/card-db/test/decks-seed.test.mjs
@@ -78,7 +78,7 @@ test("D1: ダメージ変動式が formula で記録され、customHandler は
   // 2026-12-12 にワカシャモ「にどげり」（coinFlipTimes）とイーユイ「グラウンドメルト」（addIfCondition）を加え10件。
   // 同日のメガルカリオex対応でメレシー「カウンタージュエル」（addIfCondition）を加え11件。
   // 2026-12-13 にメガルカリオZex「ダンシングフィスト」（addIfCondition）を加え12件。
-  assert.equal(formulas.length, 24); // 2026-12-16 エンジン拡張 第1弾で条件つきの追加ダメージ7件（ハングリージョー、ジュエルブレイク、きあいタックル、ダークフロスト、マキシマムドリル、パワープレス、ビッグバイト）を加え24件。 2026-12-15 メガシャンデラex対応でキュワワー「じゃれつく」（coinFlipTimes）を加え17件。 2026-12-13 ヤドキング対応で13件、同日のおまつりおんど対応でカミッチュ「ともだちのわ」とベラカス「サイコキネシス」（addPerCount）を加え15件。2026-12-14 メガミミロップex対応でサボネア「はねとばす」（coinFlipTimes）を加え16件。
+  assert.equal(formulas.length, 45); // 2026-12-16 エンジン拡張 第2弾 2a で数を数えるワザ21件を加え24→45。2026-12-16 エンジン拡張 第1弾で条件つきの追加ダメージ7件（ハングリージョー、ジュエルブレイク、きあいタックル、ダークフロスト、マキシマムドリル、パワープレス、ビッグバイト）を加え24件。 2026-12-15 メガシャンデラex対応でキュワワー「じゃれつく」（coinFlipTimes）を加え17件。 2026-12-13 ヤドキング対応で13件、同日のおまつりおんど対応でカミッチュ「ともだちのわ」とベラカス「サイコキネシス」（addPerCount）を加え15件。2026-12-14 メガミミロップex対応でサボネア「はねとばす」（coinFlipTimes）を加え16件。
   assert.equal(seed.actions.some((a) => a.customHandler), false);
   assert.deepEqual(actionByName("カプ・コケコex", "サンダーコネクト").damage, {
     base: 60,
~~~~

### `card-db/test/extension-2a-actions.test.mjs`

~~~~diff
diff --git a/card-db/test/extension-2a-actions.test.mjs b/card-db/test/extension-2a-actions.test.mjs
new file mode 100644
index 0000000..08b8590
--- /dev/null
+++ b/card-db/test/extension-2a-actions.test.mjs
@@ -0,0 +1,204 @@
+// エンジン拡張 第2弾 2a: 残り32行動（seed の宣言をエンジンで動かす）
+import { test } from "node:test";
+import assert from "node:assert/strict";
+import { board } from "./helpers/extension-catalog.mjs";
+
+const E = (t, n) => Array(n).fill(t);
+const names = (a) => Array.from(a, (c) => c.name).sort();
+const idx = (b, n) => b.win.pk(b.S.you.active.name).attacks.findIndex((a) => a.n === n);
+const energyTotal = (sd) => [sd.active, ...sd.bench].reduce((n, p) => n + p.energies.length, 0);
+/** you のワザを自動側として使い、相手の番が始まる前の盤面を返す */
+const attack = (b, n) => { b.win.execAttack(idx(b, n)); return b; };
+const autoYou = { auto: { you: true } };
+
+// 弱点が関わらないよう、相手は種類ごとに選ぶ。[ワザ, 自分の場, 相手の場, 盤面, 期待するダメージ]
+test("数を数えるワザ: ダメージと、CPUの見積もり", () => {
+  const G = "メガガルーラex", D = "ドロンチ";
+  const rows = [
+    ["イライラバースト", ["モモワロウex"], [D], { prizes: { you: 6, cpu: 4 } }, 120],
+    ["パワーレイジ", [{ n: "Nのレシラム", dmg: 40 }], [G], {}, 80],
+    ["バックドラフト", ["Nのヒヒダルマ"], [G], { trash: { cpu: ["基本炎エネルギー", "基本草エネルギー", "ミストエネルギー", D] } }, 60],
+    ["がっつく", ["メガクチートex"], [G], { prizes: { you: 3, cpu: 6 } }, 240],
+    ["ジャイアントブーケ", [{ n: "メガメガニウムex", e: ["grass", "grass", "fire"] }], [G], {}, 170],
+    ["うらみぶし", ["メガユキメノコex"], [G], { hand: { cpu: E(D, 5) } }, 250],
+    ["Rコマンド", ["ロケット団のポリゴン2"], [D], { trash: { you: ["ロケット団のアテナ", "ロケット団のサカキ", "ハイダイ", "ロケット団のレシーバー"] } }, 40],
+    ["レイジングハンマー", [{ n: "ジュラルドン", dmg: 50 }], [G], {}, 130],
+    ["まくしなぐる", ["アラブルタケ"], [{ n: G, dmg: 30 }], {}, 200],
+    ["メガシンフォニア", [{ n: "メガサーナイトex", e: ["psychic"] }, { n: D, e: ["psychic", "fire"] }], [G], {}, 100],
+    ["しんえんほむら", ["ソウブレイズex"], [G], { trash: { you: ["基本炎エネルギー", "ミストエネルギー", D] } }, 70],
+    ["みつあめストーム", [{ n: "カミツオロチex", e: ["grass"] }, { n: D, e: ["grass", "grass"] }], [G], {}, 120],
+    ["バディブラスト", ["ヒビキのバクフーン"], [G], { trash: { you: E("ヒビキの冒険", 2) } }, 160],
+    ["マインドルーラー", ["シャンデラ"], [G], { hand: { cpu: E(D, 4) } }, 120],
+    ["ロケットラッシュ", ["ロケット団のワナイダー", "ロケット団のニューラ", D], [G], {}, 60],
+  ];
+  for (const [atk, you, cpu, opts, want] of rows) {
+    const b = board(you, cpu, opts);
+    assert.ok(idx(b, atk) >= 0, atk);
+    const raw = b.win.evalCatalogDamageFormula(b.attackOf(b.S.you.active, atk).formula, b.attackOf(b.S.you.active, atk).dmg, b.S.you, b.S.cpu, b.attackOf(b.S.you.active, atk)).dmg;
+    assert.equal(raw, want, atk);
+    assert.equal(b.est(atk), b.dmg(atk), atk + " の見積もりは本番と同じ");
+  }
+});
+
+test("ファントムメイズ: にげるコストの変わった後の値×50", () => {
+  const b = board(["メガシャンデラex"], ["メガガルーラex"]);
+  const cost = () => b.win.catalogRetreatCost(b.S, "cpu", b.S.cpu.active);
+  assert.equal(b.dmg("ファントムメイズ"), 130 + 50 * cost());
+  const before = cost(); b.S.cpu.active.tool = { name: "ふうせん", kind: "trainer" };
+  assert.ok(cost() < before);
+  assert.equal(b.dmg("ファントムメイズ"), 130 + 50 * cost());
+});
+
+test("レイジングカース: ベンチの「シロナの」だけを数え、弱点を計算しない", () => {
+  const b = board([{ n: "シロナのミカルゲ", dmg: 30 }, { n: "シロナのガブリアスex", dmg: 120 }, { n: "ドロンチ", dmg: 50 }], ["メガガルーラex"]);
+  assert.equal(b.dmg("レイジングカース"), 120);
+  assert.equal(b.win.catalogAttackMeta(b.attackOf(b.S.you.active, "レイジングカース")).ignoreWeakness, true);
+});
+
+test("ハンドパワー: 手札×2個のダメカンをのせる。見積もりも同じ", () => {
+  const b = board([{ n: "フーディン", e: ["psychic"] }], ["メガガルーラex", "ドロンチ"], { hand: { you: E("ドロンチ", 7) }, ...autoYou });
+  assert.equal(b.est("ハンドパワー"), 140);
+  attack(b, "ハンドパワー");
+  assert.equal(b.S.cpu.active.dmg, 140);
+});
+
+test("ハンドパワー: ワザの効果を受けないポケモンにはのらない", () => {
+  const b = board([{ n: "フーディン", e: ["psychic"] }], [{ n: "メガガルーラex", e: ["ミストエネルギー"] }], { hand: { you: E("ドロンチ", 3) }, ...autoYou });
+  assert.equal(attack(b, "ハンドパワー").S.cpu.active.dmg, 0);
+});
+
+test("メタリックハンマー（自動）: きぜつさせられるときだけ鋼3個をトラッシュする", () => {
+  const mk = (dmg) => board([{ n: "メタグロス", e: [...E("metal", 3), "fire"] }], [{ n: "メガガルーラex", dmg }, "ドロンチ"], autoYou);
+  const hp = mk(0).S.cpu.active.hp;
+  const full = mk(0); assert.equal(full.est("メタリックハンマー"), hp <= 300 ? 300 : 150);
+  const ko = mk(hp - 250);
+  assert.equal(ko.est("メタリックハンマー"), 300);
+  attack(ko, "メタリックハンマー");
+  assert.equal(ko.S.you.trash.length, 3);
+  assert.ok(ko.log().some((l) => l.includes("300 ダメージ")), "トラッシュした後もワザが最後まで進む");
+  const easy = attack(mk(hp - 100), "メタリックハンマー");
+  assert.equal(easy.S.you.trash.length, 0, "150で足りるなら使わない");
+});
+
+test("メタリックハンマー（人）: 3個選べば300、断れば150。鋼が3個ないと足せない", () => {
+  const mk = (e) => board([{ n: "メタグロス", e }], ["メガフシギバナex", "ドロンチ"]);
+  for (const use of [true, false]) {
+    const b = mk([...E("metal", 3), "fire"]); attack(b, "メタリックハンマー");
+    const c = Array.from(b.S.pending.candidates), metal = c.filter((x) => x.value !== "__decline__");
+    assert.equal(metal.length, 3);
+    assert.equal(b.S.pending.min, 3, "1〜2個だけは選べない");
+    b.win.completePending(use ? metal.map((x) => x.value) : ["__decline__"]);
+    assert.equal(b.S.cpu.active.dmg, use ? 300 : 150);
+    assert.equal(energyTotal(b.S.you), use ? 1 : 4);
+  }
+  const few = attack(mk([...E("metal", 2), ...E("プリズムエネルギー", 2)]), "メタリックハンマー");
+  assert.equal(few.S.pending, null);
+});
+
+test("メタリックハンマー（CPUの番）: トラッシュした後もダメージが入る", () => {
+  const hp = board(["ドロンチ"], ["メガガルーラex"]).S.cpu.active.hp;
+  const b = board([{ n: "メガガルーラex", dmg: hp - 250 }, "ドロンチ"], [{ n: "メタグロス", e: [...E("metal", 3), "fire"] }], { turn: "cpu" });
+  b.win.execCpuAttack(b.win.pk("メタグロス").attacks.findIndex((a) => a.n === "メタリックハンマー"));
+  assert.ok(b.log().some((l) => l.includes("300 ダメージ")));
+  assert.equal(b.S.cpu.trash.length, 3);
+});
+
+test("ロケットフェザー: 選んだ枚数×60（人は好きなだけ、自動はきぜつに足りる分だけ）", () => {
+  const hand = { you: [...E("ロケット団のアテナ", 3), "ハイダイ", "ロケット団のレシーバー"] }, me = { n: "ロケット団のドンカラス", e: E("dark", 2) };
+  const h = board([me], ["メガガルーラex", "ドロンチ"], { hand }); attack(h, "ロケットフェザー");
+  assert.equal(h.S.pending.candidates.length, 3, "「ロケット団」とつくサポートだけ");
+  h.win.completePending(Array.from(h.S.pending.candidates).slice(0, 2).map((c) => c.value));
+  assert.equal(h.S.cpu.active.dmg, 120);
+  assert.equal(h.S.you.trash.length, 2);
+  const left = board(["ドロンチ"], ["メガガルーラex"]).S.cpu.active.hp - 100;
+  const a = board([me], [{ n: "メガガルーラex", dmg: left }, "ドロンチ"], { hand, ...autoYou });
+  assert.equal(a.est("ロケットフェザー"), 120);
+  attack(a, "ロケットフェザー");
+  assert.equal(a.S.you.trash.length, 2);
+});
+
+test("ねくびをかく: 選んだベンチ1匹に、そのダメカンの数×20。自動はきぜつさせられる相手を選ぶ", () => {
+  const b = board([{ n: "ロケット団のニューラ", e: E("dark", 2) }], [{ n: "メガガルーラex", dmg: 90 }, "ドロンチ", { n: "ドロンチ", dmg: 40 }], autoYou);
+  attack(b, "ねくびをかく");
+  assert.equal(b.S.cpu.active.dmg, 90);
+  const hurt = Array.from(b.S.cpu.bench).map((p) => p.dmg);
+  assert.ok(hurt.length === 1 || hurt[1] === 120, JSON.stringify(hurt));
+  assert.equal(hurt[0], 0);
+});
+
+test("スクリューダイブ: 手札6枚まで引く。人は断れる", () => {
+  const mk = (o) => board([{ n: "シロナのガブリアスex", e: ["fighting"] }], ["メガガルーラex", "ドロンチ"], { hand: { you: E("ドロンチ", 2) }, ...o });
+  assert.equal(attack(mk(autoYou), "スクリューダイブ").S.you.hand.length, 6);
+  assert.equal(attack(mk({ ...autoYou, deck: { you: E("ドロンチ", 5) } }), "スクリューダイブ").S.you.hand.length, 2, "山札が少なければ引かない");
+  for (const [v, n] of [["__use__", 6], ["__decline__", 2]]) {
+    const b = attack(mk({}), "スクリューダイブ");
+    assert.match(b.S.pending.catalogLabel, /使いますか/);
+    b.win.completePending([v]);
+    assert.equal(b.S.you.hand.length, n);
+  }
+});
+
+const play = (name, you, opts = {}, cpu = ["メガガルーラex"]) => { const b = board(you, cpu, { ...autoYou, ...opts }); b.win.applyTrainer(name, "you"); b.drain(); return b; };
+
+test("サーファー: 入れ替えてから手札5枚まで引く", () => {
+  const b = play("サーファー", ["ドロンチ", "メガガルーラex"], { hand: { you: ["ドロンチ"] } });
+  assert.equal(b.S.you.active.name, "メガガルーラex");
+  assert.equal(b.S.you.hand.length, 5);
+  assert.equal(play("サーファー", ["ドロンチ", "メガガルーラex"], { hand: { you: E("ドロンチ", 7) } }).S.you.hand.length, 7, "すでに多ければ引かない");
+});
+
+test("ロケット団のアテナ: 場の全員が「ロケット団の」なら8枚、ちがえば5枚", () => {
+  assert.equal(play("ロケット団のアテナ", ["ロケット団のニューラ", "ロケット団のワナイダー"]).S.you.hand.length, 8);
+  assert.equal(play("ロケット団のアテナ", ["ロケット団のニューラ", "ドロンチ"]).S.you.hand.length, 5);
+});
+
+test("おいしいおむすび: 30＋トラッシュの同名×30（使った1枚はのぞく）", () => {
+  const heal = (n) => play("おいしいおむすび", [{ n: "メガガルーラex", dmg: 200 }], { trash: { you: E("おいしいおむすび", n) } }).S.you.active.dmg;
+  assert.equal(heal(1), 170, "使った1枚だけ");
+  assert.equal(heal(3), 110);
+});
+
+const DECK = [...E("基本草エネルギー", 10), "ジャッジマン", "シャリタツ", "基本鋼エネルギー", "メガメガニウムex", "ハイダイ", "基本鋼エネルギー", "ドロンチ"];
+test("山札を見るグッズ・サポート（自動）", () => {
+  const go = (n) => play(n, ["メガガルーラex"], { deck: { you: DECK } }).S.you;
+  const gear = go("ポケギア3.0"); assert.equal(gear.hand.length, 1); assert.ok(["ジャッジマン", "ハイダイ"].includes(gear.hand[0].name));
+  assert.deepEqual(names(go("ロトりぼう").hand), ["ハイダイ"]);
+  assert.deepEqual(names(go("むしとりセット").hand), ["メガメガニウムex"], "上から7枚の草ポケモンか基本草エネルギー");
+  const h = go("ハッサク"); assert.equal(h.hand.length, 3); assert.equal(h.deck.length, 14); assert.equal(h.trash.length, 0);
+  const g = go("探検家の先導"); assert.equal(g.hand.length, 2); assert.equal(g.trash.length, 4); assert.equal(g.deck.length, 11);
+});
+
+test("ハッサク（人）: 1〜3枚", () => {
+  const b = board(["メガガルーラex"], ["ドロンチ"], { deck: { you: DECK } }); b.win.applyTrainer("ハッサク", "you");
+  assert.deepEqual([b.S.pending.min, b.S.pending.max], [1, 3]);
+});
+
+test("きゃくよせ: バトル場にいるときだけ使える", () => {
+  const st = (you, i) => { const b = board(you, ["ドロンチ"], { deck: { you: DECK } }); const p = i < 0 ? b.S.you.active : b.S.you.bench[i]; return b.win.abilityMoveState(b.S, "you", p, i < 0 ? "active" : "bench"); };
+  assert.equal(st(["シャリタツ", "ドロンチ"], -1).ok, true);
+  assert.equal(st(["ドロンチ", "シャリタツ"], 0).ok, false);
+  const b = board(["シャリタツ"], ["ドロンチ"], { deck: { you: DECK }, ...autoYou });
+  assert.ok(b.win.applyMove(b.S, { type: "useAbility", player: "you", zone: "active", idx: 0, auto: true }).ok); b.drain();
+  assert.equal(b.S.you.hand.length, 1);
+});
+
+test("メタルメーカー（人）: 選んだ基本鋼を1枚ごとに好きなポケモンへつけ、残りは下へ", () => {
+  const b = board(["メタング", "ドロンチ"], ["ドロンチ"], { deck: { you: DECK } });
+  b.win.applyMove(b.S, { type: "useAbility", player: "you", zone: "active", idx: 0 });
+  const p = b.S.pending, metal = Array.from(p.candidates).filter((c) => !c.disabled);
+  assert.equal(p.candidates.length, 4);
+  assert.equal(metal.length, 1 + (DECK.slice(-4)[0] === "基本鋼エネルギー" ? 1 : 0));
+  b.win.completePending(metal.map((c) => c.value));
+  for (let i = 0; i < metal.length; i++) b.win.completePending([b.S.pending.candidates[i % 2].value]);
+  assert.equal(b.S.pending, null);
+  assert.equal(energyTotal(b.S.you), metal.length);
+  assert.equal(b.S.you.deck.length, DECK.length - metal.length);
+  assert.ok(Array.from(b.S.you.deck.slice(0, 4 - metal.length)).every((c) => DECK.slice(-4).includes(c.name)));
+});
+
+test("ワザのダメージの表示は、カードの印刷と同じ形（基本ダメージが無ければ「n×」、あれば「n+」）", () => {
+  const b = board(["ドロンチ"], ["ドロンチ"]);
+  for (const [p, n, want] of [["メガレックウザex", "ストームエメラルダ", "50×"], ["ソウブレイズex", "しんえんほむら", "30+"], ["メタグロス", "メタリックハンマー", "150+"],
+    ["ロケット団のドンカラス", "ロケットフェザー", "60×"], ["ロケット団のニューラ", "ねくびをかく", "20×"], ["フーディン", "ハンドパワー", ""]])
+    assert.equal(b.win.attackDamageShort(b.win.pk(p).attacks.find((a) => a.n === n)), want, n);
+});
~~~~

### `card-db/test/extension-2a-counts.test.mjs`

~~~~diff
diff --git a/card-db/test/extension-2a-counts.test.mjs b/card-db/test/extension-2a-counts.test.mjs
new file mode 100644
index 0000000..ccdc518
--- /dev/null
+++ b/card-db/test/extension-2a-counts.test.mjs
@@ -0,0 +1,80 @@
+// エンジン拡張 第2弾 2a: 数え方（count）。盤面から数える関数 catalogCount と、検証器の照合。
+import { test } from "node:test";
+import assert from "node:assert/strict";
+import { board } from "./helpers/extension-catalog.mjs";
+import * as V from "../src/validator.mjs";
+
+const setup = () => board(
+  [{ n: "メガガルーラex", e: ["grass", "fire", "fire"], dmg: 30 }, { n: "ドロンチ", e: ["fire"], dmg: 20 }, "シロナのガブリアスex"],
+  [{ n: "ドロンチ", e: ["water"], dmg: 50 }, { n: "メガガルーラex", dmg: 10 }],
+  { prizes: { you: 4, cpu: 1 }, hand: { you: ["基本炎エネルギー", "ドロンチ"], cpu: ["基本炎エネルギー", "ドロンチ", "ドロンチ"] },
+    trash: { you: ["基本炎エネルギー", "ドロンチ"], cpu: ["基本草エネルギー"] } });
+
+test("検証器とエンジンが扱う数え方の種類は同じ", () => {
+  assert.deepEqual(Array.from(board(["ドロンチ"], ["ドロンチ"]).win.CAT_COUNT_KINDS).sort(), [...V.COUNT_KINDS].sort());
+});
+
+test("盤面から数える", () => {
+  const b = setup();
+  const opts = { source: b.S.you.active, defender: b.S.cpu.active, target: b.S.cpu.bench[0], vars: { n: 3 } };
+  const c = (spec, actor = "you") => b.win.catalogCount(b.S, actor, spec, opts);
+  const cases = [
+    [{ kind: "prizesTaken", side: "self" }, 2], [{ kind: "prizesTaken", side: "opponent" }, 5],
+    [{ kind: "cardsInZone", side: "self", zone: "hand" }, 2], [{ kind: "cardsInZone", side: "opponent", zone: "hand" }, 3],
+    [{ kind: "cardsInZone", side: "self", zone: "hand", excludeThisCard: true }, 1],
+    [{ kind: "cardsInZone", side: "self", zone: "discard", filter: { category: "energy" } }, 1],
+    [{ kind: "cardsInZone", side: "both", zone: "discard" }, 3],
+    [{ kind: "pokemonInZone", side: "self", zone: "field" }, 3], [{ kind: "pokemonInZone", side: "opponent", zone: "bench" }, 1],
+    [{ kind: "pokemonInZone", side: "self", zone: "field", filter: { nameIncludes: "シロナの" } }, 1],
+    [{ kind: "damageCounters", on: "source" }, 3], [{ kind: "damageCounters", on: "defender" }, 5], [{ kind: "damageCounters", on: "target" }, 1],
+    [{ kind: "damageCounters", side: "self", zone: "field" }, 5], [{ kind: "damageCounters", side: "self", zone: "bench" }, 2],
+    [{ kind: "attachedEnergy", on: "source" }, 3], [{ kind: "attachedEnergy", on: "source", types: ["fire"] }, 2],
+    [{ kind: "attachedEnergy", side: "self", zone: "field", types: ["fire"] }, 3], [{ kind: "attachedEnergy", side: "both", zone: "active" }, 4],
+    [{ kind: "attachedEnergyOnActive", side: "both" }, 4],
+    [{ kind: "variable", ref: "n" }, 3],
+    [{ kind: "perCount", base: 5, per: 2, of: { kind: "cardsInZone", side: "opponent", zone: "hand" } }, 11],
+  ];
+  for (const [spec, want] of cases) {
+    assert.equal(c(spec), want, JSON.stringify(spec));
+    assert.deepEqual(V.validateCountSpec(spec).errors, [], JSON.stringify(spec));
+  }
+});
+
+test("side は効果を使う側から見る（CPUが使うとき）", () => {
+  const b = setup();
+  assert.equal(b.win.catalogCount(b.S, "cpu", { kind: "prizesTaken", side: "self" }), 5);
+  assert.equal(b.win.catalogCount(b.S, "cpu", { kind: "cardsInZone", side: "opponent", zone: "hand" }), 2);
+});
+
+test("相手の手札は、CPUの view からも枚数だけ数えられる", () => {
+  const b = setup();
+  assert.equal(b.win.catalogCount(b.win.projectView(b.S, "you"), "you", { kind: "cardsInZone", side: "opponent", zone: "hand" }), 3);
+});
+
+test("にげるコストは、変わった後の値で数える（裁定は未確認の仮実装）", () => {
+  const b = board(["ドロンチ"], ["メガガルーラex"]);
+  const n = () => b.win.catalogCount(b.S, "you", { kind: "retreatCost", on: "defender" });
+  const base = b.win.catalogRetreatCost(b.S, "cpu", b.S.cpu.active);
+  assert.ok(base >= 2);
+  assert.equal(n(), base);
+  b.S.cpu.active.tool = { name: "ふうせん", kind: "trainer" };
+  assert.equal(n(), b.win.catalogRetreatCost(b.S, "cpu", b.S.cpu.active));
+  assert.ok(n() < base);
+});
+
+test("知らない数え方は検証器がエラーにし、エンジンは0と数える", () => {
+  const b = setup();
+  assert.equal(b.win.catalogCount(b.S, "you", { kind: "mystery" }), 0);
+  assert.ok(V.validateCountSpec({ kind: "mystery" }).errors.length);
+});
+
+test("検証器: 書き間違いをエラーにする", () => {
+  const bad = [
+    { kind: "cardsInZone", side: "opponent", zone: "hand", filter: { category: "energy" } }, // 相手の手札の中身
+    { kind: "cardsInZone", side: "self", zone: "deck" }, { kind: "prizesTaken" }, { kind: "retreatCost" },
+    { kind: "damageCounters", on: "source", side: "self" }, { kind: "pokemonInZone", on: "source" },
+    { kind: "prizesTaken", side: "self", zone: "bench" }, { kind: "pokemonInZone", side: "self", zone: "bench", types: ["fire"] },
+    { kind: "perCount", per: 0, of: { kind: "prizesTaken", side: "self" } }, { kind: "perCount", per: 1, of: { kind: "fixed", value: 1 } },
+  ];
+  for (const s of bad) assert.ok(V.validateCountSpec(s).errors.length > 0, JSON.stringify(s));
+});
~~~~

### `card-db/test/extension-2a-cpu-estimate.test.mjs`

~~~~diff
diff --git a/card-db/test/extension-2a-cpu-estimate.test.mjs b/card-db/test/extension-2a-cpu-estimate.test.mjs
new file mode 100644
index 0000000..42d46fc
--- /dev/null
+++ b/card-db/test/extension-2a-cpu-estimate.test.mjs
@@ -0,0 +1,34 @@
+// エンジン拡張 第2弾 2a: CPUの打点見積もり（cpuEstDamage）。ワザの手順を読む一般の見積もり。
+import { test } from "node:test";
+import assert from "node:assert/strict";
+import { board } from "./helpers/extension-catalog.mjs";
+
+const E = (t, n) => Array(n).fill(t);
+
+test("きょくらいごう: 差し替える前の式（基本エネルギーを、きぜつに足りる枚数だけ）と同じ値", () => {
+  for (const opp of ["メガガルーラex", "ドロンチ", "シロナのガブリアスex", "リザードンex"].filter((n) => board(["ドロンチ"], ["ドロンチ"]).win.CATALOG_DEF_BY_NAME[n])) {
+    for (const dmg of [0, 70, 130]) for (const own of [0, 1, 3]) for (const bench of [0, 2, 4]) {
+      const b = board([{ n: "タケルライコex", e: [...E("lightning", own), "ミストエネルギー"] }, { n: "ドロンチ", e: E("fighting", bench) }], [{ n: opp, dmg }]);
+      const p = b.S.cpu.active, remain = p.hp - p.dmg, weak = b.win.pk(opp).weak === "dragon" ? 2 : 1;
+      let want = 70 * Math.min(Math.max(0, Math.ceil(remain / (70 * weak))), own + bench);
+      if (want) want = want * weak;
+      assert.equal(b.est("きょくらいごう"), want, `${opp} dmg${dmg} 自${own} ベンチ${bench}`);
+    }
+  }
+});
+
+test("インフェルノX: 炎エネルギーだけを90ずつ数える（差し替える前は0と見積もっていた）", () => {
+  const est = (e, bench = [], dmg = 0) => board([{ n: "メガリザードンXex", e }, { n: "ドロンチ", e: bench }], [{ n: "メガガルーラex", dmg }]).est("インフェルノX");
+  assert.equal(est(["fire", "fire", "water"]), 180);
+  assert.equal(est(["fire", "fire"], ["fire", "grass"]), 270);
+  const b = board([{ n: "メガリザードンXex", e: E("fire", 6) }], [{ n: "メガガルーラex", dmg: 200 }]);
+  const need = Math.ceil((b.S.cpu.active.hp - 200) / 90);
+  assert.equal(b.est("インフェルノX"), 90 * need, "きぜつに足りる分だけ");
+});
+
+test("見積もりは盤面を変えない", () => {
+  const b = board([{ n: "タケルライコex", e: E("lightning", 3) }], ["メガガルーラex"]);
+  const before = JSON.stringify(b.S);
+  b.est("きょくらいごう");
+  assert.equal(JSON.stringify(b.S), before);
+});
~~~~

### `card-db/test/extension-2a-look-at-deck.test.mjs`

~~~~diff
diff --git a/card-db/test/extension-2a-look-at-deck.test.mjs b/card-db/test/extension-2a-look-at-deck.test.mjs
new file mode 100644
index 0000000..e899365
--- /dev/null
+++ b/card-db/test/extension-2a-look-at-deck.test.mjs
@@ -0,0 +1,107 @@
+// エンジン拡張 第2弾 2a: 山札の上から見て選ぶ（lookAtDeck）。
+// 山札・手札・トラッシュ・場のエネルギーの合計枚数が変わらないこと、残りの行き先、選べないカードの扱い。
+import { test } from "node:test";
+import assert from "node:assert/strict";
+import { board } from "./helpers/extension-catalog.mjs";
+import { validateEffectProgram } from "../src/validator.mjs";
+
+const SUPPORTER = { category: "trainer", subCategory: "サポート" };
+const look = (pick, remainder, extra = {}) => ({ schemaVersion: 1, steps: [
+  { op: "lookAtDeck", count: { kind: "fixed", value: 4 }, pick, remainder, selectionRequirement: "mandatoryIfCandidates", skipIfNoCandidates: false, ...extra }] });
+// 山札は配列の末尾が上。上から ドロンチ・ハイダイ・基本炎エネルギー・ジャッジマン、その下に基本草エネルギー5枚
+const DECK = [...Array(5).fill("基本草エネルギー"), "ジャッジマン", "基本炎エネルギー", "ハイダイ", "ドロンチ"];
+const TOP = DECK.slice(-4).sort();
+const names = (a) => Array.from(a, (c) => c.name);
+
+function run(program, { deck = DECK, auto = false, choose } = {}) {
+  assert.deepEqual(validateEffectProgram(program).errors, []);
+  const b = board(["メガガルーラex", "ドロンチ"], ["ドロンチ"], { deck: { you: deck }, auto: { you: auto } });
+  const you = b.S.you, total = () => you.deck.length + you.hand.length + you.trash.length + [you.active, ...you.bench].reduce((n, p) => n + p.energies.length, 0);
+  const before = total();
+  b.win.catalogRunProgram({ actorKey: "you", actionId: "test#a1", actionName: "テスト", sourcePoke: you.active }, program.steps, () => {});
+  const pending = b.S.pending;
+  let seen = null;
+  if (pending) {
+    seen = Array.from(pending.candidates, (c) => ({ name: c.label, disabled: !!c.disabled }));
+    const picks = (choose || []).map((n) => pending.candidates.find((c) => c.label === n).value);
+    b.win.completePending(picks);
+  }
+  b.drain();
+  assert.equal(total(), before, "枚数の合計");
+  return { b, you, seen, pending };
+}
+
+test("見たカードはすべて画面に出て、条件に合わないカードは選べない", () => {
+  const r = run(look({ count: { kind: "upTo", value: 1 }, filter: SUPPORTER, to: "hand", reveal: true }, "shuffleIn"), { choose: ["ハイダイ"] });
+  assert.deepEqual(r.seen.map((c) => c.name).sort(), TOP);
+  assert.deepEqual(r.seen.filter((c) => !c.disabled).map((c) => c.name).sort(), ["ジャッジマン", "ハイダイ"].sort());
+  assert.equal(r.pending.min, 0);
+  assert.deepEqual(names(r.you.hand), ["ハイダイ"]);
+  assert.ok(r.b.log().some((l) => l.includes("手札に加えた：ハイダイ")), "見せたカードの名前が全員のログに出る");
+});
+
+test("条件に合わないカードを渡しても、手札に加わらない", () => {
+  const r = run(look({ count: { kind: "upTo", value: 1 }, filter: SUPPORTER, to: "hand" }, "deckBottom"), { choose: ["ドロンチ"] });
+  assert.equal(r.you.hand.length, 0);
+});
+
+test("選ばない・合うカードが無いときも、残りの処理をする", () => {
+  for (const [filter, label] of [[SUPPORTER, "選ばない"], [{ category: "pokemon", isPokemonEx: true }, "合うカードが無い"]]) {
+    const r = run(look({ count: { kind: "upTo", value: 1 }, filter, to: "hand" }, "discard"));
+    assert.ok(r.pending, label + ": 見たカードを確かめる画面が出る");
+    assert.deepEqual(names(r.you.trash).sort(), TOP, label);
+    assert.equal(r.you.deck.length, 5, label);
+  }
+});
+
+test("shuffleToBottom: 残りだけが山札の下に入る", () => {
+  const r = run(look({ count: { kind: "fixed", value: 1 }, to: "hand" }, "shuffleToBottom"), { choose: ["ドロンチ"] });
+  assert.deepEqual(names(r.you.deck.slice(0, 3)).sort(), ["ジャッジマン", "ハイダイ", "基本炎エネルギー"].sort());
+  assert.deepEqual(names(r.you.deck.slice(3)), Array(5).fill("基本草エネルギー"));
+});
+
+test("shuffleIn: 山札全体を切る（残りが上に残ったままにならない）", () => {
+  const deck = [...Array(30).fill("基本草エネルギー"), "ジャッジマン", "基本炎エネルギー", "ハイダイ", "ドロンチ"];
+  const r = run(look({ count: { kind: "upTo", value: 1 }, to: "hand" }, "shuffleIn"), { deck });
+  assert.notDeepEqual(names(r.you.deck), deck);
+  assert.deepEqual(names(r.you.deck).sort(), deck.slice().sort());
+});
+
+test("bind だけなら山札に置いたまま束縛し、続く手順でつけられる", () => {
+  const p = look({ count: { kind: "upTo", value: 1 }, filter: { category: "energy", subCategory: "基本エネルギー" }, bind: "picked" }, "shuffleToBottom");
+  p.steps.push({ op: "forEach", items: "$picked", bind: "e", steps: [{ op: "attachEnergy", cards: ["$e"], toPokemon: "$self" }] });
+  const r = run(p, { choose: ["基本炎エネルギー"] });
+  assert.deepEqual(names(r.you.active.energies), ["基本炎エネルギー"]);
+  assert.equal(r.you.deck.length, 8);
+  assert.deepEqual(names(r.you.deck.slice(3)), Array(5).fill("基本草エネルギー"));
+});
+
+test("min: 「3枚まで。0枚は選べない」", () => {
+  const r = run(look({ count: { kind: "upTo", value: 3 }, min: 1, to: "hand" }, "shuffleIn"), { choose: ["ドロンチ", "ハイダイ"] });
+  assert.equal(r.pending.min, 1);
+  assert.equal(r.pending.max, 3);
+  assert.equal(r.you.hand.length, 2);
+});
+
+test("山札が足りない・無いとき", () => {
+  const two = run(look({ count: { kind: "fixed", value: 2 }, to: "hand" }, "discard"), { deck: ["ドロンチ", "ハイダイ"], choose: ["ドロンチ", "ハイダイ"] });
+  assert.equal(two.you.hand.length, 2);
+  const one = run(look({ count: { kind: "fixed", value: 2 }, to: "hand" }, "discard"), { deck: ["ドロンチ"], choose: ["ドロンチ"] });
+  assert.equal(one.pending.min, 1);
+  assert.equal(run(look({ count: { kind: "fixed", value: 2 }, to: "hand" }, "discard"), { deck: [] }).pending, null);
+});
+
+test("自動側も条件に合うカードだけを選ぶ。山札が2枚以下になるなら、選ばなくてよいカードは取らない", () => {
+  const r = run(look({ count: { kind: "any" }, filter: SUPPORTER, to: "hand", reveal: true }, "shuffleIn"), { auto: true });
+  assert.deepEqual(names(r.you.hand).sort(), ["ジャッジマン", "ハイダイ"].sort());
+  const thin = run(look({ count: { kind: "any" }, filter: SUPPORTER, to: "hand" }, "shuffleIn"), { auto: true, deck: ["ジャッジマン", "ハイダイ"] });
+  assert.equal(thin.you.hand.length, 0);
+});
+
+test("検証器: pick の書き間違いをエラーにする", () => {
+  for (const [pick, rem] of [
+    [{ count: { kind: "fixed", value: 1 } }, "shuffleIn"], [{ count: { kind: "fixed", value: 1 }, to: "bench" }, "shuffleIn"],
+    [{ count: { kind: "fixed", value: 1 }, to: "hand", filter: { noSuchKey: 1 } }, "shuffleIn"], [{ count: { kind: "upTo", value: 3 }, min: 0, to: "hand" }, "shuffleIn"],
+    [{ count: { kind: "fixed", value: 1 }, to: "hand", revael: true }, "shuffleIn"], [{ count: { kind: "fixed", value: 1 }, to: "hand" }, "trash"],
+  ]) assert.equal(validateEffectProgram(look(pick, rem)).ok, false, JSON.stringify(pick) + rem);
+});
~~~~

### `card-db/test/extension-2a-rayquaza.test.mjs`

~~~~diff
diff --git a/card-db/test/extension-2a-rayquaza.test.mjs b/card-db/test/extension-2a-rayquaza.test.mjs
new file mode 100644
index 0000000..56a6ffc
--- /dev/null
+++ b/card-db/test/extension-2a-rayquaza.test.mjs
@@ -0,0 +1,78 @@
+// エンジン拡張 第2弾 2a: メガレックウザexのデッキの行動（seed の宣言をエンジンで動かす）
+import { test } from "node:test";
+import assert from "node:assert/strict";
+import { board } from "./helpers/extension-catalog.mjs";
+
+const names = (a) => Array.from(a, (c) => c.name);
+const DECK = [...Array(6).fill("ドロンチ"), "ハイダイ", "基本雷エネルギー", "ジャッジマン", "基本炎エネルギー"];
+const E = (t, n) => Array(n).fill(t);
+
+function playRayquaza(auto) {
+  const b = board(["メガガルーラex"], ["ドロンチ"], { hand: { you: ["メガレックウザex"] }, deck: { you: DECK }, auto: { you: auto } });
+  const r = b.win.applyMove(b.S, { type: "playBasic", player: "you", handIndex: 0, cardName: "メガレックウザex", auto });
+  assert.ok(r.ok, r.reason);
+  if (auto) b.drain();
+  return b;
+}
+
+test("ストームエメラルダ: 場全体の炎と雷×50。見積もりも同じ", () => {
+  const b = board([{ n: "メガレックウザex", e: ["fire", "lightning", "water"] }, { n: "ドロンチ", e: E("fire", 2) }], ["メガガルーラex"]);
+  const n = b.win.pk("メガレックウザex").attacks[0].n;
+  assert.equal(b.dmg(n), 200);
+  assert.equal(b.est(n), 200);
+});
+
+test("ブレイズバースト: 130＋相手がとったサイド×50", () => {
+  const b = board(["レシラムex"], ["メガガルーラex"], { prizes: { you: 6, cpu: 4 } });
+  const a = b.win.pk("レシラムex").attacks.find((x) => x.dmg === 130);
+  assert.equal(b.dmg(a.n), 230);
+});
+
+test("はしゃのほうこう（人）: 使うと決めてから山札を見て、基本エネルギーだけを選んでつける", () => {
+  const b = playRayquaza(false), ray = b.S.you.bench[0];
+  assert.match(b.S.pending.catalogLabel, /使いますか/);
+  b.win.completePending(["__use__"]);
+  const p = b.S.pending;
+  assert.equal(p.candidates.length, 4);
+  assert.deepEqual(Array.from(p.candidates).filter((c) => !c.disabled).map((c) => c.label).sort(), ["基本炎エネルギー", "基本雷エネルギー"].sort());
+  b.win.completePending([p.candidates.find((c) => c.label === "基本炎エネルギー").value]);
+  assert.deepEqual(names(ray.energies), ["基本炎エネルギー"]);
+  assert.equal(b.S.you.deck.length, DECK.length - 1);
+  assert.deepEqual(names(b.S.you.deck.slice(3)), E("ドロンチ", 6));
+});
+
+test("はしゃのほうこう（人）: 使わないなら山札は動かない", () => {
+  const b = playRayquaza(false);
+  b.win.completePending(["__decline__"]);
+  assert.equal(b.S.pending, null);
+  assert.deepEqual(names(b.S.you.deck), DECK);
+});
+
+test("はしゃのほうこう（自動）: 基本エネルギー1枚をつける", () => {
+  assert.equal(playRayquaza(true).S.you.bench[0].energies.length, 1);
+});
+
+test("マツバの確信: 手札1枚をトラッシュし、相手のベンチの数ぶん引く", () => {
+  const b = board(["メガガルーラex"], ["ドロンチ", "ドロンチ", "ドロンチ"], { hand: { you: ["ドロンチ", "ドロンチ"] }, auto: { you: true } });
+  b.win.applyTrainer("マツバの確信", "you"); b.drain();
+  assert.equal(b.S.you.hand.length, 3);
+  assert.equal(b.S.you.trash.length, 1);
+});
+
+test("ぼうけんのランタン: 基本炎と基本雷を1枚ずつ手札に加える", () => {
+  const b = board(["メガガルーラex"], ["ドロンチ"], { deck: { you: DECK }, auto: { you: true } });
+  b.win.applyTrainer("ぼうけんのランタン", "you"); b.drain();
+  assert.deepEqual(names(b.S.you.hand).sort(), ["基本炎エネルギー", "基本雷エネルギー"].sort());
+});
+
+test("こんじきのほのお: 手札の基本炎とベンチの「ヒビキの」が要る。2枚までつける", () => {
+  const mk = (hand, bench) => board(["ヒビキのホウオウex", ...bench], ["ドロンチ"], { hand: { you: hand }, auto: { you: true } });
+  const ok = (b) => b.win.abilityMoveState(b.S, "you", b.S.you.active, "active").ok;
+  assert.equal(ok(mk([], ["ヒビキのホウオウex"])), false);
+  assert.equal(ok(mk(["基本炎エネルギー"], ["ドロンチ"])), false);
+  const b = mk(E("基本炎エネルギー", 3), ["ヒビキのホウオウex"]);
+  assert.equal(ok(b), true);
+  b.win.applyMove(b.S, { type: "useAbility", player: "you", zone: "active", idx: 0, auto: true }); b.drain();
+  assert.equal(b.S.you.bench[0].energies.length, 2);
+  assert.equal(ok(b), false, "1回だけ");
+});
~~~~

### `card-db/test/meta-alakazam.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-alakazam.test.mjs b/card-db/test/meta-alakazam.test.mjs
index 33b94a9..f68bfa2 100644
--- a/card-db/test/meta-alakazam.test.mjs
+++ b/card-db/test/meta-alakazam.test.mjs
@@ -40,7 +40,7 @@ test("ケーシィはSV8a版（HP40・テレポーター）で、特性は未実
   assert.deepEqual(act("abra#a2").costs[0].energy.types, ["psychic"]);
 });
 
-test("ユンゲラー／フーディンのサイコドローは進化時誘発で2枚／3枚ドロー、ハンドパワーは未実装", () => {
+test("ユンゲラー／フーディンのサイコドローは進化時誘発で2枚／3枚ドロー、ハンドパワーは手札×2個のダメカン", () => {
   assert.equal(def("kadabra").hp, 80);
   assert.equal(def("kadabra").evolvesFrom, "ケーシィ");
   assert.equal(act("kadabra#a1").trigger.type, "on_evolve");
@@ -56,8 +56,7 @@ test("ユンゲラー／フーディンのサイコドローは進化時誘発
   const hand = act("alakazam#a2");
   assert.equal(hand.damage.base, 0); // ダメージ表記なし（ダメカン効果）
   assert.deepEqual(hand.costs[0].energy.types, ["psychic"]);
-  assert.equal(hand.effectProgram, null);
-  assert.ok(hand.sourceNote.includes("未実装"));
+  assert.equal(hand.effectProgram.steps[1].steps[0].count.kind, "perCount"); // 第2弾 2a で宣言
 });
 
 test("ムチュールはコストなしで基本超エネルギーを2枚までベンチ1匹へ、メガアブソルZexはたね・サイド3", () => {
~~~~

### `card-db/test/meta-archaludon.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-archaludon.test.mjs b/card-db/test/meta-archaludon.test.mjs
index 9d8c125..f77d529 100644
--- a/card-db/test/meta-archaludon.test.mjs
+++ b/card-db/test/meta-archaludon.test.mjs
@@ -99,15 +99,16 @@ test("AST宣言5件（ぶちかます／ごうきんビルド／メタルディ
     ["chooseTarget", "switchActive"]);
 });
 
-test("placeholder2件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["duraludon#a2", "fan-rotom#a1"]) {
+test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
+  for (const id of ["fan-rotom#a1"]) {
     const a = act(id);
     assert.equal(a.effectProgram, null, id);
     assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
     assert.ok(a.sourceNote.includes("拡張案"), id);
   }
-  // レイジングハンマーは基本80のみ記録（ダメカン数×10は未実装で過小）。
+  // レイジングハンマーは基本80＋ダメカンの数×10（第2弾 2a で宣言）。
   assert.equal(act("duraludon#a2").damage.base, 80);
+  assert.equal(act("duraludon#a2").damage.formula.per, 10);
   assert.deepEqual(act("duraludon#a2").costs[0].energy.types, ["metal", "metal", "colorless"]);
   // ファンコールの同名制限は usageLimit（abilityName）で記録する。
   assert.deepEqual(act("fan-rotom#a1").usageLimit, { max: 1, period: "turn", scope: "abilityName" });
~~~~

### `card-db/test/meta-banette.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-banette.test.mjs b/card-db/test/meta-banette.test.mjs
index c47075e..9b9d043 100644
--- a/card-db/test/meta-banette.test.mjs
+++ b/card-db/test/meta-banette.test.mjs
@@ -131,7 +131,7 @@ test("AST宣言5件（ひっそりのせる／ぶらさがる／にんぎょう
   assert.ok(gwynn.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
 });
 
-test("placeholder4件（まっちゃスピン／たましいエンド／むねんのイカリ／探検家の先導）は effectProgram null で未実装・拡張案を明記する", () => {
+test("placeholder3件（まっちゃスピン／たましいエンド／むねんのイカリ）は effectProgram null で未実装・拡張案を明記する", () => {
   const rows = [
     ["sinistcha#a2", 0, ["colorless"]],
     ["spiritomb#a1", 0, ["psychic"]],
@@ -148,9 +148,7 @@ test("placeholder4件（まっちゃスピン／たましいエンド／むね
     assert.deepEqual(a.costs[0].energy.types, types, id);
   }
   const guidance = act("explorers-guidance#a1");
-  assert.equal(guidance.effectProgram, null);
-  assert.ok(guidance.sourceNote.includes("未実装（placeholder）"));
-  assert.ok(guidance.sourceNote.includes("拡張案"));
+  assert.equal(guidance.effectProgram.steps[0].remainder, "discard"); // 第2弾 2a で宣言
 });
 
 test("代表リスト60枚・ACE SPEC1枚で、カード名がすべて定義に解決する", () => {
~~~~

### `card-db/test/meta-ceruledge.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-ceruledge.test.mjs b/card-db/test/meta-ceruledge.test.mjs
index cac88a0..0037d7a 100644
--- a/card-db/test/meta-ceruledge.test.mjs
+++ b/card-db/test/meta-ceruledge.test.mjs
@@ -79,16 +79,14 @@ test("AST宣言2件（おにび／ゼイユ）", () => {
   assert.ok(carmine.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
 });
 
-test("placeholder2件（しんえんほむら／アメジストレイジ）は effectProgram null で未実装・理由を明記する", () => {
+test("しんえんほむら（第2弾 2a）とアメジストレイジ（第1弾）の宣言", () => {
   const flame = act("ceruledge-ex#a1");
   assert.equal(flame.kind, "attack");
   assert.equal(flame.name, "しんえんほむら");
   assert.deepEqual(flame.costs[0].energy.types, ["fire"]);
   assert.equal(flame.damage.base, 30);
-  assert.equal(flame.damage.formula, null);
-  assert.equal(flame.effectProgram, null);
+  assert.deepEqual(flame.damage.formula, { op: "addPerCount", per: 20, count: { kind: "cardsInZone", side: "self", zone: "discard", filter: { category: "energy" } } });
   assert.ok(flame.officialText.includes("トラッシュにあるエネルギーの枚数×20"));
-  assert.ok(flame.sourceNote.includes("未実装（placeholder）"));
   assert.ok(flame.sourceNote.includes("DAMAGE_COUNT_KINDS"));
 
   const rage = act("ceruledge-ex#a2");
~~~~

### `card-db/test/meta-crustle.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-crustle.test.mjs b/card-db/test/meta-crustle.test.mjs
index 152c115..836c043 100644
--- a/card-db/test/meta-crustle.test.mjs
+++ b/card-db/test/meta-crustle.test.mjs
@@ -81,13 +81,13 @@ test("オーガポンex（いしずえのめん）: 闘・HP210・テラスタ
   assert.equal(act("ogerpon-cornerstone-mask-ex#a2").damage.ignoreEffectsOnDefender, true);
 });
 
-test("トレーナーズ: ビワのみAST化、他は未実装placeholderか継続宣言", () => {
+test("トレーナーズ: ビワ（とおいしいおむすび、ポケギア3.0）をAST化、他は未実装placeholderか継続宣言", () => {
   const erika = act("erika#a1").effectProgram.steps;
   assert.equal(erika[0].op, "chooseCards");
   assert.equal(erika[0].from.owner, "opponent");
   assert.equal(erika[0].filter.subCategory, "グッズ");
   assert.equal(erika[1].op, "discard");
-  for (const id of ["jumbo-ice-cream#a1", "tasty-rice-ball#a1", "pokegear-3-0#a1",
+  for (const id of ["jumbo-ice-cream#a1",
                     "xerosics-machinations#a1", "lumiose-city#a1", "prism-tower#a1"]) {
     assert.equal(act(id).effectProgram, null, id);
     assert.ok(act(id).sourceNote.includes("未実装"), id);
~~~~

### `card-db/test/meta-cynthia-garchomp.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-cynthia-garchomp.test.mjs b/card-db/test/meta-cynthia-garchomp.test.mjs
index 40d86b2..f74f9fb 100644
--- a/card-db/test/meta-cynthia-garchomp.test.mjs
+++ b/card-db/test/meta-cynthia-garchomp.test.mjs
@@ -117,8 +117,8 @@ test("AST宣言3件（おうじゃのよびごえ／リューノスライス／
   assert.ok(weight.sourceNote.includes("過大"));
 });
 
-test("placeholder3件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["cynthias-garchomp-ex#a1", "cynthias-spiritomb#a1", "forest-of-vitality#a1"]) {
+test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
+  for (const id of ["forest-of-vitality#a1"]) {
     const a = act(id);
     assert.equal(a.effectProgram, null, id);
     assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
@@ -128,7 +128,7 @@ test("placeholder3件は effectProgram null で未実装・拡張案を明記す
   assert.equal(act("cynthias-gible#a1").damage.base, 20);
   assert.equal(act("cynthias-gible#a1").damage.ignoreWeaknessResistance, undefined);
   assert.equal(act("cynthias-gible#a1").damage.ignoreResistance, true); // 第1弾で宣言
-  // スクリューダイブは基本ダメージのみ。リューノバスターは第1弾でエネルギーの全量トラッシュを宣言。
+  // スクリューダイブの「6枚になるように引く」は第2弾 2a で宣言。リューノバスターは第1弾でエネルギーの全量トラッシュを宣言。
   assert.equal(act("cynthias-garchomp-ex#a1").damage.base, 100);
   assert.deepEqual(act("cynthias-garchomp-ex#a2").costs,
     [{ kind: "energy", energy: { count: 2, types: ["fighting", "fighting"] } }]);
@@ -136,6 +136,7 @@ test("placeholder3件は effectProgram null で未実装・拡張案を明記す
   assert.equal(act("cynthias-garchomp-ex#a2").effectProgram.steps[0].count.kind, "all");
   // レイジングカースは変動ダメージのため base 0。
   assert.equal(act("cynthias-spiritomb#a1").damage.base, 0);
+  assert.equal(act("cynthias-spiritomb#a1").damage.ignoreWeakness, true);
   assert.ok(act("cynthias-spiritomb#a1").officialText.includes("弱点を計算しない"));
   // 活力の森は草ポケモン限定。
   assert.ok(act("forest-of-vitality#a1").officialText.includes("草ポケモン全員"));
~~~~

### `card-db/test/meta-ethan-typhlosion.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-ethan-typhlosion.test.mjs b/card-db/test/meta-ethan-typhlosion.test.mjs
index 88236a3..30d5080 100644
--- a/card-db/test/meta-ethan-typhlosion.test.mjs
+++ b/card-db/test/meta-ethan-typhlosion.test.mjs
@@ -74,13 +74,11 @@ test("ビクトリーエールは継続効果で宣言済み（炎タイプの
   assert.ok(a.sourceNote.includes("未接続"));
 });
 
-test("バディブラストととりかえチケットはplaceholderとして明示される", () => {
+test("バディブラスト（第2弾 2a で宣言）と、placeholder のとりかえチケット", () => {
   const blast = act("ethans-typhlosion#a1");
   assert.equal(blast.damage.base, 40);
-  assert.equal(blast.damage.formula, null);
-  assert.equal(blast.effectProgram, null);
+  assert.deepEqual(blast.damage.formula.count.filter, { name: "ヒビキの冒険" });
   assert.ok(blast.officialText.includes("ヒビキの冒険"));
-  assert.ok(blast.sourceNote.includes("未実装"));
   assert.ok(blast.sourceNote.includes("cardsInZone"));
   const ticket = act("redeemable-ticket#a1");
   assert.equal(def("redeemable-ticket").subCategory, "グッズ");
~~~~

### `card-db/test/meta-gardevoir.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-gardevoir.test.mjs b/card-db/test/meta-gardevoir.test.mjs
index b655398..01db872 100644
--- a/card-db/test/meta-gardevoir.test.mjs
+++ b/card-db/test/meta-gardevoir.test.mjs
@@ -103,14 +103,10 @@ test("AST宣言6件（もってくる／ずつき／コールサイン／サイ
   assert.deepEqual(az.effectProgram.steps[3].steps[0].count, { kind: "fixed", value: 8 });
 });
 
-test("placeholder1件（メガシンフォニア）は effectProgram null で未実装・拡張案を明記する", () => {
+test("メガシンフォニアは場全体の超エネルギー×50（第2弾 2a で宣言）", () => {
   const a = act("mega-gardevoir-ex#a2");
-  assert.equal(a.effectProgram, null);
-  assert.ok(a.sourceNote.includes("未実装（placeholder）"));
-  assert.ok(a.sourceNote.includes("拡張案"));
-  // 超エネルギーの数を数える count 種別が無いため0ダメージで記録（過小）。
   assert.equal(a.damage.base, 0);
-  assert.equal(a.damage.formula, null);
+  assert.deepEqual(a.damage.formula, { op: "addPerCount", per: 50, count: { kind: "attachedEnergy", side: "self", zone: "field", types: ["psychic"] } });
   assert.deepEqual(a.costs[0].energy.types, ["psychic"]);
 });
 
~~~~

### `card-db/test/meta-greninja.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-greninja.test.mjs b/card-db/test/meta-greninja.test.mjs
index 489df6f..4fa85e6 100644
--- a/card-db/test/meta-greninja.test.mjs
+++ b/card-db/test/meta-greninja.test.mjs
@@ -118,17 +118,17 @@ test("AST宣言9件（もってくる／よびよせのじゅつ／しのびの
       value: { types: ["colorless"], count: 1 } });
 });
 
-test("placeholder4件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["mega-froslass-ex#a1", "grand-tree#a1",
+test("placeholder3件は effectProgram null で未実装・拡張案を明記する", () => {
+  for (const id of ["grand-tree#a1",
                     "ignition-energy#a2", "ignition-energy#a3"]) {
     const a = act(id);
     assert.equal(a.effectProgram, null, id);
     assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
     assert.ok(a.sourceNote.includes("拡張案"), id);
   }
-  // うらみぶしは基本ダメージ0のみ記録（相手の手札の枚数×50は未実装で過小）。
+  // うらみぶしは相手の手札の枚数×50（第2弾 2a で宣言）。
   assert.equal(act("mega-froslass-ex#a1").damage.base, 0);
-  assert.equal(act("mega-froslass-ex#a1").damage.formula, null);
+  assert.equal(act("mega-froslass-ex#a1").damage.formula.per, 50);
   assert.ok(act("mega-froslass-ex#a1").officialText.includes("相手の手札の枚数×50"));
   assert.ok(act("grand-tree#a1").officialText.includes("1進化ポケモン"));
   assert.equal(act("ignition-energy#a3").trigger.type, "turn_end");
~~~~

### `card-db/test/meta-hydrapple.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-hydrapple.test.mjs b/card-db/test/meta-hydrapple.test.mjs
index 1a4ee25..9ef418c 100644
--- a/card-db/test/meta-hydrapple.test.mjs
+++ b/card-db/test/meta-hydrapple.test.mjs
@@ -50,14 +50,12 @@ test("じゅくせいチャージはAST宣言済み（手札の基本草エネ
   assert.ok(a.officialText.includes("基本草エネルギー"));
 });
 
-test("みつあめストームはplaceholder（場の草エネルギー数countの語彙が無い）として明示される", () => {
+test("みつあめストームは場全体の草エネルギー×30（第2弾 2a で宣言）", () => {
   const a = act("hydrapple-ex#a2");
   assert.equal(a.kind, "attack");
   assert.equal(a.damage.base, 30);
-  assert.equal(a.damage.formula, null);
-  assert.equal(a.effectProgram, null);
+  assert.deepEqual(a.damage.formula.count, { kind: "attachedEnergy", side: "self", zone: "field", types: ["grass"] });
   assert.ok(a.officialText.includes("草エネルギーの数×30"));
-  assert.ok(a.sourceNote.includes("未実装"));
   assert.ok(a.sourceNote.includes("attachedEnergyInPlay"));
 });
 
~~~~

### `card-db/test/meta-lucario-z.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-lucario-z.test.mjs b/card-db/test/meta-lucario-z.test.mjs
index 4f25827..655c7f7 100644
--- a/card-db/test/meta-lucario-z.test.mjs
+++ b/card-db/test/meta-lucario-z.test.mjs
@@ -42,8 +42,8 @@ test("メガルカリオZex: 鋼・HP330・サイド3枚、ハドウシーカー
   assert.equal(f.condition.target.filter.isPokemonEx, true);
 });
 
-test("メタング「メタルメーカー」は未実装placeholder、ビームは鋼無無60", () => {
-  assert.equal(act("metang#a1").effectProgram, null);
+test("メタング「メタルメーカー」は山札を見てつける、ビームは鋼無無60", () => {
+  assert.equal(act("metang#a1").effectProgram.steps[0].remainder, "shuffleToBottom"); // 第2弾 2a で宣言
   assert.equal(def("metang").retreatCost, 2);
   assert.equal(act("metang#a2").damage.base, 60);
 });
@@ -55,7 +55,7 @@ test("ダンバル／メタグロス／ゲノセクトex／シェイミの基本
   assert.equal(def("metagross").stage, "stage2");
   assert.equal(def("metagross").retreatCost, 3);
   assert.equal(act("metagross#a1").effectProgram.steps[0].target.selection, "byOpponent");
-  assert.equal(act("metagross#a2").effectProgram, null); // 任意トラッシュ+150は未実装
+  assert.equal(act("metagross#a2").damage.formula.count.kind, "variable"); // 第2弾 2a で宣言
   assert.equal(def("genesect-ex").prizeValue, 2);
   assert.equal(act("genesect-ex#a1").effectProgram.steps[0].filter.isBasicPokemon, false);
   assert.equal(act("genesect-ex#a2").effectProgram, null); // -30軽減は未実装
~~~~

### `card-db/test/meta-mega-chandelure.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-mega-chandelure.test.mjs b/card-db/test/meta-mega-chandelure.test.mjs
index c37c183..c78376a 100644
--- a/card-db/test/meta-mega-chandelure.test.mjs
+++ b/card-db/test/meta-mega-chandelure.test.mjs
@@ -89,16 +89,16 @@ test("じゅばくのほのおとレガシーエネルギー供給は継続効
   assert.deepEqual(provision.continuousEffects[0].modify.value, { types: ["any"], count: 1 });
 });
 
-test("ファントムメイズ・マインドルーラー・レガシーエネルギーサイド減少はplaceholderとして明示される", () => {
+test("ファントムメイズとマインドルーラー（第2弾 2a で宣言）、placeholder のレガシーエネルギーサイド減少", () => {
   const maze = act("mega-chandelure-ex#a2");
   assert.equal(maze.damage.base, 130);
-  assert.equal(maze.damage.formula, null);
-  assert.equal(maze.effectProgram, null);
+  assert.deepEqual(maze.damage.formula.count, { kind: "retreatCost", on: "defender" });
+  assert.ok(maze.sourceNote.includes("未確認"));
   assert.ok(maze.sourceNote.includes("placeholder"));
   assert.ok(maze.sourceNote.includes("retreatCostOfActive"));
   const ruler = act("chandelure#a2");
   assert.equal(ruler.damage.base, 0);
-  assert.equal(ruler.effectProgram, null);
+  assert.deepEqual(ruler.damage.formula.count, { kind: "cardsInZone", side: "opponent", zone: "hand" });
   assert.ok(ruler.sourceNote.includes("cardsInHand"));
   const legacy = act("legacy-energy#a2");
   assert.equal(legacy.effectProgram, null);
~~~~

### `card-db/test/meta-mega-rayquaza.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-mega-rayquaza.test.mjs b/card-db/test/meta-mega-rayquaza.test.mjs
index 3a6ed60..806f609 100644
--- a/card-db/test/meta-mega-rayquaza.test.mjs
+++ b/card-db/test/meta-mega-rayquaza.test.mjs
@@ -104,13 +104,13 @@ test("イニシャライズは継続効果宣言のみで、近似とエンジ
   assert.ok(a.sourceNote.includes("実行されない"));
 });
 
-test("placeholder4件は effectProgram null で未実装・拡張案を明記する", () => {
+test("第2弾 2a で宣言した4件: 効果プログラムがあり、宣言前の記録も残る", () => {
   for (const id of ["mega-rayquaza-ex#a1", "mega-rayquaza-ex#a2",
     "reshiram-ex#a2", "mortys-conviction#a1"]) {
     const a = act(id);
-    assert.equal(a.effectProgram, null, id);
-    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
-    assert.ok(a.sourceNote.includes("拡張案"), id);
+    assert.ok(a.effectProgram, id);
+    assert.ok(a.sourceNote.includes("第2弾 2a"), id);
+    assert.ok(a.sourceNote.includes("以下は宣言前の記録"), id);
   }
   assert.equal(act("mega-rayquaza-ex#a2").damage.base, 0);
   assert.deepEqual(act("mega-rayquaza-ex#a2").costs,
~~~~

### `card-db/test/meta-mega-sharpedo.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-mega-sharpedo.test.mjs b/card-db/test/meta-mega-sharpedo.test.mjs
index a651c5d..e5d7ed8 100644
--- a/card-db/test/meta-mega-sharpedo.test.mjs
+++ b/card-db/test/meta-mega-sharpedo.test.mjs
@@ -59,7 +59,7 @@ test("とつげき・よくばるキバ・なみのりはAST宣言済み", () =>
   assert.ok(surf.effectProgram);
 });
 
-test("ハングリージョーは条件つき+150、きゃくよせはplaceholderとして明示される", () => {
+test("ハングリージョーは条件つき+150、きゃくよせは山札を見てサポートを加える", () => {
   const jaws = act("mega-sharpedo-ex#a2");
   assert.equal(jaws.damage.base, 120);
   assert.equal(jaws.damage.formula.op, "addIfCondition"); // 第1弾で宣言
@@ -67,7 +67,7 @@ test("ハングリージョーは条件つき+150、きゃくよせはplaceholde
   const ability = act("tatsugiri#a1");
   assert.equal(ability.kind, "ability");
   assert.equal(ability.usageLimit.max, 1);
-  assert.equal(ability.effectProgram, null);
+  assert.equal(ability.effectProgram.steps[0].op, "lookAtDeck"); // 第2弾 2a で宣言
   assert.ok(ability.sourceNote.includes("placeholder"));
   assert.ok(ability.sourceNote.includes("lookAtDeck"));
 });
~~~~

### `card-db/test/meta-mega-venusaur.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-mega-venusaur.test.mjs b/card-db/test/meta-mega-venusaur.test.mjs
index a29524a..e070983 100644
--- a/card-db/test/meta-mega-venusaur.test.mjs
+++ b/card-db/test/meta-mega-venusaur.test.mjs
@@ -107,16 +107,16 @@ test("AST宣言11件（しばりつける／ソーラートランス／ジャン
   assert.ok(lana.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
 });
 
-test("placeholder3件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["meganium#a1", "mega-meganium-ex#a1", "bug-catching-set#a1"]) {
+test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
+  for (const id of ["meganium#a1"]) {
     const a = act(id);
     assert.equal(a.effectProgram, null, id);
     assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
     assert.ok(a.sourceNote.includes("拡張案"), id);
   }
-  // ジャイアントブーケは基本ダメージ70のみ記録（草エネルギー数×50は未実装で過小）。
+  // ジャイアントブーケは70＋草エネルギーの数×50（第2弾 2a で宣言）。
   assert.equal(act("mega-meganium-ex#a1").damage.base, 70);
-  assert.equal(act("mega-meganium-ex#a1").damage.formula, null);
+  assert.equal(act("mega-meganium-ex#a1").damage.formula.per, 50);
   assert.deepEqual(act("mega-meganium-ex#a1").costs,
     [{ kind: "energy", energy: { count: 3, types: ["colorless", "colorless", "colorless"] } }]);
   assert.ok(act("meganium#a1").officialText.includes("草エネルギー2個ぶん"));
~~~~

### `card-db/test/meta-metagross.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-metagross.test.mjs b/card-db/test/meta-metagross.test.mjs
index f6e52b8..2331ea4 100644
--- a/card-db/test/meta-metagross.test.mjs
+++ b/card-db/test/meta-metagross.test.mjs
@@ -100,13 +100,8 @@ test("AST宣言2件（ソニックリッパー／ジプソ）", () => {
   assert.ok(philippe.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
 });
 
-test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["mega-mawile-ex#a1"]) {
-    const a = act(id);
-    assert.equal(a.effectProgram, null, id);
-    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
-    assert.ok(a.sourceNote.includes("拡張案"), id);
-  }
+test("がっつく（第2弾 2a）とビッグバイト（第1弾）の宣言", () => {
+  assert.deepEqual(act("mega-mawile-ex#a1").damage.formula, { op: "addPerCount", per: 80, count: { kind: "prizesTaken", side: "self" } });
   // がっつくは変動ダメージのため base 0。
   assert.equal(act("mega-mawile-ex#a1").damage.base, 0);
   assert.deepEqual(act("mega-mawile-ex#a1").costs,
~~~~

### `card-db/test/meta-n-zoroark.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-n-zoroark.test.mjs b/card-db/test/meta-n-zoroark.test.mjs
index a32c60a..271e91e 100644
--- a/card-db/test/meta-n-zoroark.test.mjs
+++ b/card-db/test/meta-n-zoroark.test.mjs
@@ -107,9 +107,8 @@ test("Nの城は継続効果で宣言（エンジン未接続を明記）", () =
   assert.ok(castle.sourceNote.includes("現状実行されない"));
 });
 
-test("未実装placeholder6行動は effectProgram null で理由を明記", () => {
-  for (const id of ["ns-zoroark-ex#a2", "pecharunt-ex#a2",
-      "ns-reshiram#a1", "ns-darmanitan#a1",
+test("未実装placeholder3行動は effectProgram null で理由を明記", () => {
+  for (const id of ["ns-zoroark-ex#a2",
       "binding-mochi#a1", "special-vest#a1"]) {
     assert.equal(act(id).effectProgram, null, id);
     assert.ok(act(id).sourceNote.includes("未実装（placeholder）"), id);
~~~~

### `card-db/test/meta-rocket-honchkrow.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-rocket-honchkrow.test.mjs b/card-db/test/meta-rocket-honchkrow.test.mjs
index e380318..1115158 100644
--- a/card-db/test/meta-rocket-honchkrow.test.mjs
+++ b/card-db/test/meta-rocket-honchkrow.test.mjs
@@ -117,11 +117,9 @@ test("AST宣言7件（たぶらかす／ぶちかます／レジストヴェー
       value: { types: ["psychic", "darkness"], count: 2 } });
 });
 
-test("placeholder9件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["team-rockets-murkrow#a2", "team-rockets-honchkrow#a1",
-                    "team-rockets-porygon#a1", "team-rockets-porygon2#a1",
-                    "roto-stick#a1",
-                    "team-rockets-athena#a1", "team-rockets-apollo#a1",
+test("placeholder5件は effectProgram null で未実装・拡張案を明記する", () => {
+  for (const id of ["team-rockets-murkrow#a2",
+                    "team-rockets-porygon#a1", "team-rockets-apollo#a1",
                     "team-rockets-factory#a1", "team-rockets-energy#a2"]) {
     const a = act(id);
     assert.equal(a.effectProgram, null, id);
~~~~

### `card-db/test/meta-rocket-mewtwo.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-rocket-mewtwo.test.mjs b/card-db/test/meta-rocket-mewtwo.test.mjs
index e896bfc..f62a89a 100644
--- a/card-db/test/meta-rocket-mewtwo.test.mjs
+++ b/card-db/test/meta-rocket-mewtwo.test.mjs
@@ -82,15 +82,15 @@ test("AST宣言2件（とっしん反動／チャージアップ）", () => {
   assert.equal(attach.toPokemon, "$self");
 });
 
-test("placeholder4件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["team-rockets-spidops#a2", "team-rockets-mimikyu#a1",
+test("placeholder3件は effectProgram null で未実装・拡張案を明記する", () => {
+  for (const id of ["team-rockets-mimikyu#a1",
                     "team-rockets-mewtwo-ex#a1", "team-rockets-mewtwo-ex#a2"]) {
     const a = act(id);
     assert.equal(a.effectProgram, null, id);
     assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
     assert.ok(a.sourceNote.includes("拡張案"), id);
   }
-  // ロケットラッシュ／ほうせきごっこは基本0、イレイザーボールは基本160のみ記録（追加分は未実装で過小）。
+  // ロケットラッシュ（第2弾 2a で宣言）とほうせきごっこは基本0、イレイザーボールは基本160のみ記録（追加分は未実装で過小）。
   assert.equal(act("team-rockets-spidops#a2").damage.base, 0);
   assert.deepEqual(act("team-rockets-spidops#a2").costs[0].energy,
     { count: 2, types: ["grass", "colorless"] });
~~~~

### `card-db/test/meta-slowking.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-slowking.test.mjs b/card-db/test/meta-slowking.test.mjs
index f3cff95..1e77780 100644
--- a/card-db/test/meta-slowking.test.mjs
+++ b/card-db/test/meta-slowking.test.mjs
@@ -85,7 +85,7 @@ test("借りる対象: キュレムは竜・弱点抵抗なし、パーモット
   assert.ok(act("annihilape#a2").sourceNote.includes("未実装"));
 });
 
-test("プライムキャッチャーはACE SPECで両者入れ替え、サーファー／夜のアカデミーは未実装", () => {
+test("プライムキャッチャーはACE SPECで両者入れ替え、サーファーは入れ替えて5枚まで引く、夜のアカデミーは未実装", () => {
   const pc = def("prime-catcher");
   assert.equal(pc.isAceSpec, true);
   assert.equal(pc.deckLimit, 1);
@@ -96,8 +96,7 @@ test("プライムキャッチャーはACE SPECで両者入れ替え、サーフ
   assert.equal(steps[0].target.owner, "opponent");
   assert.equal(steps[2].target.owner, "self");
   assert.equal(def("surfer").subCategory, "サポート");
-  assert.equal(act("surfer#a1").effectProgram, null);
-  assert.ok(act("surfer#a1").sourceNote.includes("未実装"));
+  assert.equal(act("surfer#a1").effectProgram.steps[2].until, 5); // 第2弾 2a で宣言
   assert.equal(def("night-academy").subCategory, "スタジアム");
   assert.equal(act("night-academy#a1").effectProgram, null);
   assert.ok(act("night-academy#a1").sourceNote.includes("未実装"));
~~~~

### `card-db/test/meta-toxtricity.test.mjs`

~~~~diff
diff --git a/card-db/test/meta-toxtricity.test.mjs b/card-db/test/meta-toxtricity.test.mjs
index 4da4ac5..2cd7128 100644
--- a/card-db/test/meta-toxtricity.test.mjs
+++ b/card-db/test/meta-toxtricity.test.mjs
@@ -106,14 +106,14 @@ test("AST宣言7件（なかまをよぶ／やんちゃげり／バッドアッ
   assert.deepEqual(claw.effectProgram.steps[0].from, { owner: "opponent", zone: "hand" });
 });
 
-test("placeholder4件は effectProgram null で未実装・拡張案を明記する", () => {
-  for (const id of ["team-rockets-sneasel#a2", "brute-bonnet#a2", "mega-absol-ex#a1", "hassel#a1"]) {
+test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
+  for (const id of ["mega-absol-ex#a1"]) {
     const a = act(id);
     assert.equal(a.effectProgram, null, id);
     assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
     assert.ok(a.sourceNote.includes("拡張案"), id);
   }
-  // ねくびをかくは0、まくしなぐるは基本50のみ記録（可変部は未実装で過小）。
+  // ねくびをかくは0、まくしなぐるは基本50（可変部は第2弾 2a で宣言）。
   assert.equal(act("team-rockets-sneasel#a2").damage.base, 0);
   assert.deepEqual(act("team-rockets-sneasel#a2").costs[0].energy.types, ["darkness", "darkness"]);
   assert.equal(act("brute-bonnet#a2").damage.base, 50);
~~~~

### `card-db/test/no-program-actions.test.mjs`

~~~~diff
diff --git a/card-db/test/no-program-actions.test.mjs b/card-db/test/no-program-actions.test.mjs
index 3e30fdb..467bbc4 100644
--- a/card-db/test/no-program-actions.test.mjs
+++ b/card-db/test/no-program-actions.test.mjs
@@ -58,17 +58,17 @@ test("全行動が効果プログラムか継続効果宣言のどちらかを
     // 2026-12-13 メガルカリオZex対応: 現行AST語彙・エンジンで表せない効果は
     // 無理に空プログラム化せず、未実装として明示する（理由と拡張案は
     // docs/card-collection-mega-lucario-z-2026-12-13.md）。一覧外の未作成は許さない。
-    const UNIMPLEMENTED = ["metang#a1", "metagross#a2", "genesect-ex#a2", "brocks-scouting#a1",
+    const UNIMPLEMENTED = [ "genesect-ex#a2", "brocks-scouting#a1",
       "karate-king-training#a1", "korrinas-seriousness#a1", "fight-arena#a1",
       // 2026-12-13 イワパレス対応（理由と拡張案は docs/card-collection-crustle-2026-12-13.md）
       "dwebble#a1", "ogerpon-cornerstone-mask-ex#a1",
-      "jumbo-ice-cream#a1", "tasty-rice-ball#a1", "pokegear-3-0#a1", "xerosics-machinations#a1",
+      "jumbo-ice-cream#a1", "xerosics-machinations#a1",
       "lumiose-city#a1", "prism-tower#a1", "spiky-energy#a2",
       // 2026-12-13 フーディン対応（理由と拡張案は docs/card-collection-alakazam-2026-12-13.md）
-      "abra#a1", "alakazam#a2", "telepath-psychic-energy#a2", "rich-energy#a2",
+      "abra#a1", "telepath-psychic-energy#a2", "rich-energy#a2",
       // 2026-12-13 ヤドキング対応（理由と拡張案は docs/card-collection-slowking-2026-12-13.md）
       "slowking#a1", "mew-ex#a1", "annihilape#a2",
-      "surfer#a1", "night-academy#a1", "boomerang-energy#a2",
+      "night-academy#a1", "boomerang-energy#a2",
       // 2026-12-13 おまつりおんど対応（理由と拡張案は docs/card-collection-festival-lead-2026-12-13.md）
       "goldeen#a1", "goldeen#a2", "seaking#a1", "dipplin#a1", "thwackey#a1",
       "brave-bangle#a1",
@@ -76,59 +76,51 @@ test("全行動が効果プログラムか継続効果宣言のどちらかを
       "psyduck#a1", "maximum-belt#a1", "maxis-passion#a1",
       // 2026-12-13 タケルライコex対応（理由と拡張案は docs/card-collection-raging-bolt-2026-12-13.md）
       // 2026-12-13 Nのゾロアークex対応（理由と拡張案は docs/card-collection-n-zoroark-2026-12-13.md）
-      "ns-zoroark-ex#a2", "pecharunt-ex#a2", "ns-reshiram#a1",
-      "ns-darmanitan#a1", "binding-mochi#a1", "special-vest#a1",
+      "ns-zoroark-ex#a2",
+      "binding-mochi#a1", "special-vest#a1",
       // 2026-12-13 メガレックウザex対応（理由と拡張案は docs/card-collection-mega-rayquaza-2026-12-13.md）
-      "mega-rayquaza-ex#a1", "mega-rayquaza-ex#a2", "reshiram-ex#a2",
-      "mortys-conviction#a1",
       // 2026-12-13 フーディン／ヨノワール対応（理由と拡張案は docs/card-collection-alakazam-dusknoir-2026-12-13.md）
       "dusclops#a1", "dusknoir#a1", "neo-upper-energy#a2",
       // 2026-12-14 旧メガルカリオex（闘）対応（理由と拡張案は docs/card-collection-mega-lucario-2026-12-14.md）
       "mega-zygarde-ex#a1", "mega-zygarde-ex#a2", "salvatore#a1",
       "rocky-fighting-energy#a2",
       // 2026-12-14 シロナのガブリアスex対応（理由と拡張案は docs/card-collection-cynthia-garchomp-2026-12-14.md）
-      "cynthias-garchomp-ex#a1",
-      "cynthias-spiritomb#a1", "forest-of-vitality#a1",
+      "forest-of-vitality#a1",
       // 2026-12-14 メタグロス／ゲノセクトex対応（理由と拡張案は docs/card-collection-metagross-2026-12-14.md）
-      "mega-mawile-ex#a1",
       // 2026-12-14 メガドリュウズex／メタング対応（理由と拡張案は docs/card-collection-mega-excadrill-2026-12-14.md）
       "mega-excadrill-ex#a1", "kieran#a1",
       // 2026-12-14 メガフシギバナex／メガメガニウムex対応（理由と拡張案は docs/card-collection-mega-venusaur-2026-12-14.md）
-      "meganium#a1", "mega-meganium-ex#a1", "bug-catching-set#a1",
+      "meganium#a1",
       // 2026-12-14 ゲッコウガex／メガユキメノコex対応（理由と拡張案は docs/card-collection-greninja-2026-12-14.md）
-      "mega-froslass-ex#a1", "grand-tree#a1",
+      "grand-tree#a1",
       "ignition-energy#a2", "ignition-energy#a3",
       // 2026-12-14 ロケット団のドンカラス対応（理由と拡張案は docs/card-collection-rocket-honchkrow-2026-12-14.md）
-      "team-rockets-murkrow#a2", "team-rockets-honchkrow#a1",
-      "team-rockets-porygon#a1", "team-rockets-porygon2#a1",
-      "roto-stick#a1",
-      "team-rockets-athena#a1", "team-rockets-apollo#a1",
+      "team-rockets-murkrow#a2",
+      "team-rockets-porygon#a1",
+      "team-rockets-apollo#a1",
       "team-rockets-factory#a1", "team-rockets-energy#a2",
       // 2026-12-14 ブリジュラスex対応（理由と拡張案は docs/card-collection-archaludon-2026-12-14.md）
-      "duraludon#a2", "fan-rotom#a1",
+      "fan-rotom#a1",
       // 2026-12-14 ストリンダーバレット対応（理由と拡張案は docs/card-collection-toxtricity-2026-12-14.md）
-      "team-rockets-sneasel#a2", "brute-bonnet#a2", "mega-absol-ex#a1", "hassel#a1",
+      "mega-absol-ex#a1",
       // 2026-12-14 メガサーナイトex対応（理由と拡張案は docs/card-collection-gardevoir-2026-12-14.md）
-      "mega-gardevoir-ex#a2",
       // 2026-12-14 メガミミロップex対応（理由と拡張案は docs/card-collection-lopunny-2026-12-14.md）
       "mega-lopunny-ex#a1", "cacturne#a2",
       // 2026-12-14 ばけがくれ対応（理由と拡張案は docs/card-collection-banette-2026-12-14.md）
-      "sinistcha#a2", "spiritomb#a1", "dhelmise#a1", "explorers-guidance#a1",
+      "sinistcha#a2", "spiritomb#a1", "dhelmise#a1",
       // 2026-12-14 メガリザードンXex／Yex対応（理由と拡張案は docs/card-collection-charizard-2026-12-14.md）
       "oricorio-ex#a1",
       // 2026-12-14 オーガポン／オリーヴァ対応（理由と拡張案は docs/card-collection-ogerpon-arboliva-2026-12-14.md）
       "briar#a1",
       // 2026-12-14 ソウブレイズex対応（理由と拡張案は docs/card-collection-ceruledge-2026-12-14.md）
-      "ceruledge-ex#a1",
       // 2026-12-15 メガスターミーex単独デッキ対応（理由と拡張案は docs/card-collection-mega-starmie-2026-12-15.md）
       // 2026-12-15 カミツオロチex対応（理由と拡張案は docs/card-collection-hydrapple-2026-12-15.md）
-      "hydrapple-ex#a2",
       // 2026-12-15 ヒビキのバクフーン対応（理由と拡張案は docs/card-collection-ethan-typhlosion-2026-12-15.md）
-      "ethans-typhlosion#a1", "redeemable-ticket#a1", "tatsugiri#a1",
+      "redeemable-ticket#a1",
       // 2026-12-15 メガシャンデラex対応（理由と拡張案は docs/card-collection-mega-chandelure-2026-12-15.md）
-      "mega-chandelure-ex#a2", "chandelure#a2", "legacy-energy#a2",
+      "legacy-energy#a2",
       // 2026-12-15 ロケット団のミュウツーex対応（理由と拡張案は docs/card-collection-rocket-mewtwo-2026-12-15.md）
-      "team-rockets-spidops#a2", "team-rockets-mimikyu#a1",
+      "team-rockets-mimikyu#a1",
       "team-rockets-mewtwo-ex#a1", "team-rockets-mewtwo-ex#a2",
       // 2026-12-16 メガヤンマex対応（理由と拡張案は docs/card-collection-mega-yanmega-2026-12-16.md）
       "mega-yanmega-ex#a1", "prism-energy#a2",
~~~~
