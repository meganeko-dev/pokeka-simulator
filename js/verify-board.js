// 途中盤面は自由検証 JSON・完全ログと別形式。読み込みでも保存時と同じ検査を行う。
const verifyBoard = (() => {
  const check = (ok, why='盤面の形式または値が不正です。') => { if (!ok) throw Error(why); };
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string' && !!v.trim() && v.length <= 500;
  const int = (v,min=0,max=1000000) => Number.isInteger(v) && v>=min && v<=max;
  const flag = v => typeof v === 'boolean';
  const side = v => v==='you' || v==='cpu';
  const maybe = fn => v => v===null || fn(v);
  const list = fn => a => Array.isArray(a) && a.length<=600 && a.every(v=>fn(v));
  const map = (fn,key=text) => v => object(v) && Object.entries(v).every(([k,n])=>key(k)&&fn(n));
  function shape(required, optional={}) {
    return v => {
      if (!object(v)) return false;
      for (const k of Object.keys(v))
        check(Object.hasOwn(required,k)||Object.hasOwn(optional,k),'未対応の効果または項目があるため、この盤面は扱えません。');
      return Object.entries(required).every(([k,f])=>Object.hasOwn(v,k)&&f(v[k])) &&
        Object.entries(optional).every(([k,f])=>!Object.hasOwn(v,k)||f(v[k]));
    };
  }
  const name = (n,type) => text(n) && Object.hasOwn(CATALOG_DEF_BY_NAME,n) &&
    (!type || kindOfName(n)===type);
  const pokemon = n => name(n,'pokemon');
  const card = c => shape({name,kind:text},{__handAbilityUsedTurn:int})(c) && c.kind===kindOfName(c.name);
  const energy = e => shape({name:n=>name(n,'energy'),type:text,definitionId:maybe(text)},{kind:v=>v==='energy'})(e) &&
    e.type===makeAttachedEnergy({name:e.name}).type &&
    (!e.definitionId || e.definitionId===CATALOG_DEF_BY_NAME[e.name].definitionId);
  const conditions = a => list(v=>['poisoned','burned','asleep','paralyzed','confused'].includes(v))(a) &&
    new Set(a).size===a.length && a.filter(v=>['asleep','paralyzed','confused'].includes(v)).length<=1;
  const timed = {name:pokemon,ownerKey:side,duration:text,ownAtSet:int,oppAtSet:int,source:text};
  const damage = list(shape({...timed,amount:v=>int(v,-10000,10000)}));
  const poke = shape({
    name:pokemon,hp:int,maxhp:int,dmg:int,energies:list(energy),abilityUsed:flag,
    enteredTurn:int,conditions
  },{
    evo:list(pokemon),tool:maybe(t=>shape({name},{kind:v=>v==='trainer'})(t) &&
      CATALOG_DEF_BY_NAME[t.name].subCategory==='どうぐ'),
    paralyzedAtOwnTurns:int,keepConditionsOnBench:flag,atkBanned:flag,atkBannedNext:flag,
    atkBannedName:maybe(text),atkBannedNextName:maybe(text),noRetreat:flag,noRetreatNext:flag,
    noRetreatSource:maybe(text),__attackMods:damage,__damageReductions:damage,
    __replacements:list(shape({...timed,event:text,attackerFilter:v=>v===null}))
  });
  const player = shape({
    deck:list(card),hand:list(card),trash:list(card),prizes:a=>list(card)(a)&&a.length>0,
    active:poke,bench:list(poke),attachedTurn:flag,supporterUsed:flag,stadiumUsed:flag,
    ownTurns:int,koDuringOpponentTurnAtOwnTurns:maybe(int)
  },{
    koByAttackDamageDuringOpponentTurnAtOwnTurns:maybe(int),
    // 番が変わっても過去の記録が残る。使用条件はエンジンが at と ownTurns で判定する。
    supportersPlayed:shape({at:int,list:a=>list(n=>name(n,'trainer') &&
      CATALOG_DEF_BY_NAME[n].subCategory==='サポート')(a) && a.length>0}),
    koNames:shape({at:int,list:list(shape({name:pokemon,cause:maybe(text)}))}),
    usedOncePerGame:map(flag),__abilityNameUsed:map(int),__habUsed:map(int),__grantedActionUsed:map(int)
  });
  const info = shape({list:map(int,name),sets:int,firstSetAt:maybe(int),stats:shape({applied:int,changed:int}),
    memo:maybe(shape({names:map(int,name),n:int,atOwnTurns:int}))});
  // 条件式を任意のJSONとして受け取らず、カタログに実在する組だけを復元する。
  let modifiers;
  function knownModifier(m) {
    if (!modifiers) {
      modifiers = new Set();
      function visit(o) {
        if (!object(o) && !Array.isArray(o)) return;
        if (o.modify?.field==='damage')
          modifiers.add(JSON.stringify([o.appliesTo?.filter||null,o.modify.value]));
        Object.values(o).forEach(visit);
      }
      visit(CATALOG_SNAPSHOT.actions);
    }
    return shape({ownerKey:side,ownAtSet:int,filter:maybe(object),value:object,source:text})(m) &&
      modifiers.has(JSON.stringify([m.filter,m.value]));
  }
  const stateShape = shape({
    turn:v=>int(v,1),phase:v=>v==='自分の番',firstPlayer:side,
    stadium:maybe(n=>name(n)&&CATALOG_DEF_BY_NAME[n].subCategory==='スタジアム'),
    stadiumOwner:maybe(side),turnActions:shape({attacked:flag,drawn:flag,retreated:flag}),
    otsukaiUsed:flag,attackBanFor:maybe(side),rngSeed:v=>int(v,1,0xffffffff),
    rngState:v=>int(v,0,0xffffffff),you:player,cpu:player,prizeInfo:shape({you:info,cpu:info})
  },{
    catalogAfterKO:a=>Array.isArray(a)&&!a.length,
    catalogAttackDiscards:a=>Array.isArray(a)&&!a.length,catalogDeferredFinish:v=>v===null,
    stadiumPartner:maybe(name),catalogItemBan:shape({side,stage:v=>int(v,0,1)}),
    __damageMods:list(knownModifier)
  });
  const envelope = shape({
    kind:v=>v==='board-snapshot',schemaVersion:v=>v===1,compatVersion:v=>v===1,
    title:text,savedAt:v=>text(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v,
    source:shape({type:v=>v==='verify',scenarioId:text,title:text}),
    catalog:shape({releaseId:text,contentHash:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)}),
    state:stateShape
  },{appCommit:v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v)});

  function normalizeNames(s) {
    // タイトルや効果テキストは置換せず、カードを参照する欄だけを移行する。
    const rename = n => text(n) && Object.hasOwn(CARD_NAME_ALIASES,n) ? normalizeCardName(n) : n;
    const record = v => { if (object(v) && Object.hasOwn(v,'name')) v.name=rename(v.name); };
    const each = (a,fn) => { if (Array.isArray(a)) a.forEach(fn); };
    for (const k of ['stadium','stadiumPartner']) if (s[k]) s[k]=rename(s[k]);
    for (const k of ['you','cpu']) {
      const d = s[k];
      if (!object(d)) continue;
      for (const zone of ['deck','hand','prizes','trash']) each(d[zone],record);
      each(d.koNames?.list,record);
      if (Array.isArray(d.supportersPlayed?.list))
        d.supportersPlayed.list=d.supportersPlayed.list.map(rename);
      function unit(p) {
        if (!object(p)) return;
        record(p);
        record(p.tool);
        if (Array.isArray(p.evo)) p.evo=p.evo.map(rename);
        for (const a of [p.energies,p.__attackMods,p.__damageReductions,p.__replacements]) each(a,record);
      }
      unit(d.active);
      each(d.bench,unit);
      const pi=s.prizeInfo?.[k];
      for (const counts of [pi?.list,pi?.memo?.names,d.usedOncePerGame]) {
        if (!object(counts)) continue;
        for (const old of Object.keys(counts)) {
          const n=rename(old);
          if (n===old) continue;
          check(!Object.hasOwn(counts,n),'旧名と新名が混在しています。');
          counts[n]=counts[old];
          delete counts[old];
        }
      }
    }
  }
  function read(raw) {
    const data = parseFreeScenario(raw); // サイズ・階層・危険なキーも検査
    if (object(data.state)) normalizeNames(data.state);
    check(envelope(data),'未対応の形式、カード、または状態が含まれています。');
    const s = data.state;
    // 所有者による処理順を決めるエンジン内部の記憶は外部から復元できない。
    check(s.stadium!=='ゼロの大空洞','ゼロの大空洞が場にある間はベンチ整理の順序を復元できません。');
    check(!!s.stadium===!!s.stadiumOwner && (s.stadiumPartner||null)===
      (s.stadium && combinedStadiumOf(s.stadium)?.partner || null),'スタジアムの組み合わせが不正です。');
    const changed = data.catalog.contentHash!==CATALOG_SNAPSHOT.contentHash;
    const all = [s.you,s.cpu].flatMap(d=>[d.active,...d.bench]);
    for (const p of all) {
      check(!p.conditions.length || !specialConditionProtection(p),'現在のカード効果では特殊状態を維持できません。');
      if (changed) {
        check(p.energies.every(e=>catalogCanAttachEnergy(e.name,p)), 'エネルギーの付け先が現在の定義と異なります。');
        check((p.evo||[]).every((n,i)=>pk(p.evo[i+1]||p.name).evolvesFrom===officialCardName(n)),
          '進化元を現在の定義で確認できません。');
      }
    }
    const hp = all.map(p=>[p.hp,p.maxhp]);
    const state = {...s,setupComplete:true,setup:{step:'done'},over:false,pending:null,pendingSeq:0,
      koQueue:[],moveHistory:[],recordSaved:true,matchPhase:'verify',parentMatchId:null,
      verify:{source:'board',scenarioId:data.source.scenarioId,title:data.title}};
    catalogRefreshMaxHp(state);
    check(all.every((p,i)=>p.hp===hp[i][0]&&p.maxhp===hp[i][1]&&p.dmg<p.maxhp),
      '最大HPの変更またはきぜつ状態のため再開できません。');
    for (const k of ['you','cpu']) {
      const d = state[k];
      check(!d.supportersPlayed || d.supportersPlayed.at<=d.ownTurns,'サポートを使った番が不正です。');
      check(d.bench.length<=catalogBenchLimit(state,k),'ベンチの整理が必要です。');
      check(d.bench.every(p=>(!p.conditions.length||p.keepConditionsOnBench)&&
        !p.__attackMods&&!p.__damageReductions&&!p.__replacements));
      check([d.active,...d.bench].every(p=>p.enteredTurn<=Math.max(1,d.ownTurns)));
    }
    return {data,state,changed};
  }
  function capture(s) {
    check(s?.verify && s.matchPhase==='verify' && s.recordSaved,'検証対戦だけ保存できます。');
    check(s.setupComplete && s.setup?.step==='done' && !s.over,'対戦準備中や終了後は保存できません。');
    check(s.phase==='自分の番','相手の番は自動進行するため保存できません。');
    check(s.pending===null && s.koQueue?.length===0,'選択中やきぜつ処理中は保存できません。');
    // 識別子、操作履歴、再生成する制御項目は保存先へ持ち込まない。
    const {matchId,seriesId,parentMatchId,matchPhase,recordSaved,verify,setupComplete,setup,over,
      pending,pendingSeq,koQueue,moveHistory,...state} = s;
    check(stateShape(state),'未対応の状態があるため保存できません。');
    return JSON.stringify(state);
  }
  function encode(state,source,title) {
    const commit = document.querySelector('meta[name=verify-build]')?.content?.split(' ')[1];
    const raw = JSON.stringify({kind:'board-snapshot',schemaVersion:1,compatVersion:1,
      title,savedAt:new Date().toISOString(),source,
      catalog:{releaseId:CATALOG_SNAPSHOT.releaseId,contentHash:CATALOG_SNAPSHOT.contentHash},
      ...(/^[0-9a-f]{40}$/.test(commit)?{appCommit:commit}:{}),state:JSON.parse(state)});
    read(raw);
    return raw;
  }
  // B-2。保存形式のメタ情報・タイトルは持ち出さず、公開用の定義だけを新規構築する。
  function convert(raw, prepare) {
    const {data,changed} = read(raw);
    const s = data.state;
    const reasons = new Set();
    const names = cards => cards.map(c=>c.name);
    const def = {
      schemaVersion:1,id:'draft',title:s.you.active.name+' 対 '+s.cpu.active.name+'（ターン'+s.turn+'）',
      checks:['自分の番から開始し、盤面と試したい操作の結果を確認する。'],
      mode:'solo',phase:'you',turn:s.turn,firstPlayer:s.firstPlayer,
      stadium:s.stadium,stadiumOwner:s.stadiumOwner,rngSeed:s.rngState
    };
    if (!s.rngState) reasons.add('乱数状態が0のため同じ乱数系列を指定できません');
    for (const key of ['you','cpu']) {
      const d = s[key], who = key==='you'?'自分':'相手';
      if (!int(d.ownTurns,1,600)) reasons.add(who+'の番数が範囲外です');
      function unit(p) {
        const offset = d.ownTurns-p.enteredTurn;
        if (!int(offset,0,d.ownTurns-1)) reasons.add(who+'の'+p.name+'が場に出た番を表せません');
        return {name:p.name,enteredTurnOffset:offset,dmg:p.dmg,abilityUsed:p.abilityUsed,
          energies:names(p.energies),tool:p.tool?.name??null,evo:p.evo||[]};
      }
      def[key] = {ownTurns:d.ownTurns,active:unit(d.active),bench:d.bench.map(unit),
        hand:names(d.hand),trash:names(d.trash),prizes:names(d.prizes),
        deckTop:names(d.deck).reverse(),deckRest:{},
        flags:{attachedTurn:d.attachedTurn,supporterUsed:d.supporterUsed,stadiumUsed:d.stadiumUsed}};
    }
    function reject() {
      if (reasons.size) throw Error([
        'この盤面は自由検証への変換対象外です。',
        '保存した盤面はそのまま残っています。「この盤面から再開」で引き続き検証できます。',
        '変換対象外の理由',
        ...[...reasons].map(reason=>'・'+reason)
      ].join('\n'));
    }
    reject();
    // prepare は山札上部を別に返す。空の deckRest は乱数を消費しない。
    // S や大域乱数を変更せず、実際の開始直後と同じ山札・現在値を組み立てる。
    const plan = prepare(parseFreeScenario(JSON.stringify(def)));
    for (const k of ['you','cpu']) plan.state[k].deck.push(...plan.tops[k].reverse());
    plan.state.rngState = def.rngSeed;
    const rebuilt = JSON.parse(capture(plan.state));

    // 初期シードの履歴だけは比較対象外。現在の乱数状態と全配列の順序は比較する。
    function canonical(v) {
      if (Array.isArray(v)) return v.map(canonical);
      if (!object(v)) return v;
      return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
    }
    function comparable(state) {
      const {rngSeed,...v} = state;
      v.stadiumPartner ??= null;
      for (const k of ['catalogAfterKO','catalogAttackDiscards','catalogDeferredFinish']) delete v[k]; // 検査済みの空キュー
      for (const d of [v.you,v.cpu]) {
        for (const p of [d.active,...d.bench]) {
          p.evo ??= [];
          p.tool ??= null;
          if (p.tool) p.tool.kind='trainer';
          for (const e of p.energies) delete e.kind; // 検査済みの energy のみ
        }
      }
      return canonical(v);
    }
    const labels = {
      prizeInfo:'サイドの中身の推定記録',turnActions:'にげる・ワザ・ドローの状態',attackBanFor:'ワザ禁止',
      otsukaiUsed:'場全体の特性使用制限',stadiumPartner:'2枚組のスタジアム',
      catalogItemBan:'グッズ使用禁止',__damageMods:'ダメージ修正',conditions:'特殊状態',
      supportersPlayed:'サポートの使用履歴',usedOncePerGame:'対戦中1回の使用履歴',
      __abilityNameUsed:'同名特性の使用制限',__habUsed:'手札の特性使用履歴',
      __handAbilityUsedTurn:'手札の特性使用履歴',__grantedActionUsed:'場の効果の使用履歴',
      koNames:'きぜつしたポケモン名',koDuringOpponentTurnAtOwnTurns:'きぜつ履歴',
      koByAttackDamageDuringOpponentTurnAtOwnTurns:'ワザによるきぜつ履歴',
      enteredTurn:'場に出た番',rngState:'乱数状態',__attackMods:'ワザのダメージ修正',
      __damageReductions:'ダメージ軽減',__replacements:'予防効果',noRetreat:'にげる禁止'
    };
    function compare(a,b,who='') {
      for (const k of new Set([...Object.keys(a),...Object.keys(b)])) {
        const x=a[k], y=b[k];
        if (JSON.stringify(x)===JSON.stringify(y)) continue;
        if (!labels[k] && x && y && typeof x==='object' && typeof y==='object')
          compare(x,y,k==='you'?'自分の':k==='cpu'?'相手の':who);
        else reasons.add(who+(labels[k]||'一時効果または未対応の状態')+'を再現できません');
      }
    }
    compare(comparable(s),comparable(rebuilt));
    reject();
    return {def,changed};
  }
  return {read,capture,encode,convert};
})();

function boardSummary(raw) {
  const {data,state} = verifyBoard.read(raw);
  return {title:data.title,detail:new Date(data.savedAt).toLocaleString('ja-JP')+
    ' ／ ターン'+state.turn+'・'+state.phase+' ／ '+data.source.title};
}

function createBoardUI(access,start,transfer) {
  const el = id => document.getElementById(id);
  const note = el('boardNote'), editor = el('boardEditor'), title = el('boardTitle');
  const shelf = el('boardShelf'), list = el('boardList'), message = el('boardMessage');
  let generation = 0, busy = false;
  function reset() {
    generation++;
    title.value = note.textContent = '';
    editor.hidden = true;
    el('boardOpen').hidden = false;
  }
  function clear() {
    reset();
    list.replaceChildren();
    message.textContent = el('boardUsage').textContent = '';
    shelf.hidden = el('boardSaveArea').hidden = true;
    shelf.open = false;
  }
  function permission(ok,checking) {
    shelf.inert = el('boardSaveArea').inert = !ok;
    if (!ok && !checking) clear();
  }
  function current() {
    // カタログの効果は同期実行され、選択で中断すると pending が立つ。
    // 未解決キュー・選択画面・自動進行を除外。非公開の変数は直接操作しない。
    if (!access.allowed() || mode!=='solo' || nextMatchCtx ||
        document.querySelector('#catalogDlg[open],#pendingDlg[open],#picker[open]'))
      throw Error('処理中は保存できません。');
    return verifyBoard.capture(S);
  }
  function menu() {
    reset();
    el('boardSaveArea').hidden = false;
    el('boardOpen').disabled = true;
    try {
      const state = current();
      verifyBoard.encode(state,source(),'確認');
      el('boardOpen').disabled = false;
    } catch(e) { note.textContent = e.message; }
  }
  function source() {
    return {type:'verify',scenarioId:S.verify.scenarioId,title:S.verify.title};
  }
  async function action(target,fn) {
    if (busy || !access.allowed()) return;
    const ticket = generation;
    busy = true;
    target.textContent = '利用許可を確認中…';
    try {
      const lib = access.boardLibrary();
      await fn(lib,async()=>await access.recheck() && ticket===generation && access.allowed());
    } catch(e) {
      if (ticket===generation) target.textContent = e.name==='QuotaExceededError' ?
        '端末の空き容量が不足しています。' : e.message;
      if (ticket===generation && target===message) message.scrollIntoView?.({block:'nearest'});
    } finally {
      if (ticket===generation && target.textContent==='利用許可を確認中…') target.textContent='';
      busy = false;
    }
  }
  el('boardOpen').onclick = () => {
    if (!access.allowed() || !S?.verify) return;
    title.value = S.verify.title.slice(0,65)+' ／ ターン'+S.turn+'・'+S.phase+' ／ '+new Date().toLocaleString('ja-JP');
    editor.hidden = false;
    el('boardOpen').hidden = true;
    note.textContent = 'このブラウザに新規保存します。';
  };
  el('boardCancel').onclick = reset;
  el('battleMenu').addEventListener('close',reset);
  el('boardSave').onclick = () => action(note,async(lib,authorize)=>{
    const name = title.value.trim();
    if (!name || name.length>120) throw Error('タイトルを120文字以内で入力してください。');
    const match = S.matchId, state = current(), origin = source();
    if (!await authorize()) return;
    if (!el('battleMenu').open || match!==S?.matchId || state!==current())
      throw Error('盤面が変わったため保存を中止しました。');
    lib.save(verifyBoard.encode(state,origin,name));
    reset();
    note.textContent = '「'+name+'」を保存しました。一覧の「保存した盤面」から再開できます。';
    shelf.open = true;
  });

  function button(label,fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn small';
    b.textContent = label;
    b.onclick = fn;
    return b;
  }
  function open() {
    if (!access.allowed()) return;
    shelf.hidden = false;
    message.textContent = '';
    list.replaceChildren();
    try {
      const lib = access.boardLibrary();
      const {entries,bytes} = lib.list();
      el('boardUsage').textContent = entries.length+' / 30件　'+Math.ceil(bytes/1024)+' / 512 KiB';
      for (const entry of entries) {
        const raw = lib.read(entry.id);
        const row = document.createElement('article');
        const heading = document.createElement('strong'), detail = document.createElement('small');
        heading.textContent = entry.title;
        row.append(heading,detail);
        try {
          detail.textContent = boardSummary(raw).detail;
          const perform = fn => ()=>action(message,async(book,authorize)=>{
            if (!await authorize()) return;
            if (book.read(entry.id)!==raw) throw Error('保存内容が変わりました。一覧を開き直してください。');
            await fn(raw);
          });
          row.append(button('この盤面から再開',perform(start)));
          if (transfer) {
            for (const [label,draft] of [['自由検証へ取り込む',false],['キュー下書きを作成',true]]) {
              row.append(button(label,perform(value=>transfer(value,draft))));
            }
          }
        } catch (e) { detail.textContent = e.message; }
        row.append(button('削除',()=>{
          if (!confirm('「'+entry.title+'」を削除しますか？')) return;
          return action(message,async(book,authorize)=>{
            if (!await authorize()) return;
            if (book.read(entry.id)!==raw) throw Error('保存内容が変わりました。一覧を開き直してください。');
            book.remove(entry.id);
            open();
            message.textContent = '削除しました。';
          });
        }));
        list.append(row);
      }
    } catch { message.textContent = '端末の保存一覧を読み込めません。'; }
  }
  return {menu,reset,clear,permission,open};
}
