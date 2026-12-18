// 出所を確認した定義を検査してから新しい盤面に変換する。検査中は S と乱数を変更しない。
const verification = (() => {
  const definitions = window.VERIFY_SCENARIOS;
  const el = id => document.getElementById(id);
  const enabled = () => new URLSearchParams(location.search).get('verify') === '1';
  const access = window.POKEKA_VERIFY_ACCESS;
  const visible = id => !el(id).classList.contains('hidden');
  let epoch = 0;
  let active = null;
  let previous = null;

  function requireValue(ok, message) {
    if (!ok) throw new Error(message);
  }
  function fields(obj, allowed) {
    requireValue(obj && typeof obj === 'object' && !Array.isArray(obj), 'オブジェクトが必要です');
    for (const key of Object.keys(obj)) requireValue(allowed.includes(key), '未対応の項目：'+key);
  }
  function count(n, min = 0, max = 600) {
    requireValue(Number.isSafeInteger(n) && n >= min && n <= max, '数値の範囲が不正です：'+n);
    return n;
  }
  function list(a) {
    requireValue(Array.isArray(a) && a.length <= 600, '配列の形式または長さが不正です');
    return a;
  }
  function card(raw, expected) {
    requireValue(typeof raw === 'string' && raw.length > 0, 'カード名が必要です');
    const name = normalizeCardName(raw);
    const def = CATALOG_DEF_BY_NAME[name];
    requireValue(Object.hasOwn(CATALOG_DEF_BY_NAME,name) && def, '未登録のカード：'+raw);
    requireValue(!expected || def.category === expected || def.subCategory === expected, '種別が違います：'+name);
    return {name, kind:kindOfName(name)};
  }

  function prepare(def) {
    fields(def,['schemaVersion','id','title','checks','mode','phase','turn','firstPlayer','rngSeed','stadium','stadiumOwner','you','cpu']);
    requireValue(def.schemaVersion === 1 && def.mode === 'solo' && def.phase === 'you' &&
      ['you','cpu'].includes(def.firstPlayer), '未対応のバージョン・モード・番です');
    requireValue(typeof def.id === 'string' && def.id.trim(),
      'IDが空です');
    requireValue(list(def.checks).length && [def.title,...def.checks].every(t => typeof t === 'string' && t.trim()), 'タイトルと確認項目が必要です');
    count(def.turn,1);
    count(def.rngSeed,1,0xffffffff);
    const stadium = def.stadium == null ? null : card(def.stadium,'スタジアム');
    requireValue(stadium ? ['you','cpu'].includes(def.stadiumOwner) : def.stadiumOwner == null, 'スタジアムの所有者が不正です');
    const warnings = [];
    const state = {
      turn:def.turn, phase:'自分の番', firstPlayer:def.firstPlayer, over:false,
      stadium:stadium?.name ?? null, stadiumOwner:def.stadiumOwner ?? null,
      setupComplete:true, setup:{step:'done'}, pending:null, pendingSeq:0, koQueue:[],
      moveHistory:[], turnActions:{attacked:false,drawn:true,retreated:false},
      otsukaiUsed:false, attackBanFor:null, matchPhase:'verify', parentMatchId:null,
      verify:{scenarioId:def.id,title:def.title}, recordSaved:true, rngSeed:def.rngSeed, prizeInfo:{}
    };
    const tops = {};
    for (const key of ['you','cpu']) {
      const d = def[key], label = key === 'you' ? '自分' : '相手';
      fields(d,['active','bench','hand','deckTop','deckRest','prizes','trash','flags','ownTurns']);
      const ownTurns = count(d.ownTurns,1);
      const cards = [];
      function add(n, type) {
        requireValue(cards.length < 600, 'カードが多すぎます');
        const c = card(n,type);
        cards.push(c);
        return c;
      }
      function poke(value) {
        const o = typeof value === 'string' ? {name:value} : value;
        fields(o,['name','enteredTurnOffset','dmg','abilityUsed','energies','tool','evo','conditions']);
        const offset = count(o.enteredTurnOffset === undefined ? Math.min(1,ownTurns-1) : o.enteredTurnOffset,0,ownTurns-1);
        const p = mkPoke(add(o.name,'pokemon').name, ownTurns-offset);
        if (o.dmg !== undefined) p.dmg = count(o.dmg,0,10000);
        if (o.abilityUsed !== undefined) {
          requireValue(typeof o.abilityUsed === 'boolean','特性使用済み指定が不正です');
          p.abilityUsed = o.abilityUsed;
        }
        if (o.conditions !== undefined) requireValue(!list(o.conditions).length,'特殊状態は未対応です');
        if (o.tool != null) p.tool = add(o.tool,'どうぐ');
        if (o.evo !== undefined) {
          p.evo = list(o.evo).map(n => add(n,'pokemon').name);
          if (p.evo.some((n,i) => pk(p.evo[i+1] || p.name).evolvesFrom !== n)) warnings.push(p.name+'の進化元を確認');
        }
        if (o.energies !== undefined) for (const n of list(o.energies)) {
          const c = add(n,'energy');
          if (!catalogCanAttachEnergy(c.name,p)) warnings.push(p.name+'への付け先制限を確認');
          p.energies.push(makeAttachedEnergy(c));
        }
        return p;
      }
      const side = state[key] = newSide([]);
      side.ownTurns = ownTurns;
      side.active = poke(d.active);
      side.bench = list(d.bench).map(poke);
      if (side.bench.length > 5) warnings.push(label+'のベンチが6匹以上');
      side.hand = list(d.hand).map(n => add(n));
      side.trash = list(d.trash).map(n => add(n));
      side.prizes = list(d.prizes === undefined ? Array(6).fill('基本草エネルギー') : d.prizes).map(n => add(n));
      tops[key] = list(d.deckTop).map(n => add(n));
      requireValue(d.deckRest && typeof d.deckRest === 'object' && !Array.isArray(d.deckRest),'山札の残りが不正です');
      for (const [name, amount] of Object.entries(d.deckRest)) {
        for (let i = count(amount,1); i > 0; i--) side.deck.push(add(name));
      }
      if (d.flags !== undefined) {
        fields(d.flags,['attachedTurn','supporterUsed','stadiumUsed']);
        for (const [flag, used] of Object.entries(d.flags)) {
          requireValue(typeof used === 'boolean','フラグが不正です：'+flag);
          side[flag] = used;
        }
      }
      if (key === state.stadiumOwner) add(stadium.name,'スタジアム');
      if (cards.length !== 60) warnings.push(label+'は'+cards.length+'枚（60枚構成外）');
      const info = state.prizeInfo[key] = newPrizeInfo(cards);
      for (const [name,n] of Object.entries(info.list)) {
        if (n > 4 && CATALOG_DEF_BY_NAME[name].subCategory !== '基本エネルギー') warnings.push(name+'が5枚以上');
      }
    }
    catalogRefreshMaxHp(state);
    for (const side of [state.you,state.cpu]) {
      requireValue(side.prizes.length && [side.active,...side.bench].every(p => p.dmg < p.maxhp),
        '開始時点のきぜつ・サイド0枚は未対応です');
    }
    return {state,tops,warnings};
  }

  function resetBattle() {
    stopCpuTimer();
    nextMatchCtx = null;
    clearTimeout(turnBannerTimer);
    clearTimeout(turnBannerHideTimer);
    el('turnBanner').classList.add('hidden');
    el('turnBanner').classList.remove('show');
    lastPhaseShown = null;
    lastCpuAction = '';
    // 古い選択を解決せず切り離す。カタログの再開先は次の選択時に上書きされる。
    if (S) S.pending = null;
    pendingUiId = null;
    pendingUiSel = [];
    exSel = [];
    exDone = false;
    pickerCb = null;
    selHand = -1;
    attachMode = false;
    boardSel = null;
    closeCmdSheet();
    closeLogPanel();
    for (const id of ['battleMenu','exPicker','picker','pendingDlg','catalogDlg','trashDlg','textDlg','cardDetailDlg']) {
      if (el(id)?.open) el(id).close();
    }
    undoStack = [];
    boardSnapshots = [];
    logLines = [];
    actionNo = 0;
    el('btnUndo').disabled = true;
    el('winnerBox').classList.remove('show');
    el('toast').classList.remove('show');
  }

  const labels = {btnNew:'最初からやり直す',btnBackHome2:'シナリオ一覧へ',btnLogOpen:'検証ログ'};
  function menu() {
    boards?.menu();
    el('modePill').textContent = '検証モード ｜ '+active.title;
    el('menuYou').textContent = active.checks.join(' ');
    el('menuOpp').textContent = isFree ? '自由検証です。編集するには一覧へ戻ってください。' : task ? '一覧へ戻って判定を選んでください。途中終了もできます。' : '対戦記録は保存されません。実機確認のチェックは一覧で付けられます。';
  }
  function leave(home = false) {
    const finished = task;
    epoch++;
    boards?.reset();
    if (active) {
      resetBattle();
      if (isFree || savedBoard) {
        for (const id of ['modePill','menuYou','menuOpp','logBody']) el(id)?.replaceChildren();
      }
      savedBoard = null;
      isFree = false;
      active = null;
      task = null;
      S = null;
      mode = previous.mode;
      battleCtx = previous.battleCtx;
      for (const id of Object.keys(labels)) el(id).textContent = previous[id];
      previous = null;
      document.body.classList.remove('verifying');
      el('verifyBadge').classList.add('hidden');
    }
    if (home) {
      boards?.clear();
      free?.clear();
      queue?.clear();
      completed.clear();
      el('verifyCount').textContent = '';
      el('verifyList').replaceChildren();
    }
    showScreen(!home && access?.allowed() ? 'screenVerify' : 'screenHome');
    if (!home) boards?.open();
    if (!home && finished && access?.allowed()) queue?.finish(finished);
  }

  const items = window.VERIFY_QUEUE || [];
  const queue = enabled() && access && items.length ? createQueueUI(el('verifyQueue'),items,prepare,startQueue,access) : null;
  // 自由検証の開始は入力検査を通した画面からのみ。公開 startScenario は組み込み専用。
  const free = enabled() && access?.freeLibrary ? createFreeUI(access,definitions,prepare,
    def=>startScenario(def,null,true)) : null;
  const boards = enabled() && access?.boardLibrary ? createBoardUI(access,
    raw=>startScenario(null,null,false,raw),free && ((raw,draft)=>{
      const {def,changed} = verifyBoard.convert(raw,prepare);
      if (changed && !confirm('保存時とカード定義が異なります。現在の定義で取り込みますか？')) return;
      free.importBoard(def,draft);
    })) : null;
  let savedBoard = null;
  let isFree = false;
  let task = null;
  function startQueue(item) { return startScenario(null,item); }
  async function startScenario(def,item = null,custom = false,raw = null) {
    if (!enabled() || !access?.allowed()) return false;
    if (!active && !visible('screenVerify')) return false;
    let plan;
    try {
      if (raw !== null) {
        const {data,state,changed} = verifyBoard.read(raw);
        if (changed && !confirm('カード定義が保存時と異なります。効果や結果が変わる場合があります。再開しますか？')) return false;
        def = {id:'board',title:data.title,checks:['保存地点から再開しました。対戦記録には残りません。']};
        plan = {state,warnings:changed?['保存時からカード定義が変更されています。']:[]};
      } else if (item) {
        requireValue(items.includes(item) && item.kind === 'scenario','未登録のキューです');
        validateQueueItem(item,items);
        def = item.scenario;
      } else if (!custom) {
        requireValue(definitions.includes(def) && definitions.filter(d=>d.id===def.id).length===1,'未登録または重複したIDです');
      }
      if (!plan) plan = prepare(def);
      if (custom) plan.state.verify.source = 'free';
      if (item) {
        plan.state.verify.queueId = item.id;
        def = {...def,title:item.title,checks:[...item.steps,item.expected]};
      }
    } catch (error) {
      if (active) toast(error.message);
      else el('verifyStatus').textContent = error.message;
      return false;
    }
    const request = ++epoch;
    if (active) toast('利用許可を再確認中…',1000);
    if (!await access.recheck() || request !== epoch || !enabled() || !access.allowed()) return false;
    if (!active && !visible('screenVerify')) return false;
    if (!active) {
      previous = {mode,battleCtx};
      for (const id of Object.keys(labels)) previous[id] = el(id).textContent;
    }
    resetBattle();
    savedBoard = raw;
    labels.btnNew = raw ? '保存地点からやり直す' : '最初からやり直す';
    task = item;
    isFree = custom;
    if (item) labels.btnBackHome2 = '一覧へ戻って結果を記録';
    else labels.btnBackHome2 = raw ? '保存した盤面へ戻る' : custom ? '自由検証へ戻る' : 'シナリオ一覧へ';
    active = def;
    mode = 'solo';
    battleCtx = {mode,myDeckId:'',oppDeckId:'',myVer:1,oppVer:1};
    S = plan.state;
    S.matchId = S.seriesId = 'verify-'+(custom ? 'free' : item ? 'queue-'+item.id : def.id)+'-'+Date.now();
    if (raw) {
      // seedRng(0) は 1 になるため、検査済みの現在値を直接戻す。
      _rngState = S.rngState;
    } else {
      seedRng(def.rngSeed);
      for (const key of ['you','cpu']) {
        shuffle(S[key].deck);
        S[key].deck.push(...plan.tops[key].reverse());
      }
    }
    catalogRefreshMaxHp(S);
    addLog('sys','検証モード：'+def.title);
    for (const item of def.checks) addLog('sys',item);
    for (const warning of plan.warnings) addLog('sys','注意：'+warning);
    addLog('sys','カタログ：'+CATALOG_SNAPSHOT.releaseId);
    snapshotBoard('verifyStart');
    document.body.classList.add('verifying');
    el('verifyBadge').classList.remove('hidden');
    for (const id of Object.keys(labels)) el(id).textContent = labels[id];
    menu();
    showScreen('screenBattle');
    renderAll();
    return true;
  }

  function restart() { return active && startScenario(active,task,isFree,savedBoard); }

  // 実機確認は明示的に記録する。開始・勝敗・自動テストではチェックしない。
  const completed = new Map();
  function progress() {
    return '実機確認済み '+completed.size+' / '+definitions.length+'件';
  }
  function copyChecks() {
    if (!access?.allowed() || !visible('screenVerify')) return;
    const lines = ['## シナリオ検証（人による実機確認）','',progress(),'',
      'カード定義 `'+CATALOG_SNAPSHOT.contentHash+'`', ''];
    for (const d of definitions) {
      const date = completed.get(d.id);
      lines.push('- ['+(date ? 'x' : ' ')+'] ' + d.title+' ('+d.id+') — '+(date || '未確認'));
    }
    copyPlainText(lines.join('\n'),'確認結果をMarkdownでコピーしました');
  }

  function checkControl(def,row,disabled) {
    const label = document.createElement('label');
    label.className = 'verifyCheck';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.disabled = disabled;
    input.setAttribute('aria-label',def.title+'の実機確認済み');
    const status = document.createElement('span');
    label.append(input,status);
    function paint(date) {
      if (date) completed.set(def.id,date);
      else completed.delete(def.id);
      input.checked = !!date;
      row.classList.toggle('checked',!!date);
      status.textContent = date ? '確認済み · '+new Date(date).toLocaleDateString('ja-JP') : '実機確認済みにする';
      el('verifyCount').textContent = progress();
    }
    paint(disabled ? null : access.checkedAt(def));
    input.onchange = () => {
      if (!access.allowed() || !visible('screenVerify')) {
        paint(completed.get(def.id));
        return;
      }
      const date = input.checked ? new Date().toISOString() : null;
      try {
        access.saveCheck(def,date);
        paint(date);
      } catch {
        paint(completed.get(def.id));
        toast('確認結果を保存できませんでした。ブラウザの保存設定をご確認ください。');
      }
    };
    return label;
  }

  function listScenarios() {
    if (!enabled() || !access?.allowed()) return;
    const container = el('verifyList');
    completed.clear();
    container.replaceChildren();
    for (const def of definitions) {
      const row = document.createElement('article');
      const title = document.createElement('h2');
      title.textContent = def.title;
      const description = document.createElement('p');
      description.textContent = def.checks.join(' ');
      const note = document.createElement('small');
      const button = document.createElement('button');
      button.className = 'btn primary';
      button.textContent = 'この場面から開始';
      try {
        note.textContent = prepare(def).warnings.join(' ／ ');
        button.onclick = () => startScenario(def);
      } catch (error) {
        note.textContent = error.message;
        button.disabled = true;
      }
      row.append(title,description,note,checkControl(def,row,button.disabled),button);
      container.append(row);
    }
    showScreen('screenVerify');
    boards?.open();
    free?.open();
    queue?.open();
  }

  function update() {
    const ok = !!access?.allowed();
    const status = access?.status;
    const checking = status === 'checking';
    el('verifyEntry').classList.toggle('hidden', !ok);
    const notice = el('verifyNotice');
    notice.classList.toggle('hidden', ok || !enabled());
    notice.textContent = !access ? 'この環境では検証モードを利用できません。'
      : checking ? '検証モードの利用可否を確認中…'
      : status === 'guest' ? '検証モードを使うにはログインしてください。'
      : 'このアカウントでは検証モードを利用できません。';
    el('verifyStatus').textContent = checking ? '利用許可を再確認中…' : '';
    boards?.permission(ok,checking);
    if (free) {
      el('verifyFree').inert = !ok;
      if (!checking && !ok) free.clear();
    }
    if (queue) {
      el('verifyQueue').inert = !ok || queue.busy;
      if (!checking && !ok) queue.clear();
    }
    el('verifyList').inert = !ok;
    el('verifyCopy').disabled = !ok;
    if (!checking && !ok && (active || visible('screenVerify'))) leave(true);
  }

  if (enabled()) {
    el('verifyEntry').onclick = listScenarios;
    el('verifyCopy').onclick = copyChecks;
    el('verifyHome').onclick = () => leave(true);
    el('verifyBadge').onclick = () => el('btnMenu').click();
    window.addEventListener('verify-access',update);
    update();
    // 効果の選択中にも、選択を確定せずにやり直せるようにする。
    const observer = new MutationObserver(() => {
      if (!active) return;
      for (const dialog of document.querySelectorAll('#catalogDlg[open],#pendingDlg[open],#exPicker[open],#picker[open]')) {
        if (dialog.querySelector('.verifyActions')) continue;
        const actions = document.createElement('div');
        actions.className = 'verifyActions';
        for (const [text,fn] of [['やり直す',restart],['一覧へ',() => leave()]]) {
          const button = document.createElement('button');
          button.className = 'btn small';
          button.textContent = text;
          button.onclick = fn;
          actions.append(button);
        }
        if (boards) {
          const note = document.createElement('small');
          note.textContent = '選択中は盤面を保存できません。';
          actions.append(note);
        }
        dialog.querySelector('.dlg-in').append(actions);
      }
    });
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
  }
  return {startScenario:def=>startScenario(def),startQueue,menu,restart,leave};
})();
window.startScenario = verification.startScenario;
