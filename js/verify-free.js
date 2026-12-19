// 入力と保存済みの定義に同じ上限を適用する。型・カード種別の検査は共通の prepare に任せる。
const FREE_BYTES = 64 * 1024;
const FREE_SLOTS = 30;
const FREE_CAPACITY = 512 * 1024;
const freeBytes = text => new TextEncoder().encode(text).length;

function parseFreeScenario(text) {
  if (typeof text !== 'string' || !text) throw Error('シナリオのJSONを入力してください。');
  if (text.length > FREE_BYTES || freeBytes(text) > FREE_BYTES) throw Error('入力は64 KiB以内にしてください。');
  let def;
  try { def = JSON.parse(text); }
  catch { throw Error('JSONを解析できません。引用符・カンマ・括弧を確認してください。'); }
  function inspect(value, depth) {
    if (depth > 10) throw Error('JSONの階層が深すぎます。');
    if (typeof value === 'string' && value.length > 500) throw Error('文字列は500文字以内にしてください。');
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value) && value.length > 600) throw Error('配列は600要素以内にしてください。');
    for (const [key,child] of Object.entries(value)) {
      if (key.length > 128 || ['__proto__','prototype','constructor'].includes(key))
        throw Error('使用できない項目名があります。');
      inspect(child,depth+1);
    }
  }
  inspect(def,0);
  if (!def || typeof def !== 'object' || Array.isArray(def)) throw Error('シナリオ定義を1件入力してください。');
  if (def.checks?.length > 20) throw Error('確認項目は20件以内にしてください。');
  return def;
}

// IDは保存のたびに発行。入力の id とブラウザ内の保存キーを分離する。
function createFreeLibrary(owner,valid) {
  return createVerifyLibrary('pokeka_verify_free_v1:'+owner+':',valid,parseFreeScenario);
}

// 保存枠と読み込み検査は形式別、利用者の照合・件数・容量の扱いは共通。
function createVerifyLibrary(prefix,valid,parse,board=false) {
  function check() {
    if (!valid()) throw Error('利用許可を確認できません。');
  }
  function key(id) {
    check();
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('保存したシナリオを選んでください。');
    return prefix+id;
  }
  function list() {
    check();
    const entries = [];
    let bytes = 0;
    for (let i=0;i<localStorage.length;i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(prefix)) continue;
      const text = localStorage.getItem(k);
      if (text === null) continue;
      bytes += freeBytes(text);
      let title;
      try {
        const def = parse(text);
        if (typeof def.title === 'string') title = def.title;
      } catch { /* 壊れた保存も選んで削除できる */ }
      entries.push({id:k.slice(prefix.length),title:title || (board?'読み込めない盤面':'読み込めない定義')});
    }
    return {entries,bytes};
  }
  function save(text) {
    const {entries,bytes} = list();
    if (entries.length >= FREE_SLOTS || bytes+freeBytes(text)>FREE_CAPACITY)
      throw Error(board?'保存上限です。不要な盤面を削除してください。':'保存上限です。不要なシナリオを削除してください。');
    const id = crypto.randomUUID();
    localStorage.setItem(key(id),text);
    return id;
  }
  return {list,save,read:id=>localStorage.getItem(key(id)),remove:id=>localStorage.removeItem(key(id))};
}

function freeQueueDraft(def,warnings,purpose,expected) {
  return {
    kind:'scenario',title:def.title,purpose:purpose.trim() || def.title,
    steps:def.checks,expected:expected.trim() || def.checks.join(' '),
    origin:{type:'free-mode',summary:purpose.trim() || def.title},
    warnings,scenario:{...def,id:'draft'}
  };
}

function createFreeUI(access,examples,prepare,start) {
  const el = id => document.getElementById(id);
  const root = el('verifyFree'), input = el('freeInput'), saved = el('freeSaved');
  const purpose = el('freePurpose'), expected = el('freeExpected'), output = el('freeOutput');
  let library;
  const report = (message,error=false) => {
    el('freeStatus').textContent = message;
    el('freeStatus').dataset.error = String(error);
  };
  function resetShare() {
    output.value = '';
    el('freeShare').hidden = true;
    report('');
  }
  function clear() {
    library = null;
    root.open = false;
    input.value = purpose.value = expected.value = '';
    saved.replaceChildren();
    el('freeUsage').textContent = '';
    resetShare();
  }
  function refresh(selected) {
    const {entries,bytes} = library.list();
    saved.replaceChildren(...entries.map(({title,id},i)=>new Option((i+1)+'　'+title,id)));
    if (selected) saved.value = selected;
    saved.disabled = el('freeLoad').disabled = el('freeDelete').disabled = !entries.length;
    el('freeUsage').textContent = entries.length+' / '+FREE_SLOTS+'件　'+Math.ceil(bytes/1024)+' / '+FREE_CAPACITY/1024+' KiB';
  }
  function failure(e) {
    report(e instanceof DOMException ? '端末の保存容量とブラウザの保存設定を確認してください。' : e.message,true);
  }
  function open() {
    clear();
    library = access.freeLibrary();
    if (!library) return;
    try { refresh(); } catch(e) { failure(e); }
  }
  function inspect(text, message) {
    const def = parseFreeScenario(text);
    const {warnings} = prepare(def);
    report([message,...warnings.map(w=>'注意　'+w)].join('\n'));
    return {def,warnings};
  }
  function load(text) {
    const {def} = inspect(text,'読み込みました。');
    if (input.value.trim() && !confirm('入力欄の内容を置き換えますか？')) {
      report('読み込みを中止しました。');
      return;
    }
    const formatted = JSON.stringify(def,null,2);
    input.value = freeBytes(formatted) <= FREE_BYTES ? formatted : text;
    purpose.value = expected.value = '';
  }
  function share(text,copy) {
    output.value = text;
    el('freeShare').hidden = false;
    output.focus();
    output.select();
    if (copy) copyPlainText(text,'JSONをコピーしました。');
  }
  function action(id,fn,recheck=true) {
    el(id).onclick = async () => {
      const session = library;
      if (!session || !access.allowed()) return;
      try {
        if (recheck && !await access.recheck()) return;
        if (library !== session || !access.allowed()) return;
        resetShare();
        await fn();
      } catch(e) { if (session===library && access.allowed()) failure(e); }
    };
  }
  examples.forEach((def,i)=>el('freeExample').add(new Option(def.title,String(i))));
  for (const field of [input,purpose,expected]) field.oninput = resetShare;
  action('freeFill',()=>load(JSON.stringify(examples[el('freeExample').selectedIndex])));
  action('freeCheck',()=>inspect(input.value,'開始できる定義です。'),false);
  action('freeStart',()=>{
    const {def} = inspect(input.value,'定義を確認しました。');
    return start(def);
  },false); // 共通の開始経路で許可を再確認
  action('freeSave',()=>{
    const {def,warnings} = inspect(input.value,'定義を確認しました。');
    const id = library.save(JSON.stringify(def));
    refresh(id);
    report(['このブラウザに保存しました。',...warnings].join('\n'));
  });
  action('freeLoad',()=>load(library.read(saved.value)));
  action('freeDelete',()=>{
    if (!confirm('選択した保存データを削除しますか？ 入力欄の内容は残ります。')) return;
    library.remove(saved.value);
    refresh();
    report('保存データを削除しました。');
  });
  action('freeCopy',()=>{
    const {def} = inspect(input.value,'共有前に個人情報がないか確認してください。');
    share(JSON.stringify(def),true);
  });
  function showDraft() {
    const {def,warnings} = inspect(input.value,'手順と期待結果、公開してよい内容かを確認してください。');
    share(JSON.stringify(freeQueueDraft(def,warnings,purpose.value,expected.value),null,2),false);
  }
  action('freeDraft',showDraft);
  function importBoard(def,draft) {
    if (!library || !access.allowed()) return;
    if ([input,purpose,expected,output].some(field=>field.value.trim()) &&
        !confirm('自由検証の入力・目的・期待結果・共有内容を置き換えますか？')) return;
    resetShare();
    purpose.value = expected.value = '';
    const pretty = JSON.stringify(def,null,2);
    input.value = freeBytes(pretty)<=FREE_BYTES ? pretty : JSON.stringify(def);
    root.open = true;
    if (draft) showDraft();
    else {
      inspect(input.value,'保存した盤面を取り込みました。山札順と乱数系列を維持しています。');
      root.scrollIntoView({block:'start'});
    }
  }
  el('freeShareCopy').onclick = ()=>{
    if (library && access.allowed() && output.value) share(output.value,true);
  };
  return {open,clear,importBoard};
}
