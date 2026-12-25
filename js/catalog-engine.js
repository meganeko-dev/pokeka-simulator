/* ============================================================
   第3層 → 第2層エンジン接続ブリッジ（catalog-engine.js）
   ------------------------------------------------------------
   役割:
   - 段階A: カード性能（HP・タイプ・弱点・抵抗力・サイド枚数・進化・
     ワザ・特性テキスト）を、埋め込みカタログスナップショット
     （js/catalog-snapshot.js、release 2026.12.1 = seed のスナップショット。
     Supabase release は未公開ドラフトのためこの形を正とする）から構築し、
     本体の PK / TRAINER_TXT（どちらも空で宣言）をカタログから組み立てる。
     本体に手書きのカード値は無い（カードの追加・修正は seed 側で行う）。
   - 段階B: ダメージ計算はカタログの damage.formula をデータ駆動で評価する
     （本体 calcAttackDamage はこの評価器を呼ぶ。名前特例分岐は本体側で削除済み）。
   - 段階C: effectProgram をエンジンの pendingSelection で解釈実行する
     インタプリタと、継続効果（にげる・ベンチ上限・弱点上書き）の実効値計算。
   - 対戦開始時に release を固定し（S.catalogRelease）、対戦記録
     （buildSeriesExport / buildHistoryRecord）に release_id と
     catalog_hash / snapshot_hash を同梱する。
   本体関数の差し替えは cloud-sync.js と同じ「追加型」方式。
   ============================================================ */
(function(){
'use strict';
var SNAP=window.CATALOG_SNAPSHOT;
if(!SNAP){ console.warn('[catalog-engine] CATALOG_SNAPSHOT が無いため接続を無効化します'); return; }

/* ---------- SHA-256（snapshot_hash 用、ブラウザ完結実装） ---------- */
function sha256Hex(ascii){
  function rr(v,a){return (v>>>a)|(v<<(32-a))}
  var maxWord=Math.pow(2,32), result='';
  var words=[], asciiBitLength=ascii.length*8;
  var hash=sha256Hex.h=sha256Hex.h||[], k=sha256Hex.k=sha256Hex.k||[];
  var primeCounter=k.length, isComposite={};
  for(var candidate=2; primeCounter<64; candidate++){
    if(!isComposite[candidate]){
      for(var i=0;i<313;i+=candidate)isComposite[i]=candidate;
      hash[primeCounter]=(Math.pow(candidate,.5)*maxWord)|0;
      k[primeCounter++]=(Math.pow(candidate,1/3)*maxWord)|0;
    }
  }
  ascii+='\x80';
  while(ascii.length%64-56)ascii+='\x00';
  for(var i2=0;i2<ascii.length;i2++){
    var j=ascii.charCodeAt(i2); if(j>>8)return null;
    words[i2>>2]|=j<<((3-i2)%4)*8;
  }
  words[words.length]=(asciiBitLength/maxWord)|0;
  words[words.length]=(asciiBitLength);
  for(var j2=0;j2<words.length;){
    var w=words.slice(j2,j2+=16), oldHash=hash;
    hash=hash.slice(0,8);
    for(var i3=0;i3<64;i3++){
      var w15=w[i3-15], w2=w[i3-2];
      var a=hash[0], e=hash[4];
      var temp1=hash[7]
        + (rr(e,6)^rr(e,11)^rr(e,25))
        + ((e&hash[5])^((~e)&hash[6]))
        + k[i3]
        + (w[i3]=(i3<16)?w[i3]:(
            w[i3-16]
            + (rr(w15,7)^rr(w15,18)^(w15>>>3))
            + w[i3-7]
            + (rr(w2,17)^rr(w2,19)^(w2>>>10))
          )|0);
      var temp2=(rr(a,2)^rr(a,13)^rr(a,22))+((a&hash[1])^(a&hash[2])^(hash[1]&hash[2]));
      hash=[(temp1+temp2)|0].concat(hash);
      hash[4]=(hash[4]+temp1)|0;
    }
    for(var i4=0;i4<8;i4++)hash[i4]=(hash[i4]+oldHash[i4])|0;
  }
  for(var i5=0;i5<8;i5++){
    for(var j3=3;j3+1;j3--){
      var b=(hash[i5]>>(j3*8))&255;
      result+=((b<16)?0:'')+b.toString(16);
    }
  }
  return result;
}
function canonicalize(v){
  if(v===null||typeof v!=='object')return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(canonicalize).join(',')+']';
  return '{'+Object.keys(v).sort().map(function(k){return JSON.stringify(k)+':'+canonicalize(v[k])}).join(',')+'}';
}
var CAT_DEF_ID_BY_NAME={};
SNAP.definitions.forEach(function(d){ CAT_DEF_ID_BY_NAME[d.name]=d.definitionId; });
/* カード名から定義ID を引く（CPU の同点の処理を安定順にするため。WP-1B） */
window.catalogDefinitionId=function(name){ return CAT_DEF_ID_BY_NAME[name]||null; };
/* 自己対戦の実行環境（tools/selfplay/engine-host.mjs）は、1試合ごとに新しい
   vm を作るため、ここで覚えても試合ごとに消える。そこでホストが覚え置きの口
   window.__snapshotHashMemo(key, compute) と、カタログ本文の sha256
   window.__catalogSnapshotSha256 を渡す。口が無いとき（ブラウザ）は従来どおり
   毎回計算する。値の作り方は変えない
   （docs/cpu-ml-snapshot-hash-cache-proposal-2026-12-19.md） */
function computeSnapshotHash(deckNamesBySide){
  var memo=window.__snapshotHashMemo, srcSha=window.__catalogSnapshotSha256;
  if(typeof memo!=='function'||typeof srcSha!=='string'||!/^[0-9a-f]{64}$/.test(srcSha))
    return computeSnapshotHashUncached(deckNamesBySide);
  var keyDecks={};
  ['you','cpu'].forEach(function(k){
    var list=(deckNamesBySide[k]||[]).map(String), cnt={};
    list.forEach(function(n){ cnt[n]=(cnt[n]||0)+1; });
    /* 値に効くのは枚数だけ。並び（order）は安全側として足す */
    keyDecks[k]={counts:Object.keys(cnt).sort().map(function(n){ return [n, cnt[n]]; }), order:list};
  });
  var key=JSON.stringify({v:1, releaseId:SNAP.releaseId, catalogSnapshotSha256:srcSha,
    schemaVersion:SNAP.schemaVersion==null?null:SNAP.schemaVersion,
    engineSourceHash:typeof window.__engineSourceHash==='string'?window.__engineSourceHash:null,
    decks:keyDecks});
  return memo(key, function(){ return computeSnapshotHashUncached(deckNamesBySide); });
}
function computeSnapshotHashUncached(deckNamesBySide){
  var counts={};
  ['you','cpu'].forEach(function(k){
    counts[k]={};
    (deckNamesBySide[k]||[]).forEach(function(n){ counts[k][n]=(counts[k][n]||0)+1; });
    Object.keys(counts[k]).forEach(function(n){ counts[k][n]={count:counts[k][n], printingId:SNAP.printings[CAT_DEF_ID_BY_NAME[n]]||null}; });
  });
  var payload={ releaseId:SNAP.releaseId, decks:counts,
    definitions:SNAP.definitions, actions:SNAP.actions };
  return sha256Hex(unescape(encodeURIComponent(canonicalize(payload))));
}

/* ---------- カタログ索引 ---------- */
function catType(t){ return t==='darkness'?'dark':t; }
var CAT_DEF_BY_NAME={}, CAT_DEF_BY_ID={}, CAT_ACTION_BY_ID={}, CAT_ACTIONS_BY_DEF={};
SNAP.definitions.forEach(function(d){ CAT_DEF_BY_NAME[d.name]=d; CAT_DEF_BY_ID[d.definitionId]=d; });
/* 旧名→公式名の橋渡し（スイッチ→ポケモンいれかえ〈switch〉、
   グレートキャッチャーネット→大漁ネット〈great-catch-net〉）。
   スナップショットがどちらの表記でも、両方の名前で定義を引けるようにする */
window.CATALOG_DEF_BY_NAME=CAT_DEF_BY_NAME; /* UI側のカテゴリ判定・詳細表示用 */
(function(){
  var sw=CAT_DEF_BY_ID['switch']||CAT_DEF_BY_NAME['スイッチ']||CAT_DEF_BY_NAME['ポケモンいれかえ'];
  if(sw){ CAT_DEF_BY_NAME['スイッチ']=sw; CAT_DEF_BY_NAME['ポケモンいれかえ']=sw; }
  var net=CAT_DEF_BY_ID['great-catch-net'];
  if(net){ CAT_DEF_BY_NAME['グレートキャッチャーネット']=net; CAT_DEF_BY_NAME['大漁ネット']=net; }
})();
SNAP.actions.forEach(function(a){
  CAT_ACTION_BY_ID[a.id]=a;
  (CAT_ACTIONS_BY_DEF[a.definitionId]=CAT_ACTIONS_BY_DEF[a.definitionId]||[]).push(a);
});
function defActions(def, kind){
  return (CAT_ACTIONS_BY_DEF[def.definitionId]||[]).filter(function(a){return !kind||a.kind===kind});
}
function abilityActionOf(def){ var as=defActions(def,'ability'); return as.length?as[0]:null; }
function trainerActionOf(def){ var as=defActions(def,'trainer_effect').concat(defActions(def,'stadium_effect')); return as.length?as[0]:null; }
function clog(text){ if(typeof S!=='undefined'&&S&&typeof addLog==='function')addLog('sys',text); }
/* 非公開のカード名を、持ち主本人にだけ見えるログとして残す（完全ログ 2-14／非公開情報 2-16）。
   CPU戦の対戦中は持ち主以外に表示されず、試合終了後の完全ログでは全件見える */
function clogPrivate(ownerKey, text){ if(typeof S!=='undefined'&&S&&typeof addLog==='function')addLog('sys',text,'private:'+ownerKey); }
var CAT_ZONE_LABEL={hand:'手札',deck:'山札',deckTop:'山札の上',deckBottom:'山札の下',discard:'トラッシュ',bench:'ベンチ'};
var CAT_MOVE_VERB={hand:'を手札に加えた',deck:'を山札にもどした',deckTop:'を山札の上にもどした',deckBottom:'を山札の下にもどした',discard:'をトラッシュした',bench:'をベンチに出した'};
/* moveCards の移動を、カード名つきでログに残す。
   手札・山札から手札・山札へ動き、公開もされていないカードは、相手には枚数だけを公開し、
   カード名は持ち主本人向けの非公開ログに残す */
function logCardMove(ctx, entries, dest){
var hiddenDest=['hand','deck','deckTop','deckBottom'].indexOf(dest)>=0;
var groups={};
entries.forEach(function(en){
var hidden=hiddenDest&&en.hiddenOrigin&&!en.revealed;
var g=groups[en.ownerKey]||(groups[en.ownerKey]={pub:[], hid:{}});
if(hidden){ (g.hid[en.origin]||(g.hid[en.origin]=[])).push(en.label); }
else g.pub.push(en.label);
});
Object.keys(groups).forEach(function(k){
var g=groups[k], who=sideLabel(k), verb=CAT_MOVE_VERB[dest]||('を'+(CAT_ZONE_LABEL[dest]||dest)+'へ移動した');
if(g.pub.length)clog(who+' '+g.pub.join('・')+' '+verb);
Object.keys(g.hid).forEach(function(origin){
var names=g.hid[origin];
clog(who+' '+(CAT_ZONE_LABEL[origin]||origin)+'のカード '+names.length+' 枚'+verb);
clogPrivate(k, who+' '+(CAT_ZONE_LABEL[origin]||origin)+'から'+(CAT_ZONE_LABEL[dest]||dest)+'へ：'+names.join('・'));
});
});
}
function oppKeyOf(k){ return k==='you'?'cpu':'you'; }

/* ---------- PK をカタログから組み立てる（本体の PK は空。ポケモンの性能はカタログだけが正） ---------- */
var CAT_RETREAT={}; /* name -> カタログのにげるコスト（エンジン本体に無い項目のためブリッジが保持） */
SNAP.definitions.forEach(function(def){
  if(def.category!=='pokemon')return;
  var entry={};
  entry.hp=def.hp;
  entry.type=catType((def.types||['colorless'])[0]);
  entry.weak=def.weakness?catType(def.weakness.type):null;
  /* 抵抗力: カタログの amount は全件 -30 で、本体の RULE_PARAMS.resistValue=30 と一致するためタイプのみ持つ */
  entry.resist=def.resistance?catType(def.resistance.type):null;
  entry.prizeValue=def.prizeValue!=null?def.prizeValue:(def.isPokemonEx?2:1);
  if(def.stage==='stage1')entry.stage='1進化';
  else if(def.stage==='stage2')entry.stage='2進化';
  if(def.evolvesFrom)entry.evolvesFrom=def.evolvesFrom;
  if(def.isTerastal)entry.terastal=true;
  var ab=abilityActionOf(def);
  if(ab){
    entry.ability=ab.name+'：'+(ab.officialText||'');
    if(ab.name==='おつかいダッシュ')entry.abilityKind='otsukai';
    if(ab.name==='みどりのまい')entry.abilityKind='midori';
  }else entry.ability='';
  entry.attacks=defActions(def,'attack').slice().sort(function(a,b){return (a.sortOrder||0)-(b.sortOrder||0)}).map(function(a){
    var cost=[];
    (a.costs||[]).forEach(function(c){ if(c.energy&&c.energy.types)c.energy.types.forEach(function(t){cost.push(catType(t))}); });
    return { n:a.name, cost:cost, dmg:(a.damage&&a.damage.base)||0,
      formula:(a.damage&&a.damage.formula)||null, __actionId:a.id };
  });
  PK[def.name]=entry;
  CAT_RETREAT[def.name]=def.retreatCost!=null?def.retreatCost:0;
});
/* 段階A: デッキ編集のカード検索（本体 CATALOG は基本エネルギーのみで、
   カード定義はここでカタログから追加する。組み込みデッキは廃止済み）。課題9（2026-12-10）のヤヤコマ／ヒノヤコマが該当する
   （進化連鎖専用で内蔵デッキ未収録。この接続が無いと検索に出ず、
   進化ルートを使うデッキを組めない）。本体 CATALOG の配列へ不足分を
   追加する形で接続し、既存の並びは変えない。 */
if(typeof CATALOG!=='undefined'&&Array.isArray(CATALOG)){
  var catSeen={}; CATALOG.forEach(function(c){ catSeen[c.name]=1; });
  SNAP.definitions.forEach(function(def){
    var dn=(typeof normalizeCardName==='function'?normalizeCardName(def.name):def.name);
    if(catSeen[dn])return; catSeen[dn]=1;
    CATALOG.push({name:(typeof normalizeCardName==='function'?normalizeCardName(def.name):def.name), kind:def.category});
  });
}
/* TRAINER_TXT をカタログの公式テキストから組み立てる（本体の TRAINER_TXT は空。
   どうぐは tool_effect、スタジアムは stadium_effect に本文がある）。
   種類はカード詳細の見出しで別に表示するため、本文先頭の「サポート：」等は外す。 */
SNAP.definitions.forEach(function(def){
  if(def.category!=='trainer')return;
  var act=defActions(def).filter(function(a){
    return a.kind==='trainer_effect'||a.kind==='stadium_effect'||a.kind==='tool_effect';
  }).sort(function(a,b){return (a.sortOrder||0)-(b.sortOrder||0)})[0];
  var txt=act&&act.officialText;
  if(!txt)return;
  txt=String(txt).replace(/^(サポート|グッズ|どうぐ|スタジアム|ACE SPEC)：/,'');
  var name=(typeof normalizeCardName==='function')?normalizeCardName(def.name):def.name;
  TRAINER_TXT[name]=txt;
});
/* 段階A: 分類・判定はカタログ優先（本体関数はグローバル束縛のため差し替え可能） */
var __origCardKind=cardKind;
window.cardKind=function(card){
  var def=card&&CAT_DEF_BY_NAME[card.name];
  if(def){
    if(def.category==='pokemon')return 'pokemon';
    if(def.category==='energy')return 'energy';
    if(def.subCategory==='サポート')return 'supporter';
    if(def.subCategory==='スタジアム')return 'stadium';
    return 'item';
  }
  return __origCardKind(card);
};
var __origIsAceSpecName=isAceSpecName;
window.isAceSpecName=function(n){
  var def=CAT_DEF_BY_NAME[n];
  if(def)return !!def.isAceSpec;
  return __origIsAceSpecName(n);
};
var __origEnergyType=energyType;
window.energyType=function(name){
  var def=CAT_DEF_BY_NAME[name];
  if(def&&def.category==='energy'&&(def.types||[]).length)return catType(def.types[0]);
  return __origEnergyType(name);
};

/* ---------- 段階B: ダメージ式の評価（本体 calcAttackDamage から呼ばれる） ---------- */
/* 数え方（count）をすべてここで数える: ダメージ式、ワザのコストの軽減、効果の手順、CPUの見積もり（cpuEstDamage）。
   actorKey は効果を使う側。state には CPU の view（知りうる情報だけ）も渡せる。
   side は 'self'（actorKey の側。省略時）／'opponent'／'both'。
   opts.source: 発生源（攻撃する）ポケモン、opts.defender: 相手のバトルポケモンの代わりに見るポケモン、
   opts.target: 効果を受けている1匹、opts.vars: 手順の中で束縛した数、opts.card: 使ったカード自身。
   検証器の COUNT_KINDS／DAMAGE_COUNT_KINDS と同じ種類を扱う（card-db/test/extension-2a-counts.test.mjs で照合する） */
var CAT_COUNT_KINDS=['fixed','upTo','all','any','variable','perCount','excess','prizesTaken','cardsInZone','pokemonInZone',
  'damageCounters','attachedEnergy','attachedEnergyOnActive','retreatCost'];
window.CAT_COUNT_KINDS=CAT_COUNT_KINDS.slice();
/* ---------- エネルギーの数え方と支払い（第3弾 3b） ----------
   ワザの使用可否、CPUの不足の計算、ダメージ式と条件のエネルギーの数、にげるコストは、すべてここを通す。
   energyUnits は、ポケモン p についているエネルギーを「1個ぶん」ごとに並べる。
   要素は {types:[払えるタイプ], record:ついているカード}。state は実際の状態でもCPUの view でもよい。
   トラッシュや付け替えは、今までどおりカード（record）の単位で行う */
function energyUnits(state, p){
  var out=[];
  if(p)normalizeAttachedEnergies(p).forEach(function(rec){
    var v=energyProvisionOf(state, p, rec);
    for(var i=0;i<v.count;i++)out.push({types:v.types, record:rec});
  });
  return out;
}
window.catalogEnergyUnits=energyUnits;
var ALL_ENERGY_TYPES=['grass','fire','water','lightning','psychic','fighting','dark','metal'];
/* 特殊エネルギーの定義（基本エネルギーとカタログに無いカードは null） */
function specialEnergyDef(name){
  var def=CAT_DEF_BY_NAME[name];
  return def&&def.category==='energy'&&def.subCategory!=='基本エネルギー'?def:null;
}
/* つけているポケモン（$host）にかかる継続効果のうち、field のもの。value.hostFilter があれば、合うときだけ */
function energyHostEffects(def, p, field){
  if(!def)return [];
  return defActions(def).reduce(function(out,a){ return out.concat(a.continuousEffects||[]); },[]).filter(function(e){
    var m=e.modify||{}, hf=m.value&&m.value.hostFilter;
    return e.appliesTo==='$host'&&m.field===field&&(!hf||pokeMatchesFilterBase(p, hf));
  });
}
/* カード1枚が何エネルギー何個ぶんか。「2進化ポケモンについているなら」（hostFilter）に合えば、その値が基本の値に替わる */
function energyProvisionOf(state, p, rec){
  var def=specialEnergyDef(rec.name);
  if(!def)return {types:[rec.type], count:basicEnergyFactor(state, p, rec.name)};
  var es=energyHostEffects(def, p, 'energyProvision').filter(function(e){return e.modify.operation==='countsAs'});
  var v=(es.filter(function(e){return e.modify.value.hostFilter})[0]||es[0]||{modify:{value:{types:def.types||['colorless'],count:1}}}).modify.value;
  return {types:v.types.indexOf('any')>=0?ALL_ENERGY_TYPES:v.types.map(catType), count:v.count||1};
}
/* 「自分の場の基本草エネルギーは、それぞれ2個ぶん」（メガニウム「おいしげる」）。何匹いても重ならない */
var ENERGY_MULTIPLIERS=[];
SNAP.actions.forEach(function(a){ (a.continuousEffects||[]).forEach(function(e){ var m=e.modify||{};
  if(m.field==='energyProvision'&&m.operation==='multiply')ENERGY_MULTIPLIERS.push({source:CAT_DEF_BY_ID[a.definitionId].name, energyName:m.value.energyName, factor:m.value.factor});
}); });
function basicEnergyFactor(state, p, name){
  var ms=ENERGY_MULTIPLIERS.filter(function(m){return m.energyName===name}); if(!ms.length||!state||!state.you)return 1;
  var own=['you','cpu'].map(function(k){return state[k]}).filter(function(sd){ return sd&&sidePokesArr(sd).indexOf(p)>=0; })[0];
  return own?ms.reduce(function(n,m){ return Math.max(n, sidePokesArr(own).some(function(q){ return q.name===m.source&&!abilityNegatedIn(state, q); })?m.factor:1); },1):1;
}
/* 盤面に出すエネルギーの点: 1個ぶんに1つ。超・悪2個ぶんは超と悪、すべてのタイプは無色の点で出す */
window.catalogEnergyDots=function(p){
  var nth=0, last=null;
  return energyUnits(S, p).map(function(u){
    nth=u.record===last?nth+1:0; last=u.record;
    return {name:u.record.name, type:u.types.length===ALL_ENERGY_TYPES.length?'colorless':u.types[nth%u.types.length]};
  });
};
/* つけられるポケモンの制限（「ロケット団のポケモン」にしかつけられない）。手貼りの候補からはずし、効果でついたらトラッシュする */
window.catalogCanAttachEnergy=function(name, p){
  return !energyRestrictions(name).some(function(e){ return !pokeMatchesFilterBase(p, e.modify.value.allowedHost); });
};
function energyRestrictions(name){
  var def=specialEnergyDef(name);
  return def?defActions(def).reduce(function(out,a){ return out.concat(a.continuousEffects||[]); },[]).filter(function(e){ return e.modify&&e.modify.field==='energyAttachment'&&e.modify.operation==='restrict'; }):[];
}
/* 手順 $thisCard などを1つの出来事で動かす（選ぶ余地の無い手順だけ。実行中の効果の途中でも割り込める） */
function runInstantSteps(ctx, act, refs){
  var c=Object.assign({actionId:act.id, vars:{}, stack:[], optionalDepth:0, refs:refs}, ctx);
  act.effectProgram.steps.forEach(function(st){ execStep(c, st); });
}
/* 特殊エネルギーの、きっかけ type で働く行動 */
function energyTriggers(name, type){
  var def=specialEnergyDef(name);
  return def?defActions(def).filter(function(a){ return a.trigger&&a.trigger.type===type&&a.effectProgram; }):[];
}
/* 手札からつけたとき（on_attach）。手貼りの2つの経路（画面と自動）だけが呼ぶ。付け替えや、山札・トラッシュからでは働かない */
window.catalogOnAttach=function(sideKey, p, rec){
  window.catalogRefreshMaxHp(S);
  energyTriggers(rec.name, 'on_attach').forEach(function(a){
    if(a.trigger.hostFilter&&!pokeMatchesFilter(p, a.trigger.hostFilter))return;
    addLog(sideKey, sideLabel(sideKey)+' '+rec.name+' の効果が働いた');
    runCatalogProgram({actorKey:sideKey, actionId:a.id, actionName:rec.name, sourcePoke:p}, a.effectProgram.steps, function(){ window.catalogSettleKO(); renderAll(); });
  });
};
/* ワザのダメージを受けたとき（on_damaged）。きぜつの判定の前に呼ぶので、きぜつするときも働く */
function energyOnDamaged(poke, dmg, attacker){
  var loc=dmg>0&&attacker&&locatePoke(poke); if(!loc)return;
  normalizeAttachedEnergies(poke).slice().forEach(function(rec){ energyTriggers(rec.name, 'on_damaged').forEach(function(a){
    if(a.trigger.hostZone&&a.trigger.hostZone!==loc.zone)return;
    clog(poke.name+' の '+rec.name+' の効果が働いた');
    runInstantSteps({actorKey:loc.sideKey, actionName:rec.name, sourcePoke:poke}, a, {attacker:attacker});
  }); });
}
window.catalogOnDamaged=energyOnDamaged;
/* 自分の番の終わり（turn_end）: つけている側の番の終わりだけ。ポケモンチェックの前 */
function energyTurnEnd(){
  var k=S.phase==='相手の番'?'cpu':'you';
  sidePokesArr(S[k]).forEach(function(p){ normalizeAttachedEnergies(p).slice().forEach(function(rec){ energyTriggers(rec.name, 'turn_end').forEach(function(a){
    runInstantSteps({actorKey:k, actionName:rec.name, sourcePoke:p}, a, {thisCard:{__energy:true, type:rec.type, name:rec.name, energyRecord:rec, fromPoke:p}});
  }); }); });
}
/* ワザの効果で、ワザを使ったポケモンからトラッシュされたカードを覚え、ワザが終わってから働かせる（ブーメランエネルギー） */
function noteAttackDiscard(ctx, item, card){
  var act=CAT_ACTION_BY_ID[ctx.actionId];
  if(act&&act.kind==='attack'&&item.fromPoke===ctx.sourcePoke&&energyTriggers(card.name, 'on_discarded_by_attack').length)
    (S.catalogAttackDiscards||(S.catalogAttackDiscards=[])).push({actorKey:ctx.actorKey, poke:ctx.sourcePoke, card:card});
}
function resolveAttackDiscards(){
  var list=S.catalogAttackDiscards; if(!list||!list.length)return;
  S.catalogAttackDiscards=[];
  list.forEach(function(x){
    var sd=sideOfKey(S, x.actorKey);
    if(sidePokesArr(sd).indexOf(x.poke)<0||window.catalogIsKnockedOut(x.poke)||sd.trash.indexOf(x.card)<0)return; /* もとのポケモンが場にいなければ、つけなおさない */
    energyTriggers(x.card.name, 'on_discarded_by_attack').forEach(function(a){
      clog(x.card.name+' の効果が働いた');
      runInstantSteps({actorKey:x.actorKey, actionName:x.card.name, sourcePoke:x.poke}, a, {thisCard:x.card});
    });
  });
}
/* ついているエネルギー item が、filter に合うか。タイプは「そのエネルギーとしてはたらくか」で見る */
function attachedItemMatches(it, filter){
  if(!it.__energy||!filter||!filter.types)return cardMatchesFilter(itemAsCard(it), filter);
  var rest=Object.assign({}, filter); delete rest.types;
  var ts=filter.types.map(catType), rec=it.energyRecord||it;
  return cardMatchesFilter(itemAsCard(it), rest)&&energyProvisionOf(S, it.fromPoke, rec).types.some(function(t){return ts.indexOf(t)>=0});
}
/* 「エネルギーを2個トラッシュ」: ついているエネルギーを決まった数だけ選ぶ手順は、個数（何個ぶんか）で数える。
   「2枚まで」「好きなだけ…その枚数」は、カードの枚数で数える。2個ぶんを1枚で払えるのは仮実装（公式の裁定は未確認） */
function itemUnits(it){ return it.__energy?energyProvisionOf(S, it.fromPoke, it.energyRecord||it).count:1; }
function sumUnits(items){ return items.reduce(function(n,it){return n+itemUnits(it)},0); }
/* 先頭から need 個ぶんになるまで取り、無くても足りるカードは残す */
function takeUnits(items, need){
  var picked=[], total=0;
  items.forEach(function(it){ if(total<need){ picked.push(it); total+=itemUnits(it); } });
  return picked.filter(function(it){ var n=itemUnits(it); if(total-n<need)return true; total-=n; return false; });
}
function unitHasType(u, ts){ return u.types.some(function(t){ return ts.indexOf(t)>=0; }); }
function energyCountOf(state, p, types){
  var us=energyUnits(state, p), ts=types&&types.map(catType);
  return ts?us.filter(function(u){ return unitHasType(u, ts); }).length:us.length;
}
/* コスト costs を units で払うときの不足 {missing:[タイプ]}。
   タイプ指定のコストを先に、組み合わせを探して割り当てる（先頭から取るだけだと、複数のタイプで払える
   エネルギーを使い違えて、払えるのに払えないと判定することがある）。無色は残りの数で払う */
window.catalogEnergyMissing=function(units, costs){
  var typed=costs.filter(function(t){return t!=='colorless'}), missing=[], byUnit=units.map(function(){return -1});
  function assign(ci, seen){
    for(var i=0;i<units.length;i++){
      if(seen[i]||units[i].types.indexOf(typed[ci])<0)continue;
      seen[i]=true;
      if(byUnit[i]<0||assign(byUnit[i], seen)){ byUnit[i]=ci; return true; }
    }
    return false;
  }
  typed.forEach(function(t,ci){ if(!assign(ci, {}))missing.push(t); });
  var free=byUnit.filter(function(x){return x<0}).length;
  for(var c=costs.length-typed.length-free;c>0;c--)missing.push('colorless');
  return missing;
};
/* にげるコスト cost 個ぶんとしてトラッシュするカード。最後につけたカードから取り、無くても足りるカードは残す */
window.catalogRetreatPayment=function(state, p, cost){
  var us=energyUnits(state, p), n=function(rec){ return us.filter(function(u){return u.record===rec}).length; };
  var picked=[], total=0, recs=normalizeAttachedEnergies(p);
  for(var i=recs.length-1;i>=0&&total<cost;i--){ picked.push(recs[i]); total+=n(recs[i]); }
  return picked.filter(function(rec){ if(total-n(rec)<cost)return true; total-=n(rec); return false; });
};
function countSides(state, actorKey, side){
  return (side==='both'?[actorKey,oppKeyOf(actorKey)]:[side==='opponent'?oppKeyOf(actorKey):actorKey])
    .map(function(k){ return sideOfKey(state, k); }).filter(Boolean);
}
/* on: 'source'／'defender'／'target' の1匹か、side・zone・filter の全員 */
function countPokes(state, actorKey, spec, opts){
  if(spec.on==='source')return opts.source?[opts.source]:[];
  if(spec.on==='target')return opts.target?[opts.target]:[];
  if(spec.on==='defender'){ var d=opts.defender||(sideOfKey(state, oppKeyOf(actorKey))||{}).active; return d?[d]:[]; }
  return countSides(state, actorKey, spec.side).reduce(function(out,sd){
    return out.concat(spec.zone==='bench'?sd.bench:spec.zone==='active'?(sd.active?[sd.active]:[]):sidePokesArr(sd));
  },[]).filter(function(p){ return pokeMatchesFilter(p, spec.filter, state); });
}
var catCountWarned={};
function catalogCount(state, actorKey, spec, opts){
  if(!spec)return 0;
  opts=opts||{};
  function add(list, fn){ return list.reduce(function(n,x){ return n+fn(x); },0); }
  switch(spec.kind){
    case 'fixed': case 'upTo': return spec.value||0;
    case 'all': case 'any': return Infinity; /* all は候補の全量（選ぶ余地が無い）、any は0枚以上を好きなだけ */
    case 'variable': return (opts.vars&&opts.vars[spec.ref])||0;
    case 'perCount': return (spec.base||0)+(spec.per||0)*catalogCount(state, actorKey, spec.of, opts);
    case 'excess': return Math.max(0, catalogCount(state, actorKey, spec.of, opts)-(spec.limit||0)); /* limit を超える分（クセロシキのたくらみ） */
    case 'prizesTaken': return add(countSides(state, actorKey, spec.side), function(sd){ return Math.max(0, RULE_PARAMS.prizeCount-(sd.prizes||[]).length); });
    case 'cardsInZone': { /* 相手の手札は枚数だけが公開情報なので、filter は付けられない（検証器で拒否する） */
      var n=add(countSides(state, actorKey, spec.side), function(sd){
        var pool=spec.zone==='discard'?sd.trash:sd.hand;
        return (spec.filter?pool.filter(function(c){ return c&&c.name&&cardMatchesFilter(c, spec.filter); }):pool).length;
      });
      return Math.max(0, n-(spec.excludeThisCard?1:0)); /* 使ったカードは、効果の前にそのゾーンに入っている */
    }
    case 'pokemonInZone': return countPokes(state, actorKey, spec, opts).length;
    case 'damageCounters': return add(countPokes(state, actorKey, spec, opts), function(p){ return Math.floor((p.dmg||0)/10); });
    case 'attachedEnergy': return add(countPokes(state, actorKey, spec, opts), function(p){ return energyCountOf(state, p, spec.types); });
    case 'attachedEnergyOnActive': return add(countSides(state, actorKey, spec.side), function(sd){ return energyCountOf(state, sd.active); });
    case 'retreatCost': return add(countPokes(state, actorKey, spec, opts), function(p){
      return window.catalogRetreatCost(state, spec.on==='source'?actorKey:oppKeyOf(actorKey), p); /* 変わった後の値（裁定は未確認の仮実装） */
    });
  }
  if(!catCountWarned[spec.kind]){
    catCountWarned[spec.kind]=true;
    if(typeof console!=='undefined'&&console.warn)console.warn('知らない数え方を0とした: '+spec.kind);
  }
  return 0;
}
/* 数え方を全部知っているか（知らない数え方を含む手順は実行しない） */
function countSupported(spec){
  return !spec||typeof spec!=='object'||(CAT_COUNT_KINDS.indexOf(spec.kind)>=0&&((spec.kind!=='perCount'&&spec.kind!=='excess')||countSupported(spec.of)));
}
window.catalogCount=catalogCount;
/* ダメージ式の条件（addIfCondition / setIfCondition）が成立しているか。attacker は攻撃するポケモン、
   atk はそのワザ（attachedEnergy の who:"source" と overAttackCost が使う） */
window.catalogFormulaConditionHolds=function(state, attackerKey, condition, attacker, atk){
  if(!state||!condition)return false;
  return evalDeclaration(state, attackerKey, condition, null, {source:attacker||null, atk:atk||null, attacking:true});
};
/* ダメージの前に選んだ枚数（phase: beforeDamage の bindCount）。ダメージ式の count の variable が読む */
var catAttackVars=null;
window.evalCatalogDamageFormula=function(formula, base, attSide, defSide, atk){
  var f=formula, notes=[];
  if(f.op==='addPerCount'){
    var c=catalogCount(S, attSide===S.cpu?'cpu':'you', f.count, {source:attSide.active, defender:defSide.active, vars:catAttackVars});
    notes.push('対象 '+c+' × '+f.per+' 追加');
    return {dmg:base+f.per*c, notes:notes};
  }
  if(f.op==='coinFlipUntilTails'){
    var heads=0, flips=[];
    while(true){ var h=rng()<0.5; flips.push(h?'オモテ':'ウラ'); if(h)heads++; else break; }
    notes.push('コイン：'+flips.join(' → ')+'（オモテ'+heads+'枚）');
    return {dmg:base+heads*(f.perHeads||0), notes:notes};
  }
  if(f.op==='coinFlipTimes'){
    var heads2=0, flips2=[];
    for(var i=0;i<(f.flips||1);i++){ var h2=rng()<0.5; flips2.push(h2?'オモテ':'ウラ'); if(h2)heads2++; }
    notes.push('コイン：'+flips2.join(' → ')+'（オモテ'+heads2+'枚）');
    return {dmg:base+heads2*(f.perHeads||0), notes:notes}; /* 「10＋」のワザは基本のダメージに足す。「◯×」のワザは base が 0 */
  }
  if(f.op==='addIfCondition'||f.op==='setIfCondition'){
    /* 条件は宣言要件と同じ評価器で判定する（evalDeclaration）。持ち主は攻撃側基準、発生源は攻撃するポケモン。
       addIfCondition は成立したら amount を足し、setIfCondition は成立したらダメージを value にする */
    var hit=window.catalogFormulaConditionHolds(S, attSide===S.cpu?'cpu':'you', f.condition, attSide.active, atk);
    if(f.op==='setIfCondition'){
      if(hit)notes.push('条件成立でダメージは '+f.value);
      return {dmg:hit?f.value:base, notes:notes};
    }
    if(hit)notes.push('条件成立で +'+f.amount);
    return {dmg:base+(hit?f.amount:0), notes:notes};
  }
  notes.push('未対応のダメージ式: '+f.op);
  return {dmg:base, notes:notes};
};

/* ---------- 継続効果の実効値計算（試作レジストリの考え方を接続） ---------- */
function sidePokesArr(side){ var a=[]; if(side.active)a.push(side.active); return a.concat(side.bench); }
function hasInField(side, name){ return sidePokesArr(side).some(function(p){return officialCardName(p.name)===name}); }
/* にげるコスト: add 合算 → setToZero があれば 0 → 0 未満にならない（設計書 7.1 の適用規則） */
window.catalogRetreatCost=function(state, sideKey, poke){
  if(!poke)return 0;
  var total=CAT_RETREAT[poke.name]!=null?CAT_RETREAT[poke.name]:0;
  var toZero=false;
  var side=sideOfKey(state, sideKey);
  /* スカイライン（ラティアスex）: 自分のたねポケモンのにげるコストを 0 にする */
  if(hasInField(side,'ラティアスex')&&isBasicPokemon(poke.name))toZero=true;
  /* ポケモンのどうぐ（$host）: 付着中だけ、そのどうぐの継続効果を適用する。
     ふうせんは retreatCost への add(-2)。add は合算し、setToZero があれば
     最後に 0 にし、実効値は 0 未満にならない（設計書 7.1 の適用規則）。 */
  if(poke.tool&&!toolEffectsNegated(state)){
    var toolDef=CAT_DEF_BY_NAME[poke.tool.name];
    if(toolDef)defActions(toolDef).forEach(function(act){
      (act.continuousEffects||[]).forEach(function(eff){
        var mod=eff.modify||{};
        if(eff.appliesTo!=='$host'||mod.field!=='retreatCost')return;
        if(mod.operation==='add')total+=(mod.value||0);
        else if(mod.operation==='setToZero')toZero=true;
      });
    });
  }
  if(toZero)total=0;
  return Math.max(0,total);
};
/* ワザを使うためのコストの実効値（継続効果 modify.field: attackCost）。
   発生源は、そのポケモン自身の特性（appliesTo: "$self"。特性がなくなっていれば効かない）と、場のスタジアム
   （appliesTo.filter に合うポケモン）。
     set    : {attackName, energyTypes}            コストを energyTypes に置き換える（アンチプラズマ）
     add    : {energyTypes}                        コストに energyTypes を足す（夜の鉱山）
     reduce : {attackName, energyType, count}      energyType のコストを count 個減らす。そのタイプのぶんだけ（ろうれんのわざ）
   attackName は省略すると全部のワザ。set → add → reduce の順に固定して適用する（重なる裁定は未確認で、
   今のカードプールでは重ならない。docs/engine-extension-1-design-2026-12-16.md 第1節）。
   変える効果が無ければ、印刷されたコストの配列をそのまま返す（呼び出し側で書き換えないこと） */
var ATTACK_COST_OPS=['set','add','reduce'];
function attackCostEffectsOf(def){
  if(!def.__attackCostEffects){
    var out=[];
    defActions(def).forEach(function(a){ (a.continuousEffects||[]).forEach(function(e){
      if(e.kind==='modifier'&&e.modify&&e.modify.field==='attackCost')out.push({effect:e, ability:a.kind==='ability'});
    }); });
    Object.defineProperty(def, '__attackCostEffects', {value:out}); /* 列挙されない（snapshot_hash に入れない） */
  }
  return def.__attackCostEffects;
}
window.catalogAttackCost=function(state, sideKey, poke, atk){
  var printed=(atk&&atk.cost)||[];
  state=state||S;
  if(!state||!poke||!atk||!sideKey)return printed;
  var mods=[], def=CAT_DEF_BY_NAME[poke.name], st=stadiumDefOf(state);
  if(def)attackCostEffectsOf(def).forEach(function(x){
    if(x.effect.appliesTo!=='$self')return;
    if(x.ability&&abilityNegatedIn(state, poke))return;
    mods.push(x.effect);
  });
  if(st)attackCostEffectsOf(st).forEach(function(x){
    var at=x.effect.appliesTo;
    if(at&&typeof at==='object'&&pokeMatchesFilterBase(poke, at.filter))mods.push(x.effect);
  });
  if(!mods.length)return printed;
  var cost=printed.slice();
  ATTACK_COST_OPS.forEach(function(op){
    mods.forEach(function(e){
      var m=e.modify, v=m.value||{};
      if(m.operation!==op||(v.attackName&&v.attackName!==atk.n))return;
      if(e.condition&&!evalDeclaration(state, sideKey, e.condition, null, {source:poke}))return;
      if(op==='set')cost=(v.energyTypes||[]).map(catType);
      else if(op==='add')cost=cost.concat((v.energyTypes||[]).map(catType));
      else for(var n=catalogCount(state, sideKey, v.count, {source:poke}); n>0; n--){
        var ix=cost.indexOf(catType(v.energyType)); if(ix<0)break;
        cost.splice(ix,1);
      }
    });
  });
  return cost;
};
/* このポケモンは今ワザを使えないか（継続効果 attackUsage の prohibit。パワーセーバー、きどうせいげん）。
   使えないときは、その特性の名前を返す。特性がなくなっていれば制限も無い */
window.catalogAttackBan=function(state, sideKey, poke){
  state=state||S;
  var def=poke&&CAT_DEF_BY_NAME[poke.name]; if(!state||!def||!sideKey)return null;
  var act=defActions(def).filter(function(a){
    return (a.continuousEffects||[]).some(function(e){
      var m=e.modify||{};
      return e.kind==='prohibition'&&e.appliesTo==='$self'&&m.field==='attackUsage'&&m.operation==='prohibit'
        &&(!e.condition||evalDeclaration(state, sideKey, e.condition, null, {source:poke}));
    })&&!(a.kind==='ability'&&abilityNegatedIn(state, poke));
  })[0];
  return act?act.name:null;
};
/* 対戦中の盤面 S の場のポケモンについての実効コスト（持ち主は場から特定する） */
function effectiveCostInPlay(p, atk){
  var loc=locatePoke(p);
  return window.catalogAttackCost(S, loc&&loc.sideKey, p, atk);
}
/* 場のスタジアムが「ポケモンのどうぐの効果をなくす」継続効果（toolEffects の negate）を
   宣言していれば true（ジャミングタワー）。どうぐ自体は付いたまま残る */
function toolEffectsNegated(state){
  var st=state&&state.stadium; if(!st)return false;
  var def=CAT_DEF_BY_NAME[typeof normalizeCardName==='function'?normalizeCardName(st):st]; if(!def)return false;
  return defActions(def).some(function(act){
    return (act.continuousEffects||[]).some(function(e){ var m=e.modify||{}; return e.kind==='prohibition'&&m.field==='toolEffects'&&m.operation==='negate'; });
  });
}
window.toolEffectsNegated=toolEffectsNegated;
/* きぜつしたポケモンについて、相手がとるサイドの枚数（継続効果 prizesTakenOnKnockOut を反映）。
   リーリエのしんじゅ: 付けている「リーリエのポケモン」がワザのダメージできぜつしたら 1 枚少ない。
   cause は きぜつチェックポイントの原因（'attackDamage' ＝ 相手のワザのダメージ） */
window.catalogPrizesForKO=function(poke, cause, ownerKey){
  var n=prizeValueOf(poke.name);
  /* レガシーエネルギー: 相手のワザのダメージできぜつしたとき、対戦中1回だけ1枚少ない。
     使った記録は持ち主の側に残す（公開情報。projectView にも渡す）。koByAttackDamage は、手順の damage で倒された印 */
  var kSide=ownerKey&&sideOfKey(S, ownerKey);
  if(kSide&&(cause==='attackDamage'||poke.koByAttackDamage))normalizeAttachedEnergies(poke).forEach(function(rec){
    energyHostEffects(specialEnergyDef(rec.name), poke, 'prizesTakenOnKnockOut').forEach(function(e){
      var v=e.modify.value, used=kSide.usedOncePerGame||{};
      if(v.oncePerGame&&used[rec.name])return;
      if(v.oncePerGame){ used[rec.name]=true; kSide.usedOncePerGame=used; }
      n+=v.amount;
      clog(poke.name+' の '+rec.name+' の効果で、とられるサイドは '+Math.abs(v.amount)+' 枚少なくなる');
    });
  });
  if(poke.tool&&!toolEffectsNegated(S)){
    var td=CAT_DEF_BY_NAME[poke.tool.name];
    if(td)defActions(td).forEach(function(act){
      (act.continuousEffects||[]).forEach(function(e){
        var m=e.modify||{}, v=m.value||{};
        if(e.appliesTo!=='$host'||m.field!=='prizesTakenOnKnockOut'||m.operation!=='add')return;
        if(v.cause&&v.cause!==cause)return;
        if(v.hostFilter&&!pokeMatchesFilter(poke, v.hostFilter))return;
        n+=(v.amount||0);
        clog(poke.name+' の '+poke.tool.name+' の効果で、とられるサイドは '+Math.abs(v.amount||0)+' 枚少なくなる');
      });
    });
  }
  return Math.max(0,n);
};
/* ---------- 2026-12-12 メガルカリオex対応で追加した継続効果の実効値 ---------- */
/* 場のスタジアムの定義（2枚1組のスタジアムも、場にあるのは片方の名前で記録する） */
function stadiumDefOf(state){
  var st=state&&state.stadium; if(!st)return null;
  return CAT_DEF_BY_NAME[typeof normalizeCardName==='function'?normalizeCardName(st):st]||null;
}
function stadiumEffects(state){
  var def=stadiumDefOf(state); if(!def)return [];
  var out=[]; defActions(def).forEach(function(a){ (a.continuousEffects||[]).forEach(function(e){ out.push(e); }); });
  return out;
}
/* 特性がなくなっているか（ロケット団の監視塔＝無色、伝説の溶岩洞＝進化ポケモン）。
   スタジアムの継続効果 prohibition ability negate の appliesTo.filter で判定する */
function abilityNegatedIn(state, p){
  if(!p)return false;
  return stadiumEffects(state).some(function(e){
    var m=e.modify||{}; if(e.kind!=='prohibition'||m.field!=='ability'||m.operation!=='negate')return false;
    var f=(e.appliesTo&&e.appliesTo.filter)||null;
    return pokeMatchesFilterBase(p, f);
  });
}
window.catalogAbilityNegated=function(p){ return abilityNegatedIn(S, p); };
/* 場のポケモンのタイプ（メレシー「ダブルタイプ」の types set を反映。特性がなくなっていれば元のタイプ） */
function pokeTypesIn(state, p){
  if(!p)return [];
  var def=CAT_DEF_BY_NAME[p.name];
  var base=def?def.types.map(catType):[pk(p.name).type];
  if(!def)return base;
  var set=null;
  defActions(def).forEach(function(a){
    (a.continuousEffects||[]).forEach(function(e){
      var m=e.modify||{};
      if(e.appliesTo==='$self'&&m.field==='types'&&m.operation==='set'&&m.value&&m.value.types){
        if(a.kind==='ability'&&abilityNegatedIn(state, p))return;
        set=m.value.types.map(catType);
      }
    });
  });
  return set||base;
}
window.catalogPokeTypes=function(p, state){ return pokeTypesIn(state||S, p); };
/* 最大HP（ヒーローマント +100、グラビティーマウンテン 2進化 -30）。p.hp を実効値に揃える */
function maxHpOf(state, p){
  var hp=pk(p.name).hp||p.hp;
  if(p.tool&&!toolEffectsNegated(state)){
    var td=CAT_DEF_BY_NAME[p.tool.name];
    if(td)defActions(td).forEach(function(a){ (a.continuousEffects||[]).forEach(function(e){
      var m=e.modify||{}; if(e.appliesTo!=='$host'||m.field!=='maxHp'||m.operation!=='add')return;
      /* hostFilter: 付けているポケモンの条件（シロナのパワーウエイトは「シロナのポケモン」だけ） */
      if(m.value&&m.value.hostFilter&&!pokeMatchesFilterBase(p, m.value.hostFilter))return;
      hp+=((m.value&&m.value.amount)||0);
    }); });
  }
  normalizeAttachedEnergies(p).forEach(function(rec){ /* グロウ草エネルギー: 1枚ごとに足す */
    energyHostEffects(specialEnergyDef(rec.name), p, 'maxHp').forEach(function(e){ hp+=e.modify.value.amount||0; });
  });
  stadiumEffects(state).forEach(function(e){
    var m=e.modify||{}; if(e.kind!=='modifier'||m.field!=='maxHp'||m.operation!=='add')return;
    var f=(e.appliesTo&&e.appliesTo.filter)||null;
    if(pokeMatchesFilterBase(p, f))hp+=((m.value&&m.value.amount)||0);
  });
  return Math.max(10, hp);
}
window.catalogRefreshMaxHp=function(state){
  state=state||S; if(!state||!state.you||!state.cpu)return;
  ['you','cpu'].forEach(function(k){
    var sd=state[k]; [sd.active].concat(sd.bench||[]).forEach(function(p){
      if(!p||p.name==='（未公開）'||!PK[p.name])return;
      var hp=maxHpOf(state, p); p.hp=hp; p.maxhp=hp;
    });
  });
};
/* ---------- ワザのダメージの加算と軽減（第2弾 2b） ----------
   計算の順番は、基本と式 → 攻撃側の加算 → 弱点 → 抵抗力 → 受ける側の軽減。0未満にはしない
   （順番の公式資料は未確認の仮実装。docs/engine-extension-2-gatea-review-2026-12-16.md）。
   calcAttackDamage、damageAgainstTarget、手順の damage、cpuEstDamage の4経路が、ここの2つの関数を使う。
   value は {amount, count?, target?, hostFilter?, attackerFilter?, defenderFilter?}。count があれば amount×数 */
function modAmount(state, sideKey, v, source){
  return (v.amount||0)*(v.count?catalogCount(state, sideKey, v.count, {source:source}):1);
}
/* 定義の継続効果のうち、ダメージの修正（field: damage の add、damageTaken の reduce）だけ */
function damageEffectsOf(def, field){
  if(!def)return [];
  if(!def.__damageEffects){
    var out=[];
    defActions(def).forEach(function(a){ (a.continuousEffects||[]).forEach(function(e){
      var m=e.modify||{};
      if(e.kind==='modifier'&&((m.field==='damage'&&m.operation==='add')||(m.field==='damageTaken'&&m.operation==='reduce')))out.push(e);
    }); });
    Object.defineProperty(def, '__damageEffects', {value:out}); /* 列挙されない（snapshot_hash に入れない） */
  }
  return def.__damageEffects.filter(function(e){ return e.modify.field===field; });
}
function toolDamageEffects(state, p, field){
  return p.tool&&!toolEffectsNegated(state)?damageEffectsOf(CAT_DEF_BY_NAME[p.tool.name], field).filter(function(e){ return e.appliesTo==='$host'; }):[];
}
/* addModifier field damage の登録。「次の相手の番、このワザを受けたポケモンが使うワザのダメージは−30」（なきごえ）は
   受けたポケモンに、それ以外（パワープロテイン、からておうの稽古、コルニの本気）は使った側のこの番の加算として載せる */
function registerDamageModifier(ctx, e){
  var side=sideOfKey(S, ctx.actorKey), at=e.appliesTo||{}, v=(e.modify&&e.modify.value)||{};
  if(at.owner==='opponent'){
    var tp=(ctx.targetPoke&&locatePoke(ctx.targetPoke))?ctx.targetPoke:sideOfKey(S, oppKeyOf(ctx.actorKey)).active;
    if(!tp)return;
    if(attackEffectPrevented(ctx, tp)){ clog(tp.name+' はワザの効果を受けないため、ダメージは変わらない（置換／予防効果）'); return; }
    (tp.__attackMods||(tp.__attackMods=[])).push(timedPokeEffect(ctx, tp, e.duration, v.amount||0));
    clog(tp.name+' は次の相手の番、ワザのダメージが '+(v.amount>0?'+':'−')+Math.abs(v.amount||0));
    return;
  }
  if(!S.__damageMods)S.__damageMods=[];
  S.__damageMods.push({ownerKey:ctx.actorKey, ownAtSet:side.ownTurns, filter:at.filter||null, value:v, source:ctx.actionName});
  var who=at.filter&&at.filter.types?'自分の'+at.filter.types.join('・')+'タイプの':at.filter&&at.filter.isMegaEvolutionEx?'自分の「メガシンカex」の':'自分の';
  clog('この番、'+who+'ポケモンのワザの、相手のバトル'+(v.defenderFilter&&v.defenderFilter.isPokemonEx?'場の「ポケモンex」':v.defenderFilter&&JSON.stringify(v.defenderFilter).indexOf('isPokemonV')>=0?'場の「ポケモンex・V」':'ポケモン')+'へのダメージは +'+modAmount(S, ctx.actorKey, v));
}
/* 「次の相手の番、このポケモンが受けるワザのダメージは−30」（ガイアウェーブなど） */
function registerDamageReduction(ctx, e){
  var p=ctx.sourcePoke, n=(e.modify.value&&e.modify.value.amount)||0;
  if(!p||!locatePoke(p))return;
  (p.__damageReductions||(p.__damageReductions=[])).push(timedPokeEffect(ctx, p, e.duration, n));
  clog(p.name+' は次の相手の番、受けるワザのダメージが −'+n);
}
/* ポケモンにかかる、期限つきの効果。寿命の数え方は置換／予防効果と同じ（registeredReplacementLive） */
function timedPokeEffect(ctx, p, duration, amount){
  return {name:p.name, ownerKey:ctx.actorKey, duration:duration||'untilEndOfOpponentTurn', amount:amount,
    ownAtSet:sideOfKey(S, ctx.actorKey).ownTurns, oppAtSet:sideOfKey(S, oppKeyOf(ctx.actorKey)).ownTurns, source:ctx.actionName};
}
function timedPokeSum(state, p, list){
  return (list||[]).reduce(function(n,r){ return n+(registeredReplacementLive(state, p, r)?r.amount:0); },0);
}
/* attackerKey 側の攻撃ポケモンが与えるダメージへの加算（弱点計算の前）。defender を省くと相手のバトルポケモン。
   「相手のバトルポケモンへのダメージ」の加算は、targetZone が active のときだけ。なきごえの減少はベンチにも働く */
window.catalogDamageBonus=function(state, attackerKey, attacker, targetZone, defender){
  state=state||S; if(!state||!attacker)return 0;
  var side=sideOfKey(state, attackerKey), opp=sideOfKey(state, oppKeyOf(attackerKey));
  var sum=timedPokeSum(state, attacker, attacker.__attackMods);
  if(targetZone!=='active'||!side)return sum;
  var def=defender||(opp&&opp.active);
  function hits(v){ return !v.defenderFilter||!!(def&&pokeMatchesFilter(def, v.defenderFilter, state)); }
  /* この番だけの加算 */
  (state.__damageMods||[]).forEach(function(m){
    if(m.ownerKey!==attackerKey||m.ownAtSet!==side.ownTurns||!isTurnOf(state, attackerKey))return;
    if(pokeMatchesFilter(attacker, m.filter, state)&&hits(m.value))sum+=modAmount(state, attackerKey, m.value, attacker);
  });
  /* 攻撃するポケモンについているどうぐ */
  toolDamageEffects(state, attacker, 'damage').forEach(function(e){
    var v=e.modify.value||{};
    if((!v.hostFilter||pokeMatchesFilter(attacker, v.hostFilter, state))&&hits(v))sum+=modAmount(state, attackerKey, v, attacker);
  });
  /* 自分の場の特性（グローリーエール、ビクトリーエール）。2匹いれば2回ぶん足す */
  sidePokesArr(side).forEach(function(src){
    damageEffectsOf(CAT_DEF_BY_NAME[src.name], 'damage').forEach(function(e){
      var at=e.appliesTo, v=e.modify.value||{};
      if(!at||typeof at!=='object'||at.owner==='opponent'||abilityNegatedIn(state, src))return;
      if(pokeMatchesFilter(attacker, at.filter, state)&&hits(v))sum+=modAmount(state, attackerKey, v, src);
    });
  });
  return sum;
};
/* defender（相手側の場のポケモン）が受けるワザのダメージの軽減（弱点・抵抗力の後）。バトル場でもベンチでも働く。
   ignoreEffects のワザ（相手のバトルポケモンにかかっている効果を計算しない）では、呼び出し側が使わない */
window.catalogDamageReduction=function(state, attackerKey, attacker, defender){
  state=state||S; if(!state||!defender)return 0;
  var sum=timedPokeSum(state, defender, defender.__damageReductions);
  toolDamageEffects(state, defender, 'damageTaken').forEach(function(e){
    var v=e.modify.value||{};
    if(v.hostFilter&&!pokeMatchesFilter(defender, v.hostFilter, state))return;
    if(v.attackerFilter&&!(attacker&&pokeMatchesFilter(attacker, v.attackerFilter, state)))return;
    sum+=modAmount(state, oppKeyOf(attackerKey), v, defender);
  });
  return sum;
};
/* ワザの表示用情報: 公式テキストと、ダメージの形。
   ダメージが damage.base/formula ではなく効果プログラムにあるワザ
   （きょくらいごう「トラッシュした枚数×70」= amount.kind perBoundVariable）は perCount に倍率を返す。
   dealsDamage が false のワザ（はじけるほうこう等）はダメージ表記をしない。 */
window.catalogAttackInfo=function(atk){
  var a=atk&&atk.__actionId&&CAT_ACTION_BY_ID[atk.__actionId];
  var info={text:(a&&a.officialText)||'', perCount:null, programDamage:false, dealsDamage:false};
  (function scan(x){
    if(!x||typeof x!=='object')return;
    if(Array.isArray(x)){ x.forEach(scan); return; }
    if(x.op==='damage'&&!(x.target&&x.target.owner==='self')){
      info.programDamage=true;
      if(x.amount&&x.amount.kind==='perBoundVariable'&&info.perCount==null)info.perCount=x.amount.per||0;
      if(x.perTargetHits&&info.perCount==null){ info.perCount=x.perTargetHits; info.perHits=true; }
      if(x.amount&&x.amount.kind==='perCount'&&info.perCount==null){ info.perCount=x.amount.per||0; info.perTarget=true; }
    }
    Object.keys(x).forEach(function(k){ if(k!=='target'&&k!=='amount')scan(x[k]); });
  })(a&&a.effectProgram);
  /* 選んだ枚数でダメージが決まるワザ（ロケットフェザー）: 選ぶ前は数えられないので、倍率だけを出す。
     基本のダメージがあるワザ（メタリックハンマー）は、本体が「150+」の形で出す */
  var fv=atk&&atk.formula;
  if(fv&&fv.count&&fv.count.kind==='variable'&&!atk.dmg)info.perCount=fv.per||0;
  info.dealsDamage=!!((atk&&atk.dmg)||(atk&&atk.formula)||info.programDamage);
  return info;
};
/* ワザの付帯情報（弱点・抵抗力・相手のバトルポケモンにかかっている効果を計算しない／失敗条件） */
window.catalogAttackMeta=function(atk){
  var a=atk&&atk.__actionId&&CAT_ACTION_BY_ID[atk.__actionId];
  var d=(a&&a.damage)||{}, w=!!(d.ignoreWeaknessResistance||d.ignoreWeakness), r=!!(d.ignoreWeaknessResistance||d.ignoreResistance);
  /* ignoreEffects: 「相手のバトルポケモンにかかっている効果を計算しない」。ワザのダメージを受けない効果
     （置換・予防）を飛ばす。ワザの追加効果への予防と、弱点を変えるフェアリーゾーンは飛ばさない（後者は裁定未確認の仮実装） */
  return {ignoreWR:w&&r, ignoreWeakness:w, ignoreResistance:r, ignoreEffects:!!d.ignoreEffectsOnDefender, failsUnless:(a&&a.attackFailsUnless)||null};
};
window.catalogAttackFails=function(state, attackerKey, atk){
  var meta=window.catalogAttackMeta(atk);
  return !!(meta.failsUnless&&!evalDeclaration(state, attackerKey, meta.failsUnless, null));
};
/* フェアリーゾーン（リーリエのピッピex）: ピッピex の「相手の場のドラゴンポケモン全員」の弱点が超になる。
   attackerKey 側の場に（特性がなくなっていない）ピッピex がいて、defender が相手側のドラゴンなら 'psychic'、
   それ以外は null（印刷された弱点のまま）。ベンチのピッピex でも働く */
window.catalogWeaknessOverrideType=function(state, attackerKey, defender){
  state=state||S; if(!state||!attackerKey||!defender)return null;
  if(pokeTypesIn(state, defender).indexOf('dragon')<0)return null;
  return sidePokesArr(sideOfKey(state, attackerKey)).some(function(p){
    return p.name==='リーリエのピッピex'&&!abilityNegatedIn(state, p);
  })?'psychic':null;
};
/* 弱点・抵抗力（攻撃側の実効タイプで判定）。attackerKey を渡すと、防御側の弱点を変える効果
   （フェアリーゾーン）も反映する。抵抗力は変わらない。戻り値 {weak, resist, weaknessOverride} */
window.catalogWeakResist=function(state, attacker, defender, attackerKey){
  var od=pk(defender.name);
  var ts=pokeTypesIn(state||S, attacker);
  var ov=window.catalogWeaknessOverrideType(state, attackerKey, defender), weakType=ov||od.weak;
  return {weaknessOverride:ov, weak:!!(weakType&&ts.indexOf(weakType)>=0), resist:!!(od.resist&&ts.indexOf(od.resist)>=0)};
};
window.catalogBenchLimit=function(state, sideKey){
  var limit=RULE_PARAMS.benchMax;
  if(state.stadium==='ゼロの大空洞'){
    var side=sideOfKey(state, sideKey);
    if(sidePokesArr(side).some(function(p){return !!pk(p.name).terastal}))limit=8;
  }
  return limit;
};

/* ================= 特殊状態（どく等）の基盤 =================
   状態はポケモンオブジェクトの conditions（特殊状態名の配列）に保持する。
   公式ライフサイクル: 特殊状態はバトルポケモンだけがなり、ベンチへ下がる／
   進化する／場を離れるとすべて回復する。ねむり・まひ・こんらんは互いに
   排他で、新しいものが古いものを置き換える。どく・やけどは共存できる。
   ポケモンチェックでは、どく（規定1個）・やけど（規定2個＋回復コイン）を
   処理し、継続効果レジストリ（checkupDamageCounters）を参照して加算する。 */
var COND_EXCLUSIVE=['asleep','paralyzed','confused'];
var COND_LABEL={poisoned:'どく',burned:'やけど',asleep:'ねむり',paralyzed:'まひ',confused:'こんらん'};
var CHECKUP_BASE_COUNTERS={poisoned:1,burned:2};
function pokeConditions(p){ if(!p)return []; if(!Array.isArray(p.conditions))p.conditions=[]; return p.conditions; }
function hasCondition(p, cond){ return pokeConditions(p).indexOf(cond)>=0; }
function condLog(text){ if(typeof S!=='undefined'&&S&&typeof addLog==='function')addLog('attack',text,'public'); }
/* ---------- 付着エネルギーの特定と、特殊エネルギーによる特殊状態の予防・回復 ----------
   付着エネルギーは {name, definitionId, type} のレコードで保持する。
   本体の makeAttachedEnergy は名前とタイプまでを作るため、ここでカタログの
   definitionId を補う。旧データ／検証コードがタイプ文字列だけを入れた場合は、
   そのタイプの基本エネルギーとして正規化する（タイプで数える従来処理は、
   本体側が attachedEnergyType でレコードからタイプを取り出すため互換を保つ）。
   予防の有無はカード名の特例では判定せず、seed の継続効果宣言
   （kind: prohibition / appliesTo: $host / modify.field: specialConditions /
   operation: preventAndRemove）を、定義にその宣言を持つエネルギーが
   水ポケモンについているかで判定する。バブル水エネルギーが該当する。 */
function normalizeAttachedEnergyRecord(e){
  if(e&&typeof e==='object'&&e.name){
    if(!e.type)e.type=attachedEnergyType(e);
    if(!e.definitionId){
      var known=CAT_DEF_BY_NAME[e.name];
      if(known)e.definitionId=known.definitionId;
    }
    return e;
  }
  var name=attachedEnergyName(e);
  var type=attachedEnergyType(e);
  var def=CAT_DEF_BY_NAME[name];
  return {name:name, definitionId:def?def.definitionId:null, type:type};
}
function normalizeAttachedEnergies(p){
  if(!p)return [];
  if(!Array.isArray(p.energies))p.energies=[];
  p.energies=p.energies.map(normalizeAttachedEnergyRecord);
  return p.energies;
}
/* スタジアムの継続効果による特殊状態の予防・回復（お祭り会場「エネルギーがついているおたがいのポケモン全員は、
   特殊状態にならず、受けている特殊状態は、すべて回復する」）。seed の宣言（kind: prohibition / appliesTo: 場の TargetSpec /
   modify.field: specialConditions / operation: preventAndRemove）を持つスタジアムが場にあり、ポケモンが
   appliesTo.filter（お祭り会場は minAttachedEnergy: 1）に合うかで判定する */
function stadiumConditionProtection(p){
  if(typeof S==='undefined'||!S||!S.stadium)return null;
  var def=CAT_DEF_BY_NAME[S.stadium];
  if(!def)return null;
  var acts=CAT_ACTIONS_BY_DEF[def.definitionId]||[];
  for(var ai=0;ai<acts.length;ai++){
    var effs=acts[ai].continuousEffects||[];
    for(var ei=0;ei<effs.length;ei++){
      var eff=effs[ei], mod=eff.modify||{}, at=eff.appliesTo;
      if(eff.kind!=='prohibition'||!at||typeof at!=='object'||at.zone!=='field'||mod.field!=='specialConditions'||mod.operation!=='preventAndRemove')continue;
      if(at.owner!=='both'){ var pl=locatePoke(p); var rel=pl?(pl.sideKey===S.stadiumOwner?'self':'opponent'):null; if(rel!==at.owner)continue; }
      if(at.filter&&!pokeMatchesFilter(p, at.filter, S))continue;
      return {record:{name:S.stadium}, definition:def, action:acts[ai], effect:eff, stadium:true};
    }
  }
  return null;
}
function specialConditionProtection(p){
  if(!p)return null;
  var stProt=stadiumConditionProtection(p);
  if(stProt)return stProt;
  var records=normalizeAttachedEnergies(p);
  var hostDef=CAT_DEF_BY_NAME[p.name];
  var hostTypes=hostDef?(hostDef.types||[]).map(catType):[pk(p.name).type];
  if(hostTypes.indexOf('water')<0)return null;
  for(var i=0;i<records.length;i++){
    var rec=records[i];
    var def=CAT_DEF_BY_ID[rec.definitionId]||CAT_DEF_BY_NAME[rec.name];
    if(!def||def.category!=='energy')continue;
    var acts=CAT_ACTIONS_BY_DEF[def.definitionId]||[];
    for(var ai=0;ai<acts.length;ai++){
      var effs=acts[ai].continuousEffects||[];
      for(var ei=0;ei<effs.length;ei++){
        var eff=effs[ei], mod=eff.modify||{};
        if(eff.kind==='prohibition'&&eff.appliesTo==='$host'&&mod.field==='specialConditions'&&mod.operation==='preventAndRemove'){
          return {record:rec, definition:def, action:acts[ai], effect:eff};
        }
      }
    }
  }
  return null;
}
function refreshSpecialConditionProtection(p){
  var prot=specialConditionProtection(p);
  if(prot&&pokeConditions(p).length){
    p.conditions=[];
    if(p.paralyzedAtOwnTurns!=null)delete p.paralyzedAtOwnTurns;
    condLog(p.name+' は '+prot.record.name+' の効果で、受けている特殊状態がすべて回復した');
    return true;
  }
  return false;
}
function refreshAllSpecialConditionProtections(){
  if(typeof S==='undefined'||!S||!S.you)return;
  ['you','cpu'].forEach(function(k){ sidePokesArr(sideOfKey(S,k)).forEach(function(p){ refreshSpecialConditionProtection(p); }); });
}
window.normalizeAttachedEnergies=normalizeAttachedEnergies;
window.specialConditionProtection=specialConditionProtection;
window.refreshSpecialConditionProtection=refreshSpecialConditionProtection;
window.attachEnergyToPoke=function(p, cardOrRecord){
  if(!p)return null;
  var rec=normalizeAttachedEnergyRecord(cardOrRecord);
  if(!window.catalogCanAttachEnergy(rec.name, p)){ /* つけられないポケモンについたら、その場でトラッシュ（ロケット団エネルギー） */
    var loc=locatePoke(p); if(loc)loc.side.trash.push({name:rec.name, kind:'energy'});
    clog(rec.name+' は '+p.name+' につけられないため、トラッシュした');
    return null;
  }
  normalizeAttachedEnergies(p).push(rec);
  refreshSpecialConditionProtection(p);
  return rec;
};
var __origMakeAttachedEnergy=makeAttachedEnergy;
window.makeAttachedEnergy=function(card){
  return normalizeAttachedEnergyRecord(__origMakeAttachedEnergy(card));
};
/* 手動付着・CPU・トレーナーズ効果など、本体側の経路で付着が起きた場合も、
   Move の完了直後に予防対象の回復を取りこぼさないよう一括で照合する。
   付ける処理そのものは従来経路のままで、ここでは継続効果の不変条件だけを保つ。 */
var __origApplyMoveBubble=applyMove;
window.applyMove=function(state, move){
  var r=__origApplyMoveBubble(state, move);
  if(state&&typeof S!=='undefined'&&state===S)refreshAllSpecialConditionProtections();
  return r;
};
window.applySpecialCondition=function(p, cond, sourceLabel){
  if(!p||!COND_LABEL[cond])return false;
  normalizeAttachedEnergies(p);
  var prot=specialConditionProtection(p);
  if(prot){
    condLog(p.name+' は '+prot.record.name+' の効果で、特殊状態にならない');
    return false;
  }
  var cs=pokeConditions(p);
  if(COND_EXCLUSIVE.indexOf(cond)>=0){
    for(var i=cs.length-1;i>=0;i--)if(COND_EXCLUSIVE.indexOf(cs[i])>=0)cs.splice(i,1);
  }
  if(cs.indexOf(cond)>=0)return false;
  cs.push(cond);
  if(cond==='paralyzed'){ var loc=locatePoke(p); p.paralyzedAtOwnTurns=loc?sideOfKey(S,loc.sideKey).ownTurns:0; }
  condLog(p.name+' は '+COND_LABEL[cond]+' になった'+(sourceLabel?'（'+sourceLabel+'）':''));
  return true;
};
window.removeSpecialCondition=function(p, cond){
  var cs=pokeConditions(p), ix=cs.indexOf(cond);
  if(ix<0)return false;
  cs.splice(ix,1);
  condLog(p.name+' の '+COND_LABEL[cond]+' が回復した');
  return true;
};
window.clearSpecialConditions=function(p){
  if(p&&pokeConditions(p).length){ p.conditions=[]; condLog(p.name+' の特殊状態がすべて回復した'); }
};
/* 継続効果レジストリ参照: ポケモンチェックで cond が poke にのせるダメカン数。
   カタログの continuousEffects（modify.field: checkupDamageCounters）を走査し、
   発生源の在場と sourceZone、appliesTo（コントローラ基準の owner / zone、
   filter.hasCondition）の成立分を規定数に加算する（設計書 7.1 / v1.2.7）。 */
window.catalogCheckupCounters=function(state, targetSideKey, poke, cond){
  if(!poke||!hasCondition(poke, cond))return 0;
  var total=CHECKUP_BASE_COUNTERS[cond]||0;
  SNAP.actions.forEach(function(act){
    (act.continuousEffects||[]).forEach(function(eff){
      var mod=eff.modify||{};
      if(mod.field!=='checkupDamageCounters'||mod.operation!=='add')return;
      if(!mod.value||mod.value.condition!==cond)return;
      var srcDef=CAT_DEF_BY_ID[act.definitionId]; if(!srcDef)return;
      ['you','cpu'].forEach(function(ck){
        var sd=sideOfKey(state, ck), src=null, srcZone=null;
        if(sd.active&&sd.active.name===srcDef.name){ src=sd.active; srcZone='active'; }
        else{ for(var bi=0;bi<sd.bench.length;bi++)if(sd.bench[bi].name===srcDef.name){ src=sd.bench[bi]; srcZone='bench'; break; } }
        if(!src)return;
        if(eff.sourceZone&&eff.sourceZone!=='field'&&srcZone!==eff.sourceZone)return;
        var at=eff.appliesTo||{};
        if(typeof at!=='object')return;
        var wantKey=at.owner==='opponent'?oppKeyOf(ck):ck;
        if(wantKey!==targetSideKey)return;
        if(at.zone==='active'&&sideOfKey(state,targetSideKey).active!==poke)return;
        var f=at.filter&&at.filter.hasCondition;
        if(f){ var want=Array.isArray(f)?f:[f]; if(!want.some(function(c){return hasCondition(poke,c)}))return; }
        total+=mod.value.amount;
      });
    });
  });
  return total;
};
/* ポケモンチェックの特殊状態の確認順（公式）:
   上級プレイヤー用ルールガイド Ver.3.4 F章「ポケモンチェックの手順」では、
   1. 特殊状態を【どく】・【やけど】・【ねむり】・【マヒ】の順に確認する
      （確認は、おたがいのポケモンに対して、同時に行う）
   2. ポケモンチェックではたらく特性やトレーナーズの効果を確認する
   3. きぜつの確認（残りHPがなくなったポケモンは、ここではじめてきぜつする）
   と定められている。したがって本実装でも、両者のバトルポケモンについて
   上記の固定順で特殊状態を処理し（付けられた順ではない）、ダメカンを
   すべて置き終えてから、本体の pokemonCheck が1回のきぜつチェック
   ポイントでまとめてKOを確認する（片方ずつ処理して都度KO判定する
   方式ではない。それが公式の「同時に行う／きぜつの確認は最後」に対応する）。
   手順2に相当する「ポケモンチェックのたび」誘発する特性は現行カタログに
   無く、もうどくしはいは手順1のどく計算への修整として
   catalogCheckupCounters で織り込んでいる。 */
var CHECKUP_CONDITION_ORDER=['poisoned','burned','asleep','paralyzed'];
function runCatalogCheckup(){
  ['you','cpu'].forEach(function(k){
    var sd=sideOfKey(S,k), p=sd.active; if(!p)return;
    refreshSpecialConditionProtection(p);
    CHECKUP_CONDITION_ORDER.forEach(function(cond){
      if(!hasCondition(p, cond))return;
      if(cond==='poisoned'||cond==='burned'){
        var n=window.catalogCheckupCounters(S, k, p, cond);
        if(n>0){
          placeDamageCounters(p, n);
          condLog((k==='you'?'自分':'相手')+' の '+p.name+' は '+COND_LABEL[cond]+' でダメカン '+n+' 個を受けた（ポケモンチェック）');
        }
        if(cond==='burned'&&rng()<0.5)window.removeSpecialCondition(p,'burned');
      }else if(cond==='asleep'){
        if(rng()<0.5)window.removeSpecialCondition(p,'asleep');
      }else if(cond==='paralyzed'){
        /* まひは、受けたポケモンの番を1回はさむとチェックで回復する */
        if(sd.ownTurns>(p.paralyzedAtOwnTurns||0))window.removeSpecialCondition(p,'paralyzed');
      }
    });
  });
}
var __origPokemonCheck=pokemonCheck;
window.pokemonCheck=function(){
  if(typeof S!=='undefined'&&S&&!S.over&&S.setupComplete){ energyTurnEnd(); runCatalogCheckup(); }
  return __origPokemonCheck();
};

/* ================= 置換／予防効果レジストリ（設計書 7.1 / 7.2） =================
   「ワザの事象を受けない」形の置換効果（handlerProgram が空＝事象の無効化）を、
   カード名に依存しない一般機構として扱う。
   事象の種類（replaces.event）:
     - attackDamageOrEffect : ワザのダメージと効果の両方を受けない（例: あなをほる）
     - attackDamage         : ワザのダメージだけを受けない
     - attackEffect         : ワザのダメージ以外の効果だけを受けない
   任意の絞り込み replaces.attackerFilter（FilterExpr）: 攻撃してくるポケモンが
     一致するときだけ無効化する（例:「ポケモンex からワザのダメージを受けない」）。
   登録経路は2つ:
     (1) addModifier（ワザ等の解決中に登録）: 対象ポケモンの __replacements に載せる。
         持続期間は untilEndOfTurn / untilEndOfOpponentTurn / untilEndOfNextTurn /
         permanent / whileSourceInPlay に対応する。
     (2) 行動定義の continuousEffects（常時効果）: 場の発生源から毎回集める。
         発生源はポケモン（特性。sourceZone と ロケット団の監視塔 を考慮）、
         ポケモンのどうぐ・特殊エネルギー（appliesTo: "$host"）。
         appliesTo は "$self" / "$host" / TargetSpec（owner・zone・filter。発生源の
         持ち主基準）、condition は持ち主基準で evalDeclaration により判定する。
   ポケモンにかかる効果なので、(1) はベンチへ下がると消え（renderAll の不変条件）、
   進化・入れ替えで名前が変わった場合も失効扱いにする。
   未対応（理由を明記）:
     - handlerProgram が空でない「〜するかわりに別の処理をする」形。置換後の処理を
       解決窓（5.5）のどこで実行するかを決める必要があり、該当カードもまだ無い。
     - ワザ以外の事象（きぜつ、特性・トレーナーズの効果等）の置換。
   複数の無効化が同時に成立しても結果は同じ（どれか1つで無効）なので、
   適用順の選択（7.2）は無効化形では不要。 */
var REPLACEMENT_EVENTS={attackDamageOrEffect:{damage:true, effect:true}, attackDamage:{damage:true}, attackEffect:{effect:true}};
var REPLACEMENT_DURATIONS=['untilEndOfTurn','untilEndOfOpponentTurn','untilEndOfNextTurn','permanent','whileSourceInPlay'];
function replacementSupported(e){
  if(!e||e.kind!=='replacement')return false;
  var r=e.replaces||{};
  if(!REPLACEMENT_EVENTS[r.event])return false;
  var hp=r.handlerProgram;
  if(hp&&hp.steps&&hp.steps.length)return false; /* 「かわりに別の処理」形は未対応 */
  if(e.duration&&REPLACEMENT_DURATIONS.indexOf(e.duration)<0)return false;
  return true;
}
var REPLACEMENT_LABEL={attackDamageOrEffect:'ワザのダメージや効果', attackDamage:'ワザのダメージ', attackEffect:'ワザの効果'};
var REPLACEMENT_DURATION_LABEL={untilEndOfTurn:'この番', untilEndOfOpponentTurn:'次の相手の番', untilEndOfNextTurn:'次の自分の番の終わりまで', permanent:'場にいるかぎり', whileSourceInPlay:'場にいるかぎり'};
/* 登録済み（addModifier 由来）の1件が、いま有効かどうか */
function registeredReplacementLive(state, poke, r){
  if(poke.name!==r.name)return false; /* 進化・入れ替えで個体が変わったら効果は消える */
  var own=sideOfKey(state, r.ownerKey), opp=sideOfKey(state, oppKeyOf(r.ownerKey));
  if(!own||!opp)return false;
  switch(r.duration){
    case 'untilEndOfTurn': return own.ownTurns===r.ownAtSet&&isTurnOf(state, r.ownerKey);
    case 'untilEndOfOpponentTurn': return opp.ownTurns>r.oppAtSet&&opp.ownTurns<=r.oppAtSet+1&&isTurnOf(state, oppKeyOf(r.ownerKey));
    case 'untilEndOfNextTurn': return own.ownTurns<=r.ownAtSet+1;
    default: return true; /* permanent / whileSourceInPlay: ポケモンが場にいる間 */
  }
}
/* 常時効果（continuousEffects）由来の置換を、poke（持ち主 pokeKey、いる場所 zone）について集める。
   zone は、CPUの見積もりで「ベンチの相手を呼び出したら」を考えるときに、実際と違う場所を渡せる */
function staticReplacementsFor(state, poke, pokeKey, zone){
  var out=[];
  SNAP.actions.forEach(function(act){
    (act.continuousEffects||[]).forEach(function(eff){
      if(!replacementSupported(eff))return;
      var srcDef=CAT_DEF_BY_ID[act.definitionId]; if(!srcDef)return;
      if(eff.appliesTo==='$host'){
        /* どうぐ・特殊エネルギー: poke に付着しているときだけ */
        var attached=(poke.tool&&poke.tool.name===srcDef.name&&!toolEffectsNegated(state))||
          normalizeAttachedEnergies(poke).some(function(rec){return rec.definitionId===srcDef.definitionId||attachedEnergyName(rec)===srcDef.name});
        if(attached&&(!eff.replaces.hostFilter||pokeMatchesFilter(poke, eff.replaces.hostFilter, state)))out.push({event:eff.replaces.event, attackerFilter:eff.replaces.attackerFilter, source:srcDef.name});
        return;
      }
      if(srcDef.category!=='pokemon')return;
      ['you','cpu'].forEach(function(ck){
        var sd=sideOfKey(state, ck);
        var self=!eff.appliesTo||eff.appliesTo==='$self';
        (self?(ck===pokeKey?[poke]:[]):sidePokesArr(sd)).forEach(function(src){
          if(src.name!==srcDef.name)return;
          var srcZone=src===poke?zone:(sd.active===src?'active':'bench');
          if(eff.sourceZone&&eff.sourceZone!=='field'&&srcZone!==eff.sourceZone)return;
          if(act.kind==='ability'&&abilityNegatedIn(state, src))return; /* 特性がなくなっている */
          var at=eff.appliesTo;
          if(self){ /* 自分だけにかかる */ }
          else if(typeof at==='object'){
            var wantKey=at.owner==='opponent'?oppKeyOf(ck):ck;
            if(at.owner!=='both'&&at.owner!=='either'&&wantKey!==pokeKey)return;
            if((at.zone==='active'||at.zone==='bench')&&at.zone!==zone)return;
            if(at.filter&&!cardMatchesFilter({name:poke.name, kind:'pokemon'}, at.filter))return;
          }else return;
          if(eff.condition&&!evalDeclaration(state, ck, eff.condition, null, {source:src}))return;
          out.push({event:eff.replaces.event, attackerFilter:eff.replaces.attackerFilter, source:src.name});
        });
      });
    });
  });
  return out;
}
/* 盤面 state で、poke（持ち主 pokeKey、いる場所 zone）が、相手の atk のワザの kind（'damage' | 'effect'）を受けないかどうか。
   本番の計算（catalogAttackPrevented）とCPUの見積もり（catalogEstPrevented）が、同じこの判定を使う */
function attackPreventedIn(state, poke, pokeKey, zone, kind, atk){
  function hit(r){
    var ev=REPLACEMENT_EVENTS[r.event]; if(!ev||!ev[kind])return false;
    if(r.attackerFilter&&!(atk&&pokeMatchesFilter(atk, r.attackerFilter, state)))return false;
    return true;
  }
  var list=(poke.__replacements||[]).slice();
  if(poke.__attackShield){ /* 旧形式（あなをほる、更新前に登録された分）の互換 */
    var sh=poke.__attackShield;
    list.push({name:sh.name, ownerKey:sh.ownerKey, event:'attackDamageOrEffect', duration:'untilEndOfOpponentTurn', oppAtSet:sh.oppTurnsAtSet, ownAtSet:0});
  }
  var regs=list.filter(function(r){return registeredReplacementLive(state, poke, r)});
  for(var i=0;i<regs.length;i++)if(hit(regs[i]))return regs[i];
  var stat=staticReplacementsFor(state, poke, pokeKey, zone);
  for(var j=0;j<stat.length;j++)if(hit(stat[j]))return stat[j];
  return null;
}
/* poke が、attackerKey 側のワザの kind（'damage' | 'effect'）を受けないかどうか。
   attackerPoke を渡すと attackerFilter も判定する（省略時はバトル場のポケモン） */
window.catalogAttackPrevented=function(poke, attackerKey, kind, attackerPoke){
  if(!poke||typeof S==='undefined'||!S)return null;
  var loc=locatePoke(poke); if(!loc)return null;
  if(loc.sideKey===attackerKey)return null; /* 自分のワザは対象外 */
  return attackPreventedIn(S, poke, loc.sideKey, loc.zone, kind, attackerPoke||(sideOfKey(S, attackerKey)||{}).active||null);
};
/* CPUの見積もり用: actorKey の attacker が atk を使ったとき、相手の target（zone にいるとして）がダメージを受けないかどうか。
   「相手のバトルポケモンにかかっている効果を計算しない」ワザは、バトル場の相手には必ず通る */
window.catalogEstPrevented=function(view, actorKey, atk, attacker, target, zone){
  if(!target||(zone==='active'&&window.catalogAttackMeta(atk).ignoreEffects))return false;
  return !!attackPreventedIn(view, target, oppKeyOf(actorKey), zone, 'damage', attacker);
};
/* 旧インタフェース（ワザのダメージを受けないか）。互換のため残す */
window.attackShieldActive=function(poke, attackerKey){
  return !!window.catalogAttackPrevented(poke, attackerKey, 'damage');
};
function registerReplacement(ctx, e){
  var tgt=null;
  if(!e.appliesTo||e.appliesTo==='$self')tgt=ctx.sourcePoke;
  if(!tgt){ clog('置換効果の対象を特定できないため登録をスキップしました'); return; }
  var own=sideOfKey(S, ctx.actorKey), opp=sideOfKey(S, oppKeyOf(ctx.actorKey));
  var dur=e.duration||'untilEndOfOpponentTurn';
  if(!tgt.__replacements)tgt.__replacements=[];
  tgt.__replacements.push({name:tgt.name, ownerKey:ctx.actorKey, event:e.replaces.event,
    attackerFilter:e.replaces.attackerFilter||null, duration:dur,
    ownAtSet:own?own.ownTurns:0, oppAtSet:opp?opp.ownTurns:0, source:ctx.actionName});
  clog(''+tgt.name+' は'+(REPLACEMENT_DURATION_LABEL[dur]||dur)+'、'+(REPLACEMENT_LABEL[e.replaces.event]||e.replaces.event)+'を受けない（置換／予防効果を登録）');
}
/* ワザの追加効果が、予防中のポケモンに及ぶかどうか（特性・トレーナーズ等の
   ワザ以外の効果は予防の対象外なので、発生源がワザのときだけ判定する）。
   kind 省略時は 'effect'（ダメージ以外の効果） */
function attackEffectPrevented(ctx, poke, kind){
  if(!poke)return false;
  var act=CAT_ACTION_BY_ID[ctx.actionId];
  if(!act||act.kind!=='attack')return false;
  return !!window.catalogAttackPrevented(poke, ctx.actorKey, kind||'effect', ctx.sourcePoke||null);
}
/* ワザのダメージ適用時の照会: バトル場の対象が予防中ならダメージを 0 にする。
   本体 calcAttackDamage はグローバル束縛のため差し替え可能（段階Aと同じ方式） */
var __origCalcAttackDamage=calcAttackDamage;
window.calcAttackDamage=function(attackerSide, defSide, atk){
  if(typeof S!=='undefined'&&S&&defSide&&defSide.active){
    var defKey=defSide===S.you?'you':(defSide===S.cpu?'cpu':null);
    if(defKey&&!window.catalogAttackMeta(atk).ignoreEffects&&window.catalogAttackPrevented(defSide.active, oppKeyOf(defKey), 'damage', attackerSide&&attackerSide.active)){
      return {dmg:0, mult:1, notes:[''+defSide.active.name+' はワザのダメージを受けない（置換／予防効果）']};
    }
  }
  return __origCalcAttackDamage(attackerSide, defSide, atk);
};

/* ================= legalMoves への接続（実効値・禁止・使用条件） ================= */
var __origLegalMoves=legalMoves;
window.legalMoves=function(state, playerKey){
  var ms=__origLegalMoves(state, playerKey);
  if(!state||state.over||!state.setupComplete||state.pending)return ms;
  var side=sideOfKey(state,playerKey), opp=sideOfKey(state,oppKeyOf(playerKey));
  ms.forEach(function(m){
    if(m.type==='retreat'&&side.active){
      var cost=window.catalogRetreatCost(state, playerKey, side.active);
      if(energyUnits(state, side.active).length<cost){
        m.legal=false;
        m.reason='にげるにはエネルギーが'+cost+'個必要です（にげるコスト'+(cost===(CAT_RETREAT[side.active.name]||0)?'':'・継続効果適用後')+'）';
      }else if(m.legal){ m.catalogRetreatCost=cost; }
      if(side.active.noRetreat){
        m.legal=false;
        m.reason='ワザの効果で、このポケモンはにげられません'+(side.active.noRetreatSource?'（'+side.active.noRetreatSource+'）':'');
      }
      if(hasCondition(side.active,'asleep')||hasCondition(side.active,'paralyzed')){
        m.legal=false;
        m.reason='特殊状態（ねむり／まひ）のため、にげられません';
      }
    }
    if(m.type==='attachEnergy'&&m.legal&&!sidePokesArr(side).some(function(p){ return window.catalogCanAttachEnergy(m.cardName, p); })){
      m.legal=false;
      m.reason=m.cardName+' をつけられるポケモンが場にいません';
    }
    if(m.type==='attack'&&m.legal&&side.active&&(hasCondition(side.active,'asleep')||hasCondition(side.active,'paralyzed'))){
      m.legal=false;
      m.reason='特殊状態（ねむり／まひ）のため、ワザが使えません';
    }
    if(m.type==='evolve'&&m.legal&&m.cardName){
      /* マイティソウル: 場に出す経路が制限されたカードは進化では場に出せない */
      var banE=putIntoPlayProhibition(CAT_DEF_BY_NAME[m.cardName]);
      if(banE){
        m.legal=false;
        m.reason='このカードは「'+((banE.value&&banE.value.abilityName)||'')+'」の効果によってしか場に出せません（マイティソウル）';
      }
    }
    if(m.type==='playBasic'&&!m.legal&&side.active&&side.bench.length>=RULE_PARAMS.benchMax&&isTurnOf(state,playerKey)){
      if(side.bench.length<window.catalogBenchLimit(state,playerKey)){ m.legal=true; m.reason=''; }
    }
    var banA=m.type==='attack'&&m.legal&&side.active?window.catalogAttackBan(state, playerKey, side.active):null;
    if(banA){
      m.legal=false;
      m.reason='特性「'+banA+'」の条件を満たしていないため、ワザが使えません';
    }
    if(m.type==='attack'&&m.legal&&side.active&&side.active.atkBanned){
      m.legal=false;
      m.reason='ワザの効果で、このポケモンはこの番ワザを使えません（次の自分の番にワザ不可）';
    }
    if(m.type==='attack'&&m.legal&&side.active&&side.active.atkBannedName&&m.attackName===side.active.atkBannedName){
      m.legal=false;
      m.reason='ワザの効果で、このポケモンはこの番「'+side.active.atkBannedName+'」を使えません';
    }
    if(m.type==='playTrainer'&&m.legal){
      /* 使用条件（宣言要件）はカタログの declaration を一般評価する
         （カウンターキャッチャー／スペシャルレッドカード／ハイダイ／
         メイのはげまし／ガラスのラッパ／エネルギーつけかえ等。v1.2.9） */
      var tDef=CAT_DEF_BY_NAME[m.cardName];
      var tAct=tDef&&trainerActionOf(tDef);
      if(tAct&&tAct.declaration&&typeof CAT_TRAINER_PROGRAMS!=='undefined'&&CAT_TRAINER_PROGRAMS.indexOf(m.cardName)>=0
         &&!evalDeclaration(state, playerKey, tAct.declaration, m.cardName)){
        m.legal=false;
        m.reason=tAct.declaration.kind==='pokemonKoedOnOpponentPrevTurn'
          ?'前の相手の番に、自分の'+(tAct.declaration.filter&&tAct.declaration.filter.nameIncludes?'「'+tAct.declaration.filter.nameIncludes+'ポケモン」':'ポケモン')+'がきぜつしていないため使えません'
          :(m.cardName==='ミツルの思いやり'?'自分の場にメガシンカexがいないため使えません'
          :'使用条件を満たしていません（使用条件）');
      }
      if(state.catalogItemBan&&state.catalogItemBan.side===playerKey&&state.catalogItemBan.stage===1&&m.trainerKind==='item'){
        m.legal=false;
        m.reason='相手のワザの効果で、この番グッズは使えません（むずむずかふん）';
      }
    }
  });
  return ms;
};
/* 「次の自分の番にワザ不可」とグッズ禁止の寿命管理（持ち主の番開始ドローで進める） */
var __origDrawCards=drawCards;
window.drawCards=function(side, who, n, why){
  if(why==='ターン開始'&&typeof S!=='undefined'&&S){
    var key=side===S.you?'you':'cpu';
    sidePokesArr(side).forEach(function(p){
      if(p.atkBannedNext){ p.atkBanned=true; p.atkBannedNext=false; }
      else if(p.atkBanned){ p.atkBanned=false; }
      if(p.atkBannedNextName){ p.atkBannedName=p.atkBannedNextName; p.atkBannedNextName=null; }
      else if(p.atkBannedName){ p.atkBannedName=null; }
      /* 「次の相手の番、にげられない」（ポイズンチェーン／すすりなく等）も同じ寿命管理 */
      if(p.noRetreatNext){ p.noRetreat=true; p.noRetreatNext=false; }
      else if(p.noRetreat){ p.noRetreat=false; }
    });
    if(S.catalogItemBan&&S.catalogItemBan.side===key){
      if(S.catalogItemBan.stage===0)S.catalogItemBan.stage=1;
      else delete S.catalogItemBan;
    }
  }
  return __origDrawCards(side, who, n, why);
};

/* ================= 段階C: 効果プログラム・インタプリタ =================
   フレームスタック方式。選択が必要なステップは pendingSelection
   （kind:'catalogPick'）に変換し、completePending のラッパーが再開する。
   応答者が人間でない場合はヒューリスティクスで自動選択する。
   盤面ポケモンはオブジェクト同一性で追跡する（エンジン本体と同じ前提）。 */
var CAT_SUSPEND={suspend:true};
var catPendingSel=null, catRunCtx=null;
var SUPPORTED_OPS=['rareCandyCard','rareCandyTarget','evolveSource','draw','searchDeck','revealCards','moveCards','shuffleDeck','discard',
  'chooseCards','attachEnergy','choosePokemon','chooseTarget','switchActive',
  'placeDamageCounters','damage','heal','chooseNumber','coinFlip','if','forEach',
  'repeat','optional','addModifier','lookAtDeck','moveEnergy',
  'applyCondition','removeCondition','swapWithDeckCard','chooseOption','branch','discardDeckTop','knockOut'];
/* branch の各分岐の手順 */
function branchCases(st){ return st.op==='branch'&&st.cases?Object.keys(st.cases).map(function(k){ return st.cases[k]; }):[]; }
/* 手順の中の、知らない数え方（count・times・amount・pick.count） */
function unsupportedCounts(steps){
  var bad=[];
  (function walk(ss){ (ss||[]).forEach(function(st){
    [st.count, st.until, st.times, st.pick&&st.pick.count, st.amount&&st.amount.kind==='perCount'?st.amount:null].forEach(function(c){
      if(c&&typeof c==='object'&&!countSupported(c))bad.push('count:'+c.kind);
    });
    walk(st.steps); walk(st.elseSteps); branchCases(st).forEach(walk);
  }); })(steps);
  return bad;
}
function programSupport(steps){
  var bad=unsupportedCounts(steps);
  (function walk(ss){
    (ss||[]).forEach(function(st){
      if(SUPPORTED_OPS.indexOf(st.op)<0)bad.push(st.op);
      else if(st.op==='addModifier'&&st.effect&&st.effect.kind==='replacement'&&!replacementSupported(st.effect))bad.push('addModifier:replacement');
      else if(st.op==='chooseTarget'&&st.phase)bad.push('chooseTarget:'+st.phase);
      else if(st.op==='placeDamageCounters'&&st.toPokemon==='$eventTarget')bad.push('placeDamageCounters:$eventTarget');
      if(Array.isArray(st.steps))walk(st.steps);
      if(Array.isArray(st.elseSteps))walk(st.elseSteps);
      branchCases(st).forEach(walk);
    });
  })(steps);
  return bad;
}
/* 手順の count。ctx は実行中の効果、target は効果を受けている1匹（perCount の on:'target'） */
function countVal(c, ctx, target){
  return catalogCount(S, ctx?ctx.actorKey:'you', c, ctx?{source:ctx.sourcePoke, defender:ctx.targetPoke, vars:ctx.vars, target:target}:null);
}
/* draw の until は、枚数か、盤面から数える count（ミステリーガーデン） */
function untilVal(step, ctx){ return typeof step.until==='object'?countVal(step.until, ctx):step.until; }
function basicEnergyCardName(type){
  var found=null;
  SNAP.definitions.forEach(function(d){
    if(!found&&d.category==='energy'&&d.subCategory==='基本エネルギー'&&catType((d.types||[])[0])===type)found=d.name;
  });
  return found||('基本'+(TCHAR[type]||'')+'エネルギー');
}
/* サブカテゴリの表記ゆれをそろえる。「ポケモンのどうぐ」と「どうぐ」は同じ分類（seed に両方の書き方がある） */
function normSub(sub){ return sub==='basic'?'基本エネルギー':sub==='ポケモンのどうぐ'?'どうぐ':sub; }
/* 2つのフィルタ照合が扱うキー。知らないキーは黙って無視せず、キーごとに1回だけ警告する
   （照合されない条件は「一致」と同じに働くため。card-db/test/cpu-policy-filter-keys.test.mjs で種データと照合する） */
var CAT_CARD_FILTER_KEYS=['category','name','nameIncludes','subCategory','types','isPokemonEx','isPokemonV','isTerastal','isBasicPokemon','hpAtMost','hasAbility','isMegaEvolutionEx','isRuleBox','evolvesFrom','evolvesFromSource','and','or','not'];
var CAT_POKE_FILTER_KEYS=['category','isTerastal','hasDamage','nameIncludes','name','isPokemonEx','isPokemonV','and','or','types','isBasicPokemon','hpAtMost','minAttachedEnergy','stage','hasAbility','isMegaEvolutionEx','isRuleBox','hasCondition','not'];
window.CAT_FILTER_KEYS={card:CAT_CARD_FILTER_KEYS.slice(), poke:CAT_POKE_FILTER_KEYS.slice()};
var catFilterWarned={};
function catWarnFilterKey(kind, key){
  if(catFilterWarned[kind+':'+key])return;
  catFilterWarned[kind+':'+key]=true;
  if(typeof console!=='undefined'&&console.warn)console.warn('フィルタの知らないキーを無視した（'+kind+'）: '+key);
}
/* 定義だけで決まるフィルタ。
   hasAbility: 真偽値（特性を持つか）か、特性の名前（その特性を持つか）。印刷された特性で見る
   isMegaEvolutionEx: メガシンカex（サイド3枚のポケモンex。収録カードに例外は無い）
   isRuleBox: ルールを持つポケモン（ポケモンex、ポケモンVか、サイドを2枚以上とられるポケモン） */
function defHasAbility(def, v){
  var abs=def?defActions(def).filter(function(a){ return a.kind==='ability'; }):[];
  return typeof v==='string'?abs.some(function(a){ return a.name===v; }):(abs.length>0)===v;
}
function defIsMegaEx(def){ return !!(def&&def.isPokemonEx&&def.prizeValue===3); }
function defIsRuleBox(def){ return !!(def&&def.category==='pokemon'&&(def.isPokemonEx||def.isPokemonV||def.prizeValue>1)); }
function cardMatchesFilter(card, filter){
  if(!filter)return true;
  var def=CAT_DEF_BY_NAME[card.name];
  for(var key in filter){
    var v=filter[key];
    if(key==='category'){
      var cat=def?def.category:(card.kind==='pokemon'?'pokemon':card.kind==='energy'?'energy':'trainer');
      if(cat!==v)return false;
    }
    else if(key==='name'){ if(officialCardName(card.name)!==v)return false; }
    else if(key==='nameIncludes'){ if(officialCardName(card.name).indexOf(v)<0)return false; }
    else if(key==='subCategory'){ if(!def||normSub(def.subCategory)!==normSub(v))return false; }
    else if(key==='types'){
      var ts=def&&def.category==='pokemon'?def.types.map(catType):[energyType(card.name)];
      if(!v.map(catType).some(function(t){return ts.indexOf(t)>=0}))return false;
    }
    else if(key==='isPokemonEx'){ if(!!(def&&def.isPokemonEx)!==v)return false; }
    else if(key==='isPokemonV'){ if(!!(def&&def.isPokemonV)!==v)return false; }
    else if(key==='isTerastal'){ var tt=!!(def&&def.isTerastal); if(!tt){ var pke=(typeof pk==='function')?pk(card.name):null; tt=!!(pke&&pke.terastal); } if(tt!==v)return false; }
    else if(key==='isBasicPokemon'){ if(isBasicPokemon(card.name)!==v)return false; }
    else if(key==='hpAtMost'){ /* 印刷されたHPの上限（なかよしポフィン「HPが70以下」）。ポケモン以外は一致しない */
      var hpd=(def&&def.category==='pokemon'&&def.hp!=null)?def.hp:null;
      if(hpd==null){ var pkh=(card.kind==='pokemon'&&typeof pk==='function')?pk(card.name):null; hpd=pkh&&pkh.hp?pkh.hp:null; }
      if(hpd==null||hpd>v)return false; }
    else if(key==='hasAbility'){ if(!defHasAbility(def, v))return false; }
    else if(key==='isMegaEvolutionEx'){ if(defIsMegaEx(def)!==v)return false; }
    else if(key==='isRuleBox'){ if(defIsRuleBox(def)!==v)return false; }
    else if(key==='evolvesFromSource'){ return false; } /* searchDeck が発生源の名前の evolvesFrom に置き換える。置き換えられないまま来たら、何にも一致しない */
    else if(key==='evolvesFrom'){ /* このポケモンから進化するカード（かくせい。evolvesFromSource を置き換えた値） */
      var efr=def&&def.category==='pokemon'?def.evolvesFrom:((card.kind==='pokemon'&&typeof pk==='function'&&pk(card.name))?pk(card.name).evolvesFrom:null);
      if(!efr||efr!==v)return false; }
    else if(key==='and'){ if(!v.every(function(f){return cardMatchesFilter(card,f)}))return false; }
    else if(key==='or'){ if(!v.some(function(f){return cardMatchesFilter(card,f)}))return false; }
    else if(key==='not'){ if(cardMatchesFilter(card,v))return false; }
    else catWarnFilterKey('card', key);
  }
  return true;
}
/* 場のポケモン用のフィルタ（タイプは実効タイプ）。pokeMatchesFilterBase はスタジアム効果の判定から
   呼ぶため、タイプ判定に特性の無効化を含めない（再帰を避ける） */
function pokeMatchesFilter(p, filter, state){ return pokeMatchesFilterImpl(p, filter, true, state); }
function pokeMatchesFilterBase(p, filter){ return pokeMatchesFilterImpl(p, filter, false); }
function pokeMatchesFilterImpl(p, filter, effectiveTypes, state){
  if(!filter)return true;
  var def=CAT_DEF_BY_NAME[p.name];
  for(var key in filter){
    var v=filter[key];
    if(key==='hasDamage'){ if((p.dmg>0)!==v)return false; }
    else if(key==='category'){ if(v!=='pokemon')return false; }
    else if(key==='isTerastal'){ if(!!((def&&def.isTerastal)||pk(p.name).terastal)!==v)return false; }
    else if(key==='nameIncludes'){ if(officialCardName(p.name).indexOf(v)<0)return false; }
    else if(key==='name'){ if(officialCardName(p.name)!==v)return false; }
    else if(key==='isPokemonEx'){ if(!!(def&&def.isPokemonEx)!==v)return false; }
    else if(key==='isPokemonV'){ if(!!(def&&def.isPokemonV)!==v)return false; }
    else if(key==='and'){ if(!v.every(function(f){return pokeMatchesFilterImpl(p,f,effectiveTypes,state)}))return false; }
    else if(key==='or'){ if(!v.some(function(f){return pokeMatchesFilterImpl(p,f,effectiveTypes,state)}))return false; }
    else if(key==='types'){ var ts=effectiveTypes?pokeTypesIn(state||S,p):(def?def.types.map(catType):[pk(p.name).type]); if(!v.map(catType).some(function(t){return ts.indexOf(t)>=0}))return false; }
    else if(key==='isBasicPokemon'){ if(isBasicPokemon(p.name)!==v)return false; }
    else if(key==='hpAtMost'){ var hpp=(def&&def.hp!=null)?def.hp:(pk(p.name).hp||p.hp); if(hpp>v)return false; } /* 印刷されたHP */
    else if(key==='minAttachedEnergy'){ if(energyUnits(state||S, p).length<v)return false; }
    else if(key==='stage'){ var st=!def||def.stage==='basic'?'basic':def.stage; if(st!==v)return false; }
    else if(key==='hasAbility'){ /* 場では、特性がなくなっていれば「持っていない」（監視塔、溶岩洞） */
      if(effectiveTypes&&abilityNegatedIn(state||S, p)){ if(v!==false)return false; }
      else if(!defHasAbility(def, v))return false;
    }
    else if(key==='isMegaEvolutionEx'){ if(defIsMegaEx(def)!==v)return false; }
    else if(key==='isRuleBox'){ if(defIsRuleBox(def)!==v)return false; }
    else if(key==='hasCondition'){ if(![].concat(v).some(function(c){ return pokeConditions(p).indexOf(c)>=0; }))return false; }
    else if(key==='not'){ if(pokeMatchesFilterImpl(p,v,effectiveTypes,state))return false; }
    else catWarnFilterKey('poke', key);
  }
  return true;
}
window.catalogRunProgram=runCatalogProgram; /* 手順を直接動かすテスト用 */
function runCatalogProgram(ctx, steps, onDone){
  ctx.vars={}; ctx.stack=[{steps:steps, i:0, kind:'seq'}];
  ctx.onDone=onDone||null; ctx.optionalDepth=0;
  catRunCtx=ctx;
  catAdvance(ctx);
  return ctx;
}
function catAdvance(ctx){
  while(ctx.stack.length){
    var fr=ctx.stack[ctx.stack.length-1];
    if(fr.i>=fr.steps.length){
      ctx.stack.pop();
      if(fr.kind==='optional')ctx.optionalDepth--;
      if(fr.kind==='forEach'){
        fr.data.idx++;
        if(fr.data.idx<fr.data.items.length){ ctx.vars[fr.data.bind]=fr.data.items[fr.data.idx]; fr.i=0; ctx.stack.push(fr); continue; }
      }else if(fr.kind==='repeat'){
        fr.data.left--;
        if(fr.data.left>0){ fr.i=0; ctx.stack.push(fr); continue; }
      }
      continue;
    }
    var step=fr.steps[fr.i++];
    if(execStep(ctx, step)===CAT_SUSPEND)return;
  }
  if(catRunCtx===ctx)catRunCtx=null;
  var f=ctx.onDone; ctx.onDone=null;
  if(f)f();
  catalogMaybeFinishDeferred();
}
function declineOptional(ctx){
  while(ctx.stack.length){
    var fr=ctx.stack.pop();
    if(fr.kind==='optional'){ ctx.optionalDepth--; break; }
  }
}
/* 選択の用途（修正依頼 2026-12-15 第2節）: 選んだカード（step.bind）が、このあと同じ効果の中でどこへ行くか。
   アカマツのように選択が2回ある効果では見出しで1枚目・2枚目の行き先を示し、
   暗号マニアの解読・ハイダイのように山札の上・下へ好きな順でもどす効果では、選んだ順を山札の並びに対応させる。
   表示（人の選択）だけに使う。自動側（CPU・先読み）の選び方とログは変えない */
var CAT_PURPOSE_LABEL={hand:'手札に加える', attach:'自分のポケモンにつける', deckTop:'山札の上にもどす', deckBottom:'山札の下にもどす'};
function catSelectionInfo(ctx, step){
  var act=ctx&&CAT_ACTION_BY_ID[ctx.actionId];
  var steps=act&&act.effectProgram&&act.effectProgram.steps;
  if(!steps)return {dest:null, nth:-1, total:0};
  var ref=step.bind?'$'+step.bind:null, dest=null, sels=[];
  (function walk(list){ (list||[]).forEach(function(st){
    if(st.op==='searchDeck'||st.op==='chooseCards')sels.push(st);
    if(ref&&!dest&&st.op!=='revealCards'){
      var refs=[].concat(st.cards||[], st.items||[]);
      if(refs.indexOf(ref)>=0){
        if(st.op==='moveCards')dest=st.to;
        else if(st.op==='forEach'&&JSON.stringify(st.steps||[]).indexOf('"attachEnergy"')>=0)dest='attach';
      }
    }
    ['steps','then','else'].forEach(function(k){ if(Array.isArray(st[k]))walk(st[k]); });
  }); })(steps);
  return {dest:dest, nth:sels.indexOf(step), total:sels.length};
}
/* 見出しと、山札の上・下へ好きな順でもどすときの並び（ordered）を決める。当てはまらなければ fallback のまま */
function catSelectionSpec(ctx, step, fallback, maxN){
  var info=catSelectionInfo(ctx, step), what=CAT_PURPOSE_LABEL[info.dest];
  var ordered=(info.dest==='deckTop'||info.dest==='deckBottom')&&maxN>1?info.dest:null;
  if(!what||!(info.total>1||ordered))return {label:fallback, ordered:null};
  var kind=(step.filter&&step.filter.subCategory==='基本エネルギー')?'基本エネルギー':'カード';
  var from=step.op==='searchDeck'?'山札から':'';
  var head=ctx.actionName+(info.total>1&&info.nth>=0?'（'+(info.nth+1)+'枚目）':'');
  return {label:head+'：'+from+what+kind+'を選ぶ'+(step.excludeTypesOf?'（1枚目とちがうタイプ）':''), ordered:ordered};
}
/* 選んだ順（1つ目から）の位置の名前。1つ目が山札のいちばん上（下）になる */
function catOrderLabels(ordered, n){
  var out=[];
  for(var i=0;i<n;i++)out.push(ordered==='deckTop'?(i===0?'山札のいちばん上':'上から'+(i+1)+'枚目'):(i===0?'山札のいちばん下':'下から'+(i+1)+'枚目'));
  return out;
}
/* トレーナーズ・特性の「N枚まで」は、1枚以上を選ぶ（公式ルールガイド D-05）。ワザは0枚でもよい。
   内容を相手に確かめられない場所（山札、自分の手札、サイド）から選ぶときも0枚でよい。
   minGroup を付けた手順どうしは、合わせて1枚以上（大漁ネット: ポケモンだけ、エネルギーだけでもよい） */
function mustPickOne(ctx, step){
  var act=CAT_ACTION_BY_ID[ctx.actionId], from=step.from||{};
  if(!act||act.kind==='attack'||!step.count||step.count.kind!=='upTo')return false;
  if(from.zone==='deck'||from.zone==='prizes'||(from.zone==='hand'&&from.owner!=='opponent'))return false;
  if(!step.minGroup)return true;
  if(ctx.minGroups&&ctx.minGroups[step.minGroup])return false;
  return !cpuRemainingSteps(ctx).some(function(st){
    return st!==step&&st.minGroup===step.minGroup&&zoneItems(ctx, st.from).some(function(it){ return attachedItemMatches(it, st.filter); });
  });
}
function requestSelection(ctx, spec){
  if(!spec.candidates.length){ spec.onPick([]); return false; }
  var chooserKey=spec.chooser||ctx.actorKey; /* 「相手が選ぶ」効果（byOpponent、chooseCards の chooser: opponent）では、選ぶのは相手 */
  if(!humanOperates(chooserKey)){
    var picked=spec.auto?spec.auto(spec.candidates):spec.candidates.slice(0,spec.max).map(function(c){return c.value});
    if(spec.mustPick&&!picked.length)picked=[spec.candidates[0].value]; /* 0枚は選べない */
    /* WP-1B: 判断の点（B1 は影の記録、B3 から外の方策の選択に差し替えられる）。選ぶ側は spec.chooser（相手が選ぶ効果）か効果の持ち主 */
    if(window.__decisionTap){ var extS=window.__decisionTap({kind:spec.decisionKind||'select', actor:spec.chooser||ctx.actorKey, effectOwner:ctx.actorKey, ctx:ctx, spec:spec, chosenValues:picked}); if(extS&&extS.override)picked=extS.values; }
    spec.onPick(picked);
    return false;
  }
  var cands=spec.candidates.slice(), min=spec.min;
  if(ctx.optionalDepth>0){ cands=[{value:'__decline__',label:'使わない（任意の効果）'}].concat(cands); if(!spec.exact)min=0; } /* exact: 決まった数を選ぶか、使わないか */
  setPending({kind:'catalogPick', purpose:'catalog:'+ctx.actionId, responder:chooserKey,
    min:min, max:spec.max, candidates:cands, catalogLabel:spec.label||ctx.actionName,
    orderLabels:spec.ordered?catOrderLabels(spec.ordered, spec.max):null});
  catPendingSel={ctx:ctx, spec:spec};
  renderAll();
  return true;
}
var __origCompletePending=completePending;
window.completePending=function(selection){
  if(S&&S.pending&&S.pending.kind==='catalogPick'){ catalogResolvePending(selection); return; }
  return __origCompletePending(selection);
};
function catalogResolvePending(selection){
  var values=Array.isArray(selection)?selection:(selection==null?[]:[selection]);
  if(catPendingSel&&S.pending&&values.indexOf('__decline__')<0&&values.length<(S.pending.min||0)){ toast(S.pending.min+'つ以上選んでください'); return; }
  var sel=catPendingSel; catPendingSel=null;
  clearPending();
  if(sel){
    if(values.indexOf('__decline__')>=0)declineOptional(sel.ctx);
    else if(sel.spec.ordered&&values.length>1){
      /* 山札の上（下）へは選択の並びの先頭から積むので、1つ目がいちばん上（下）になるよう逆にして渡す */
      var labs=catOrderLabels(sel.spec.ordered, values.length);
      clogPrivate(sel.ctx.actorKey, sideLabel(sel.ctx.actorKey)+' '+sel.ctx.actionName+'：選んだ順に '+values.map(function(v,i){ return labs[i]+' '+itemLabel(v); }).join('、'));
      sel.spec.onPick(values.slice().reverse());
    }
    else sel.spec.onPick(values);
    catAdvance(sel.ctx);
  }
  renderAll();
  if(typeof updateStuck==='function')updateStuck();
}
/* カタログ選択ダイアログ（本体の汎用ダイアログは対象 kind が限定されるため専用に用意） */
var catDlgBuilt=false, catDlgId=null, catDlgSel=[];
function buildCatDlg(){
  if(catDlgBuilt)return; catDlgBuilt=true;
  var wrap=document.createElement('div');
  wrap.innerHTML='<dialog id="catalogDlg"><div class="dlg-in"><h3 class="rounded" id="catalogDlgTitle">選択してください</h3><p id="catalogDlgNote" style="margin:0;color:var(--muted);font-size:13px"></p><div class="opts" id="catalogDlgOpts"></div><p id="catalogDlgCount" style="font-weight:800;margin:10px 0 0"></p><div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end"><button class="btn primary" id="catalogDlgOk" type="button">決定</button></div></div></dialog>';
  document.body.appendChild(wrap);
  document.getElementById('catalogDlgOk').addEventListener('click',confirmCatDlg);
  document.getElementById('catalogDlg').addEventListener('cancel',function(e){e.preventDefault()});
}
function showCatDlg(){
  var dlg=document.getElementById('catalogDlg');
  if(!S||!S.pending||S.pending.kind!=='catalogPick'||!humanOperates(S.pending.responder)||!S.setupComplete){
    if(dlg&&dlg.open)dlg.close();
    catDlgId=null; return;
  }
  buildCatDlg(); dlg=document.getElementById('catalogDlg');
  var p=S.pending;
  if(dlg.open&&catDlgId===p.id)return;
  catDlgId=p.id; catDlgSel=[];
  document.getElementById('catalogDlgTitle').textContent=(p.catalogLabel||'カードを選ぶ');
  document.getElementById('catalogDlgNote').textContent=(p.max===0?'選べるカードがありません。確かめたら「決定」を押してください':p.min===p.max?p.min+'つ選んでください':p.min+'〜'+p.max+'つ選べます')
    +(p.orderLabels?'。選んだ順に並びます（'+p.orderLabels.map(function(l,i){return (i+1)+'つ目＝'+l}).join('、')+'）':'');
  document.getElementById('catalogDlgOpts')._cardSelTab=null; /* 前の選択で開いたタブを引き継がない */
  renderCatDlgOpts();
  if(!dlg.open)dlg.showModal();
}
function renderCatDlgOpts(){
  var p=S.pending; if(!p)return;
  var box=document.getElementById('catalogDlgOpts');
  var onToggle=function(cand){
    if(cand.disabled){ toast('このカードは選べません'); return; }
    var ix=catDlgSel.indexOf(cand.value);
    if(ix>=0)catDlgSel.splice(ix,1);
    else{
      if(cand.value==='__decline__')catDlgSel=['__decline__'];
      else{
        catDlgSel=catDlgSel.filter(function(v){return v!=='__decline__'});
        if(catDlgSel.length>=p.max){ toast('選べるのは'+p.max+'つまでです'); return; }
        catDlgSel.push(cand.value);
      }
    }
    renderCatDlgOpts();
  };
  if(typeof renderCardSelectionGrid==='function'){
    renderCardSelectionGrid(box,p.candidates||[],{
      isSelected:function(cand){ return catDlgSel.indexOf(cand.value)>=0; },
      onToggle:onToggle,
      /* 山札の上・下へ好きな順でもどす効果: 選んだカードに、選んだ順とその位置を出す */
      badgeOf:p.orderLabels?function(cand){ var ix=catDlgSel.indexOf(cand.value); return ix>=0?(ix+1)+'：'+p.orderLabels[ix]:''; }:null
    });
  }else{
    box.innerHTML='';
    (p.candidates||[]).forEach(function(cand){
      var b=document.createElement('button'); b.type='button';
      b.className='btn'+(catDlgSel.indexOf(cand.value)>=0?' sel':'');
      b.textContent=cand.label;
      b.addEventListener('click',function(){ onToggle(cand); });
      box.appendChild(b);
    });
  }
  var effMin=catDlgSel.indexOf('__decline__')>=0?0:p.min;
  document.getElementById('catalogDlgCount').textContent='選択中：'+catDlgSel.length+' / '+p.max+(p.min>0?'（'+p.min+'つ必要です）':'');
  document.getElementById('catalogDlgOk').disabled=catDlgSel.length<effMin||catDlgSel.length>p.max;
}
function confirmCatDlg(){
  var p=S.pending; if(!p)return;
  var sel=catDlgSel.slice(); catDlgId=null;
  var dlg=document.getElementById('catalogDlg'); if(dlg&&dlg.open)dlg.close();
  var r=applyMove(S,{type:'resolvePending',player:p.responder,selection:sel});
  if(!r.ok){ toast(r.reason); showCatDlg(); }
}
/* ================= マイティチェンジ／マイティソウル（v1.2.8） =================
   マイティチェンジは「バトル場からベンチにもどったとき」の誘発型特性
   （trigger: on_return_to_bench）。移動の発生箇所は複数あるため、検出は
   (1) 効果による入れ替え（execSwitchActive。特殊状態の解除前に登録）
   (2) renderAll ラッパでのバトルポケモンの遷移検出（にげる等の本体経路）
   の2系統で行い、処理は安全な時点（選択待ちもプログラム実行中もなく、
   セットアップ完了後）でキューから行う。任意使用のため、人間には
   「使う／使わない」の選択を提示し、CPU は誘発したら常に使う（山札に対象が残っているかは知り得ないので見ない。修正依頼1）。
   使用回数は usage_limit（ターン／発生源個体で1回）を本体の
   abilityUsed フラグで判定する（実際に使ったときだけ立てる）。 */
var mcQueue=[], mcPrevActive={you:null,cpu:null}, mcSkipPoke=null, mcSkipNewActive=null;
function mightyChangeAction(p){
  var def=p&&CAT_DEF_BY_NAME[p.name];
  var ab=def&&abilityActionOf(def);
  return (ab&&ab.trigger&&ab.trigger.type==='on_return_to_bench')?ab:null;
}
function registerMightyChange(sideKey, poke, conditions){
  if(typeof S==='undefined'||!S||!poke||poke.abilityUsed)return;
  if(!mightyChangeAction(poke))return;
  if(!isTurnOf(S, sideKey))return; /* 持ち主の番でない移動では誘発しない */
  mcQueue.push({sideKey:sideKey, poke:poke, conditions:(conditions||[]).slice()});
}
function processMightyChangeQueue(){
  if(typeof S==='undefined'||!S||!S.setupComplete||S.over||S.pending||catRunCtx)return;
  while(mcQueue.length){
    var item=mcQueue.shift();
    var sd=sideOfKey(S,item.sideKey);
    if(!sd||sd.bench.indexOf(item.poke)<0)continue;
    if(item.poke.abilityUsed||!isTurnOf(S,item.sideKey))continue;
    var ab=mightyChangeAction(item.poke);
    if(!ab||!ab.effectProgram||programSupport(ab.effectProgram.steps).length)continue;
    if(watchtowerNegates(item.poke))continue;
    if(humanOperates(item.sideKey)){
      setPending({kind:'catalogPick', purpose:'catalog:'+ab.id, responder:item.sideKey, min:1, max:1,
        candidates:[{value:'__mc_use__',label:'マイティチェンジを使う'},{value:'__mc_skip__',label:'使わない'}],
        catalogLabel:'特性「'+ab.name+'」：山札のイルカマンexと入れ替えますか？'});
      catPendingSel={ctx:{actorKey:item.sideKey, actionId:ab.id, actionName:ab.name, stack:[], vars:{}, onDone:null},
        spec:{onPick:function(sel){
          if(sel.indexOf('__mc_use__')>=0){
            item.poke.abilityUsed=true;
            clog(sideLabel(item.sideKey)+' 特性「'+ab.name+'」（'+item.poke.name+'）を使った');
            runCatalogProgram({actorKey:item.sideKey, actionId:ab.id, actionName:ab.name, sourcePoke:item.poke, mcConditions:item.conditions},
              ab.effectProgram.steps, function(){ renderAll(); processMightyChangeQueue(); });
          }
        }}};
      renderAll();
      return;
    }
    /* CPU: 誘発したら常に使う（修正依頼1）。山札にイルカマンexが残っているかは知り得ない情報なので見ない。
       山札に無ければ、山札を確認して切るだけで入れ替えは起きない（不発） */
    if(window.__decisionTap){ var extM=window.__decisionTap({kind:'mightyChange', actor:item.sideKey, actionId:ab.id, actionName:ab.name, chosen:'use'}); if(extM&&extM.override&&extM.value==='decline')continue; } /* WP-1B B3: 外の方策は使わない方も選べる */
    item.poke.abilityUsed=true;
    clog(sideLabel(item.sideKey)+' 特性「'+ab.name+'」（'+item.poke.name+'）を使った'); /* 不発でも使ったことは公開される */
    runCatalogProgram({actorKey:item.sideKey, actionId:ab.id, actionName:ab.name, sourcePoke:item.poke, mcConditions:item.conditions},
      ab.effectProgram.steps, function(){ renderAll(); processMightyChangeQueue(); });
    return;
  }
}
/* マイティソウル: 「場に出す経路の制限」を宣言した継続効果
   （prohibition / putIntoPlay / onlyViaNamedEffect）を持つかどうか */
function putIntoPlayProhibition(def){
  var ab=def&&abilityActionOf(def);
  var ces=(ab&&ab.continuousEffects)||[];
  for(var i=0;i<ces.length;i++){
    var md=ces[i].modify||{};
    if(ces[i].kind==='prohibition'&&md.field==='putIntoPlay'&&md.operation==='onlyViaNamedEffect')return md;
  }
  return null;
}

var __origRenderAll=renderAll;
window.renderAll=function(){
if(typeof S!=='undefined'&&S&&window.catalogRefreshMaxHp)window.catalogRefreshMaxHp(S); /* 最大HPの修正を表示に反映 */
  /* マイティチェンジ（誘発型特性 on_return_to_bench）の検出:
     前回描画時のバトルポケモンと現在のバトルポケモンを比べ、前の個体が
     ベンチに残っていれば「バトル場からベンチにもどった」イベントとして
     記録する。特殊状態のスナップショットは、ベンチ個体の特殊状態を
     解除する前にここで取る（引き継ぎの対象になるため）。
     execSwitchActive 経由の入れ替えはそちらで登録済みのため、
     同一遷移の二重登録を mcSkipPoke / mcSkipNewActive で避ける */
  if(typeof S!=='undefined'&&S&&S.you&&S.setupComplete&&!S.over){
    ['you','cpu'].forEach(function(k){
      var sd=sideOfKey(S,k), prevA=mcPrevActive[k], curA=sd.active;
      if(prevA&&curA&&prevA!==curA&&sd.bench.indexOf(prevA)>=0){
        if(!(mcSkipPoke===prevA&&mcSkipNewActive===curA))registerMightyChange(k, prevA, pokeConditions(prevA));
        mcSkipPoke=null; mcSkipNewActive=null;
      }
      mcPrevActive[k]=curA;
      if(curA&&curA.keepConditionsOnBench)delete curA.keepConditionsOnBench;
    });
  }
  /* 付着エネルギーをレコードへ正規化し、特殊エネルギーの継続効果
     （特殊状態の予防・回復）が付着中ずっと保たれるよう不変条件として照合する */
  if(typeof S!=='undefined'&&S&&S.you){
    ['you','cpu'].forEach(function(k){
      sidePokesArr(sideOfKey(S,k)).forEach(function(p){
        normalizeAttachedEnergies(p);
        refreshSpecialConditionProtection(p);
      });
    });
  }
  /* ライフサイクルの不変条件: ベンチのポケモンに特殊状態は残らない
     （ベンチへ下がるとすべて回復する）。にげる・入れ替え・交代の全経路を
     ここで一括して担保する。ただしマイティチェンジで入れ替わった個体は
     特殊状態を引き継ぐのが公式の効果であり、例外として保持する
     （keepConditionsOnBench。バトル場へ出た時点で消費される） */
  if(typeof S!=='undefined'&&S&&S.you){
    ['you','cpu'].forEach(function(k){
      sideOfKey(S,k).bench.forEach(function(p){
        if(p.__attackShield)delete p.__attackShield;
        if(p.__attackMods)delete p.__attackMods;
        if(p.__damageReductions)delete p.__damageReductions;
        if(p.__replacements)delete p.__replacements; /* 置換／予防効果も、ポケモンにかかる効果としてベンチへ下がると消える */
        if(p.keepConditionsOnBench)return;
        if(p.conditions&&p.conditions.length)window.clearSpecialConditions(p);
      });
    });
  }
  var r=__origRenderAll();
  showCatDlg();
  processMightyChangeQueue();
  /* ゼロの大空洞の後段（ベンチ上限低下時のトラッシュ）: 決まった判定点で
     実行する（設計書12章 #11 の推奨案）。本体はファイル末尾の節で定義し、
     ここでは安全な時点（選択待ち・プログラム実行中でないとき）だけ動く */
  catalogMaybeProcessBenchOverflow();
  return r;
};

/* ---- アイテム（カード／付着エネルギー／ポケモン参照）の解決 ---- */
function actorSideOf(ctx){ return sideOfKey(S, ctx.actorKey);}
function sideLabel(key){ return key==='you'?'自分':'相手';}
function resolveBound(ctx, ref){
if(ref==null)return [];
if(typeof ref==='string'){
if(ref==='$self')return ctx.sourcePoke?[ctx.sourcePoke]:[];
if(ctx.refs&&ctx.refs[ref.slice(1)])return [ctx.refs[ref.slice(1)]]; /* $thisCard・$attacker（runInstantSteps） */
if(ref.charAt(0)==='$'){ var v=ctx.vars[ref.slice(1)]; if(v==null)return[]; return Array.isArray(v)?v:[v]; }
return [];
}
if(Array.isArray(ref)){
var out=[];
ref.forEach(function(r){ out=out.concat(resolveBound(ctx, r));});
return out;
}
return [];
}
function attachedItems(ctx, fromSpec){
var ownerKey=fromSpec&&fromSpec.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var side=sideOfKey(S, ownerKey), out=[];
function addPoke(p){
normalizeAttachedEnergies(p).forEach(function(rec, eix){ out.push({__energy:true, type:rec.type, name:rec.name, definitionId:rec.definitionId, energyRecord:rec, energyIndex:eix, fromPoke:p});});
if(p.tool)out.push({__tool:true, name:p.tool.name, fromPoke:p});
}
if(typeof fromSpec.attachedTo==='string'&&fromSpec.attachedTo.charAt(0)==='$'){
/* 束縛済みのポケモン（例：ミツルの思いやりの回復したポケモン）についているもの */
resolveBound(ctx, fromSpec.attachedTo).map(resolvePokeRef).filter(Boolean).forEach(addPoke);
}else if(fromSpec.attachedTo==='source'||fromSpec.attachedTo){
if(ctx.sourcePoke)addPoke(ctx.sourcePoke);
}else if(fromSpec.attachedZone==='bench'){ /* ベンチポケモンについているものだけ（イレイザーボール） */
side.bench.forEach(addPoke);
}else{
sidePokesArr(side).forEach(addPoke);
if(fromSpec.owner==='both')sidePokesArr(sideOfKey(S, oppKeyOf(ownerKey))).forEach(addPoke); /* おたがいの場 */
}
/* 付着先の指定によらず、filter に合うものだけ（「ついているエネルギー」でどうぐまで動かさない） */
return fromSpec.filter?out.filter(function(it){ return attachedItemMatches(it, fromSpec.filter); }):out;
}
function zoneItems(ctx, zoneSpec){
var ownerKey=zoneSpec.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var side=sideOfKey(S, ownerKey);
if(zoneSpec.zone==='deck')return side.deck.slice();
if(zoneSpec.zone==='hand')return side.hand.slice();
if(zoneSpec.zone==='discard')return side.trash.slice();
if(zoneSpec.zone==='attached'){
/* ワザの効果を受けない相手のポケモン（ミストエネルギー、ロック闘エネルギー）からは、ワザでエネルギーを選べない */
var attached=attachedItems(ctx, zoneSpec);
return zoneSpec.owner==='opponent'?attached.filter(function(it){ return !(it.fromPoke&&attackEffectPrevented(ctx, it.fromPoke)); }):attached;
}
if(zoneSpec.zone==='field'){
if(S.stadium)return [{__stadium:true, name:S.stadium}];
return [];
}
return [];
}
function removeItem(ctx, item){
var side=actorSideOf(ctx), opp=sideOfKey(S, oppKeyOf(ctx.actorKey));
if(item&&item.__energy){
var recs=normalizeAttachedEnergies(item.fromPoke);
var ix=item.energyRecord?recs.indexOf(item.energyRecord):-1;
if(ix<0&&item.energyIndex!=null&&recs[item.energyIndex]&&recs[item.energyIndex].type===item.type)ix=item.energyIndex;
if(ix<0)ix=recs.findIndex(function(r){return r.type===item.type});
if(ix>=0)item.energyRecord=recs.splice(ix,1)[0];
return;
}
if(item&&item.__tool){
if(item.fromPoke&&item.fromPoke.tool&&item.fromPoke.tool.name===item.name)delete item.fromPoke.tool;
return;
}
if(item&&item.__stadium){ S.stadium=null; S.stadiumOwner=null; S.stadiumPartner=null; return;}
[side, opp].forEach(function(sd){
['deck','hand','trash'].forEach(function(z){
var i2=sd[z].indexOf(item);
if(i2>=0)sd[z].splice(i2,1);
});
});
}
function itemAsCard(item){
if(item.__energy)return {name:item.name||attachedEnergyName(item.energyRecord||item.type), kind:'energy'};
if(item.__tool)return {name:item.name, kind:'trainer'};
if(item.__stadium)return {name:item.name, kind:'trainer'};
return item;
}
function itemLabel(item){
if(item.__energy)return (item.fromPoke?item.fromPoke.name+'についている ':'')+(item.name||attachedEnergyName(item.energyRecord||item.type));
if(item.__tool)return (item.fromPoke?item.fromPoke.name+'についている ':'')+item.name;
return item.name;
}
function trashAttachedTool(poke){
if(!poke||!poke.tool)return;
var loc=locatePoke(poke);
var owner=loc?loc.side:actorSideOf({actorKey:'you'});
if(owner)owner.trash.push({name:poke.tool.name, kind:'trainer'});
delete poke.tool;
}
/* アイテムの持ち主キー（付着物は付いているポケモンの側、通常カードは
   現在含まれているゾーンの側）。moveCards の行き先サイド判定に使う（v1.2.9） */
function ownerKeyOfItem(ctx, item){
if(!item)return ctx.actorKey;
if(item.__energy||item.__tool){ var loc=item.fromPoke?locatePoke(item.fromPoke):null; if(loc)return loc.sideKey; }
if(item.__pokeRef&&item.sideKey)return item.sideKey;
var found=null;
['you','cpu'].forEach(function(k){ var sd=sideOfKey(S,k); if(!sd)return;
['deck','hand','trash'].forEach(function(z){ if(sd[z]&&sd[z].indexOf(item)>=0)found=k; }); });
return found||ctx.actorKey;
}
function placeItems(ctx, items, dest){
var side=actorSideOf(ctx);
items.forEach(function(item){
if(item&&item.__pokeSelf){
/* ポケモン自身を手札／山札へ: 残っている付着エネルギーは同じ行き先へ。
   どうぐは場を離れるポケモンと一緒にトラッシュする */
var rest=item.energies.slice(); item.energies=[];
trashAttachedTool(item);
removePokeFromField(ctx, item);
var card={name:item.name, kind:'pokemon'};
if(dest==='deck')side.deck.push(card); else side.hand.push(card);
/* 重なっている進化元カードも同じ行き先へ */
pokeUnderCards(item).forEach(function(uc){ if(dest==='deck')side.deck.push(uc); else side.hand.push(uc); }); item.evo=[];
rest.forEach(function(t){ var c={name:attachedEnergyName(t), kind:'energy'}; if(dest==='deck')side.deck.push(c); else side.hand.push(c);});
return;
}
var ownerKeyPI=ownerKeyOfItem(ctx, item); /* 除去前に持ち主を確定する */
removeItem(ctx, item);
var card=itemAsCard(item);
/* 行き先のサイドはカードの持ち主に従う（設計書 v1.2.9。相手の手札を
   相手の山札へ戻す効果のため）。ベンチへの配置だけは使用者側のまま */
var destSide=(dest==='bench')?side:sideOfKey(S, ownerKeyPI);
if(dest==='hand')destSide.hand.push(card);
else if(dest==='deck'||dest==='deckTop')destSide.deck.push(card); /* 山札の上 = 配列末尾（drawCards が末尾から引く） */
else if(dest==='deckBottom')destSide.deck.unshift(card); /* 山札の下 = 配列先頭 */
else if(dest==='discard')destSide.trash.push(card);
else if(dest==='bench'){
if(card.kind==='pokemon'&&putIntoPlayProhibition(CAT_DEF_BY_NAME[card.name])){
/* マイティソウル: 探索等でベンチへ直接出す経路も禁止する（手札に残す） */
clog(''+card.name+' は「マイティチェンジ」の効果によってしか場に出せないため、ベンチに出さず手札に残した（マイティソウル）');
side.hand.push(card);
}
else if(card.kind==='pokemon'&&side.bench.length<window.catalogBenchLimit(S, ctx.actorKey)&&(side.active||true)){
if(!side.active&&!side.bench.length&&false){ side.hand.push(card);}
else side.bench.push(mkPoke(card.name, side.ownTurns));
}else side.hand.push(card);
}
});
}
function removePokeFromField(ctx, poke){
['you','cpu'].forEach(function(k){
var sd=sideOfKey(S,k);
if(sd.active===poke)sd.active=null;
var ix=sd.bench.indexOf(poke);
if(ix>=0)sd.bench.splice(ix,1);
});
}
function locatePoke(poke){
var found=null;
['you','cpu'].forEach(function(k){
var sd=sideOfKey(S,k);
if(sd.active===poke)found={sideKey:k, side:sd, zone:'active', idx:0};
sd.bench.forEach(function(p,i){ if(p===poke)found={sideKey:k, side:sd, zone:'bench', idx:i};});
});
return found;
}
function pokeCandidates(ctx, target){
var ownerKey=target.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var side=sideOfKey(S, ownerKey), out=[];
function addP(p, zone, idx){ if(p&&pokeMatchesFilter(p, target.filter))out.push({__pokeRef:true, sideKey:ownerKey, zone:zone, idx:idx, name:p.name});}
if(target.zone==='field'||target.zone==='active'||!target.zone)addP(side.active,'active',0);
if(target.zone==='field'||target.zone==='bench'||!target.zone)side.bench.forEach(function(p,i){ addP(p,'bench',i);});
return out;
}
function resolvePokeRef(ref){
if(!ref||!ref.__pokeRef)return ref;
var side=sideOfKey(S, ref.sideKey);
return ref.zone==='active'?side.active:side.bench[ref.idx];
}

/* ================= CPU自動選択の方針（案B: 効果種別ごとの既定＋条件判定） =================
   人間が操作しない側の選択はここで決める。判断材料は盤面の公開情報と、
   効果の解決として正当に見える範囲（自分の山札サーチの候補・自分の手札・
   トラッシュ）だけを使う。相手の手札・山札順・裏向きサイドは見ない。
   - 資源を場へ移す任意選択（トラッシュから等）は上限まで選ぶ。
   - 付着エネルギーの消費・移動は必要分だけ選ぶ（KOに必要な枚数／
     ワザコストの不足分）。候補順も、育成中の個体のエネルギーを残す側に寄せる。
   - 「のぞむなら」（optional）は、ベンチKOが見える場合のみ実行する。
   - サーチは山札僅少時のガード付きで、候補は有用度で並べ替える。 */
function cpuPokeRemain(p){ return p?p.hp-p.dmg:0; }
function cpuAttackDeficit(p){
  var d=pk(p.name), best=null;
  (d.attacks||[]).forEach(function(a){
    var missing=window.catalogEnergyMissing(energyUnits(S, p), effectiveCostInPlay(p, a));
    var cand={attack:a, missing:missing, deficit:missing.length};
    if(!best||cand.deficit<best.deficit||(cand.deficit===best.deficit&&(a.dmg||0)>(best.attack.dmg||0)))best=cand;
  });
  return best||{attack:null, missing:[], deficit:99};
}
function cpuFieldPokes(side){ return sidePokesArr(side); }
function cpuBenchSpace(side, sideKey){
  var limit=window.catalogBenchLimit?window.catalogBenchLimit(S, sideKey):5;
  return Math.max(0, limit-side.bench.length);
}
function cpuCardUseScore(ctx, card){
  var side=actorSideOf(ctx), score=0;
  if(!card||!card.name)return -100;
  var kind=card.kind||kindOfName(card.name);
  if(kind==='pokemon'){
    var d=pk(card.name);
    if(d.evolvesFrom){
      var hasBase=cpuFieldPokes(side).some(function(p){return officialCardName(p.name)===d.evolvesFrom});
      score+=hasBase?90:15;
      if(/ex/.test(card.name))score+=25;
    }else{
      score+=cpuBenchSpace(side, ctx.actorKey)>0?70:20;
      var isBaseOf=Object.keys(PK).some(function(n){return PK[n].evolvesFrom===officialCardName(card.name)});
      if(isBaseOf)score+=25;
      if(/ex/.test(card.name))score+=10;
      if(card.name==='ニャースex')score+=20; /* おくのてキャッチでサポートを引ける */
    }
    score+=Math.min(20,(d.hp||0)/15);
  }else if(kind==='energy'){
    var t=energyType(card.name);
    var needTyped=cpuFieldPokes(side).some(function(p){
      return cpuAttackDeficit(p).missing.indexOf(t)>=0;
    });
    var needAny=cpuFieldPokes(side).some(function(p){return cpuAttackDeficit(p).deficit>0});
    score+=needTyped?80:(needAny?45:20);
    var handEnergy=side.hand.filter(function(c){return c.kind==='energy'}).length;
    if(handEnergy>=3)score-=25;
  }else{
    var k=cardKind(card);
    if(k==='supporter'){
      if(/リーリエの決心|ジャッジマン|ハイダイ/.test(card.name))score+=side.hand.length<=5?75:40;
      else if(card.name==='トウコ')score+=60;
      else if(card.name==='ボスの指令')score+=55;
      else if(card.name==='アカマツ'||card.name==='シアノ')score+=60;
      else score+=45;
      if(side.supporterUsed)score-=30;
    }else if(k==='stadium'){
      score+=S.stadium===card.name?5:40;
    }else{
      if(/なかよしポフィン|ハイパーボール/.test(card.name))score+=cpuBenchSpace(side,ctx.actorKey)>0?65:25;
      else if(card.name==='ポケパッド')score+=cpuBenchSpace(side,ctx.actorKey)>0?65:45;
      else if(/夜のタンカ|ガラスのラッパ|エネルギーつけかえ|クラッシュハンマー/.test(card.name))score+=50;
      else if((typeof normalizeCardName==='function'?normalizeCardName(card.name):card.name)==='ポケモンいれかえ')score+=20;
      else score+=35;
    }
  }
  return score;
}
/* 同点の候補はカード名順で決める（修正依頼1）。候補の並びは山札サーチでは山札の順序そのものなので、
   並び順で決めると山札の順序（知り得ない情報）に弱く依存する。名前の無い候補（場のポケモンの参照など）と
   同名どうしは、元の並び（場の並びは公開情報）のまま */
function cpuTieName(it){ return (it&&typeof it.name==='string')?it.name:''; }
function cpuSortByScore(ctx, items, scoreFn){
  return items.map(function(it,i){return {it:it, i:i, s:scoreFn(it), n:cpuTieName(it)}})
    .sort(function(a,b){return (b.s-a.s)||(a.n<b.n?-1:a.n>b.n?1:0)||(a.i-b.i)})
    .map(function(x){return x.it});
}
/* 付着エネルギーを手放す優先度（高いほど先に選ぶ）:
   ベンチの余剰エネルギーを先に使い、バトル場・発生源・ワザコストに
   必要なタイプは残す。 */
function cpuAttachedEnergyGiveScore(ctx, item){
  var p=item.fromPoke; if(!p)return 0;
  var side=actorSideOf(ctx), score=0;
  var loc=locatePoke(p);
  if(loc&&loc.zone==='bench')score+=40;
  if(ctx.sourcePoke&&p===ctx.sourcePoke)score-=35;
  var def=cpuAttackDeficit(p);
  var costLen=def.attack?effectiveCostInPlay(p, def.attack).length:0;
  var surplus=energyUnits(S, p).length-costLen;
  score+=surplus*18;
  if(def.missing.indexOf(item.type)>=0)score-=50; /* そのポケモンが今必要としているタイプ */
  var typedNeeds=[];
  (pk(p.name).attacks||[]).forEach(function(a){ effectiveCostInPlay(p, a).forEach(function(t){ if(t!=='colorless')typedNeeds.push(t); }); });
  if(typedNeeds.indexOf(item.type)<0)score+=20; /* そのポケモンのワザに要らないタイプ */
  if(side.active&&p===side.active&&def.deficit===0)score-=15;
  return score;
}
function cpuRemainingSteps(ctx){
  var out=[];
  function walk(ss){ (ss||[]).forEach(function(st){ out.push(st); if(Array.isArray(st.steps))walk(st.steps); }); }
  (ctx.stack||[]).forEach(function(fr){
    walk(fr.steps.slice(fr.i));
  });
  return out;
}
/* CPUの打点見積もり（index.html の cpuEstDamage）で、ワザの手順から決まる分。盤面は動かさない。
   view はCPUが知りうる情報だけの盤面。
   - vars: 選んでトラッシュする枚数（bindCount）の見積もり。ダメージ式の variable が読む
   - dmg: 選んだ枚数でダメージが決まる手順（きょくらいごう、インフェルノX）。弱点の計算の前に足す
   - ignoreWR: dmg が、弱点・抵抗力を計算しない手順の分（オイルマシンガン。全部をこの相手に使う前提）
   - counters: 相手のバトルポケモンにのせるダメカン（ハンドパワー）。ワザのダメージではないので弱点を計算しない */
window.catalogEstSteps=function(view, actorKey, atk, attacker, target, targetZone){
  var out={vars:{}, dmg:0, counters:0}, act=atk&&atk.__actionId?CAT_ACTION_BY_ID[atk.__actionId]:null;
  var steps=act&&act.effectProgram&&act.effectProgram.steps;
  if(!steps||!target||programSupportBefore(steps).length)return out;
  var flat=[], choose={}, onActive={};
  (function walk(ss){ (ss||[]).forEach(function(st){
    flat.push(st);
    /* 盤面の条件（まっちゃスピン「ばけがくれが6枚以上」）は、満たすときだけ中の手順を数える */
    var known=st.op==='if'&&st.when&&st.when.kind==='countAtLeast';
    if(!known||evalDeclaration(view, actorKey, st.when, null, {source:attacker}))walk(st.steps);
  }); })(steps);
  flat.forEach(function(st){
    if(st.op==='chooseCards'&&st.bindCount)choose[st.bindCount]=st;
    if((st.op==='chooseTarget'||st.op==='choosePokemon')&&st.bind&&st.target&&st.target.owner==='opponent'
      &&(st.target.zone==='active'||(st.target.zone==='field'&&(st.target.selection==='auto'||st.target.max>1))))onActive['$'+st.bind]=true;
    if(st.op==='forEach'&&onActive[st.items])onActive['$'+st.bind]=true;
  });
  var side=sideOfKey(view, actorKey), remain=cpuPokeRemain(target);
  var mult=(targetZone==='active'&&pk(target.name).weak===pk(attacker.name).type)?RULE_PARAMS.weakMult:1;
  /* きぜつに足りる分だけを選ぶ前提。足りなければ選べるだけ選ぶ */
  function picks(ref, base, per){
    var st=choose[ref]; if(!st||!per)return 0;
    var from=st.from||{}, pool=[];
    if(from.owner&&from.owner!=='self')return 0;
    if(from.zone==='attached')(from.attachedTo==='source'?[attacker]:from.attachedZone==='bench'?side.bench:sidePokesArr(side)).forEach(function(p){ pool=pool.concat(normalizeAttachedEnergies(p)); });
    else if(from.zone==='hand')pool=side.hand;
    var avail=pool.filter(function(c){ return c&&c.name&&cardMatchesFilter({name:c.name, kind:c.kind||kindOfName(c.name)}, st.filter); }).length;
    if(from.zone==='attached'&&st.count.kind==='fixed'&&from.attachedTo==='source')avail=energyCountOf(view, attacker, st.filter&&st.filter.types);
    if(st.count.kind==='fixed')return (avail>=st.count.value&&base*mult<remain&&(base+per*st.count.value)*mult>=remain)?st.count.value:0; /* 全部か、なしか（メタリックハンマー） */
    return Math.max(0, Math.min(Math.ceil((remain-base*mult)/(per*mult)), avail, countVal(st.count)));
  }
  var f=atk.formula;
  if(f&&f.op==='addPerCount'&&f.count&&f.count.kind==='variable')out.vars[f.count.ref]=picks(f.count.ref, atk.dmg||0, f.per||0);
  var hitN=(flat.filter(function(st){ return st.perTargetHits&&st.ignoreWeaknessResistance; })[0]||{}).perTargetHits||0;
  flat.forEach(function(st){
    if(st.op==='damage'&&st.amount&&st.amount.kind==='perBoundVariable'&&st.target&&st.target.owner==='opponent'&&st.target.zone==='active')
      out.dmg+=st.amount.per*picks(st.amount.ref, atk.dmg||0, st.amount.per);
    if(st.op==='repeat'&&hitN){ out.dmg+=hitN*(typeof st.times==='number'?st.times:0); out.ignoreWR=true; }
    if(st.op==='placeDamageCounters'&&onActive[st.toPokemon])
      out.counters+=10*(st.value!=null?st.value:catalogCount(view, actorKey, st.count, {source:attacker, defender:target, target:target}));
  });
  return out;
};
/* 相手のベンチ1匹に、そのポケモンについて数えた分のダメージを与えるワザ（ねくびをかく）の見積もり。
   選び方は cpuChoosePokemonAuto と同じ（きぜつさせられる → ダメージの多い順）。該当しないワザは null */
window.catalogEstBench=function(view, actorKey, atk, attacker){
  var act=atk&&atk.__actionId?CAT_ACTION_BY_ID[atk.__actionId]:null, steps=act&&act.effectProgram&&act.effectProgram.steps;
  if(!steps||programSupportBefore(steps).length)return null;
  var choose=null, hit=null;
  (function walk(ss){ (ss||[]).forEach(function(st){
    if((st.op==='choosePokemon'||st.op==='chooseTarget')&&st.target&&st.target.owner==='opponent'&&st.target.zone==='bench'&&st.target.max===1)choose=st;
    if(choose&&st.op==='damage'&&st.toPokemon&&st.amount&&st.amount.kind==='perCount')hit=st;
    walk(st.steps);
  }); })(steps);
  if(!hit)return null;
  var best=null;
  sideOfKey(view, oppKeyOf(actorKey)).bench.forEach(function(p){
    var d=pk(p.name).terastal||window.catalogEstPrevented(view, actorKey, atk, attacker, p, 'bench')?0:hit.amount.per*catalogCount(view, actorKey, hit.amount.of, {source:attacker, target:p}); /* テラスタルはベンチでワザダメージ無効 */
    var ko=d>0&&d>=cpuPokeRemain(p), prize=prizeValueOf(p.name), v=(ko?1000+prize*100:0)+d;
    if(d>0&&(!best||v>best.score))best={dmg:d, ko:ko, prize:prize, score:v};
  });
  return best;
};
/* きょくらいごう型（付着エネルギーを任意枚数トラッシュして枚数比例ダメージ）:
   KOに必要な枚数だけ捨てる。KOできない場合は最大2枚までにとどめる。 */
function cpuEnergyDiscardCountForDamage(ctx, step, candCount){
  var side=actorSideOf(ctx), opp=sideOfKey(S, oppKeyOf(ctx.actorKey));
  if(!opp.active||!ctx.sourcePoke)return Math.min(2, candCount);
  var act=CAT_ACTION_BY_ID[ctx.actionId];
  if(!(act&&act.damage&&act.damage.ignoreEffectsOnDefender)&&attackEffectPrevented(ctx, opp.active, 'damage'))return 0; /* ダメージを受けない相手には、捨てても増えない */
  var base=(act&&act.damage&&act.damage.base)||0, per=70;
  cpuRemainingSteps(ctx).forEach(function(st){
    if(st.op==='damage'&&st.amount&&st.amount.kind==='perBoundVariable')per=st.amount.per||per;
  });
  var vform=act&&act.damage&&act.damage.formula, inFormula=!!(vform&&vform.count&&vform.count.kind==='variable');
  if(inFormula)per=vform.per||per;
  var atkType=pk(ctx.sourcePoke.name).type;
  var od=pk(opp.active.name), mult=1, resist=0;
  if(od.weak===atkType)mult=RULE_PARAMS.weakMult;
  if(od.resist===atkType)resist=RULE_PARAMS.resistValue;
  var remain=cpuPokeRemain(opp.active);
  function total(n){
    if(inFormula)return Math.max(0, (base+per*n)*mult-(base+per*n>0?resist:0)); /* 1回のダメージにまとめて計算する */
    var t=Math.max(0, base*mult-(base>0?resist:0));
    if(n>0)t+=Math.max(0, per*n*mult-resist);
    return t;
  }
  for(var n=0;n<=candCount;n++){ if(total(n)>=remain)return n; }
  /* KOできない: 過剰に捨てず、次番のKO圏に入る範囲で最大2枚まで */
  var cap=Math.min(2, candCount);
  if(total(cap)<remain/2)cap=Math.min(1, candCount);
  return cap;
}
function cpuChooseCardsAuto(ctx, step, cands, maxC){
  var items=cands.map(function(c){return c.value});
  var from=step.from||{}, optional=step.selectionRequirement==='optional';
  var side=actorSideOf(ctx);
  if(from.zone==='attached'&&from.owner==='both'&&items.some(function(it){return it.__tool})){
    /* ツールスクラッパー: 相手のどうぐだけを選ぶ。外すときぜつする → バトル場 → サイドの多いポケモンの順 */
    return cpuSortByScore(ctx, items.filter(function(it){ return it.__tool&&ownerKeyOfItem(ctx, it)!==ctx.actorKey; }), function(it){
      var p=it.fromPoke, loc=locatePoke(p), bare=Object.assign({}, p, {tool:null});
      return (p.dmg>=maxHpOf(S, bare)?1000:0)+(loc&&loc.zone==='active'?100:0)+prizeValueOf(p.name)*10;
    }).slice(0, maxC);
  }
  if(from.zone==='attached'&&from.owner!=='opponent'){
    var ordered=cpuSortByScore(ctx, items, function(it){return cpuAttachedEnergyGiveScore(ctx, it)});
    /* 選んだ枚数がダメージ式に入る「N枚まで」のワザ（イレイザーボール）: きぜつに足りる枚数だけ */
    var aAct=CAT_ACTION_BY_ID[ctx.actionId], aForm=aAct&&aAct.kind==='attack'&&aAct.damage&&aAct.damage.formula;
    if(step.count&&step.count.kind==='upTo'&&step.bindCount&&aForm&&aForm.count&&aForm.count.kind==='variable'&&aForm.count.ref===step.bindCount)
      return ordered.slice(0, cpuEnergyDiscardCountForDamage(ctx, step, maxC));
    if(optional&&step.count&&step.count.kind==='any'){
      var act=CAT_ACTION_BY_ID[ctx.actionId];
      if(act&&act.kind==='attack'){
        var need=cpuEnergyDiscardCountForDamage(ctx, step, items.length);
        return ordered.slice(0, Math.min(need, maxC));
      }
      /* 自分へ付け替える型（ラピッドバーニア等）: ワザコストの不足分だけ集める */
      var toSelf=cpuRemainingSteps(ctx).some(function(st){
        return (st.op==='moveEnergy'||st.op==='attachEnergy')&&st.toPokemon==='$self';
      });
      if(toSelf&&ctx.sourcePoke){
        var def=cpuAttackDeficit(ctx.sourcePoke);
        var missing=def.missing.slice();
        var pool=ordered.filter(function(it){return it.fromPoke!==ctx.sourcePoke});
        var picked=[];
        missing.forEach(function(t){
          var ix=-1;
          if(t!=='colorless')ix=pool.findIndex(function(it){return it.type===t});
          if(ix<0&&pool.length)ix=0;
          if(ix>=0)picked.push(pool.splice(ix,1)[0]);
        });
        return picked.slice(0, maxC);
      }
      return ordered.slice(0, maxC);
    }
    return ordered.slice(0, maxC);
  }
  if(from.zone==='attached'&&from.owner==='opponent'){
    /* クラッシュハンマー等: 相手バトル場の、ワザに必要なタイプを優先して外す */
    var oppOrdered=cpuSortByScore(ctx, items, function(it){
      var p=it.fromPoke, s=0; if(!p)return s;
      var loc=locatePoke(p);
      if(loc&&loc.zone==='active')s+=50;
      var def=cpuAttackDeficit(p);
      if(def.deficit===0)s+=30; /* 今ワザが使える個体を止める */
      var typedNeeds=[];
      (pk(p.name).attacks||[]).forEach(function(a){ effectiveCostInPlay(p, a).forEach(function(t){ if(t!=='colorless')typedNeeds.push(t); }); });
      if(typedNeeds.indexOf(it.type)>=0)s+=25;
      s+=p.energies.length*3;
      return s;
    });
    return oppOrdered.slice(0, maxC);
  }
  if(from.zone==='hand'&&from.owner==='opponent'&&(CAT_ACTION_BY_ID[ctx.actionId]||{}).kind==='trainer_effect'){
    var oppKC=oppKeyOf(ctx.actorKey);
    if(step.chooser==='opponent'){
      /* 相手が自分の手札から選んでトラッシュする（クセロシキのたくらみ）: 選ぶ側（相手）にとって有用度の低い順（ハイパーボールのコストと同じ点数） */
      var vC=projectView(S, oppKC);
      return cpuSortByScore(ctx, items, function(it){ return -cpuHandCardUseScore(vC, oppKC, it); }).slice(0, maxC);
    }
    /* 相手の手札を見て選び、トラッシュする（ビワ）: 相手にとって有用度の高い順。点数は自分のビューの盤面で相手の側として数える */
    var vA=projectView(S, ctx.actorKey);
    return cpuSortByScore(ctx, items, function(it){ return cpuHandCardUseScore(vA, oppKC, it); }).slice(0, maxC);
  }
  if(from.zone==='hand'){
    /* 手札を好きなだけトラッシュして、その枚数でダメージが決まるワザ（ロケットフェザー）: きぜつに足りる枚数だけ。
       届かないときは2枚まで（きょくらいごう型と同じ線） */
    var hAct=CAT_ACTION_BY_ID[ctx.actionId], hf=hAct&&hAct.kind==='attack'&&hAct.damage&&hAct.damage.formula;
    if(step.bindCount&&hf&&hf.count&&hf.count.kind==='variable'&&hf.count.ref===step.bindCount)maxC=Math.min(maxC, cpuEnergyDiscardCountForDamage(ctx, step, items.length));
    /* ハイダイ等、手札を戻す選択: 有用度の低いカードから選ぶ */
    var handOrdered=cpuSortByScore(ctx, items, function(it){return -cpuCardUseScore(ctx, it)});
    return handOrdered.slice(0, maxC);
  }
  /* トラッシュ等、資源を場・手札へ移す選択は上限まで（有用度順） */
  var scored=cpuSortByScore(ctx, items, function(it){return cpuCardUseScore(ctx, it)});
  return scored.slice(0, maxC);
}
/* 山札の上から見たカード（fits は条件に合うもの）から、CPUが選ぶ。見たカード以外の山札の中身は使わない */
function cpuLookAutoPick(ctx, step, fits, minN, maxN){
  var pick=step.pick||{}, limit=maxN;
  if(minN<maxN&&pick.to==='hand'){ /* 山札切れを早めない（cpuSearchAuto と同じ線） */
    var left=actorSideOf(ctx).deck.length;
    limit=Math.max(minN, left<=2?0:left<=5?Math.min(1, maxN):maxN);
  }
  /* 選んだエネルギーを自分につける特性（はしゃのほうこう）: 自分のワザに足りないタイプを先に */
  var toSelf=!pick.to&&ctx.sourcePoke&&cpuRemainingSteps(ctx).some(function(st){ return st.op==='attachEnergy'&&st.toPokemon==='$self'; });
  var missing=toSelf?cpuAttackDeficit(ctx.sourcePoke).missing:[];
  return cpuSortByScore(ctx, fits, function(it){
    return cpuCardUseScore(ctx, it)+(missing.length&&missing.indexOf(energyType(it.name))>=0?200:0);
  }).slice(0, limit);
}
function cpuSearchAuto(ctx, step, cands, maxN){
  var side=actorSideOf(ctx);
  var destToDeck=cpuRemainingSteps(ctx).some(function(st){
    return st.op==='moveCards'&&(st.to==='deckTop'||st.to==='deck');
  });
  var limit=maxN;
  if(!destToDeck){
    if(side.deck.length<=2)limit=0;          /* 山札切れを早めるサーチはしない */
    else if(side.deck.length<=5)limit=Math.min(limit,1);
  }
  var items=cands.map(function(c){return c.value});
  if(ctx.actionName==='ハイパーボール'||ctx.actionName==='シアノ'){
    /* WP-1B B5: 旧処理から移した2枚は、旧処理と同じ規則で選ぶ（山札の枚数による制限は付けない）。
       手札の有用度（cpuHandCardUseScore、本人のビュー）の高い順に G-L08 の項を足し、上限まで。
       手札に加える順も旧処理と同じ（山札の位置の大きい方から） */
    var lView=projectView(S, ctx.actorKey), ldc={};
    side.deck.forEach(function(cd){ ldc[cd.name]=(ldc[cd.name]||0)+1; });
    var lc=items.map(function(it){ return {ix:side.deck.indexOf(it), c:it}; });
    /* BB-03 前半（方針 searchPriority）。旧処理にあった加点をここへ移した。既定では何もしない */
    var spL=window.cpuSearchPriorityBonus?window.cpuSearchPriorityBonus(S, ctx.actorKey, lc, function(x){return x.c.name}, function(x){return cpuHandCardUseScore(lView, ctx.actorKey, x.c)}, ctx.actionName==='シアノ'?3:1):null;
    if(window.cpuPrizeOrder)lc=cpuPrizeOrder(S, ctx.actorKey, lc, function(x){return cpuHandCardUseScore(lView, ctx.actorKey, x.c)+(spL?spL(x):0)},
      function(x){return cpuPrizeAdj(S, ctx.actorKey, x.c.name, 'search', ldc[x.c.name])}, ctx.actionName==='シアノ'?3:1);
    var picks=lc.slice(0, maxN), desc=picks.slice().sort(function(a,b){ return b.ix-a.ix; });
    /* 同じ名前のカードどうしは、山札の位置の小さい順に並べ直す（名前の並びは変えない）。判断環境が候補ID を
       カードに戻す規則（同じ定義のうち、まだ選んでいない、候補の並びの先頭）と同じ物になる */
    var asc={}; picks.slice().sort(function(a,b){ return a.ix-b.ix; }).forEach(function(x){ (asc[x.c.name]||(asc[x.c.name]=[])).push(x.c); });
    return desc.map(function(x){ return asc[x.c.name].shift(); });
  }
  if(limit<=0)return [];
  if(ctx.actionName==='ロケット団のレシーバー'||ctx.actionName==='ハドウシーカー'){
    /* サポートを探す効果: この番まだ使えるなら、今いちばん使いたいサポート。使えないときは下の有用度の順 */
    if(!side.supporterUsed){
      var sView=projectView(S, ctx.actorKey), sLegal=legalMoves(S, ctx.actorKey);
      return cpuSortByScore(ctx, items, function(it){ return cpuSupporterScore(sView, ctx.actorKey, it.name, sLegal)*1000+cpuCardUseScore(ctx, it); }).slice(0, limit);
    }
  }
  if(ctx.actionName==='プレシャスキャリー'){
    /* 同じ名前は、場と合わせて2匹まで（ベンチを使わないたねで埋めない） */
    var pcN={}; sidePokesArr(side).forEach(function(p){ pcN[p.name]=(pcN[p.name]||0)+1; });
    items=cpuSortByScore(ctx, items, function(it){return cpuCardUseScore(ctx, it)}).filter(function(it){ return (pcN[it.name]=(pcN[it.name]||0)+1)<=2; });
  }
  var ordered=cpuSortByScore(ctx, items, function(it){return cpuCardUseScore(ctx, it)});
  /* BB-03 前半（方針 searchPriority）。既定では何もしない */
  var spBonus=window.cpuSearchPriorityBonus?window.cpuSearchPriorityBonus(S, ctx.actorKey, ordered, function(it){return it&&it.name}, function(it){return cpuCardUseScore(ctx, it)}, limit):null;
  if(spBonus)ordered=cpuSortByScore(ctx, ordered, function(it){ return cpuCardUseScore(ctx, it)+spBonus(it); });
  /* G-L08 例A・B（方針 prizeCheck.use が真のときだけ項が付く。山札の枚数はサーチで見えている） */
  if(window.cpuPrizeOrder){
    var dc={}; side.deck.forEach(function(cd){ dc[cd.name]=(dc[cd.name]||0)+1; });
    ordered=cpuPrizeOrder(S, ctx.actorKey, ordered, function(it){return cpuCardUseScore(ctx, it)+(spBonus?spBonus(it):0)},
      function(it){return it&&it.name?cpuPrizeAdj(S, ctx.actorKey, it.name, 'search', dc[it.name]):0}, limit,
      {keepInputTies:true}); // 同点は cpuSortByScore の名前の順のまま（山札の並びに依らない）
  }
  return ordered.slice(0, limit);
}
/* 相手が選ぶ効果で、選ぶ側がCPUのとき。自分のポケモンの中から、きぜつの後に次を選ぶときと同じ点数で選ぶ */
function byOpponentAutoPick(chooserKey, cands, need){
  var pokes=cands.map(function(c){ return resolvePokeRef(c.value); });
  var scoreFn=function(bp){ return cpuPokeRemain(bp)+(cpuAttackDeficit(bp).deficit===0?200:0); };
  var ix=window.cpuPromoteIndex?window.cpuPromoteIndex(chooserKey, pokes, 'catalogKO', scoreFn):0;
  var order=[cands[ix<0?0:ix]].concat(cands.filter(function(c,i){ return i!==ix; }));
  return order.slice(0, need).map(function(c){ return c.value; });
}
function cpuChoosePokemonAuto(ctx, step, cands, need){
  var t=step.target||{};
  var refs=cands.map(function(c){return c.value});
  var side=actorSideOf(ctx), opp=sideOfKey(S, oppKeyOf(ctx.actorKey));
  /* 第3弾 3c: 狙う相手は、使うかどうかを決めたときと同じ相手 */
  var fixed=ctx.actionName==='カースドボム'?window.cpuCursedBombTarget(projectView(S, ctx.actorKey), ctx.actorKey, ctx.sourcePoke):(ctx.gust?{zone:'bench', idx:ctx.gust.idx}:null);
  if(fixed){ var fx=refs.filter(function(r){ return r.zone===fixed.zone&&(r.zone==='active'||r.idx===fixed.idx); }); if(fx.length)return fx.slice(0, need); }
  var chain=ctx.actionName==='しはいのくさり'?cpuChainTarget(projectView(S, ctx.actorKey), ctx.actorKey, legalMoves(S, ctx.actorKey)):null;
  /* 選んだ相手にダメージを与えるワザか（クルーエルアロー、ソニックリッパー、ねくびをかく） */
  var hitsTarget=step.bind==='attackTarget'||cpuRemainingSteps(ctx).some(function(st){ return st.op==='damage'||st.perTargetHits; });
  function scoreRef(ref){
    var p=resolvePokeRef(ref); if(!p)return -999;
    var remain=cpuPokeRemain(p), prize=prizeValueOf(p.name);
    if(t.owner==='opponent'){
      if(hitsTarget&&attackEffectPrevented(ctx, p, 'damage'))return -999; /* このワザのダメージを受けない相手は後回し */
      /* 引きずり出し／ベンチ狙い: KO圏・サイド枚数・育っている個体を優先 */
      /* 対象のダメカンの数でダメージが決まるワザ（ねくびをかく）: きぜつさせられる → ダメカンの多い順 */
      var pc=cpuRemainingSteps(ctx).filter(function(st){ return st.op==='damage'&&st.amount&&st.amount.kind==='perCount'; })[0];
      if(pc){ var pd=pk(p.name).terastal?0:countVal(pc.amount, ctx, p); return (pd>=remain?1000+prize*100:0)+pd; }
      /* くり返し選ぶワザ（オイルマシンガン）: 選び済みの分だけ残りHPを減らして考え、もうきぜつする相手は選ばない */
      if(step.accumulate){
        var hitStep=cpuRemainingSteps(ctx).filter(function(st){ return st.perTargetHits; })[0];
        remain-=(hitStep?hitStep.perTargetHits:0)*(ctx.vars[step.bind]||[]).filter(function(q){ return q===p; }).length;
        if(remain<=0)return -999;
        if(ref.zone==='bench'&&pk(p.name).terastal)return -999;
      }
      /* 今のダメカンの数に応じてダメカンをのせるワザ（たましいエンド）: きぜつさせられる → のせる数の多い順 */
      var dc=cpuRemainingSteps(ctx).filter(function(st){ return st.op==='placeDamageCounters'&&st.count&&st.count.kind==='perCount'&&st.count.of&&st.count.of.on==='target'; })[0];
      if(dc){ var dn=10*countVal(dc.count, ctx, p); return (dn>=remain?1000+prize*100:0)+dn; }
      var s=prize*100-remain+p.energies.length*12;
      if(remain<=120)s+=500;
      if(remain<=60)s+=300;
      return s;
    }
    if(t.filter&&t.filter.hasDamage){
      /* アドレナブレインの移し元: ダメカンの多い個体から取る */
      /* 自分のダメカンで強くなるワザ（ハングリージョー等）を持つポケモンの、必要な分は数えない */
      var movable=window.cpuMovableDamage(p);
      return movable>0?movable*2+(ref.zone==='bench'?20:0)-prize*10:-999;
    }
    if(ctx.onEvolve&&t.owner==='self')return window.cpuAttachGain(p, ctx.actionName==='パンクアップ'?'dark':'metal', 1)*10+(ref.zone==='active'?50:0)+remain/10;
    if(ctx.actionName==='エクスブート'||ctx.actionName==='ジプソ'){
      var xT='metal', xN=1;
      if(ctx.actionName==='ジプソ')xN=Math.min(2, side.trash.filter(function(c){return c.name==='基本鋼エネルギー'}).length);
      else{ var xE=ctx.vars[step.bind.replace('receivers_','e_')]; if(xE&&xE.name)xT=energyType(xE.name); }
      return window.cpuAttachGain(p, xT, xN)*10+(ref.zone==='active'?50:0)+remain/10;
    }
    var def=cpuAttackDeficit(p);
    if(t.zone==='bench'){
      if(ctx.actionName==='しはいのくさり'&&chain)return ref.idx===chain.idx?1000:0;
      if(ctx.actionName==='バッドアッパー')return window.cpuBadUpperScore(p, S, ctx.actorKey);
      if(ctx.actionName==='ガラスのラッパ'||ctx.actionName==='エキサイトターボ'){
        return def.deficit>0?def.deficit*60+remain/3:-100;
      }
      /* 入れ替え先: 今すぐワザが使えて、残りHPの多い個体 */
      return (def.deficit===0?400:def.deficit*-40)+(pk(p.name).attacks||[]).reduce(function(m,a){return Math.max(m,a.dmg||0)},0)+remain/3+prize*10;
    }
    /* エネルギー等の受け手: バトル場と、ワザコストに近い個体を優先 */
    return (ref.zone==='active'?100:0)+(def.deficit>0?def.deficit*55:10)+remain/4+prize*15;
  }
  var ordered=cpuSortByScore(ctx, refs, scoreRef);
  /* パンクアップ: 山札が少ないときは、ワザの不足が減るポケモンにだけつける */
  if(ctx.actionName==='パンクアップ'&&side.deck.length<=10)ordered=ordered.filter(function(ref){ return window.cpuAttachGain(resolvePokeRef(ref), 'dark', 1)>0; });
  if(ctx.actionName==='ガラスのラッパ'||ctx.actionName==='エキサイトターボ'){
    ordered=ordered.filter(function(ref){ var p=resolvePokeRef(ref); return p&&cpuAttackDeficit(p).deficit>0; });
  }
  return ordered.slice(0, need);
}
/* ポケモン p に type のエネルギーを n 枚つける値打ち。どれかのワザの不足が減るときだけ正になる。
   使えるようになるワザは高く、ダメージの大きいワザほど高い。数字は仮の値（測る対象） */
window.cpuAttachGain=function(p, type, n){
  function missing(a, extra){
    var pool=energyUnits(S, p); for(var i=0;i<extra;i++)pool=pool.concat([{types:[type]}]);
    return window.catalogEnergyMissing(pool, effectiveCostInPlay(p, a)).length;
  }
  return (pk(p.name).attacks||[]).reduce(function(best,a){
    var b=missing(a,0), f=missing(a,n); if(f>=b)return best;
    return Math.max(best, (f===0?60:20)+(b-f)*10+Math.min(300,a.dmg||0)/10);
  },0);
};
/* 特殊エネルギーを手貼りするときの点数。基本エネルギーは null（今までの点数を使う）、つけてはいけないときは false。
   1枚で何個ぶん不足が減るかで見る。w は方針の attachWeights（先読みは可否だけを見るので渡さない）。加点は仮の値（測る対象）
   - イグニッション: この番に、バトル場のワザ（今使えるものより強いワザ）を使えるようになるときだけ（番の終わりにトラッシュするため）
   - リッチ: 山札8枚以上のときだけ */
window.cpuSpecialAttach=function(view, key, name, p, zone, w){
  var def=specialEnergyDef(name); if(!def)return null;
  if(!p||!window.catalogCanAttachEnergy(name, p))return false;
  var side=sideOfKey(view, key), rec=makeAttachedEnergy({name:name, kind:'energy'}), own=p.energies;
  var temporary=energyTriggers(name, 'turn_end').length>0;
  var best=function(){ /* この番に使えるワザの、いちばん大きい見積もり（使えなければ-1） */
    if(!temporary||zone!=='active'||view.attackBanFor===key)return -1;
    var os=cpuAttackOptions(view, key, legalMoves(view, key)); return os.length?os[0].est:-1;
  };
  var before=cpuDeficit(p, view, key), estB=best(); p.energies=own.concat([rec]);
  var after=cpuDeficit(p, view, key), estA=best(); p.energies=own;
  if(temporary&&!(estA>estB))return false;
  w=w||{missingType:100, missingColorless:45, deficitOne:55, deficitMore:25};
  var bonus=0, bad=false;
  energyTriggers(name, 'on_attach').forEach(function(a){
    if(a.trigger.hostFilter&&!pokeMatchesFilter(p, a.trigger.hostFilter, view))return;
    a.effectProgram.steps.forEach(function(st){
      if(st.op==='draw'){ if(side.deck.length<8)bad=true; else bonus+=50; }
      if(st.op==='searchDeck'&&side.deck.length>=4&&window.catalogBenchLimit(view, key)>side.bench.length
        &&cpuOwnUnseen(view, key, function(n){ return cardMatchesFilter({name:n, kind:'pokemon'}, st.filter); }))bonus+=30;
    });
  });
  if(bad)return false;
  if(temporary&&before.deficit===after.deficit)return bonus+w.missingColorless+w.deficitOne; /* もう1つの強いワザに届く */
  var gain=before.deficit-after.deficit, typed=function(d){ return d.missing.filter(function(t){return t!=='colorless'}).length; };
  return bonus+(gain>0?(typed(after)<typed(before)?w.missingType:w.missingColorless)+(after.deficit===0?w.deficitOne:w.deficitMore)+(gain-1)*w.deficitMore:0);
};
/* ---- 第3弾 3c のCPU（どれも仮の決め方。測る対象） ---- */
/* 進化したときの特性を使うか。引くだけの特性の山札の線は cpuDeclineOptional（引いた後に3枚以上残るとき） */
function cpuUseOnEvolve(ctx, prog){
  if(ctx.actionName==='どすこいキャッチャー'){ ctx.gust=cpuEvolveGust(ctx.actorKey); return !!ctx.gust; }
  return true;
}
/* ハリテヤマ: 呼び出した相手を、この番のワザできぜつさせられるときだけ（ボスの指令と同じ判断）。
   進化はエネルギーの手貼りより先なので、まだ手貼りしていなければ、手札のエネルギーを1枚つけた場合でも考える */
function cpuEvolveGust(key){
  var view=projectView(S, key), side=view[key], act=side.active; if(!act)return null;
  var try1=function(){ return cpuGustTarget(view, key, legalMoves(view, key)); };
  var hit=try1(); if(hit||side.attachedTurn)return hit;
  var seen={}, own=act.energies;
  side.hand.forEach(function(c){
    if(hit||c.kind!=='energy'||seen[c.name]||!window.catalogCanAttachEnergy(c.name, act))return;
    seen[c.name]=true;
    act.energies=own.concat([makeAttachedEnergy(c)]); hit=try1(); act.energies=own;
  });
  return hit;
}
/* 自分のポケモンをきぜつさせて相手をきぜつさせる値打ちがあるか: とれるサイドが渡すサイド以上で、
   渡したサイドで負けず、自分の場にほかのポケモンがいる */
function cpuTradeWorth(view, key, own, target){
  var give=prizeValueOf(own.name), side=sideOfKey(view, key);
  return prizeValueOf(target.name)>=give&&sideOfKey(view, oppKeyOf(key)).prizes.length>give&&sidePokesArr(side).length>1;
}
/* カースドボムで狙う相手（{zone, idx}）。いなければ null。サイドの多い順、エネルギーの多い順 */
window.cpuCursedBombTarget=function(view, key, own){
  var ab=own&&CAT_DEF_BY_NAME[own.name]&&abilityActionOf(CAT_DEF_BY_NAME[own.name]);
  var put=ab&&ab.effectProgram&&ab.effectProgram.steps.reduce(function(all,s){return all.concat(s, s.steps||[])},[]).filter(function(s){return s.op==='placeDamageCounters'})[0]; if(!put)return null;
  var opp=sideOfKey(view, oppKeyOf(key)), best=null;
  [{p:opp.active, zone:'active', idx:0}].concat(opp.bench.map(function(p,i){return {p:p, zone:'bench', idx:i}})).forEach(function(x){
    if(!x.p||cpuPokeRemain(x.p)>put.value*10||!cpuTradeWorth(view, key, own, x.p))return;
    x.score=prizeValueOf(x.p.name)*100+x.p.energies.length*10;
    if(!best||x.score>best.score)best=x;
  });
  return best;
};
/* ワザの knockOut で、相手のバトルポケモンをきぜつさせられるか。knockOut の無いワザは null */
window.cpuKnockOutAttack=function(view, key, atk, attacker, target){
  var act=atk&&atk.__actionId?CAT_ACTION_BY_ID[atk.__actionId]:null, hits=false, self=false, found=false;
  (function walk(ss, ok){ (ss||[]).forEach(function(st){
    if(st.op==='knockOut'){ found=true; if(ok){ if(st.toPokemon==='$self')self=true; else hits=true; } }
    walk(st.steps, ok&&(st.op!=='if'||evalDeclaration(view, key, st.when, null, {source:attacker, defender:target})));
  }); })(act&&act.effectProgram&&act.effectProgram.steps, true);
  if(!found)return null;
  hits=hits&&!!target&&!attackPreventedIn(view, target, oppKeyOf(key), 'active', 'effect', attacker); /* 見積もりの写し（view）の中のポケモンで判定する */
  return {hits:hits, bad:self&&!(hits&&cpuTradeWorth(view, key, attacker, target))};
};
/* 2つの効果から1つを選ぶときの、CPUの選び方。どれも仮の決め方（測る対象） */
function cpuChooseOptionAuto(ctx, step, ids){
  if(ids.length===1)return ids[0];
  if(ctx.actionName==='スグリ'){
    var kp=window.cpuKieranPlan(projectView(S, ctx.actorKey), ctx.actorKey, legalMoves(S, ctx.actorKey));
    return kp&&ids.indexOf(kp.option)>=0?kp.option:ids[0];
  }
  if(ctx.actionName==='タケシのスカウト'){
    /* 場が2匹以上いて、場のポケモンから進化でき、まだ手札に無い進化ポケモンが山札にあれば進化ポケモン。なければたね。
       山札から選ぶ効果の途中なので、自分の山札を見てよい */
    var bsSide=actorSideOf(ctx), bsField=sidePokesArr(bsSide);
    var evo=bsSide.deck.some(function(c){ var d=c.kind==='pokemon'&&pk(c.name); return d&&d.evolvesFrom&&bsField.some(function(p){return officialCardName(p.name)===d.evolvesFrom})&&!bsSide.hand.some(function(h){return h.name===c.name}); });
    var basic=bsSide.deck.some(function(c){ return c.kind==='pokemon'&&isBasicPokemon(c.name); });
    return (evo&&(bsField.length>=2||!basic))||!basic?'evolution':'basic';
  }
  return ids[0];
}
/* 「のぞむなら」の辞退判定: 付着エネルギーを消費してベンチに固定ダメージを
   与える形（げきりゅうポンプ）は、ベンチKOが見える場合のみ実行する。
   それ以外の形は従来どおり実行する。 */
function cpuDeclineOptional(ctx, step){
  if(humanOperates(ctx.actorKey))return false;
  var steps=step.steps||[];
  /* 引くだけの効果（スクリューダイブ）: 引いた後に山札が3枚以上残るときだけ使う */
  if(steps.length&&steps.every(function(st){ return st.op==='draw'&&st.owner!=='opponent'; })){
    var dsd=actorSideOf(ctx), dn=steps.reduce(function(n,st){ return n+(st.until!=null?Math.max(0, untilVal(st, ctx)-dsd.hand.length):countVal(st.count, ctx)); },0);
    return dsd.deck.length<dn+3;
  }
  /* 選んだ枚数でダメージが増えるワザ（メタリックハンマー）: トラッシュすればきぜつさせられるときだけ使う（打点見積もりと同じ判断） */
  var vAct=CAT_ACTION_BY_ID[ctx.actionId], vf=vAct&&vAct.damage&&vAct.damage.formula;
  if(vf&&vf.count&&vf.count.kind==='variable'&&steps.some(function(st){ return st.bindCount===vf.count.ref; })){
    var vOpp=sideOfKey(S, oppKeyOf(ctx.actorKey)).active;
    var vAtk=(pk(ctx.sourcePoke.name).attacks||[]).filter(function(a){ return a.__actionId===ctx.actionId; })[0];
    return !(vOpp&&vAtk&&window.catalogEstSteps(S, ctx.actorKey, vAtk, ctx.sourcePoke, vOpp, 'active').vars[vf.count.ref]>0);
  }
  var dmgStep=null, costStep=null;
  (function walk(ss){
    (ss||[]).forEach(function(st){
      if(st.op==='damage'&&st.amount&&st.amount.kind==='fixed')dmgStep=st;
      if(st.op==='chooseCards'&&st.from&&st.from.zone==='attached'&&st.from.attachedTo==='source')costStep=st;
      if(Array.isArray(st.steps))walk(st.steps);
    });
  })(steps);
  if(!dmgStep||!costStep)return false;
  var opp=sideOfKey(S, oppKeyOf(ctx.actorKey));
  var amount=dmgStep.amount.value||0;
  var cost=countVal(costStep.count);
  var src=ctx.sourcePoke;
  var koBench=opp.bench.some(function(p){return !pk(p.name).terastal&&!attackEffectPrevented(ctx, p, 'damage')&&cpuPokeRemain(p)<=amount}); /* テラスタルはベンチでワザダメージ無効 */
  var enough=!src||energyUnits(S, src).length>=cost;
  if(koBench&&enough)return false;
  clog(''+ctx.actionName+' の任意効果は、ベンチをきぜつさせられないため使わなかった（CPU方針）');
  return true;
}

/* ついているエネルギーを、個数で need 個ぶん選ぶ。足りない選び方をしたら、残りを続けて選ぶ。選んだ数（bindCount）は need が上限 */
function chooseEnergyUnits(ctx, step, pool){
  var want=step.count.value, need=step.__need||want, all=sumUnits(pool);
  if(step.selectionRequirement==='mandatoryExact'&&ctx.optionalDepth>0&&all<need){ declineOptional(ctx); return null; }
  var sizes=pool.map(itemUnits).sort(function(a,b){return b-a}), minC=0, n=0;
  while(minC<sizes.length&&n<need)n+=sizes[minC++];
  var optional=step.selectionRequirement==='optional', prev=step.__got||[];
  return requestSelection(ctx,{decisionKind:'energyUnits', unitsNeed:Math.min(need,all), label:(step.label||'エネルギーを選ぶ（'+ctx.actionName+'）')+'：あと'+Math.min(need,all)+'個ぶん', min:optional?0:minC, max:Math.min(need, pool.length), exact:step.selectionRequirement==='mandatoryExact',
    /* 「2個ぶん」は、幅の狭い選択欄でも切れないように先頭に出す */
    candidates:pool.map(function(it){return {value:it, units:itemUnits(it), label:(itemUnits(it)>1?'【'+itemUnits(it)+'個ぶん】':'')+itemLabel(it)}}), /* units・unitsNeed は判断環境が読む（WP-1B B3） */
    auto:function(cands){ return takeUnits(cpuChooseCardsAuto(ctx, step, cands, pool.length), need); },
    onPick:function(sel){
      var got=prev.concat(takeUnits(sel, need)), left=need-sumUnits(sel);
      if(step.bind)ctx.vars[step.bind]=got;
      if(step.bindCount)ctx.vars[step.bindCount]=Math.min(want, sumUnits(got));
      if(sel.length&&left>0&&pool.length>sel.length)ctx.stack.push({steps:[Object.assign({}, step, {__got:got, __need:left})], i:0, kind:'seq'});
    }})?CAT_SUSPEND:null;
}

/* 進化したときに、エネルギーを1枚ずつ自分のポケモンにつける特性の、つけ先選びか（途中でやめられる手順が並びにあるか） */
function sharingStep(ctx, step){
  var t=step.target||{}, fr=ctx.stack[ctx.stack.length-1];
  return !!(ctx.onEvolve&&t.owner==='self'&&fr&&fr.steps.some(function(st){ return st.op==='choosePokemon'&&st.target&&st.target.min===0; }));
}
/* 「N枚まで選び、好きなようにつける」を、つける先→カードの順で1枚ずつくり返す効果（パンクアップ、ごうきんビルド）:
   つける先を選ばないか、つけるカードが無くなったら、残りのくり返しをとばす（山札を切る手順は残る） */
function endSharing(ctx){
  var fr=ctx.stack[ctx.stack.length-1];
  while(fr.i<fr.steps.length&&['choosePokemon','forEach'].indexOf(fr.steps[fr.i].op)>=0)fr.i++;
}
function onlyOneName(pool, step){ return step.count.kind==='fixed'&&!!step.bind&&pool.every(function(c){return c.name===pool[0].name}); }
function energyLeftToShare(ctx){
  var fr=ctx.stack[ctx.stack.length-1], next=fr.steps[fr.i], pick=next&&next.op==='forEach'&&next.steps[0];
  if(!pick||['searchDeck','chooseCards'].indexOf(pick.op)<0)return true;
  return (pick.op==='searchDeck'?actorSideOf(ctx).deck:zoneItems(ctx, pick.from)).some(function(c){ return cardMatchesFilter(itemAsCard(c), pick.filter); });
}

/* ---- 各 op の実行 ---- */
/* ふしぎなアメ（WP-1B B5、L-01）の CPU の選択: 旧処理と同じ規則。ex・バトル場・付いているエネルギーの多い対象を優先し、
   同じ点なら選択肢の並び（手札の順 → 場の順）の先 */
function rareCandyScore(sideKey, o){ var sd=sideOfKey(S, sideKey), t=o.zone==='active'?sd.active:sd.bench[o.idx]; return (/ex$/.test(o.cardName)?50:0)+(o.zone==='active'?30:0)+(t?t.energies.length*15:0); }
function rareCandyBest(sideKey, opts){ var best=null, bs=-1e9; opts.forEach(function(o){ var v=rareCandyScore(sideKey, o); if(v>bs){ bs=v; best=o; } }); return best; }
/* フィルタの evolvesFromSource: true を、効果の発生源（ワザを使ったポケモン）の名前の evolvesFrom に置き換える（かくせい）。
   発生源が無ければ、何にも一致しない名前にする */
function resolveSourceFilter(f, ctx){
if(!f||typeof f!=='object')return f;
if(Array.isArray(f))return f.map(function(x){ return resolveSourceFilter(x, ctx); });
var o={};
for(var k in f){ if(k==='evolvesFromSource'&&f[k]===true)o.evolvesFrom=officialCardName((ctx&&ctx.sourcePoke&&ctx.sourcePoke.name)||'\u0000'); else o[k]=resolveSourceFilter(f[k], ctx); }
return o;
}
function execStep(ctx, step){
var side=actorSideOf(ctx);
switch(step.op){
case 'evolveSource':{
/* 山札から選んだカードを、効果の発生源のポケモンにのせて進化させる（イシズマイ「かくせい」）。
   ふつうの進化と同じく、ダメカン・エネルギー・どうぐは引き継ぎ、特殊状態は回復する。手札から出す進化ではないので、
   「手札から出して進化させたとき」の特性（on_evolve）は使わない。この番にもう一度進化はできない（enteredTurn） */
var esrc=ctx.sourcePoke, eCard=(resolveBound(ctx, step.cards)||[])[0];
if(!esrc||!locatePoke(esrc)||!eCard){ if(esrc&&!eCard)addLog(ctx.actorKey, sideLabel(ctx.actorKey)+' '+ctx.actionName+'：進化させるカードを選ばなかった'); return null; }
var ecd=itemAsCard(eCard), end=pk(ecd.name), efrom=esrc.name;
if(!end||end.evolvesFrom!==officialCardName(efrom)){ addLog(ctx.actorKey, sideLabel(ctx.actorKey)+' '+ctx.actionName+'：'+ecd.name+' は '+efrom+' から進化しない'); return null; }
removeItem(ctx, eCard);
evolvePokeInto(esrc, ecd.name); esrc.maxhp=end.hp; esrc.hp=end.hp; esrc.abilityUsed=false; esrc.enteredTurn=side.ownTurns; esrc.conditions=[];
if(esrc.paralyzedAtOwnTurns!=null)delete esrc.paralyzedAtOwnTurns;
addLog(ctx.actorKey, sideLabel(ctx.actorKey)+' '+ctx.actionName+'：'+efrom+' を山札の '+ecd.name+' に進化（特殊状態は回復）');
return null;
}
case 'rareCandyCard':{
var rcOpts=rareCandyOptions(S, ctx.actorKey);
ctx.vars.rcOpts=rcOpts; ctx.vars.rcOpt=null;
if(!rcOpts.length){ addLog(ctx.actorKey, sideLabel(ctx.actorKey)+' ふしぎなアメ：進化できるポケモンがいなかった'); return null; }
var rcCards=[]; rcOpts.forEach(function(o){ var c=side.hand[o.handIndex]; if(c&&rcCards.indexOf(c)<0)rcCards.push(c); });
return requestSelection(ctx,{decisionKind:'chooseCards', label:'ふしぎなアメ：進化させる2進化ポケモンを選ぶ', min:1, max:1, mustPick:true,
candidates:rcCards.map(function(c){ return {value:c, label:c.name}; }),
auto:function(){ var b=rareCandyBest(ctx.actorKey, rcOpts); return b?[side.hand[b.handIndex]]:[]; },
onPick:function(sel){ ctx.vars.rcCard=sel[0]||null; }})?CAT_SUSPEND:null;
}
case 'rareCandyTarget':{
var rcCard=ctx.vars.rcCard, rcHi=rcCard?side.hand.indexOf(rcCard):-1;
var rcT=(ctx.vars.rcOpts||[]).filter(function(o){ return o.handIndex===rcHi; });
if(!rcT.length)return null;
var refOf=function(o){ return {__pokeRef:true, sideKey:ctx.actorKey, zone:o.zone, idx:o.idx, name:o.targetName}; };
return requestSelection(ctx,{decisionKind:'choosePokemon', label:'ふしぎなアメ：進化させるたねポケモンを選ぶ（'+rcCard.name+'）', min:1, max:1, mustPick:true,
candidates:rcT.map(function(o){ return {value:refOf(o), label:'自分の '+o.targetName+'（'+(o.zone==='active'?'バトル場':'ベンチ'+(o.idx+1))+'）'}; }),
auto:function(cc){ var b=rareCandyBest(ctx.actorKey, rcT); return cc.filter(function(c){ return b&&c.value.zone===b.zone&&c.value.idx===b.idx; }).map(function(c){ return c.value; }).slice(0,1); },
onPick:function(sel){ var r=sel[0]; ctx.vars.rcOpt=r?rcT.filter(function(o){ return o.zone===r.zone&&o.idx===r.idx; })[0]||null:null; }})?CAT_SUSPEND:null;
}
case 'draw':{
var key=step.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
/* until: 手札がその枚数になるように引く（すでに多ければ引かない） */
var n=step.until!=null?Math.max(0, untilVal(step, ctx)-sideOfKey(S,key).hand.length):countVal(step.count, ctx);
if(n>0)drawCards(sideOfKey(S,key), sideLabel(key), n, ctx.actionName+'');
return null;
}
case 'searchDeck':{
var sdFilter=resolveSourceFilter(step.filter, ctx);
var pool=side.deck.filter(function(cd){return cardMatchesFilter(cd, sdFilter)});
if(step.excludeTypesOf){
/* v1.2.9: 束縛済みリストのカードとタイプが重なる候補を除外する
   （例: アカマツ「それぞれちがうタイプの基本エネルギー」） */
var exclTypes={};
resolveBound(ctx, step.excludeTypesOf).forEach(function(it){
var cd=itemAsCard(it), df=CAT_DEF_BY_NAME[cd.name];
if(df&&df.types&&df.types.length)exclTypes[catType(df.types[0])]=true;
else exclTypes[energyType(cd.name)]=true;
});
pool=pool.filter(function(cd){
var df2=CAT_DEF_BY_NAME[cd.name];
var t=(df2&&df2.types&&df2.types.length)?catType(df2.types[0]):energyType(cd.name);
return !exclTypes[t];
});
}
var maxN=Math.min(countVal(step.count, ctx)===Infinity?pool.length:countVal(step.count, ctx), pool.length);
if(step.limitToBenchSpace){ /* 山札からベンチに出すサーチ: ベンチの空きより多くは選べない（なかよしポフィン） */
var space=Math.max(0, window.catalogBenchLimit(S, ctx.actorKey)-side.bench.length);
maxN=Math.min(maxN, space);
}
if(window.cpuNotePrizeMemo)cpuNotePrizeMemo(S, ctx.actorKey); /* G-L08: 山札全体を見た時点（サーチする人は山札全体を見られる） */
if(!pool.length||maxN<=0){ if(step.bind)ctx.vars[step.bind]=[]; if(window.__decisionTap&&!humanOperates(ctx.actorKey))window.__decisionTap({kind:'search', empty:true, actor:ctx.actorKey, effectOwner:ctx.actorKey, ctx:ctx}); return null;} /* WP-1B B3: 候補0件は判断を出さず、記録だけ（仕様書 第2.7節） */
if(ctx.onEvolve&&onlyOneName(pool, step)){ ctx.vars[step.bind]=pool.slice(0, maxN); return null; }
var minN=(step.count.kind==='fixed'&&step.selectionRequirement!=='optional')?maxN:0;
var selSpec=catSelectionSpec(ctx, step, '山札から選ぶ（'+ctx.actionName+'）', maxN);
return requestSelection(ctx,{decisionKind:'search', label:selSpec.label, ordered:selSpec.ordered, min:minN, max:maxN,
candidates:pool.map(function(cd){return{value:cd, label:cd.name}}),
auto:function(cands){return cpuSearchAuto(ctx, step, cands, maxN)},
onPick:function(sel){ if(step.bind)ctx.vars[step.bind]=sel;}})?CAT_SUSPEND:null;
}
case 'lookAtDeck':{
/* 山札の上から count 枚を見て、pick に合うカードを選び、残りを remainder の場所へ置く。
   合うカードが無くても、選ばなくても、残りの処理は必ず行う。
   pick.to が無ければ、選んだカードは山札に置いたまま pick.bind に束縛する（続く手順でつける） */
var n2=countVal(step.count, ctx);
var top=side.deck.slice(Math.max(0, side.deck.length-n2));
if(!top.length)return null;
var pick=step.pick||{};
var fits=top.filter(function(cd){ return !!step.pick&&cardMatchesFilter(cd, pick.filter); });
var maxL=Math.min(step.pick?countVal(pick.count, ctx):0, fits.length);
var free=step.selectionRequirement==='optional'||(pick.count&&pick.count.kind!=='fixed'); /* 選ばなくてもよい */
var minL=Math.min(free?(pick.min||0):maxL, maxL);
return requestSelection(ctx,{decisionKind:'lookTop', label:'山札の上から '+top.length+' 枚を見て、'+(fits.length?maxL+' 枚'+(minL<maxL?'まで':'')+(pick.to==='hand'?(minL<maxL?'手札に加える':'を手札に加える'):(minL<maxL?'選ぶ':'を選ぶ')):'選べるカードがありません')+'（'+ctx.actionName+'）',
min:minL, max:maxL,
candidates:top.map(function(cd){return{value:cd, label:cd.name, cardName:cd.name, disabled:fits.indexOf(cd)<0}}), /* 選べないカードも見せる */
auto:function(){ return cpuLookAutoPick(ctx, step, fits, minL, maxL); },
onPick:function(sel){
sel=sel.filter(function(cd){ return fits.indexOf(cd)>=0; }).slice(0, maxL);
var rest=top.filter(function(cd){return sel.indexOf(cd)<0});
var names=function(cs){ return cs.length?cs.map(function(cd){return cd.name}).join('・'):'なし'; };
var toHand=pick.to==='hand';
if(pick.bind)ctx.vars[pick.bind]=sel;
if(toHand)sel.forEach(function(cd){ removeItem(ctx, cd); side.hand.push(cd);});
rest.forEach(function(cd){ removeItem(ctx, cd);});
if(step.remainder==='deckBottom')rest.slice().reverse().forEach(function(cd){ side.deck.unshift(cd);});
else if(step.remainder==='shuffleToBottom')shuffle(rest.slice()).forEach(function(cd){ side.deck.unshift(cd);});
else if(step.remainder==='discard')rest.forEach(function(cd){ side.trash.push(cd);});
else rest.forEach(function(cd){ side.deck.push(cd);});
if(step.remainder==='shuffleIn')shuffle(side.deck);
clog(sideLabel(ctx.actorKey)+' 山札の上から '+top.length+' 枚を見て '+sel.length+' 枚を'+(toHand?'手札に加えた':'選んだ')+(pick.reveal&&sel.length?'：'+names(sel):''));
if(step.remainder==='discard'&&rest.length)clog(sideLabel(ctx.actorKey)+' '+names(rest)+' をトラッシュした');
clogPrivate(ctx.actorKey, sideLabel(ctx.actorKey)+' 山札の上から見たカード：'+names(top)+'／'+(toHand?'手札に加えた：':'選んだ：')+names(sel));
}})?CAT_SUSPEND:null;
}
case 'revealCards':{
var list=resolveBound(ctx, step.cards);
if(list.length)clog(''+list.map(itemLabel).join('・')+' を公開した');
ctx.revealed=(ctx.revealed||[]).concat(list);
return null;
}
case 'moveCards':{
var items;
if(typeof step.cards==='string'&&step.cards==='$self'){
if(ctx.sourceCard){
/* 手札から使う特性（エキサイトダイブ等）: 発生源は場のポケモンではなく
   手札のカード自身。そのカードを placeItems で行き先（ベンチ等）へ置く */
placeItems(ctx, [ctx.sourceCard], step.to);
return null;
}
if(ctx.sourcePoke){
var sp=ctx.sourcePoke;
trashAttachedTool(sp);
removePokeFromField(ctx, sp);
var rest=sp.energies.slice(); sp.energies=[];
var card={name:sp.name, kind:'pokemon'};
if(step.to==='deck')side.deck.push(card); else side.hand.push(card);
pokeUnderCards(sp).forEach(function(uc){ if(step.to==='deck')side.deck.push(uc); else side.hand.push(uc); }); sp.evo=[];
rest.forEach(function(t){ var c={name:attachedEnergyName(t), kind:'energy'}; if(step.to==='deck')side.deck.push(c); else side.hand.push(c);});
clog(''+sp.name+' を'+(step.to==='deck'?'山札':'手札')+'に戻した');
}
return null;
}
if(typeof step.cards==='string')items=resolveBound(ctx, step.cards);
else if(step.cards&&step.cards.zone)items=zoneItems(ctx, step.cards);
else items=[];
var moveEntries=items.map(function(it){
var ok=ownerKeyOfItem(ctx, it), osd=sideOfKey(S, ok);
var origin=(osd&&osd.hand.indexOf(it)>=0)?'hand':(osd&&osd.deck.indexOf(it)>=0)?'deck':null;
return {ownerKey:ok, origin:origin, hiddenOrigin:!!origin, revealed:(ctx.revealed||[]).indexOf(it)>=0, label:itemLabel(it)};
});
placeItems(ctx, items, step.to);
if(items.length)logCardMove(ctx, moveEntries, step.to);
return null;
}
case 'shuffleDeck':{
var key2=step.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
shuffle(sideOfKey(S,key2).deck);
return null;
}
case 'discard':{
var items2;
if(typeof step.cards==='string')items2=resolveBound(ctx, step.cards);
else if(step.cards&&step.cards.zone)items2=zoneItems(ctx, step.cards);
else items2=[];
var discardLabels={};
items2.forEach(function(it){ var ok=ownerKeyOfItem(ctx, it); (discardLabels[ok]||(discardLabels[ok]=[])).push(itemLabel(it)); });
items2.forEach(function(item){
/* トラッシュ先は持ち主側。相手の付着物（v1.2.9）も、相手の手札（あくのかぎづめ）も同じ */
var trashSide=item?sideOfKey(S, ownerKeyOfItem(ctx, item)):side;
if(item.__energy){ removeItem(ctx, item); var trashedE={name:item.name||attachedEnergyName(item.energyRecord||item.type), kind:'energy'}; trashSide.trash.push(trashedE); noteAttackDiscard(ctx, item, trashedE);}
else if(item.__tool){ removeItem(ctx, item); trashSide.trash.push({name:item.name, kind:'trainer'});}
else if(item.__stadium){ /* スタジアムは持ち主（出した側）のトラッシュへ */
var stOwner=S.stadiumOwner&&sideOfKey(S, S.stadiumOwner);
var stPartner=S.stadiumPartner;
removeItem(ctx, item); (stOwner||side).trash.push({name:item.name, kind:'trainer'});
if(stPartner)(stOwner||side).trash.push({name:stPartner, kind:'trainer'});}
else { removeItem(ctx, item); trashSide.trash.push(item);}
});
Object.keys(discardLabels).forEach(function(k){ clog(sideLabel(k)+' '+discardLabels[k].join('・')+' をトラッシュした'); });
return null;
}
case 'chooseCards':{
var pool2=zoneItems(ctx, step.from).filter(function(it){ return attachedItemMatches(it, step.filter)
&&!(step.__got||[]).some(function(g){ return g.fromPoke===it.fromPoke&&g.energyIndex===it.energyIndex; });}); /* __got: 続けて選ぶとき、もう選んだもの（候補は毎回作り直すので位置で見分ける） */
/* 「すべて」: 候補の全量を強制する。選ぶ余地が無いので、選択の画面は出さない */
if(step.count&&step.count.kind==='all'){ if(step.bind)ctx.vars[step.bind]=pool2; if(step.bindCount)ctx.vars[step.bindCount]=pool2.length; return null; }
var maxC=countVal(step.count, ctx)===Infinity?pool2.length:Math.min(countVal(step.count, ctx), pool2.length);
if(!pool2.length||maxC<=0){ if(step.bind)ctx.vars[step.bind]=[]; if(step.bindCount)ctx.vars[step.bindCount]=0; return null;}
/* 進化したときの特性で、同じ名前のカードを決まった枚数だけ選ぶ: 選ぶ余地が無いので、画面は出さない */
if(ctx.onEvolve&&pool2.length&&onlyOneName(pool2, step)){ ctx.vars[step.bind]=pool2.slice(0, step.count.value); return null; }
/* ついているエネルギーを決まった数だけ選ぶ手順で、2個ぶん以上のカードがあるとき: 個数で数える（itemUnits） */
if(step.from.zone==='attached'&&step.count.kind==='fixed'&&(step.__need||pool2.some(function(it){return itemUnits(it)>1})))return chooseEnergyUnits(ctx, step, pool2);
/* 「のぞむなら、3個トラッシュし」: 足りなければ、その効果は使えない */
var exactC=step.selectionRequirement==='mandatoryExact'&&step.count&&step.count.kind==='fixed';
if(exactC&&ctx.optionalDepth>0&&pool2.length<step.count.value){ declineOptional(ctx); return null; }
var mustC=mustPickOne(ctx, step);
var minC=mustC?1:step.selectionRequirement==='optional'||step.count.kind==='upTo'||step.count.kind==='any'?0:Math.min(countVal(step.count, ctx), pool2.length);
var selSpecC=catSelectionSpec(ctx, step, step.label||('カードを選ぶ（'+ctx.actionName+'）'), maxC);
var chooserC=step.chooser==='opponent'?oppKeyOf(ctx.actorKey):null; /* 相手が自分のカードから選ぶ（クセロシキのたくらみ） */
return requestSelection(ctx,{decisionKind:'chooseCards', label:chooserC?(ctx.actionName+'：トラッシュする手札を'+maxC+'枚選んでください'):selSpecC.label, ordered:selSpecC.ordered, min:minC, max:maxC, exact:exactC, mustPick:mustC, chooser:chooserC||undefined,
candidates:pool2.map(function(it){return{value:it, label:(step.from&&step.from.owner==='both'?sideLabel(ownerKeyOfItem(ctx, it))+'の ':'')+itemLabel(it)}}),
/* 自動選択（CPU）: 案Bの方針で選ぶ（cpuChooseCardsAuto）。
   資源を移す任意選択は上限まで、付着エネルギーの消費・移動は必要分だけ */
auto:function(cands){ return cpuChooseCardsAuto(ctx, step, cands, maxC)},
onPick:function(sel){ if(step.minGroup&&sel.length)(ctx.minGroups||(ctx.minGroups={}))[step.minGroup]=true; if(step.bind)ctx.vars[step.bind]=sel; if(step.bindCount)ctx.vars[step.bindCount]=sel.length;}})?CAT_SUSPEND:null;
}
case 'attachEnergy':{
var items3=resolveBound(ctx, step.cards);
var targets=resolveBound(ctx, step.toPokemon);
var tgt=targets.map(resolvePokeRef).filter(Boolean)[0];
items3.forEach(function(item){
if(!tgt)return;
if(item.__energy){ var recA=item.energyRecord||normalizeAttachedEnergyRecord(item); removeItem(ctx, item); window.attachEnergyToPoke(tgt, recA);}
else { var cardA=item; removeItem(ctx, item); window.attachEnergyToPoke(tgt, cardA);}
clog(''+tgt.name+' にエネルギーをつけた');
});
return null;
}
case 'choosePokemon': case 'chooseTarget':{
var cands=pokeCandidates(ctx, step.target||{});
var sharing=sharingStep(ctx, step);
if(sharing&&!energyLeftToShare(ctx)){ endSharing(ctx); return null; }
if(!cands.length)return null;
var t2=step.target||{};
/* selection:"auto"（「相手のバトルポケモンに」など、選ぶ余地が無い対象）: 選択の画面を出さずに全員を束縛する */
if(t2.selection==='auto'){ if(step.bind)ctx.vars[step.bind]=cands.map(resolvePokeRef).filter(Boolean); return null; }
var need=Math.min(t2.max||1, cands.length);
var minP=t2.min!=null?t2.min:need;
/* accumulate: くり返して選んだポケモンを、重なりも残して1つのリストに集める（オイルマシンガン） */
/* byOpponent（「バトル場に出すポケモンは相手が選ぶ」など）: 選ぶのは相手。相手がCPUなら、
   きぜつの後に次のポケモンを選ぶときと同じ判断（方針の promote.catalogKO）で選ぶ */
var chooser=t2.selection==='byOpponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var acc=step.accumulate?(ctx.vars[step.bind]||(ctx.vars[step.bind]=[])):null;
/* 1枚ずつくり返す効果では、何枚目かと、途中でやめられることを見出しに出す */
var share=sharing?'エネルギーをつけるポケモンを選ぶ（'+ctx.actionName+'・'+(ctx.shareNo=(ctx.shareNo||0)+1)+'枚目'+(t2.min?'':'。選ばずに決定すると終わり')+'）':null;
return requestSelection(ctx,{decisionKind:'choosePokemon', repeatIndex:acc?acc.length:null, label:share||step.label||('ポケモンを選ぶ（'+ctx.actionName+(acc?'・'+(acc.length+1)+'回目':'')+'）'), min:Math.min(minP,cands.length), max:need,
candidates:cands.map(function(r){ var o=resolvePokeRef(r); return{value:r, label:(acc&&acc.indexOf(o)>=0?'［'+acc.filter(function(q){ return q===o; }).length+'回選択済み］':'')+(r.sideKey===chooser?'自分':'相手')+'の '+r.name+'（HP残り'+(o?o.hp-o.dmg:'?')+'）'};}),
chooser:chooser,
auto:chooser!==ctx.actorKey?function(cc){ return byOpponentAutoPick(chooser, cc, need); }:ctx.chooseTargetAuto?function(cc){return ctx.chooseTargetAuto(cc)}:function(cc){return cpuChoosePokemonAuto(ctx, step, cc, need)},
onPick:function(sel){ if(sharing&&!sel.length)endSharing(ctx); var got=sel.map(resolvePokeRef).filter(Boolean); if(acc)got.forEach(function(p){ acc.push(p); }); else if(step.bind)ctx.vars[step.bind]=got;}})?CAT_SUSPEND:null;
}
case 'switchActive':{
var targets2=resolveBound(ctx, step.withPokemon);
var tgt2=targets2.map(resolvePokeRef).filter(Boolean)[0];
var swLoc=tgt2&&locatePoke(tgt2);
if(swLoc&&swLoc.sideKey!==ctx.actorKey&&swLoc.side.active&&attackEffectPrevented(ctx, swLoc.side.active)){ clog(swLoc.side.active.name+' はワザの効果を受けないため、入れ替わらない（置換／予防効果）'); return null; }
if(tgt2)execSwitchActive(ctx, tgt2);
return null;
}
case 'swapWithDeckCard':{
/* 専用プリミティブ（設計書 v1.2.8）: 場のポケモンと山札内カードを
   状態引き継ぎで入れ替える。ついているカード（energies）・ダメカン・
   特殊状態・場に出てからの経過ターン（enteredTurn）は個体に残るため
   そのまま引き継がれる。特殊状態は、誘発検出時に採取した
   ctx.mcConditions（ベンチへ下がる前の状態）を正とする。
   進化前のカードはエンジンが個体として保持しないため、名前と性能の
   差し替えとして表す（元のカードは山札へもどす） */
var srcMC=resolveBound(ctx, step.pokemon).map(resolvePokeRef).filter(Boolean)[0];
var listMC=resolveBound(ctx, step.card), cardMC=null;
for(var mi=0;mi<listMC.length;mi++){ if(side.deck.indexOf(listMC[mi])>=0){ cardMC=listMC[mi]; break; } }
if(srcMC&&cardMC){
side.deck.splice(side.deck.indexOf(cardMC),1);
var oldNameMC=srcMC.name, ndMC=pk(cardMC.name);
var condsMC=(ctx.mcConditions&&ctx.mcConditions.length)?ctx.mcConditions.slice():pokeConditions(srcMC).slice();
srcMC.name=cardMC.name;
srcMC.maxhp=ndMC.hp; srcMC.hp=ndMC.hp;
srcMC.conditions=condsMC;
if(condsMC.length)srcMC.keepConditionsOnBench=true;
refreshSpecialConditionProtection(srcMC);
if(!pokeConditions(srcMC).length)delete srcMC.keepConditionsOnBench;
side.deck.push({name:oldNameMC, kind:'pokemon'});
clog(''+oldNameMC+' は山札の '+cardMC.name+' と入れ替わった（状態引き継ぎ：ダメカン'+srcMC.dmg+'・エネルギー'+srcMC.energies.length+'枚'+(condsMC.length?'・特殊状態 '+(condsMC.map(function(c){return COND_LABEL[c]||c}).join('／')):'')+'）');
}
return null;
}
case 'knockOut':{
/* きぜつさせる（カースドボム、みちづれファイト、デスピリオド）。ここでは印だけ付け、トラッシュ・サイド・繰り上げ・勝敗は
   効果が終わった後の、いつものきぜつの判定で行う。原因は「ワザのダメージ」ではない */
var koTargets=step.toPokemon?resolveBound(ctx, step.toPokemon).map(resolvePokeRef):[sideOfKey(S, step.target.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey).active];
koTargets.filter(Boolean).forEach(function(p){
var kl=locatePoke(p); if(!kl)return;
if(kl.sideKey!==ctx.actorKey&&attackEffectPrevented(ctx, p)){ clog(p.name+' はワザの効果を受けないため、きぜつしない（置換／予防効果）'); return; }
p.knockedOut=true;
clog(p.name+' は「'+ctx.actionName+'」の効果できぜつする');
});
return null;
}
case 'placeDamageCounters':{
(resolveBound(ctx, step.toPokemon)).map(resolvePokeRef).filter(Boolean).forEach(function(p){
if(attackEffectPrevented(ctx, p)){ clog(''+p.name+' はワザの効果を受けないため、ダメカンはのらない（置換／予防効果）'); return; }
var counters=step.value!=null?step.value:countVal(step.count, ctx, p); /* のせる相手ごとに数える（たましいエンド） */
/* HPを0にしたのがダメカンなら、きぜつの原因は「ワザのダメージ」ではない（attackKoCause が読む） */
if(p.dmg<p.hp&&p.dmg+counters*10>=p.hp)p.koByCounters=true;
p.dmg+=counters*10;
clog(''+p.name+' にダメカン '+counters+' 個');
});
return null;
}
case 'damage':{
var amount=0;
if(step.amount){
if(step.amount.kind==='fixed')amount=step.amount.value||0;
else if(step.amount.kind==='perBoundVariable')amount=(step.amount.per||0)*(ctx.vars[step.amount.ref]||0);
else if(step.amount.kind==='perDamageCounters')amount=(step.amount.per||0)*(ctx.sourcePoke?Math.floor(ctx.sourcePoke.dmg/10):0);
/* perCount: 対象1匹ごとに数える（ねくびをかく「そのポケモンにのっているダメカンの数」） */
}
var targets3=[];
if(step.toPokemon)targets3=resolveBound(ctx, step.toPokemon).map(resolvePokeRef).filter(Boolean);
else if(step.target&&step.target.zone==='active'){
var k3=step.target.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var a3=sideOfKey(S,k3).active; if(a3)targets3=[a3];
}
/* perTargetHits: 同じポケモンを何回選んでも、「選んだ回数×n」の1回のダメージにまとめる（オイルマシンガン） */
var hits3=step.perTargetHits?targets3:null;
if(hits3)targets3=hits3.filter(function(p,i){ return hits3.indexOf(p)===i; });
targets3.forEach(function(p){
if(attackEffectPrevented(ctx, p, 'damage')){ clog(''+p.name+' はワザのダメージを受けない（置換／予防効果）'); return; }
var loc=locatePoke(p), d=hits3?step.perTargetHits*hits3.filter(function(q){ return q===p; }).length:(step.amount&&step.amount.kind==='perCount'?countVal(step.amount, ctx, p):amount);
if(loc&&loc.zone==='bench'&&pk(p.name).terastal){ clog(''+p.name+' はテラスタルのため、ベンチではワザのダメージを受けない'); return; }
/* 相手へのダメージには加算と軽減を反映する（自分へのダメージには反映しない） */
var foe=!!(loc&&loc.sideKey!==ctx.actorKey&&ctx.sourcePoke);
if(foe&&d>0)d=Math.max(0, d+window.catalogDamageBonus(S, ctx.actorKey, ctx.sourcePoke, loc.zone, p));
/* ignoreWeaknessResistance: このダメージは弱点・抵抗力を計算しない（オイルマシンガン） */
if(!step.ignoreWeaknessResistance&&loc&&loc.zone==='active'&&loc.sideKey!==ctx.actorKey&&ctx.sourcePoke){
var wi=weakInfo(loc.sideKey, p, energyTypeOfPoke(ctx.sourcePoke));
if(wi.weak)d*=RULE_PARAMS.weakMult;
if(wi.resist)d=Math.max(0, d-RULE_PARAMS.resistValue);
}
if(foe)d=Math.max(0, d-window.catalogDamageReduction(S, ctx.actorKey, ctx.sourcePoke, p));
p.dmg+=d;
clog(''+p.name+' に '+d+' ダメージ（ワザのダメージ）');
if(foe){ if(p.dmg>=p.hp)p.koByAttackDamage=true; energyOnDamaged(p, d, ctx.sourcePoke); }
});
return null;
}
case 'heal':{
var cnt=countVal(step.count, ctx);
(resolveBound(ctx, step.toPokemon)).map(resolvePokeRef).filter(Boolean).forEach(function(p){
if(step.count&&step.count.kind==='any'){ clog(''+p.name+' のHPをすべて回復した（ダメカン '+(p.dmg/10)+' 個）'); p.dmg=0; return; }
p.dmg=Math.max(0, p.dmg-cnt*10); if(p.dmg<p.hp)p.koByCounters=false;
clog(''+p.name+' のダメカン '+cnt+' 個を取り除いた');
});
return null;
}
case 'chooseNumber':{
var maxN3=step.max!=null?step.max:1, minN3=step.min!=null?step.min:0;
if(!humanOperates(ctx.actorKey)){
var nAuto=maxN3;
var srcArr=ctx.vars.sourcePokemon, dstArr=ctx.vars.destPokemon;
if(Array.isArray(srcArr)&&srcArr.length&&srcArr[0])nAuto=Math.min(nAuto, Math.floor(window.cpuMovableDamage(srcArr[0])/10));
if(Array.isArray(dstArr)&&dstArr.length&&dstArr[0])nAuto=Math.min(nAuto, Math.ceil(cpuPokeRemain(dstArr[0])/10));
var nPick=Math.max(minN3, nAuto);
if(window.__decisionTap){ var extN=window.__decisionTap({kind:'chooseNumber', actor:ctx.actorKey, ctx:ctx, min:minN3, max:maxN3, chosenN:nPick}); if(extN&&extN.override)nPick=extN.value; }
ctx.vars[step.bind]=nPick; return null;}
var cands3=[]; for(var nv=minN3;nv<=maxN3;nv++)cands3.push({value:nv, label:String(nv)});
return requestSelection(ctx,{decisionKind:'chooseNumber', label:'数を選ぶ（'+ctx.actionName+'）', min:1, max:1,
candidates:cands3,
auto:function(cc){return [cc[cc.length-1].value]},
onPick:function(sel){ ctx.vars[step.bind]=sel[0];}})?CAT_SUSPEND:null;
}
case 'chooseOption':{
/* 「2つの効果から1つを選ぶ」（スグリ、タケシのスカウト）。選んだIDを bind し、続く branch が読む。
   requires の条件を満たさない選択肢は選べない。選べるものが1つも無ければ、何も起きない */
var optsOk=step.options.filter(function(id){ return !(step.requires&&step.requires[id])||evalDeclaration(S, ctx.actorKey, step.requires[id], null, {source:ctx.sourcePoke||null}); });
if(!optsOk.length){ ctx.vars[step.bind]=null; return null; }
return requestSelection(ctx,{decisionKind:'chooseOption', label:'使う効果を選ぶ（'+ctx.actionName+'）', min:1, max:1, exact:true,
candidates:step.options.map(function(id){ return {value:id, label:(step.labels&&step.labels[id])||id, disabled:optsOk.indexOf(id)<0}; }),
auto:function(){ return [cpuChooseOptionAuto(ctx, step, optsOk)]; },
onPick:function(sel){
var id=optsOk.indexOf(sel[0])>=0?sel[0]:optsOk[0];
ctx.vars[step.bind]=id;
clog(sideLabel(ctx.actorKey)+' '+ctx.actionName+'：「'+((step.labels&&step.labels[id])||id)+'」を選んだ');
}})?CAT_SUSPEND:null;
}
case 'branch':{
var caseSteps=(step.cases||{})[ctx.vars[String(step.on).slice(1)]];
if(caseSteps&&caseSteps.length)ctx.stack.push({steps:caseSteps, i:0, kind:'seq'});
return null;
}
case 'discardDeckTop':{
/* 山札を上から count 枚トラッシュする（ほりくずす）。足りなければ、あるだけ。山札が0枚になっても、その場では負けない */
var dtKey=step.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey, dtSide=sideOfKey(S, dtKey);
var dtCards=[]; for(var dti=countVal(step.count, ctx);dti>0&&dtSide.deck.length;dti--)dtCards.push(dtSide.deck.pop());
dtCards.forEach(function(cd){ dtSide.trash.push(cd); });
if(dtCards.length)clog(sideLabel(dtKey)+' 山札の上から '+dtCards.map(function(cd){return cd.name}).join('・')+' をトラッシュした');
return null;
}
case 'coinFlip':{
var times=countVal(step.count, ctx)||1, heads=0, flips=[];
for(var ci=0;ci<times;ci++){ var h=rng()<0.5; flips.push(h?'オモテ':'ウラ'); if(h)heads++;}
if(step.bind)ctx.vars[step.bind]={heads:heads, total:times};
clog('コイン '+times+' 回: '+flips.join('・')+'');
return null;
}
case 'if':{
var ok=false;
if(step.when&&step.when.kind==='coinHeads'){ var cv=ctx.vars[step.when.ref]; ok=!!(cv&&cv.heads>0);}
if(step.when&&step.when.kind==='pokemonKoedOnOpponentPrevTurn'&&typeof koedOnOpponentPrevTurn==='function'){
var koKey2=step.when.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
ok=koedOnOpponentPrevTurn(S, koKey2, step.when.cause, koNameTest(step.when.filter));
}
else if(step.when&&step.when.kind!=='coinHeads'&&step.when.kind!=='pokemonKoedOnOpponentPrevTurn'){
/* その他の条件（countAtLeast 等）は宣言要件と同じ評価器で判定する
   （例: リーリエの決心「サイドの残り枚数が6枚なら」） */
ok=evalDeclaration(S, ctx.actorKey, step.when, null, {source:ctx.sourcePoke||null, defender:ctx.targetPoke});
}
if(ok)ctx.stack.push({steps:step.steps||[], i:0, kind:'seq'});
else if(Array.isArray(step.elseSteps)&&step.elseSteps.length)ctx.stack.push({steps:step.elseSteps, i:0, kind:'seq'});
return null;
}
case 'forEach':{
var items4=resolveBound(ctx, step.items);
if(items4.length){
ctx.stack.push({steps:step.steps||[], i:0, kind:'forEach', data:{items:items4, idx:0, bind:step.bind}});
if(step.bind)ctx.vars[step.bind]=items4[0];
}
return null;
}
case 'repeat':{
var cnt2=typeof step.times==='number'?step.times:countVal(step.times, ctx);
if(cnt2>0)ctx.stack.push({steps:step.steps||[], i:0, kind:'repeat', data:{left:cnt2, total:cnt2}}); /* total: 何回目かを判断環境が読む（WP-1B B3） */
return null;
}
case 'optional':{
var optDecl=cpuDeclineOptional(ctx, step);
if(window.__decisionTap&&!humanOperates(ctx.actorKey)){ var extO=window.__decisionTap({kind:'optional', actor:ctx.actorKey, ctx:ctx, chosen:optDecl?'decline':'use'}); if(extO&&extO.override)optDecl=extO.value==='decline'; }
if(optDecl)return null;
var optFrame={steps:step.steps||[], i:0, kind:'optional'};
ctx.stack.push(optFrame);
ctx.optionalDepth++;
/* 最初の手順が選択なら、その画面の「使わない」で断れる。選択が無い（引く、ダメージ）か、先に山札を見てしまう効果では、
   使うかどうかを先に聞く */
var first=(step.steps||[])[0], asks=['chooseCards','choosePokemon','chooseTarget','searchDeck','chooseNumber','chooseOption'];
if(first&&(ctx.onEvolve||asks.indexOf(first.op)<0)&&humanOperates(ctx.actorKey)){
return requestSelection(ctx,{decisionKind:'optional', label:'「'+ctx.actionName+'」の効果を使いますか', min:1, max:1, exact:true, candidates:[{value:'__use__', label:'使う'}],
onPick:function(sel){
if(!sel.length){ declineOptional(ctx); return; }
optFrame.kind='seq'; ctx.optionalDepth--; /* 使うと決めた後の選択に「使わない」は出さない */
}})?CAT_SUSPEND:null;
}
return null;
}
case 'addModifier':{
var e=step.effect||{}, mod=e.modify||{};
if(e.kind==='replacement'){
/* 置換／予防効果の登録（設計書 7.1）。対応形（attackDamageOrEffect の無効化）だけを
   レジストリへ登録し、それ以外は未接続としてスキップする */
if(replacementSupported(e))registerReplacement(ctx, e);
else clog('未対応の置換効果のため登録をスキップしました');
}else if(mod.field==='attackUsage'&&mod.operation==='prohibit'&&ctx.sourcePoke){
if(mod.value&&mod.value.attackName){
ctx.sourcePoke.atkBannedNextName=mod.value.attackName;
clog(''+ctx.sourcePoke.name+' は次の自分の番「'+mod.value.attackName+'」が使えない');
}else{
ctx.sourcePoke.atkBannedNext=true;
clog(''+ctx.sourcePoke.name+' は次の自分の番にワザが使えない');
}
}else if(mod.field==='damage'&&mod.operation==='add'){
registerDamageModifier(ctx, e);
}else if(mod.field==='damageTaken'&&mod.operation==='reduce'){
registerDamageReduction(ctx, e);
}else if(mod.field==='cardPlay'&&mod.operation==='prohibit'){
S.catalogItemBan={side:oppKeyOf(ctx.actorKey), stage:0};
clog('相手は次の自分の番、グッズが使えない');
}else if(mod.field==='retreat'&&mod.operation==='prohibit'){
/* にげる禁止（ポイズンチェーン／すすりなく／わしづかみ等）: ワザを受けたポケモンは、次の相手の番にげられない。
   対象はワザを受けた個体（攻撃時点で捕捉した targetPoke）を優先する */
var atR=e.appliesTo||{};
var kR=atR.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var aR=(ctx.targetPoke&&locatePoke(ctx.targetPoke))?ctx.targetPoke:sideOfKey(S,kR).active;
if(aR&&attackEffectPrevented(ctx, aR)){ clog(''+aR.name+' はワザの効果を受けないため、にげる禁止は適用されない（置換／予防効果）'); }
else if(aR){ aR.noRetreatNext=true; aR.noRetreatSource=ctx.actionName||null; clog(''+aR.name+' は次の相手の番、にげられない'); }
}
return null;
}
case 'applyCondition':{
/* 対象はワザを受けた個体（攻撃時点で捕捉した targetPoke）を優先し、
   すでに場を離れていれば付けない（公式順序では追加効果が先に解決される
   ため、受けた個体がきぜつした場合は結果として残らない） */
var tC=step.target||{};
var kC=tC.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var aC=null;
if(ctx.targetPoke&&locatePoke(ctx.targetPoke))aC=ctx.targetPoke;
else if(tC.zone==='active'||!tC.zone)aC=sideOfKey(S,kC).active;
if(aC&&attackEffectPrevented(ctx, aC))clog(''+aC.name+' はワザの効果を受けないため、特殊状態にならない（置換／予防効果）');
else if(aC)window.applySpecialCondition(aC, step.condition, ctx.actionName);
return null;
}
case 'removeCondition':{
var tD=step.target||{};
var kD=tD.owner==='opponent'?oppKeyOf(ctx.actorKey):ctx.actorKey;
var aD=sideOfKey(S,kD).active;
if(aD)window.removeSpecialCondition(aD, step.condition);
return null;
}
case 'moveEnergy':{
var items5=resolveBound(ctx, step.cards);
var tgt5=resolveBound(ctx, step.toPokemon).map(resolvePokeRef).filter(Boolean)[0];
items5.forEach(function(item){
if(item.__energy&&tgt5){
if(locatePoke(tgt5).sideKey!==ctx.actorKey&&attackEffectPrevented(ctx, tgt5)){ clog(tgt5.name+' はワザの効果を受けないため、エネルギーは移動しませんでした'); return; }
if(item.fromPoke===tgt5){ clog('つけ替え先が同じポケモンのため、エネルギーは移動しませんでした'); return; }
var recM=item.energyRecord||normalizeAttachedEnergyRecord(item); removeItem(ctx, item); window.attachEnergyToPoke(tgt5, recM); clog('エネルギーを '+tgt5.name+' につけ替えた');}
});
return null;
}
}
clog('未対応の操作 '+step.op+' をスキップしました（カタログインタプリタ）');
return null;
}
function execSwitchActive(ctx, chosen){
var loc=locatePoke(chosen);
if(!loc||loc.zone==='active')return;
var sd=loc.side, prev=sd.active;
var prevConds=prev?pokeConditions(prev).slice():[];
if(prev&&window.cpuClearHeldPromotion)window.cpuClearHeldPromotion(prev);
sd.bench[loc.idx]=prev; sd.active=chosen;
if(prev){
/* マイティチェンジの誘発登録（特殊状態の解除前に、引き継ぎ用スナップショット付きで）。
   renderAll の遷移検出と二重にならないよう、この遷移を処理済みとして記録する */
registerMightyChange(loc.sideKey, prev, prevConds);
mcSkipPoke=prev; mcSkipNewActive=chosen;
window.clearSpecialConditions(prev); /* ベンチへ下がると特殊状態は回復する */
}
clog(''+sideLabel(loc.sideKey)+' のバトル場が '+(prev?prev.name:'（なし）')+' → '+chosen.name+' に入れ替わった');
}
function weakInfo(defKey, defPoke, atkType){
var od=pk(defPoke.name);
return {weak:(window.catalogWeaknessOverrideType(S, oppKeyOf(defKey), defPoke)||od.weak)===atkType, resist:od.resist===atkType};
}
function energyTypeOfPoke(p){ return pk(p.name).type;}

/* ================= トレーナーズのカタログ実行 =================
本体の applyTrainer(name, whoKey) をラップする。カード本体は呼び出し側
（doAction / execCpuMove）が既にトラッシュへ移している。 */
var CAT_TRAINER_PROGRAMS=['ボスの指令','リーリエの決心','暗号マニアの解読','アンフェアスタンプ','ポケパッド',
'なかよしポフィン','ポケモンいれかえ','大漁ネット','トウコ','ジャッジマン','カウンターキャッチャー',
'アカマツ','エネルギーつけかえ','夜のタンカ','ガラスのラッパ','スペシャルレッドカード','ハイダイ',
'クラッシュハンマー','メイのはげまし','ともだちてちょう','シークレットボックス',
'ファイトゴング','パワープロテイン','ギリー','ミツルの思いやり','ツールスクラッパー',
/* 第2弾 2a */ 'ぼうけんのランタン','マツバの確信','おいしいおむすび','ポケギア3.0','サーファー','むしとりセット','ロトりぼう',
'ロケット団のアテナ','ハッサク','探検家の先導',
/* 第2弾 2b */ 'からておうの稽古','コルニの本気','ジャンボアイス','ロケット団のアポロ',
/* メガサメハダーex */ 'ロケット団のラムダ',
/* 第3弾 3a */ 'ロケット団のレシーバー','エネルギーリサイクル','プレシャスキャリー','ジプソ','タケシのスカウト','スグリ',
/* WP-1B B5: 旧処理（index.html の applyTrainer の分岐）から移した。定義の効果の手順で動く（L-02・L-03・L-04） */
'ハイパーボール','シアノ',
/* WP-2 準備（2026-12-20）: 主評価の対面（crustle-v1）の未実装2枚 */ 'ビワ','クセロシキのたくらみ'];
/* WP-1B B5: ふしぎなアメ（L-01）。定義に効果の手順が無い（effectStatus: engine-builtin-evolution。進化の規則は
   エンジンの rareCandyOptions／doRareCandy が持つ）ので、カードのデータは変えず、選ぶところだけをエンジンが持つ
   手順として、カタログの効果の実行（選択の画面・CPU の自動選択・判断の口）に載せる。
   進化させる2進化ポケモン（手札）→ のせるたねポケモン（場）の順に選び、手順が終わってから進化させる
   （進化したときの特性が別の効果として動くので、この手順の外で進化させる）。 */
var CAT_BUILTIN_TRAINER_PROGRAMS={'ふしぎなアメ':[{op:'rareCandyCard'},{op:'rareCandyTarget'}]};
/* きぜつしているか: HPが0か、「きぜつさせる」効果（knockOut）を受けた印がある */
window.catalogIsKnockedOut=function(p){ return !!p.knockedOut||p.dmg>=p.hp; };
/* HPが0になっているポケモン（最大HPの修正を反映した後） */
function koReadyPokes(){
window.catalogRefreshMaxHp(S);
return sidePokesArr(S.you).concat(sidePokesArr(S.cpu)).filter(window.catalogIsKnockedOut);
}
/* ワザ以外の効果（特性・トレーナーズ・スタジアム）が終わったときのきぜつの判定。HPが0のポケモンがいれば、
   その場できぜつ・サイド・繰り上げ・勝敗を処理する。番は終わらない。
   ワザとポケモンチェックのきぜつは、今までどおりそれぞれの処理の終わりに判定する */
window.catalogSettleKO=function(){
if(typeof S==='undefined'||!S||!S.setupComplete||S.over||S.pending||catRunCtx||(S.koQueue||[]).length)return;
if(koReadyPokes().length)resolveKOCheckpoint('effect');
};
/* スタジアムを出す・入れ替えると、最大HPが変わることがある（グラビティーマウンテン） */
var __origPlaceStadium=placeStadium;
window.placeStadium=function(side, sideKey, card){
__origPlaceStadium(side, sideKey, card);
window.catalogSettleKO();
};
function runTrainerProgram(act, name, whoKey, prog){
runCatalogProgram({actorKey:whoKey, actionId:act.id, actionName:name, targetOwnerKey:whoKey}, prog, function(){
window.catalogSettleKO();
renderAll();
if(typeof updateStuck==='function')updateStuck();
});
}
/* 宣言時コスト（costs: discardCards from hand）の手札枚数。コストを持たない行動は 0 */
function trainerHandCostCount(name){
var def=CAT_DEF_BY_NAME[name], act=def&&trainerActionOf(def);
var n=0;
((act&&act.costs)||[]).forEach(function(c){ if(c.kind==='discardCards'&&c.from==='hand')n+=countVal(c.count); });
return n;
}
window.trainerHandCostCount=trainerHandCostCount;
function runTrainerProgramAfterCost(name, whoKey){
var def=CAT_DEF_BY_NAME[name], act=def&&trainerActionOf(def);
var prog=act&&act.effectProgram&&act.effectProgram.steps;
if(!prog||!prog.length)return;
runTrainerProgram(act, name, whoKey, prog);
}
/* コストの支払い（人間側は completePending の costDiscard/catalogCost から呼ばれる） */
window.catalogPayHandCostAndRun=function(name, whoKey, handIdxs){
var side=sideOfKey(S, whoKey), names=[];
handIdxs.slice().sort(function(a,b){return b-a}).forEach(function(ix){ var c=side.hand.splice(ix,1)[0]; if(c){ names.push(c.name); side.trash.push(c); } });
addLog(whoKey, sideLabel(whoKey)+' '+name+'のコスト：手札'+names.length+'枚（'+names.reverse().join('、')+'）をトラッシュ');
runTrainerProgramAfterCost(name, whoKey);
};
var __origApplyTrainer=applyTrainer;
window.applyTrainer=function(name, whoKey){
if(typeof normalizeCardName==='function')name=normalizeCardName(name);
if(CAT_TRAINER_PROGRAMS.indexOf(name)>=0&&!S.pending&&trainerHandCostCount(name)>0){
var costN=trainerHandCostCount(name), cside=sideOfKey(S, whoKey);
if(cside.hand.length<costN){ clog(name+'：コストの手札が足りないため使えなかった'); return; }
if(humanOperates(whoKey)&&__autoTrainerSide!==whoKey){
setPending({kind:'costDiscard', purpose:'catalogCost', cardName:name, responder:whoKey, min:costN, max:costN,
candidates:cside.hand.map(function(hc,i){return {value:i, label:hc.name}})});
addLog(whoKey, sideLabel(whoKey)+' '+name+'：コストとしてトラッシュする手札を'+costN+'枚選んでください');
renderAll();
return;
}
/* 自動側: 有用度の低い手札からコストにする */
var cview=projectView(S, whoKey);
var cidx=cside.hand.map(function(hc,i){return {i:i, s:cpuHandCardUseScore(cview, whoKey, hc)}})
.sort(function(a,b){return a.s-b.s}).slice(0,costN).map(function(x){return x.i});
if(window.__decisionTap){ var extH=window.__decisionTap({kind:'handCost', actor:whoKey, cardName:name, cands:cside.hand, chosenIdxs:cidx, n:costN}); if(extH&&extH.override)cidx=extH.values; }
window.catalogPayHandCostAndRun(name, whoKey, cidx);
return;
}
if(CAT_BUILTIN_TRAINER_PROGRAMS[name]&&!S.pending){
var bAct=CAT_DEF_BY_NAME[name]&&trainerActionOf(CAT_DEF_BY_NAME[name]);
var bctx={actorKey:whoKey, actionId:bAct?bAct.id:name, actionName:name, targetOwnerKey:whoKey};
runCatalogProgram(bctx, CAT_BUILTIN_TRAINER_PROGRAMS[name], function(){
if(bctx.vars.rcOpt)window.doRareCandy(whoKey, bctx.vars.rcOpt);
window.catalogSettleKO();
renderAll();
if(typeof updateStuck==='function')updateStuck();
});
return;
}
if(CAT_TRAINER_PROGRAMS.indexOf(name)>=0&&!S.pending){
var def=CAT_DEF_BY_NAME[name];
var act=def&&trainerActionOf(def);
var prog=act&&act.effectProgram&&act.effectProgram.steps;
if(prog&&prog.length&&!programSupport(prog).length){
runTrainerProgram(act, name, whoKey, prog);
return;
}
}
/* 旧処理（index.html の applyTrainer の本体）に入る所。自己対戦の記録が到達を数える（WP-1B B5。仕様書 第1.4節） */
if(window.__legacyTrainerTap)window.__legacyTrainerTap(name, whoKey);
return __origApplyTrainer(name, whoKey);
};
/* ================= 特性のカタログ接続 ================= */
var CAT_ABILITY_PROGRAMS=['ていさつしれい','にげあしドロー','アドレナブレイン','さかてにとる','たぎるとうし','ルナサイクル',
/* 第2弾 2a */ 'こんじきのほのお','メタルメーカー','きゃくよせ',
/* 第2弾 2b */ 'ドンドンだいこ','エキサイトターボ',
/* メガサメハダーex */ 'しはいのくさり','バッドアッパー',
/* 第3弾 3a */ 'メタルシグナル','ハドウシーカー','エクスブート',
/* 第3弾 3c */ 'カースドボム']; /* コライドンexはMC版で特性なし（2026-12-12是正） */
function watchtowerNegates(p){
/* 名前は互換のため残す。実体はスタジアムの「特性がなくなる」継続効果の一般判定 */
return abilityNegatedIn(S, p);
}
var __origAbilityMoveState=abilityMoveState;
window.abilityMoveState=function(state, playerKey, p, zone){
var def=p&&CAT_DEF_BY_NAME[p.name];
if(p&&abilityNegatedIn(state, p)&&pk(p.name).ability)return {has:false, passive:pk(p.name).ability||''}; /* 監視塔／溶岩洞で特性がなくなっている */
var ab=def&&abilityActionOf(def);
if(ab&&CAT_ABILITY_PROGRAMS.indexOf(ab.name)>=0){
if(watchtowerNegates(p))return {has:false, passive:(def&&pk(p.name).ability)||''};
if(!isTurnOf(state,playerKey))return {has:true, ok:false, why:'自分の番にのみ使えます'};
if(p.abilityUsed)return {has:true, ok:false, why:'このポケモンの特性はこのターン使用済みです'};
var abilitySide=sideOfKey(state,playerKey);
if(ab.usageLimit&&ab.usageLimit.scope==='abilityName'&&abilitySide&&abilitySide.__abilityNameUsed&&abilitySide.__abilityNameUsed[ab.name]===abilitySide.ownTurns){
return {has:true, ok:false, why:'この番はすでに別の「'+ab.name+'」を使ったため使えません'};
}
if(ab.declaration&&!evalDeclaration(state,playerKey,ab.declaration,null,{self:p})){
var needZone=[ab.declaration].concat(ab.declaration.items||[]).filter(function(c){return c.kind==='zoneIs'})[0];
if(needZone&&!evalDeclaration(state,playerKey,needZone,null,{self:p}))return {has:true, ok:false, why:'このポケモンが'+(needZone.zone==='active'?'バトル場':'ベンチ')+'にいるときだけ使えます'};
return {has:true, ok:false, why:ab.declaration.kind==='pokemonKoedOnOpponentPrevTurn'
?'前の相手の番に、自分のポケモンがきぜつしていないため使えません'
:(ab.name==='ドンドンだいこ'?'バトルポケモンが特性「おまつりおんど」を持っているときだけ使えます'
:ab.name==='エキサイトターボ'?'自分の場に炎タイプの「メガシンカex」がいて、ベンチに炎ポケモン、手札に基本炎エネルギーがあるときだけ使えます'
:ab.name==='しはいのくさり'?'ベンチに「モモワロウex」以外の悪ポケモンがいるときだけ使えます'
:ab.name==='ルナサイクル'?'自分の場にソルロックがいて、手札に基本闘エネルギーがあるときだけ使えます'
:'使用条件を満たしていません（宣言要件）')};
}
if(ab.name==='たぎるとうし'){
/* 自分のトラッシュに基本エネルギーが無ければ効果が無いため、使えない扱いにする */
var tsd=sideOfKey(state,playerKey);
if(!(tsd.trash||[]).some(function(c){return c.kind==='energy'&&/^基本.*エネルギー$/.test(c.name)}))return {has:true, ok:false, why:'自分のトラッシュに基本エネルギーがありません'};
}
if((ab.name==='きゃくよせ'||ab.name==='メタルメーカー'||ab.name==='ドンドンだいこ'||ab.name==='バッドアッパー')&&!sideOfKey(state,playerKey).deck.length)return {has:true, ok:false, why:'自分の山札がありません'};
if(ab.name==='こんじきのほのお'){
var hsd=sideOfKey(state,playerKey);
if(!hsd.hand.some(function(c){return c&&c.name==='基本炎エネルギー'})||!hsd.bench.some(function(x){return x.name.indexOf('ヒビキの')>=0}))
return {has:true, ok:false, why:'手札に基本炎エネルギーがあり、ベンチに「ヒビキのポケモン」がいるときだけ使えます'};
}
if(ab.name==='アドレナブレイン'){
var sd=sideOfKey(state,playerKey);
var hasDark=sidePokesArr(sd).some(function(x){return energyCountOf(state, x, ['dark'])>0;});
var hasDmg=sidePokesArr(sd).some(function(x){return x.dmg>0});
if(!hasDark||!hasDmg)return {has:true, ok:false, why:'自分の場のポケモンに悪エネルギーがついていて、ダメカンがのっている自分のポケモンがいるときだけ使えます（宣言要件）'};
}
return {has:true, ok:true, why:'カタログ接続（効果プログラム）で解決します'};
}
return __origAbilityMoveState(state, playerKey, p, zone);
};
function execCatalogAbility(playerKey, zone, idx){
var side=sideOfKey(S,playerKey);
var p=side&&(zone==='active'?side.active:side.bench[idx]);
if(!p)return false;
var def=CAT_DEF_BY_NAME[p.name];
var ab=def&&abilityActionOf(def);
if(!ab||CAT_ABILITY_PROGRAMS.indexOf(ab.name)<0||watchtowerNegates(p))return false;
var st=abilityMoveState(S,playerKey,p,zone);
if(!st.ok){ if(playerKey==='you')toast(st.why); return true; }
pushUndo();
if(ab.usageLimit)p.abilityUsed=true; /* usageLimit が null の特性は、番に何回でも使える（エキサイトターボ） */
if(ab.usageLimit&&ab.usageLimit.scope==='abilityName'){
if(!side.__abilityNameUsed)side.__abilityNameUsed={};
side.__abilityNameUsed[ab.name]=side.ownTurns;
}
addLog(playerKey,(playerKey==='cpu'?'相手':'自分')+' 特性「'+ab.name+'」（'+p.name+'）を使った');
runCatalogProgram({actorKey:playerKey, actionId:ab.id, actionName:ab.name, sourcePoke:p}, ab.effectProgram.steps, function(){
var sd=sideOfKey(S,playerKey);
if(sd&&!sd.active&&sd.bench.length){
if(humanOperates(playerKey)){
setPending({kind:'promote', responder:playerKey, sideKey:playerKey, min:1, max:1,
candidates:sd.bench.map(function(bp,i){return{value:i, benchIndex:i, label:bp.name}})});
}else{
/* CPU側は繰り上げも自動で決める（残りHPとワザ使用可否で選ぶ）。
   人間向けの選択待ちをCPU側に残すと番が進まなくなるため */
/* 選び方は方針の promote.catalogKO（js/cpu-policy.js。既定 'scored' はこの点数） */
var scoreFnP=function(bp){ return cpuPokeRemain(bp)+(cpuAttackDeficit(bp).deficit===0?200:0); };
var bestIx=window.cpuPromoteIndex?window.cpuPromoteIndex(playerKey, sd.bench, 'catalogKO', scoreFnP):0;
if(window.__decisionTap){ var extP=window.__decisionTap({kind:'promote', actor:playerKey, path:'catalogKO', cands:sd.bench, chosenIdx:bestIx}); if(extP&&extP.override)bestIx=extP.value; }
if(window.cpuNoteHeldPromotion)window.cpuNoteHeldPromotion(playerKey, sd.bench[bestIx], 'catalogKO', sd.ownTurns);
var promoted=sd.bench.splice(bestIx,1)[0];
sd.active=promoted;
addLog(playerKey,(playerKey==='cpu'?'相手':'自分')+' ベンチから '+promoted.name+' をバトル場に出した','public');
}
}else if(sd&&!sd.active&&!sd.bench.length&&typeof evaluateWinLoss==='function'){
/* ベンチもいない（にげあしドローでバトル場から山札へ）: 場に出せないので負け（修正依頼 2026-12-15 第1節） */
evaluateWinLoss();
}
window.catalogSettleKO(); /* ダメカンをのせ替えた相手など（アドレナブレイン） */
renderAll();
if(typeof updateStuck==='function')updateStuck();
});
return true;
}
var __origUseAbility=useAbility;
window.useAbility=function(){
if(typeof boardSel!=='undefined'&&boardSel&&execCatalogAbility('you',boardSel.zone,boardSel.idx))return;
return __origUseAbility();
};
var __origExecuteMoveAbility=executeMove;
window.executeMove=function(move, legal){
if(move&&move.type==='useAbility'&&execCatalogAbility(move.player,move.zone,move.idx))return;
return __origExecuteMoveAbility(move, legal);
};
/* on_play 特性とスタジアム誘発（危ない廃墟）の接続 */
function catalogOnPlay(sideKey, poke){
if(!poke)return;
var side=sideOfKey(S, sideKey);
/* 危ない廃墟: たねポケモンをベンチに出すたび、そのポケモンにダメカン2個（悪タイプを除く） */
if(S.stadium==='危ない廃墟'&&side.bench.indexOf(poke)>=0&&isBasicPokemon(poke.name)&&pk(poke.name).type!=='dark'){
poke.dmg+=20;
clog(''+poke.name+' にダメカン2個（スタジアム効果）');
}
var def=CAT_DEF_BY_NAME[poke.name];
var ab=def&&abilityActionOf(def);
if(!ab||!ab.trigger||ab.trigger.type!=='on_play')return;
if(['おくのてキャッチ','ラピッドバーニア','ゆきにしずめる','はしゃのほうこう'].indexOf(ab.name)<0)return;
var prog=ab.effectProgram&&ab.effectProgram.steps;
if(!prog||programSupport(prog).length)return;
/* ゆきにしずめるは自分の側は本体 doAction の組込み処理と等価のため、CPU側のみプログラム接続する */
if(ab.name==='ゆきにしずめる'&&sideKey==='you')return;
runCatalogProgram({actorKey:sideKey, actionId:ab.id, actionName:ab.name, sourcePoke:poke}, prog, function(){ renderAll();});
}
/* 手札から出して進化させたとき（on_evolve）の特性。ふつうの進化（人・自動）と、ふしぎなアメから呼ぶ。
   「1回使える」なので、使うかどうかを先に聞く。特性がなくなっている間と、何も起きないときは聞かない。
   ふしぎなアメで進化したときも使えるのは仮実装（公式の裁定は未確認） */
function catalogOnEvolve(sideKey, poke){
var def=CAT_DEF_BY_NAME[poke.name], ab=def&&abilityActionOf(def);
if(!ab||!ab.trigger||ab.trigger.type!=='on_evolve'||S.over||S.pending||abilityNegatedIn(S, poke))return;
var prog=ab.effectProgram&&ab.effectProgram.steps;
if(!prog||programSupport(prog).length||!onEvolveUseful(sideKey, prog))return;
var ctx={actorKey:sideKey, actionId:ab.id, actionName:ab.name, sourcePoke:poke, onEvolve:true};
if(!humanOperates(sideKey)){ var useOE=cpuUseOnEvolve(ctx, prog); if(window.__decisionTap){ var extE=window.__decisionTap({kind:'optional', subtype:'onEvolve', actor:sideKey, ctx:ctx, chosen:useOE?'use':'decline'}); if(extE&&extE.override)useOE=extE.value!=='decline'; } if(!useOE)return; }
addLog(sideKey, sideLabel(sideKey)+' 特性「'+ab.name+'」（'+poke.name+'）'+(humanOperates(sideKey)?'が使える':'を使った'));
runCatalogProgram(ctx, [{op:'optional', steps:prog}], function(){ window.catalogSettleKO(); renderAll(); });
}
function onEvolveUseful(sideKey, prog){
var side=sideOfKey(S, sideKey), first=prog[0];
if(first.op==='draw')return side.deck.length>0;
if(first.target&&first.target.owner==='opponent')return sideOfKey(S, oppKeyOf(sideKey)).bench.length>0;
var pick=prog[1]&&prog[1].steps&&prog[1].steps[0];
return !pick||(pick.op==='searchDeck'?side.deck.length>0:side.trash.some(function(c){ return cardMatchesFilter(c, pick.filter); }));
}
function detectNewPokes(beforeMap, sideKey){
var side=sideOfKey(S, sideKey), out=[];
sidePokesArr(side).forEach(function(p){
if(!beforeMap.has(p)||beforeMap.get(p)!==p.name)out.push(p);
});
return out;
}
function snapshotPokeNames(sideKey){
var m=new Map();
sidePokesArr(sideOfKey(S, sideKey)).forEach(function(p){ m.set(p, p.name);});
return m;
}
var __origDoRareCandy=doRareCandy;
window.doRareCandy=function(whoKey, opt){
var before=snapshotPokeNames(whoKey);
__origDoRareCandy(whoKey, opt);
detectNewPokes(before, whoKey).forEach(function(p){ catalogOnEvolve(whoKey, p); });
};
var __origDoAction=doAction;
window.doAction=function(act, target){
var before=snapshotPokeNames('you');
var r=__origDoAction(act, target);
if(act==='playBasic'||act==='evolve'){
detectNewPokes(before,'you').forEach(function(p){ catalogOnPlay('you', p); if(act==='evolve')catalogOnEvolve('you', p); });
}
return r;
};
/* 自動実行（CPU／自己対戦の自動側）で場に出たポケモンの on_play 特性を接続する。
   検出は execAutoMove の1か所だけに置き、execCpuMove 経由でも二重発動しない */
if(typeof execAutoMove==='function'){
var __origExecAutoMove=execAutoMove;
window.execAutoMove=function(mv){
var sideKey=(mv&&mv.player)||'cpu';
var before=snapshotPokeNames(sideKey);
var r=__origExecAutoMove(mv);
if(mv&&(mv.type==='playBasic'||mv.type==='evolve')){
detectNewPokes(before,sideKey).forEach(function(p){ catalogOnPlay(sideKey, p); if(mv.type==='evolve')catalogOnEvolve(sideKey, p); });
}
return r;
};
}
var __origExecCpuMove=execCpuMove;
window.execCpuMove=function(mv){ return execAutoMove(mv); };
/* ================= ワザの解決段階の分割（beforeDamage / insteadOfDamage） =================
   設計書 5.4: ステップに phase: "beforeDamage" を明示したものはダメージ適用の前に、
   phase: "insteadOfDamage" を明示したものはダメージの代わりに処理する。
   段階の指定がないステップは通常手順（ダメージの後）に置く。
   分割はトップレベルのステップに対してのみ行う（制御構造の内側の phase は対象外）。 */
function splitAttackSteps(act){
var steps=(act&&act.effectProgram&&act.effectProgram.steps)||[];
var before=[], after=[], instead=false;
steps.forEach(function(st){
if(st.phase==='beforeDamage')before.push(st);
else if(st.phase==='insteadOfDamage'){ before.push(st); instead=true; }
else after.push(st);
});
return {before:before, after:after, instead:instead};
}
window.catalogSplitAttackSteps=splitAttackSteps;
/* beforeDamage ウィンドウ側の対応検査: chooseTarget の phase 指定を許す点だけ
   programSupport と異なる（その他の未対応 op は同じく未接続として扱う） */
function programSupportBefore(steps){
var bad=unsupportedCounts(steps);
(function walk(ss){
(ss||[]).forEach(function(st){
if(SUPPORTED_OPS.indexOf(st.op)<0)bad.push(st.op);
else if(st.op==='addModifier'&&st.effect&&st.effect.kind==='replacement'&&!replacementSupported(st.effect))bad.push('addModifier:replacement');
else if(st.op==='placeDamageCounters'&&st.toPokemon==='$eventTarget')bad.push('placeDamageCounters:$eventTarget');
if(Array.isArray(st.steps))walk(st.steps);
branchCases(st).forEach(walk);
});
})(steps);
return bad;
}
/* ================= ワザの追加効果（KO処理の後に流すキュー） =================
   ここでキューに積むのは段階指定のないステップ（after）だけ。
   beforeDamage / insteadOfDamage のステップはダメージ適用前のウィンドウで処理する。 */
window.catalogOnAttackResolved=function(actorKey, atk){
if(!S)return;
if(!S.catalogAfterKO)S.catalogAfterKO=[];
if(!atk||!atk.__actionId)return;
var act=CAT_ACTION_BY_ID[atk.__actionId];
if(!act||!act.effectProgram||!act.effectProgram.steps||!act.effectProgram.steps.length)return;
var afterSteps=splitAttackSteps(act).after;
if(!afterSteps.length)return;
if(programSupport(afterSteps).length)return;
var actorSide=sideOfKey(S, actorKey);
var defenderSide=sideOfKey(S, oppKeyOf(actorKey));
S.catalogAfterKO.push({actorKey:actorKey, actionId:act.id, actionName:act.name,
sourcePoke:actorSide.active, targetPoke:defenderSide.active, steps:afterSteps});
};
function drainCatalogAfterKO(done){
var q=S.catalogAfterKO||[];
if(!q.length){ done(); return;}
var item=q.shift();
runCatalogProgram({actorKey:item.actorKey, actionId:item.actionId, actionName:item.actionName,
sourcePoke:item.sourcePoke, targetPoke:item.targetPoke}, item.steps, function(){ drainCatalogAfterKO(done);});
}
function catalogMaybeFinishDeferred(){
if(!S||!S.catalogDeferredFinish||S.pending||catRunCtx)return;
resolveKOCheckpoint('catalogEffect');
renderAll();
}
/* ---- ベンチのきぜつ処理（KOチェックポイントの一般拡張） ----
   本体の resolveKOCheckpoint はバトルポケモンのきぜつだけを処理するため、
   ベンチ狙撃（クルーエルアロー）やダメカン配置（ファントムダイブ等）で
   ベンチのポケモンのHPが0になっても、きぜつ処理（トラッシュ／サイド取得）が
   行われなかった。ここでは finishKOProcessing の遅延機構に相乗りし、
   勝敗判定・番終了の前にベンチのきぜつをまとめて処理する。
   サイド取得は位置IDのみで指定し（中身は公開しない）、人間が取る場合は
   カタログ選択ダイアログ（catalogPick）を流用する。 */
function catalogBenchKOsPending(){
var out=[];
if(typeof S==='undefined'||!S||!S.you)return out;
['you','cpu'].forEach(function(k){
var sd=sideOfKey(S,k); if(!sd||!sd.bench)return;
if(k==='you'&&window.catalogRefreshMaxHp)window.catalogRefreshMaxHp(S);
sd.bench.forEach(function(p){ if(p&&p.hp!=null&&window.catalogIsKnockedOut(p))out.push({sideKey:k, poke:p}); });
});
return out;
}
function processOneBenchKO(item, next, fromCheckup, cause){
var koSide=sideOfKey(S,item.sideKey), takerKey=oppKeyOf(item.sideKey), taker=sideOfKey(S,takerKey);
var ix=koSide.bench.indexOf(item.poke);
if(ix<0){ next(); return; }
koSide.bench.splice(ix,1);
koSide.trash.push({name:item.poke.name,kind:'pokemon'});
pokeUnderCards(item.poke).forEach(function(uc){ koSide.trash.push(uc); });
normalizeAttachedEnergies(item.poke).forEach(function(e){ koSide.trash.push({name:attachedEnergyName(e),kind:'energy'}); });
if(item.poke.tool)koSide.trash.push({name:item.poke.tool.name,kind:'trainer'});
/* 「前の相手の番にきぜつした」フラグへ記録する（ポケモンチェック中のきぜつは除く） */
if(typeof recordPokemonKo==='function')recordPokemonKo(item.sideKey, fromCheckup, cause, item.poke&&item.poke.name);
addLog('attack',(item.sideKey==='cpu'?'相手':'自分')+' の '+item.poke.name+' がきぜつ！（ベンチ・きぜつチェックポイントで処理）','public');
var count=Math.min(window.catalogPrizesForKO(item.poke, cause, item.sideKey), taker.prizes.length);
if(count<=0){ next(); return; }
if(humanOperates(takerKey)){
setPending({kind:'catalogPick', purpose:'catalog:benchKO', responder:takerKey, min:count, max:count,
candidates:taker.prizes.map(function(_,i){return {value:i, label:'サイド位置 '+(i+1)};}),
catalogLabel:(item.sideKey==='cpu'?'相手':'自分')+'の '+item.poke.name+' がきぜつ。サイドを '+count+' 枚取る：位置を選ぶ'});
catPendingSel={ctx:{actorKey:takerKey, actionId:'benchKO', actionName:'サイド取得', stack:[], vars:{}, onDone:null},
spec:{onPick:function(sel){ takePrizesAtPositions(takerKey, sel); next(); }}};
renderAll();
return;
}
var view=projectView(S,takerKey); /* CPUはビュー内の位置IDだけから選ぶ（中身は知らない） */
var positions=view[takerKey].prizes.map(function(pp){return pp.prizePos}).slice(0,count);
if(window.__decisionTap){ var extZ=window.__decisionTap({kind:'prizePosition', actor:takerKey, path:'benchKO', nPrizes:taker.prizes.length, chosen:positions}); if(extZ&&extZ.override)positions=Array.from(extZ.values); } /* WP-1B B4 */
takePrizesAtPositions(takerKey, positions);
next();
}
/* context: きぜつの判定を呼んだ場面。ワザのダメージが原因になるのは、ワザを受けた側だけ（attackKoCause） */
function drainBenchKOs(done, fromCheckup, context){
var list=catalogBenchKOsPending();
if(!list.length){ done(); return; }
processOneBenchKO(list[0], function(){ drainBenchKOs(done, fromCheckup, context); }, fromCheckup, attackKoCause(context, list[0].sideKey, list[0].poke));
}
window.catalogBenchKOsPending=catalogBenchKOsPending;
window.catalogDrainBenchKOs=drainBenchKOs; /* 本体の processKOQueue が、繰り上げの前に呼ぶ */
var __origFinishKO=finishKOProcessing;
window.finishKOProcessing=function(context){
if(S&&(S.catalogAfterKO||[]).length&&!S.pending&&!S.over){
if(!S.catalogDeferredFinish)S.catalogDeferredFinish=context;
drainCatalogAfterKO(function(){ catalogMaybeFinishDeferred();});
return;
}
if(S&&!S.over&&!S.pending&&catalogBenchKOsPending().length){
if(!S.catalogDeferredFinish)S.catalogDeferredFinish=context;
drainBenchKOs(function(){ catalogMaybeFinishDeferred();}, context==='pokemonCheck', context);
return;
}
if(S&&!S.over&&!S.pending)resolveAttackDiscards(); /* ワザのダメージや効果のあと、番が終わる前 */
if(S&&S.catalogDeferredFinish&&!S.over){
var dctx=S.catalogDeferredFinish; S.catalogDeferredFinish=null;
var rr=__origFinishKO(context);
if(!S.over)__origFinishKO(dctx);
return rr;
}
return __origFinishKO(context);
};
/* ================= ワザの beforeDamage ウィンドウ（クルーエルアロー） =================
   設計書 5.4 の「ダメージ適用の前に処理する効果」を一般機構として実装する。
   execAttack / execCpuAttack をラップし（この節はこんらん接続より前に置くため、
   実行順は こんらん判定 → beforeDamage ウィンドウ → 本体 となる）、
   ワザの effectProgram のうち phase: "beforeDamage" のステップを、ダメージ適用の
   前にカタログインタプリタで解決する。選択は pendingSelection（catalogPick）で
   中断・再開する。phase: "insteadOfDamage" のステップがある場合は通常のダメージを
   適用せず、ステップの処理をもってワザのダメージに代える。
   クルーエルアロー（キチキギスex）は、beforeDamage の chooseTarget でダメージを
   受ける相手ポケモン（$attackTarget）を選ぶ形のASTであり、対象がベンチなら
   公式テキストの括弧書きどおり弱点・抵抗力を計算せず、バトル場なら通常の
   ダメージ経路（本体の execAttack）へ委譲して弱点・抵抗力を適用する。
   カード名の特例分岐は置かない（phase を宣言した全ワザが対象）。 */
/* 指定した対象ポケモンが受けるダメージ量。バトル場は弱点・抵抗力を適用し、
   ベンチは適用しない（公式テキストの括弧書き）。式（damage.formula）は両経路で評価する */
function damageAgainstTarget(actorKey, atk, targetPoke, zone){
var meta=window.catalogAttackMeta(atk);
if(!(zone==='active'&&meta.ignoreEffects)&&window.attackShieldActive&&window.attackShieldActive(targetPoke, actorKey))return 0; /* 置換／予防効果: ワザのダメージを受けない */
if(zone==='bench'&&pk(targetPoke.name).terastal)return 0; /* テラスタル: ベンチにいるかぎりワザのダメージを受けない */
var attSide=sideOfKey(S,actorKey), defSide=sideOfKey(S,oppKeyOf(actorKey));
var dmg=atk.dmg;
if(atk.formula&&window.evalCatalogDamageFormula){
dmg=window.evalCatalogDamageFormula(atk.formula, atk.dmg, attSide, defSide, atk).dmg;
}
if(window.catalogAttackFails(S, actorKey, atk))return 0;
var cut=(zone==='active'&&meta.ignoreEffects)?0:window.catalogDamageReduction(S, actorKey, attSide.active, targetPoke);
if(dmg>0)dmg=Math.max(0,dmg+window.catalogDamageBonus(S, actorKey, attSide.active, zone, targetPoke));
if(zone!=='active')return Math.max(0,dmg-cut);
var wr=window.catalogWeakResist(S, attSide.active, targetPoke, actorKey);
if(wr.weak&&!meta.ignoreWeakness&&dmg>0)dmg*=RULE_PARAMS.weakMult;
if(wr.resist&&!meta.ignoreResistance&&dmg>0)dmg=Math.max(0,dmg-RULE_PARAMS.resistValue);
return Math.max(0,dmg-cut);
}
/* CPU（人間が操作しない側）の対象選択方針（beforeDamage の chooseTarget 共通）:
   1. そのワザのダメージでKOできるベンチを優先する（進化元などの狙撃）。
      同点ならサイド枚数の多い対象、次に残りHPの少ない対象。
   2. ベンチでKOできなければ、KOできる対象全体から同じ優先順で選ぶ。
   3. KOできる対象が無ければ、残りHPが最も少ない対象（同点ならベンチ優先）。 */
function beforeDamageAutoPick(actorKey, atk, cc){
var scored=[];
cc.forEach(function(c){
var p=resolvePokeRef(c.value); if(!p)return;
var zone=c.value.zone;
var dmg=damageAgainstTarget(actorKey, atk, p, zone);
var remain=p.hp-p.dmg;
scored.push({value:c.value, zone:zone, dmg:dmg, remain:remain,
ko:dmg>0&&dmg>=remain, prize:prizeValueOf(p.name)});
});
if(!scored.length)return [];
var koBench=scored.filter(function(s){return s.ko&&s.zone==='bench'});
var koAny=scored.filter(function(s){return s.ko});
var pool=koBench.length?koBench:(koAny.length?koAny:null);
if(pool){
pool.sort(function(a,b){return (b.prize-a.prize)||(a.remain-b.remain)});
return [pool[0].value];
}
scored.sort(function(a,b){return (a.remain-b.remain)||((a.zone==='bench'?0:1)-(b.zone==='bench'?0:1))});
return [scored[0].value];
}
function beforeDamageInfo(atk){
if(!atk||!atk.__actionId)return null;
var act=CAT_ACTION_BY_ID[atk.__actionId];
if(!act||!act.effectProgram||!act.effectProgram.steps||!act.effectProgram.steps.length)return null;
var split=splitAttackSteps(act);
if(!split.before.length)return null;
if(programSupportBefore(split.before).length)return null; /* 未対応 op を含む場合は通常経路へ委譲 */
return {act:act, split:split};
}
function finishAttackBookkeeping(actorKey){
if(actorKey==='you'){
S.turnActions.attacked=true;
resolveKOCheckpoint('playerAttack');
renderAll(); if(typeof updateStuck==='function')updateStuck();
}else{
resolveKOCheckpoint('cpuAttack');
}
}
function proceedAfterBeforeDamage(actorKey, atkIdx, atk, ctx, split, innerExec){
var defKey=oppKeyOf(actorKey);
var attSide=sideOfKey(S,actorKey);
var bound=(ctx.vars&&ctx.vars.attackTarget)||[];
var target=null;
for(var i=0;i<bound.length;i++){ var p=resolvePokeRef(bound[i]); if(p){ target=p; break; } }
var loc=target?locatePoke(target):null;
if(split.instead){
/* ダメージの代わりに処理する効果: 通常のダメージは適用しない */
pushUndo();
addLog('attack',(actorKey==='you'?'自分':'相手')+' '+attSide.active.name+' のワザ「'+atk.n+'」（ダメージの代わりに効果を処理した）');
if(window.catalogOnAttackResolved)window.catalogOnAttackResolved(actorKey, atk);
finishAttackBookkeeping(actorKey);
return;
}
if(!target||!loc||loc.sideKey!==defKey||loc.zone!=='bench'){
/* バトル場が対象（または対象が束縛されなかった）場合は本体の通常経路へ。
   弱点・抵抗力の計算と後段の処理は本体 execAttack / execCpuAttack が行う */
catAttackVars=ctx.vars; /* 選んだ枚数をダメージ式へ渡す（メタリックハンマー、ロケットフェザー） */
window.catalogAttackPaid=true;
try{ innerExec(atkIdx); }finally{ catAttackVars=null; window.catalogAttackPaid=false; }
return;
}
/* ベンチが対象: 弱点・抵抗力を計算せずにダメージを与える（ダメージ経路。
   ダメカン配置ではないため、式の評価は受ける） */
pushUndo();
var dmg=damageAgainstTarget(actorKey, atk, target, 'bench');
target.dmg+=dmg;
addLog('attack',(actorKey==='you'?'自分':'相手')+' '+attSide.active.name+' のワザ「'+atk.n+'」→ '+(actorKey==='you'?'相手':'自分')+' '+target.name+'（ベンチ）に '+dmg+' ダメージ（ベンチは弱点・抵抗力を計算しない）');
if(window.catalogOnAttackResolved)window.catalogOnAttackResolved(actorKey, atk);
finishAttackBookkeeping(actorKey);
}
function catalogAttackEntry(actorKey, atkIdx, innerExec){
var attSide=(typeof S!=='undefined'&&S)?sideOfKey(S,actorKey):null;
if(!attSide||!attSide.active||S.over||S.pending){ innerExec(atkIdx); return; }
var atk=pk(attSide.active.name).attacks[atkIdx];
var info=beforeDamageInfo(atk);
if(!info){ innerExec(atkIdx); return; }
if(!energySufficient(attSide.active, atk, S, actorKey)){ innerExec(atkIdx); return; } /* 不足時の挙動（トースト等）は本体に委ねる */
var ctx={actorKey:actorKey, actionId:info.act.id, actionName:info.act.name,
sourcePoke:attSide.active, targetPoke:sideOfKey(S,oppKeyOf(actorKey)).active};
ctx.chooseTargetAuto=function(cc){ return beforeDamageAutoPick(actorKey, atk, cc); };
runCatalogProgram(ctx, info.split.before, function(){
proceedAfterBeforeDamage(actorKey, atkIdx, atk, ctx, info.split, innerExec);
});
}
var __origExecAttackBD=execAttack;
var __origExecCpuAttackBD=execCpuAttack;
window.execAttack=function(atkIdx){ catalogAttackEntry('you', atkIdx, __origExecAttackBD); };
window.execCpuAttack=function(atkIdx){ catalogAttackEntry('cpu', atkIdx, __origExecCpuAttackBD); };

/* ================= こんらんの接続（サイコトリップ） =================
   こんらんのポケモンがワザを使うとき、コインを投げてウラなら自分に
   ダメカン3個をのせてワザは失敗する（番は通常どおり終わる）。
   にげる際のコイン判定は現行公式ルールには存在しない（下記の
   startRetreat 欄外注記を参照）。ワザの判定だけをここで接続する。 */
function confusedAttackCheck(sideKey, context){
  var sd=sideOfKey(S, sideKey), p=sd&&sd.active;
  if(!p||!hasCondition(p,'confused'))return false;
  if(rng()<0.5){ condLog(p.name+' はこんらん：コインはオモテ。ワザが使える'); return false; }
  pushUndo();
  condLog(p.name+' はこんらん：コインはウラ。自分にダメカン3個をのせ、ワザは失敗した');
  p.dmg+=30;
  resolveKOCheckpoint(context);
  renderAll();
  return true;
}
var __origExecAttack=execAttack;
window.execAttack=function(atkIdx){
  if(confusedAttackCheck('you','playerAttack'))return;
  return __origExecAttack(atkIdx);
};
var __origExecCpuAttack=execCpuAttack;
window.execCpuAttack=function(atkIdx){
  if(confusedAttackCheck('cpu','cpuAttack'))return;
  return __origExecCpuAttack(atkIdx);
};
/* にげる時のこんらん判定は置かない（公式確認済み・課題8(d)で是正）:
   現行公式ルールでは、こんらんのポケモンはコイン判定なしでにげることが
   できる。根拠: 公式FAQ「特殊状態のこんらんになったポケモンはどうなるの
   ですか？」（ワザ使用時のコイン判定のみを定め、「こんらん」のポケモンは
   「にげる」ことができると明記）、上級プレイヤー用ルールガイド Ver.3.4
   A-03「にげる」の手順（コイン判定のステップなし。こんらん判定は A-01
   手順2b のワザ宣言時にのみ現れる）、公式「あそびかた」のこんらん説明。
   にげる時にもコインを投げ、ウラなら失敗してその番は再宣言できない、
   という扱いは ADV シリーズまでの旧ルールで、DP 以降は廃止されている。
   従来の本ブリッジの実装（ウラで失敗し、試行は消費しない解釈）はこの
   旧ルールに基づいていたため、判定自体を撤去した。「失敗時に試行を
   消費するか」という問い自体が、現行ルールでは前提を欠く。 */

/* さかてにとるは誘発型ではない。公式どおり、前の相手の番に自分のポケモンが
   きぜつしていた場合に、自分の番に任意で使う起動型特性として上記の
   カタログ特性接続で処理する（きぜつ直後には自動で引かない）。 */
/* ================= release の固定と対戦記録への同梱 ================= */
function currentDeckNames(){
function names(deckId, ver, fallback){
var cards=[];
try{ cards=expandCounts(getVersionCards(deckId, ver));}catch(e){}
if(!cards.length)cards=fallback;
var out=[];
cards.forEach(function(c){ var n=c.count||1; for(var i=0;i<n;i++)out.push(c.name);});
return out;
}
return { you:names(battleCtx.myDeckId, battleCtx.myVer, []),
cpu:names(battleCtx.oppDeckId, battleCtx.oppVer, [])};
}
var __origNewGame=newGame;
window.newGame=function(){
var r=__origNewGame.apply(null, arguments);
if(S){
var decks=currentDeckNames();
S.catalogRelease={releaseId:SNAP.releaseId, releaseStatus:SNAP.releaseStatus,
catalogHash:SNAP.catalogHash, contentHash:SNAP.contentHash||null, snapshotHash:computeSnapshotHash(decks),
schemaVersion:SNAP.schemaVersion};
clog('対戦開始時に release を固定しました: '+SNAP.releaseId+
'（catalog_hash='+SNAP.catalogHash.slice(0,12)+'… / content_hash='+(SNAP.contentHash?SNAP.contentHash.slice(0,12)+'…':'不明')+' / snapshot_hash='+S.catalogRelease.snapshotHash.slice(0,12)+'…）');
}
return r;
};
var __origBuildSeriesExport=buildSeriesExport;
window.buildSeriesExport=function(){
var exp=__origBuildSeriesExport();
if(S&&S.catalogRelease){
exp.catalogRelease={releaseId:S.catalogRelease.releaseId, releaseStatus:S.catalogRelease.releaseStatus,
catalogHash:S.catalogRelease.catalogHash, contentHash:S.catalogRelease.contentHash||null, snapshotHash:S.catalogRelease.snapshotHash,
schemaVersion:S.catalogRelease.schemaVersion};
exp.catalogSnapshot=JSON.parse(JSON.stringify(SNAP));
}
return exp;
};
var __origBuildHistoryRecord=buildHistoryRecord;
window.buildHistoryRecord=function(winner, finished){
var rec=__origBuildHistoryRecord(winner, finished);
if(typeof S!=='undefined'&&S&&S.catalogRelease)rec.catalogRelease=S.catalogRelease;
return rec;
};
/* ================= 手札から使う特性（エキサイトダイブ）の接続 =================
   カタログの特性のうち、起動型（trigger: activated）で、効果プログラムが
   「$self をベンチへ moveCards」を含むものは、手札から発動する特性として
   新 Move 種別 useHandAbility で接続する（ファイアローex「エキサイトダイブ」）。
   - 合法性判定は legalMoves のラッパーで Move を追加して行う（宣言要件＝
     declaration の評価、実効ベンチ上限、使用制限）。
   - 実行は executeMove のラッパーで受け、カタログインタプリタに
     発生源カード（ctx.sourceCard）を渡して解決する。
   - 使用制限は seed の usageLimit（ターン／発生源個体で1回）どおり、カード1枚ごとに
     1回とする。個体単位は手札カードオブジェクトの __handAbilityUsedTurn で管理する。
     2026-12-12: 以前は「同じ特性は1ターンに1回まで」（特性名単位）も併せて判定して
     いたが、公式テキストは「1回使える」のみで、名前単位の制限が必要なカードは
     テキストに明記している（おくのてキャッチ、さかてにとる等）ため撤廃した。
     2枚目の可否を直接答える公式Q&Aは無く、一般則からの類推である。
     サイドの __habUsed 台帳（{行動ID: 持ち主の番数}）は使用記録としてのみ残す。
   - ロケット団の監視塔（場のポケモンの特性をなくす継続効果）は、このカードが
     場に出る前に手札で使う特性のため対象外とした（解釈は作業報告に明記）。 */
function handAbilityActionOf(cardName){
  var def=cardName&&CAT_DEF_BY_NAME[cardName];
  if(!def)return null;
  var ab=abilityActionOf(def);
  if(!ab||!ab.trigger||ab.trigger.type!=='activated')return null;
  var prog=ab.effectProgram&&ab.effectProgram.steps;
  if(!prog||!prog.length||programSupport(prog).length)return null;
  var toBench=prog.some(function(st){return st.op==='moveCards'&&st.cards==='$self'&&st.to==='bench'});
  return toBench?ab:null;
}
/* 「ロケット団のポケモン」などに絞るときの判定（pokemonKoedOnOpponentPrevTurn の filter） */
function koNameTest(filter){ return filter?function(name){ return cardMatchesFilter({name:name, kind:'pokemon'}, filter); }:null; }
/* 宣言要件のゾーン件数（v1.2.9で countAtLeast / countCompare 用に追加）。
   hand を数えるとき、使用したカード自身はすでに手札を離れているものとして
   除外する（legalMoves 時点ではまだ手札にあるため） */
function declarationZoneCount(state, playerKey, target, selfCardName){
  var ownerKey=target.owner==='opponent'?oppKeyOf(playerKey):playerKey;
  var side=sideOfKey(state, ownerKey);
  if(!side)return 0;
  var z=target.zone;
  if(z==='prizes')return side.prizes?side.prizes.length:0;
  if(z==='deck')return side.deck?side.deck.length:0;
  if(z==='discard')return (side.trash||[]).filter(function(c){ return cardMatchesFilter(c, target.filter); }).length;
  if(z==='hand'){
    var n=side.hand?side.hand.length:0;
    if(selfCardName&&ownerKey===playerKey&&side.hand&&side.hand.some(function(c){return c.name===selfCardName}))n=Math.max(0, n-1);
    return n;
  }
  var pool=z==='bench'?side.bench.slice()
    :z==='active'?(side.active?[side.active]:[])
    :sidePokesArr(side);
  if(target.filter)return pool.filter(function(p){ return pokeMatchesFilter(p, target.filter, state); }).length;
  return pool.length;
}
/* 場のポケモンについているカード（エネルギーとどうぐ） */
function attachedCardsOf(sd){
  var out=[];
  sidePokesArr(sd).forEach(function(p){
    normalizeAttachedEnergies(p).forEach(function(e){ out.push({name:attachedEnergyName(e), kind:'energy'}); });
    if(p.tool)out.push({name:p.tool.name, kind:'trainer'});
  });
  return out;
}
/* opts.source: 条件の発生源のポケモン（攻撃するポケモン、継続効果の持ち主）。who:"source" が見る。
   opts.atk: 使うワザ（overAttackCost が、そのコストと比べる）。
   opts.attacking: ワザの条件として調べる。自分のバトルポケモン＝攻撃するポケモン（発生源）とみなす
   （CPUがベンチのポケモンを入れ替え先として見積もるとき、今のバトルポケモンで判定しないため） */
function evalDeclaration(state, playerKey, d, selfCardName, opts){
  if(!d)return true;
  switch(d.kind){
    case 'exists':{
      var t=d.target||{};
      var ownerKey=t.owner==='opponent'?oppKeyOf(playerKey):playerKey;
      var side=sideOfKey(state, ownerKey);
      if(!side)return false;
      var pool=t.zone==='bench'?side.bench.slice()
        :t.zone==='active'?(opts&&opts.attacking&&opts.source&&ownerKey===playerKey?[opts.source]:(side.active?[side.active]:[]))
        :sidePokesArr(side);
      return pool.some(function(p){ return pokeMatchesFilter(p, t.filter, state); });
    }
    case 'countAtLeast':
      return declarationZoneCount(state, playerKey, d.target||{}, selfCardName)>=(d.value||0);
    case 'countEquals': /* 数えた値がちょうど value（デスピリオド「ダメカンが6個なら」） */
      return catalogCount(state, playerKey, d.count, {source:opts&&opts.source, defender:opts&&opts.defender})===d.value;
    case 'benchSpaceAtLeast':{
      /* owner 側（省略時は自分）のベンチの空きが value 以上か。空きは実効上限（catalogBenchLimit。
         ゼロの大空洞などで変わる）から今のベンチの数を引いたもの（2026-12-13 追加。例：なかよしポフィン） */
      var ownerB=d.owner==='opponent'?oppKeyOf(playerKey):playerKey;
      var sideB=sideOfKey(state, ownerB);
      if(!sideB)return false;
      return window.catalogBenchLimit(state, ownerB)-sideB.bench.length>=(d.value==null?1:d.value);
    }
    case 'countCompare':{
      var l=declarationZoneCount(state, playerKey, d.left||{}, selfCardName);
      var r=declarationZoneCount(state, playerKey, d.right||{}, selfCardName);
      switch(d.comparison){
        case 'gt': return l>r;
        case 'gte': return l>=r;
        case 'lt': return l<r;
        case 'lte': return l<=r;
        case 'eq': return l===r;
      }
      return false;
    }
    case 'attachedEnergy':{
      /* 場のポケモンについているエネルギーの条件（アドレナブレイン等）。
         who:"source" は発生源のポケモンだけを数える（ダークフロスト等）。発生源が分からなければ満たさない。
         overAttackCost: n は「ワザのコストより n 個以上多い」（マキシマムドリル等。atLeast の代わりに使う） */
      var sideAE=sideOfKey(state, playerKey);
      if(!sideAE)return false;
      var srcAE=opts&&opts.source;
      if(d.who==='source'&&!srcAE)return false;
      var typesAE=((d.filter&&d.filter.types)||[]).map(catType), restAE=null;
      Object.keys(d.filter||{}).forEach(function(k){ if(k!=='types')(restAE||(restAE={}))[k]=d.filter[k]; });
      var countAE=0;
      (d.who==='source'?[srcAE]:sidePokesArr(sideAE)).forEach(function(p){
        energyUnits(state, p).forEach(function(u){
          if(typesAE.length&&!unitHasType(u, typesAE))return;
          if(restAE&&!cardMatchesFilter({name:attachedEnergyName(u.record), kind:'energy'}, restAE))return;
          countAE++;
        });
      });
      if(d.overAttackCost!=null){
        if(!opts||!opts.atk)return false;
        return countAE>=window.catalogAttackCost(state, playerKey, opts.source, opts.atk).length+d.overAttackCost;
      }
      return countAE>=(d.atLeast||1);
    }
    case 'zoneIs':{
      /* 発生源ポケモンのいる場所（「このポケモンがバトル場にいるなら」）。発生源は、特性の使用可否の判定が opts.self で渡す。
         渡されないとき（発生源を特定できない経路）は満たすものとして扱う */
      var zsP=opts&&opts.self, zsSide=sideOfKey(state, playerKey);
      if(!zsP||!zsSide||d.who!=='source')return true;
      return d.zone==='active'?zsSide.active===zsP:d.zone==='bench'?zsSide.bench.indexOf(zsP)>=0:true;
    }
    case 'pokemonKoedOnOpponentPrevTurn':{
      /* 前の相手の番に owner 側（省略時は自分）のポケモンがきぜつしたか。
         判定は本体の koedOnOpponentPrevTurn（公開状態フラグ）に委ねる。
         state が projectView でも、フラグと ownTurns・phase は含まれるため同じに評価できる */
      var koOwnerKey=d.owner==='opponent'?oppKeyOf(playerKey):playerKey;
      return typeof koedOnOpponentPrevTurn==='function'&&koedOnOpponentPrevTurn(state, koOwnerKey, d.cause, koNameTest(d.filter));
    }
    case 'supporterPlayedThisTurn':{
      /* この番に、手札から filter に合うサポートを使ったか（ロケット団のファクトリー）。記録は本体の noteSupporterPlayed */
      var sps=sideOfKey(state, playerKey), spr=sps&&sps.supportersPlayed;
      return !!spr&&spr.at===sps.ownTurns&&spr.list.some(function(n){ return cardMatchesFilter({name:n, kind:'trainer'}, d.filter); });
    }
    case 'hasCardInZone':{
      /* owner 側の zone（hand / discard / deck / field / attached）にフィルタに合うカードがあるか。field はスタジアムを含む。
         attached は場のポケモンについているエネルギーとどうぐ */
      var hk=d.owner==='opponent'?oppKeyOf(playerKey):(d.owner==='both'?null:playerKey);
      var keys=hk?[hk]:['you','cpu'];
      if(d.zone==='field'&&d.filter&&normSub(d.filter.subCategory||'')==='スタジアム')return !!state.stadium;
      return keys.some(function(k){
        var sd=sideOfKey(state,k); if(!sd)return false;
        var pool=d.zone==='hand'?sd.hand:d.zone==='discard'?sd.trash:d.zone==='deck'?sd.deck:d.zone==='attached'?attachedCardsOf(sd):sidePokesArr(sd).map(function(p){return {name:p.name,kind:'pokemon'}});
        return (pool||[]).some(function(c){ return c&&c.name&&cardMatchesFilter(c, d.filter); });
      });
    }
    case 'prizesRemainingAtMost':{
      var pk2=d.owner==='opponent'?oppKeyOf(playerKey):playerKey, ps=sideOfKey(state,pk2);
      return !!ps&&(ps.prizes||[]).length<=(d.value||0);
    }
    case 'not': return !evalDeclaration(state, playerKey, d.item, selfCardName, opts);
    case 'and': return (d.items||[]).every(function(x){ return evalDeclaration(state, playerKey, x, selfCardName, opts); });
    case 'or': return (d.items||[]).some(function(x){ return evalDeclaration(state, playerKey, x, selfCardName, opts); });
  }
  return false; /* 評価できない宣言種別は、推測で有効化せず「満たさない」として扱う */
}
window.catalogEvalDeclaration=evalDeclaration; /* テスト用 */
function declarationHolds(state, playerKey, ab){
  var d=ab&&ab.declaration;
  if(!d)return true;
  return evalDeclaration(state, playerKey, d, null);
}
function handAbilityState(state, playerKey, card){
  var ab=card&&handAbilityActionOf(card.name);
  if(!ab)return {has:false};
  var side=sideOfKey(state, playerKey);
  if(!side)return {has:true, ok:false, why:'対象の盤面がありません'};
  if(!isTurnOf(state, playerKey))return {has:true, ok:false, why:'自分の番にのみ使えます'};
  if(card.__handAbilityUsedTurn===side.ownTurns)return {has:true, ok:false, why:'このカードの特性「'+ab.name+'」はこのターン使用済みです'};
  if(!declarationHolds(state, playerKey, ab))return {has:true, ok:false, why:'宣言要件を満たしていません（自分の場に条件を満たすポケモンがいません）'};
  if(side.bench.length>=window.catalogBenchLimit(state, playerKey))return {has:true, ok:false, why:'ベンチがいっぱいです（実効上限まで出ています）'};
  return {has:true, ok:true, why:'手札から特性「'+ab.name+'」を使い、このカードをベンチに出します'};
}
var __prevLegalMovesHA=window.legalMoves;
window.legalMoves=function(state, playerKey){
  var ms=__prevLegalMovesHA(state, playerKey);
  if(!state||state.over||!state.setupComplete||state.pending)return ms;
  var side=sideOfKey(state, playerKey);
  if(!side||!Array.isArray(side.hand))return ms;
  side.hand.forEach(function(c, i){
    if(!c||c.kind!=='pokemon')return;
    var st=handAbilityState(state, playerKey, c);
    if(!st.has)return;
    var ab=handAbilityActionOf(c.name);
    ms.push({type:'useHandAbility', player:playerKey, handIndex:i, cardName:c.name,
      abilityName:ab?ab.name:'', legal:!!st.ok, reason:st.ok?'':st.why});
  });
  return ms;
};
/* projectView に自分の使用台帳を含める（自分の情報はビューに渡してよい。
   これが無いと CPU がビュー上で使用済みを判定できない） */
var __origProjectViewHA=projectView;
window.projectView=function(state, viewerKey){
  var v=__origProjectViewHA(state, viewerKey);
  if(v&&state){
    var realSide=sideOfKey(state, viewerKey);
    if(realSide&&realSide.__habUsed&&v[viewerKey])v[viewerKey].__habUsed=JSON.parse(JSON.stringify(realSide.__habUsed));
    if(realSide&&realSide.__abilityNameUsed&&v[viewerKey])v[viewerKey].__abilityNameUsed=JSON.parse(JSON.stringify(realSide.__abilityNameUsed));
    if(state.__damageMods)v.__damageMods=JSON.parse(JSON.stringify(state.__damageMods)); /* この番だけの加算（使ったカードは公開情報）。CPUの打点見積もりが使う */
    /* グッズ禁止（むずむずかふん。公開情報）。これが無いと CPU のビュー上の legalMoves がグッズを使えると判定し、
       実際の盤面の applyMove に拒否されて選び直していた（WP-1B B2 の結果の文書 第2節） */
    if(state.catalogItemBan)v.catalogItemBan=JSON.parse(JSON.stringify(state.catalogItemBan));
  }
  return v;
};
function execHandAbility(move){
  var sideKey=move.player, side=sideOfKey(S, sideKey);
  var card=side&&side.hand[move.handIndex];
  if(!card)return;
  var ab=handAbilityActionOf(card.name);
  if(!ab)return;
  pushUndo();
  card.__handAbilityUsedTurn=side.ownTurns;
  if(!side.__habUsed)side.__habUsed={};
  side.__habUsed[ab.id]=side.ownTurns;
  addLog(sideKey,(sideKey==='cpu'?'相手':'自分')+' 特性「'+ab.name+'」（'+card.name+'）：手札からベンチに出した');
  var before=new Set(sidePokesArr(side));
  runCatalogProgram({actorKey:sideKey, actionId:ab.id, actionName:ab.name, sourceCard:card},
    ab.effectProgram.steps, function(){
      sidePokesArr(side).forEach(function(p){ if(!before.has(p))catalogOnPlay(sideKey, p); });
      renderAll();
      if(typeof updateStuck==='function')updateStuck();
    });
}
var __origExecuteMoveHA=executeMove;
window.executeMove=function(move, legal){
  if(move&&move.type==='useHandAbility'){ execHandAbility(move); return; }
  return __origExecuteMoveHA(move, legal);
};
/* 手札カードの「使える」ハイライトに useHandAbility を含める */
var __origCanPlayHandHA=canPlayHand;
window.canPlayHand=function(card, idx){
  if(__origCanPlayHandHA(card, idx))return true;
  if(typeof S==='undefined'||!S)return false;
  var m=legalMoves(S,'you').find(function(x){return x.type==='useHandAbility'&&x.handIndex===idx});
  return !!(m&&m.legal);
};
/* 手札タップ: 手札から使う特性が合法なら、進化ではなく特性の Move を優先する
   （進化は盤面ポケモンのコマンドシートから引き続き実行できる） */
var __origSelectHandHA=selectHand;
window.selectHand=function(i){
  if(typeof S!=='undefined'&&S&&S.setupComplete&&!S.over&&!(mode==='cpu'&&S.phase!=='自分の番')){
    var c=S.you.hand[i];
    if(c&&c.kind==='pokemon'){
      var m=legalMoves(S,'you').find(function(x){return x.type==='useHandAbility'&&x.handIndex===i});
      if(m&&m.legal){
        window.selHand=i; window.boardSel=null;
        var r=applyMove(S,{type:'useHandAbility',player:'you',handIndex:i});
        if(!r.ok){ toast(r.reason); window.selHand=-1; renderAll(); return; }
        window.selHand=-1; renderAll(); return;
      }
    }
  }
  return __origSelectHandHA(i);
};
/* ================= どうぐ付着管理／スタジアムの付与アクション =================
   どうぐはポケモン個体の tool（{name}）として保持する。1匹に1枚までで、
   進化では同じ個体に残り、きぜつ・場を離れる際は持ち主のトラッシュへ行く。
   にげるコストは catalogRetreatCost が tool の継続効果（$host）を読む。
   スタジアムの grantedAction は、場のスタジアム定義の継続効果から取り出し、
   Move 種別 useGrantedAction として両プレイヤーへ付与する。
     switchActiveWithBench … バトルポケモンとベンチの入れ替え（ベンチごとに1つの手）
     runProgram … 宣言した条件（declaration）と手順（program）。対象を選ばないので手は1つ（targetIdx は -1）。
                  endsTurn なら、効果のあとに自分の番が終わる（何も選ばなくても終わる）
   使用済みはプレイヤーごとに
   __grantedActionUsed（行動ID→持ち主の番数）で管理する。 */
function toolDefinitionOf(cardOrName){
  var name=typeof cardOrName==='string'?cardOrName:(cardOrName&&cardOrName.name);
  var def=name&&CAT_DEF_BY_NAME[name];
  return (def&&def.category==='trainer'&&normSub(def.subCategory)==='どうぐ')?def:null;
}
function pokeAtSide(side, zone, idx){
  if(!side)return null;
  return zone==='active'?side.active:(side.bench[idx]||null);
}
function toolAttachState(state, playerKey, card, zone, idx){
  if(!toolDefinitionOf(card))return {has:false};
  var side=sideOfKey(state, playerKey);
  if(!side)return {has:true, ok:false, why:'対象の盤面がありません'};
  if(!isTurnOf(state, playerKey))return {has:true, ok:false, why:'自分の番にのみ使えます'};
  var target=pokeAtSide(side, zone, idx);
  if(!target)return {has:true, ok:false, why:'付けるポケモンがいません'};
  if(target.tool)return {has:true, ok:false, why:target.name+' にはすでに「'+target.tool.name+'」がついています（どうぐは1匹に1枚までです）'};
  return {has:true, ok:true, why:target.name+' に「'+card.name+'」を付けます'};
}
function grantedActionEntries(state){
  if(!state||!state.stadium)return [];
  var def=CAT_DEF_BY_NAME[state.stadium];
  if(!def)return [];
  var out=[];
  defActions(def).forEach(function(act){
    (act.continuousEffects||[]).forEach(function(eff){
      var mod=eff.modify||{};
      if(eff.kind==='modifier'&&mod.field==='grantedAction'&&mod.operation==='add'&&
         mod.value&&(mod.value.action==='switchActiveWithBench'||
           (mod.value.action==='runProgram'&&mod.value.program&&!programSupport(mod.value.program.steps).length))){
        out.push({def:def, act:act, effect:eff, value:mod.value});
      }
    });
  });
  return out;
}
function grantedActionState(state, playerKey, entry, targetIdx){
  var side=sideOfKey(state, playerKey);
  if(!side)return {ok:false, why:'対象の盤面がありません'};
  if(!isTurnOf(state, playerKey))return {ok:false, why:'自分の番にのみ使えます'};
  if(!side.active)return {ok:false, why:'バトル場にポケモンがいません'};
  if(entry.value.action==='runProgram'){
    if(!evalDeclaration(state, playerKey, entry.value.declaration, null))return {ok:false, why:'スタジアムの効果を使う条件を満たしていません'};
    return grantedActionLimitState(side, entry);
  }
  var at=(entry.effect&&entry.effect.appliesTo)||{};
  if(!pokeMatchesFilter(side.active, at.filter))return {ok:false, why:'バトル場のポケモンが付与アクションの対象ではありません'};
  var target=side.bench[targetIdx];
  if(!target)return {ok:false, why:'入れ替えるベンチポケモンがいません'};
  var bt=(entry.value&&entry.value.benchTarget)||{};
  if(!pokeMatchesFilter(target, bt.filter))return {ok:false, why:'ベンチの対象ポケモンが付与アクションの条件を満たしません'};
  return grantedActionLimitState(side, entry);
}
function grantedActionLimitState(side, entry){
  var limit=entry.value.usageLimit;
  if(limit){
    if(limit.period!=='turn'||limit.scope!=='player'||limit.max!==1)return {ok:false, why:'未対応の付与アクション使用制限です'};
    if(side.__grantedActionUsed&&side.__grantedActionUsed[entry.act.id]===side.ownTurns){
      return {ok:false, why:'この番はすでにこのスタジアムの効果を使っています'};
    }
  }
  return {ok:true, why:''};
}
var __prevLegalMovesTB=window.legalMoves;
window.legalMoves=function(state, playerKey){
  var ms=__prevLegalMovesTB(state, playerKey);
  if(!state||state.over||!state.setupComplete)return ms;
  ms.forEach(function(m){
    if(m.type==='playTrainer'&&toolDefinitionOf(m.cardName)){
      m.legal=false;
      m.reason='どうぐはポケモンに付けて使います（対象のポケモンを選んでください）';
    }
  });
  if(state.pending)return ms;
  var side=sideOfKey(state, playerKey);
  if(!side)return ms;
  if(Array.isArray(side.hand)){
    side.hand.forEach(function(c, i){
      if(!toolDefinitionOf(c))return;
      allPokesOf(side).forEach(function(x){
        var st=toolAttachState(state, playerKey, c, x.zone, x.idx);
        ms.push({type:'attachTool', player:playerKey, handIndex:i, cardName:c.name,
          targetZone:x.zone, targetIdx:x.idx, targetName:x.p.name,
          legal:!!st.ok, reason:st.ok?'':st.why});
      });
    });
  }
  grantedActionEntries(state).forEach(function(entry){
    if(entry.value.action==='runProgram'){
      var rp=grantedActionState(state, playerKey, entry, -1);
      var rpMove={type:'useGrantedAction', player:playerKey, action:'runProgram',
        actionId:entry.act.id, stadiumName:entry.def.name, targetIdx:-1, legal:!!rp.ok, reason:rp.ok?'':rp.why};
      if(entry.value.endsTurn)rpMove.__endTurnAfter=true; /* 自動側は cpuRunTurn と先読みがこの印で番を終える */
      ms.push(rpMove);
      return;
    }
    if(!side.active){
      ms.push({type:'useGrantedAction', player:playerKey, action:entry.value.action,
        actionId:entry.act.id, stadiumName:entry.def.name, targetIdx:-1,
        legal:false, reason:'バトル場にポケモンがいません'});
      return;
    }
    if(!side.bench.length){
      ms.push({type:'useGrantedAction', player:playerKey, action:entry.value.action,
        actionId:entry.act.id, stadiumName:entry.def.name, targetIdx:-1,
        legal:false, reason:'ベンチにポケモンがいないため入れ替えられません'});
      return;
    }
    side.bench.forEach(function(target, idx){
      var st=grantedActionState(state, playerKey, entry, idx);
      ms.push({type:'useGrantedAction', player:playerKey, action:entry.value.action,
        actionId:entry.act.id, stadiumName:entry.def.name, targetIdx:idx, targetName:target.name,
        legal:!!st.ok, reason:st.ok?'':st.why});
    });
  });
  return ms;
};
function execAttachTool(move){
  var side=sideOfKey(S, move.player);
  var card=side&&side.hand[move.handIndex];
  var target=side&&pokeAtSide(side, move.targetZone, move.targetIdx);
  var st=card&&toolAttachState(S, move.player, card, move.targetZone, move.targetIdx);
  if(!card||!target||!st||!st.ok)return;
  pushUndo();
  side.hand.splice(move.handIndex,1);
  target.tool={name:card.name};
  addLog(move.player,(move.player==='cpu'?'相手':'自分')+' '+target.name+' にどうぐ「'+card.name+'」を付けた');
  renderAll();
  if(typeof updateStuck==='function')updateStuck();
}
function markGrantedActionUsed(side, entry){
  if(!side.__grantedActionUsed)side.__grantedActionUsed={};
  side.__grantedActionUsed[entry.act.id]=side.ownTurns;
}
function execGrantedProgram(move, side, entry){
  if(!grantedActionState(S, move.player, entry, -1).ok)return;
  pushUndo();
  markGrantedActionUsed(side, entry);
  addLog(move.player, sideLabel(move.player)+' スタジアム「'+entry.def.name+'」の効果を使った（この番1回）');
  runCatalogProgram({actorKey:move.player, actionId:entry.act.id, actionName:entry.def.name, targetOwnerKey:move.player}, entry.value.program.steps, function(){
    window.catalogSettleKO();
    if(entry.value.endsTurn)addLog(move.player, sideLabel(move.player)+' 「'+entry.def.name+'」の効果で番が終わる');
    renderAll();
    if(typeof updateStuck==='function')updateStuck();
    /* 自動側の番は cpuRunTurn が終える（__endTurnAfter） */
    if(entry.value.endsTurn&&!move.auto&&move.player==='you'&&!S.over)execEndTurn();
  });
}
function execGrantedAction(move){
  var side=sideOfKey(S, move.player);
  var entry=grantedActionEntries(S).filter(function(e){return e.value.action===move.action})[0];
  if(entry&&move.action==='runProgram'){ execGrantedProgram(move, side, entry); return; }
  var target=side&&side.bench[move.targetIdx];
  var st=entry&&target&&grantedActionState(S, move.player, entry, move.targetIdx);
  if(!entry||!target||!st||!st.ok)return;
  pushUndo();
  markGrantedActionUsed(side, entry);
  var oldName=side.active?side.active.name:'';
  execSwitchActive({actorKey:move.player}, target);
  addLog(move.player,(move.player==='cpu'?'相手':'自分')+' スタジアム「'+entry.def.name+'」の付与アクション：'+oldName+' を '+target.name+' と入れ替えた（この番1回）');
  renderAll();
  if(typeof updateStuck==='function')updateStuck();
}
var __prevExecuteMoveTB=window.executeMove;
window.executeMove=function(move, legal){
  if(move&&move.type==='attachTool'){ execAttachTool(move); return; }
  if(move&&move.type==='useGrantedAction'){ execGrantedAction(move); return; }
  return __prevExecuteMoveTB(move, legal);
};
/* projectView に付与アクションの使用台帳も含める（自分の情報のため。
   これが無いと CPU がビュー上で使用済みを判定できない） */
var __prevProjectViewTB=window.projectView;
window.projectView=function(state, viewerKey){
  var v=__prevProjectViewTB(state, viewerKey);
  if(v&&state){
    var realSide=sideOfKey(state, viewerKey);
    if(realSide&&realSide.__grantedActionUsed&&v[viewerKey]){
      v[viewerKey].__grantedActionUsed=JSON.parse(JSON.stringify(realSide.__grantedActionUsed));
    }
  }
  return v;
};
/* 手札タップでどうぐを選んだ場合は、対象ポケモンのタップ待ちにする。
   対象選択は既存の pendingSelection（targetPokemon／attachTool）で受ける */
var __prevCompletePendingTB=window.completePending;
window.completePending=function(selection){
  if(typeof S!=='undefined'&&S&&S.pending&&S.pending.kind==='targetPokemon'&&S.pending.purpose==='attachTool'){
    var p=S.pending;
    var sel=Array.isArray(selection)?selection[0]:selection;
    var side=sideOfKey(S, p.responder);
    var card=side&&side.hand[p.handIndex];
    var target=sel&&pokeAtSide(side, sel.zone, sel.idx);
    if(card&&target&&!target.tool){
      pushUndo();
      side.hand.splice(p.handIndex,1);
      target.tool={name:card.name};
      addLog(p.responder,(p.responder==='cpu'?'相手':'自分')+' '+target.name+' にどうぐ「'+card.name+'」を付けた');
      toast(card.name+' を '+target.name+' につけました');
    }else if(target&&target.tool){
      toast(target.name+' にはすでにどうぐがついています');
    }
    clearPending();
    window.attachMode=false; window.selHand=-1;
    renderAll();
    if(typeof updateStuck==='function')updateStuck();
    return;
  }
  return __prevCompletePendingTB(selection);
};
var __prevCanPlayHandTB=window.canPlayHand;
window.canPlayHand=function(card, idx){
  if(__prevCanPlayHandTB(card, idx))return true;
  if(typeof S==='undefined'||!S)return false;
  var m=legalMoves(S,'you').find(function(x){return x.type==='attachTool'&&x.handIndex===idx});
  return !!(m&&m.legal);
};
var __prevSelectHandTB=window.selectHand;
window.selectHand=function(i){
  if(typeof S!=='undefined'&&S&&S.setupComplete&&!S.over&&!(mode==='cpu'&&S.phase!=='自分の番')){
    var c=S.you.hand[i];
    if(c&&toolDefinitionOf(c)){
      var targets=legalMoves(S,'you').filter(function(x){return x.type==='attachTool'&&x.handIndex===i&&x.legal});
      if(targets.length){
        window.selHand=i; window.boardSel=null; window.attachMode=true;
        setPending({kind:'targetPokemon', purpose:'attachTool', responder:'you', handIndex:i, min:1, max:1,
          candidates:targets.map(function(m){return {value:m.targetZone+':'+m.targetIdx, label:m.targetName, zone:m.targetZone, idx:m.targetIdx}})});
        renderAll();
        return;
      }
    }
  }
  return __prevSelectHandTB(i);
};
/* 公式テキストから、どのスタジアムにも書いてある共通の説明を除く */
function grantedActionText(actionId){
  var act=CAT_ACTION_BY_ID[actionId];
  return String((act&&act.officialText)||'').split('スタジアムは、自分の番に1枚')[0];
}
/* スタジアムの効果は、スタジアムをタップして開くメニューから使う。
   boardSel の zone を 'stadium' にして、ポケモンと同じコマンドシートを使い回す */
function stadiumActionMoves(){
  if(typeof S==='undefined'||!S||S.over||!S.setupComplete||!S.stadium||S.phase!=='自分の番')return [];
  return legalMoves(S,'you').filter(function(m){return m.type==='useGrantedAction'});
}
/* スタジアムの緑枠の判定（今使える効果があるか） */
window.stadiumActionReady=function(){
  return stadiumActionMoves().some(function(m){return m.legal});
};
window.openStadiumSheet=function(){
  if(typeof S==='undefined'||!S||!S.stadium||!S.setupComplete||S.over||attachMode||S.pending)return;
  if(S.phase!=='自分の番'){toast('コマンドは自分の番にだけ表示できます');return}
  boardSel={zone:'stadium',idx:-1};
  selHand=-1; renderAll(); openCmdSheet();
};
function renderStadiumSheet(){
  var def=CAT_DEF_BY_NAME[S.stadium];
  var moves=stadiumActionMoves(), h='<div class="cmdsec">スタジアムの効果</div>';
  var usable=moves.filter(function(m){return m.legal});
  document.getElementById('sheetName').textContent=S.stadium;
  document.getElementById('sheetSub').textContent='スタジアム'+(S.stadiumOwner==='you'?'・自分が出したカード':S.stadiumOwner==='cpu'?'・相手が出したカード':'');
  if(!moves.length){
    var text=((def&&defActions(def))||[]).map(function(a){return grantedActionText(a.id)}).filter(Boolean).join('');
    h+=cmdRowHTML({title:'タップして使う効果はありません',desc:esc(text),ok:false});
  }else if(moves[0].action==='runProgram'){
    moves.forEach(function(m){
      h+=cmdRowHTML({title:'効果を使う',
        desc:esc(grantedActionText(m.actionId))+(m.__endTurnAfter?'（使うと自分の番が終わります）':''),
        ok:m.legal, reason:m.reason, act:'grantedAction', idx:m.targetIdx});
    });
  }else if(!usable.length){
    h+=cmdRowHTML({title:'効果を使う',desc:esc(grantedActionText(moves[0].actionId)),ok:false,reason:moves[0].reason});
  }else{
    usable.forEach(function(m){
      h+=cmdRowHTML({title:m.targetName+' と入れ替える',
        desc:'スタジアムの効果で、自分の番に1回だけ入れ替えます（にげるの使用回数とは別です）',
        ok:true, act:'grantedAction', idx:m.targetIdx});
    });
  }
  var box=document.getElementById('sheetCmds');
  box.innerHTML=h;
  box.querySelectorAll('[data-cmd="grantedAction"]').forEach(function(b){
    b.addEventListener('click',function(){
      var idx=parseInt(b.getAttribute('data-i'),10);
      var m=legalMoves(S,'you').find(function(x){return x.type==='useGrantedAction'&&x.targetIdx===idx&&x.legal});
      closeCmdSheet(); boardSel=null;
      if(m){
        var rr=applyMove(S,{type:'useGrantedAction',player:'you',action:m.action,targetIdx:m.targetIdx});
        if(!rr.ok)toast(rr.reason);
      }
      renderAll();
    });
  });
}
var __origRenderCmdSheetTB=renderCmdSheet;
window.renderCmdSheet=function(){
  if(typeof boardSel==='undefined'||!boardSel||boardSel.zone!=='stadium')return __origRenderCmdSheetTB();
  if(!sheetOpen)return;
  if(!S||S.over||!S.stadium){closeCmdSheet();return}
  renderStadiumSheet();
};
/* ================= 課題8(a): ワザ追加効果の実行順序（公式順序への是正） =================
   公式のワザ解決順（上級プレイヤー用ルールガイド Ver.3.4 A-01「ワザを使う
   手順」および公式FAQ「ワザの処理の順番」）:
     1. ワザのダメージ → 2. ワザの効果（ダメージ以外の追加効果）
     → 3. ダメージを受けたときにはたらく相手のポケモンの効果
     → 4. きぜつ処理（D章: きぜつ時の効果 → トラッシュ → サイド取得）
   従来は本体 execAttack / execCpuAttack がダメージ適用の直後に
   きぜつチェックポイントを呼ぶため、カタログの追加効果は KO 処理の後に
   流れていた（エンジン接続時からの既知の順序偏差）。
   ここでは playerAttack / cpuAttack のチェックポイントを横取りし、
   積まれた追加効果キュー（S.catalogAfterKO）をすべて流し終えてから、
   本来のチェックポイントを呼ぶ。
   追加効果の選択待ちで中断した場合は、その完了を待ってから
   チェックポイントを呼ぶ。ダメージ時点で捕捉した対象個体
   （catalogOnAttackResolved の targetPoke）は、KO 処理前であれば
   まだ場にいるため、特殊状態の付与等も公式どおり対象に及ぶ。
   beforeDamage ウィンドウ（課題3）はダメージ適用前の処理であり、
   本是正とは独立にそのまま働く。 */
var __origResolveKOOrder=resolveKOCheckpoint;
window.resolveKOCheckpoint=function(context){
  if((context==='playerAttack'||context==='cpuAttack')
     &&typeof S!=='undefined'&&S&&!S.over&&(S.catalogAfterKO||[]).length){
    drainCatalogAfterKO(function(){
      if(typeof S!=='undefined'&&S&&!S.over)__origResolveKOOrder(context);
      renderAll();
    });
    return false; /* チェックポイントは追加効果の完了まで保留（processKOQueue の中断時と同じ扱い） */
  }
  return __origResolveKOOrder(context);
};

/* ================= 課題8(b): ゼロの大空洞の後段（ベンチ上限低下時の処理） =================
   公式テキスト（ゼロの大空洞）: 「このカードがトラッシュされたときか、
   自分の場に『テラスタル』のポケモンがいなくなったとき、ベンチが5匹に
   なるまでトラッシュする。おたがいにトラッシュするなら、このカードの
   持ち主から行う。」
   設計書12章 #11 の推奨案どおり、継続効果の宣言（上限値）とは分離し、
   エンジン側の「上限低下時処理」として決まった判定点で実行する:
   - きぜつチェックポイントの終了処理（finishKOProcessing）の前段
     （KO でテラスタルが場を離れた場合。番終了・勝敗判定より前に処理し、
     終了処理は既存の遅延機構 catalogDeferredFinish で保留する）
   - renderAll の不変条件チェック（スタジアムの入れ替え等の決着時点。
     選択待ち・プログラム実行中は動かない）
   トラッシュするポケモンはそのポケモンの持ち主が選ぶ（人間は
   pendingSelection、CPU は残りHPが小さい順→サイド枚数が少ない順）。
   これはきぜつではないため、サイドは取られない。ついているカードは
   ポケモンと一緒にトラッシュする。おたがいに対象になる場合は、
   ゼロの大空洞を場に出したプレイヤー（持ち主）の側から処理する。
   持ち主はスタジアムの差し替えを Move / doAction の前後差分で記録する
   （記録が無い場合は 'you' → 'cpu' の順。片側だけが対象なら順序は無関係）。 */
var benchOverflowBusy=false;
var lastAreaZeroOwner=null;
function catalogBenchOverflowPending(){
  var out=[];
  if(typeof S==='undefined'||!S||!S.you)return out;
  ['you','cpu'].forEach(function(k){
    var sd=sideOfKey(S,k); if(!sd||!sd.bench)return;
    var limit=window.catalogBenchLimit(S,k);
    if(sd.bench.length>limit)out.push({sideKey:k, excess:sd.bench.length-limit, limit:limit});
  });
  if(lastAreaZeroOwner)out.sort(function(a,b){return (a.sideKey===lastAreaZeroOwner?0:1)-(b.sideKey===lastAreaZeroOwner?0:1)});
  return out;
}
function trashBenchPokeForOverflow(sideKey, poke, reason){
  var sd=sideOfKey(S,sideKey);
  var ix=sd.bench.indexOf(poke);
  if(ix<0)return false;
  sd.bench.splice(ix,1);
  sd.trash.push({name:poke.name,kind:'pokemon'});
  pokeUnderCards(poke).forEach(function(uc){ sd.trash.push(uc); });
  normalizeAttachedEnergies(poke).forEach(function(e){ sd.trash.push({name:attachedEnergyName(e),kind:'energy'}); });
  if(poke.tool)sd.trash.push({name:poke.tool.name,kind:'trainer'});
  addLog('attack',(sideKey==='cpu'?'相手':'自分')+' のベンチが上限（'+window.catalogBenchLimit(S,sideKey)+'匹）を超えているため、'+poke.name+' をトラッシュした（'+reason+'）','public');
  return true;
}
function processOneBenchOverflow(item, next){
  var sd=sideOfKey(S,item.sideKey);
  var limit=window.catalogBenchLimit(S,item.sideKey);
  var excess=sd.bench.length-limit;
  if(excess<=0){ next(); return; }
  if(humanOperates(item.sideKey)){
    setPending({kind:'catalogPick', purpose:'catalog:benchOverflow', responder:item.sideKey, min:excess, max:excess,
      candidates:sd.bench.map(function(bp,i){return {value:i, label:bp.name+'（HP残り '+(bp.hp-bp.dmg)+'）'};}),
      catalogLabel:'ベンチが上限（'+limit+'匹）を超えています。トラッシュするポケモンを '+excess+' 匹選ぶ（ゼロの大空洞の後段処理）'});
    catPendingSel={ctx:{actorKey:item.sideKey, actionId:'benchOverflow', actionName:'ベンチ上限の調整', stack:[], vars:{}, onDone:null},
      spec:{onPick:function(sel){
        var idxs=sel.slice().sort(function(a,b){return b-a});
        idxs.forEach(function(ix){ if(sd.bench[ix])trashBenchPokeForOverflow(item.sideKey, sd.bench[ix], 'ゼロの大空洞の後段処理'); });
        next();
      }}};
    renderAll();
    return;
  }
  /* CPU: 残りHPが小さい順、同点ならサイド枚数が少ない順、それも同点ならベンチの並び順 */
  var sorted=sd.bench.slice().sort(function(a,b){
    var ra=a.hp-a.dmg, rb=b.hp-b.dmg;
    if(ra!==rb)return ra-rb;
    return prizeValueOf(a.name)-prizeValueOf(b.name);
  });
  var trashList=sorted.slice(0,excess);
  if(window.__decisionTap){ var extV=window.__decisionTap({kind:'benchOverflow', actor:item.sideKey, cands:sd.bench, chosen:trashList, excess:excess}); if(extV&&extV.override)trashList=Array.from(extV.values); } /* WP-1B B4: 外の方策がトラッシュするポケモンを選べる */
  for(var i=0;i<trashList.length;i++)trashBenchPokeForOverflow(item.sideKey, trashList[i], 'ゼロの大空洞の後段処理');
  next();
}
function drainBenchOverflow(done){
  var list=catalogBenchOverflowPending();
  if(!list.length){ done(); return; }
  processOneBenchOverflow(list[0], function(){ drainBenchOverflow(done); });
}
function startBenchOverflowDrain(onDone){
  benchOverflowBusy=true;
  drainBenchOverflow(function(){
    benchOverflowBusy=false;
    if(onDone)onDone();
  });
}
function catalogMaybeProcessBenchOverflow(){
  if(typeof S==='undefined'||!S||!S.setupComplete||S.over||S.pending||catRunCtx||benchOverflowBusy)return;
  if(!catalogBenchOverflowPending().length)return;
  startBenchOverflowDrain(function(){
    renderAll();
    catalogMaybeFinishDeferred();
  });
}
/* スタジアムの持ち主の記録: ゼロの大空洞が場に出た時点のプレイヤーを、
   トラッシュされた後も順序判定に使えるよう保持する */
function trackStadiumOwner(before, actorKey){
  if(typeof S==='undefined'||!S)return;
  if(before!=='ゼロの大空洞'&&S.stadium==='ゼロの大空洞'&&actorKey)lastAreaZeroOwner=actorKey;
}
var __origApplyMoveOrder=applyMove;
window.applyMove=function(state, move){
  var stadiumBefore=(typeof S!=='undefined'&&S)?S.stadium:undefined;
  var r=__origApplyMoveOrder(state, move);
  if(state&&typeof S!=='undefined'&&state===S)trackStadiumOwner(stadiumBefore, move&&move.player);
  return r;
};
var __origDoActionOrder=doAction;
window.doAction=function(act, target){
  var stadiumBefore=(typeof S!=='undefined'&&S)?S.stadium:undefined;
  var r=__origDoActionOrder(act, target);
  trackStadiumOwner(stadiumBefore, 'you');
  return r;
};
/* きぜつチェックポイントの終了処理の前段で上限低下を処理する。
   終了処理（勝敗判定・番終了）は既存の遅延機構で保留し、
   トラッシュの選択待ちが終わってから再開する */
var __origFinishKOOrder=finishKOProcessing;
window.finishKOProcessing=function(context){
  if(typeof S!=='undefined'&&S&&!S.over&&!S.pending&&!catRunCtx&&!benchOverflowBusy&&catalogBenchOverflowPending().length){
    if(!S.catalogDeferredFinish)S.catalogDeferredFinish=context;
    startBenchOverflowDrain(function(){ catalogMaybeFinishDeferred(); });
    return;
  }
  return __origFinishKOOrder(context);
};

console.log('[catalog-engine] カタログ接続を有効化しました（release '+SNAP.releaseId+' / 定義 '+SNAP.definitions.length+' / 行動 '+SNAP.actions.length+'）');
})();
