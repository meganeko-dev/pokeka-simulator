function validateQueueItem(item, items) {
  const text = v => typeof v === 'string' && v.trim().length > 0;
  const strings = v => Array.isArray(v) && v.length && v.every(text);
  if (!item || !text(item.id) || !/^[a-z0-9_-]+$/i.test(item.id) ||
      items.filter(i=>i?.id === item.id).length !== 1) throw Error('キューIDが不正または重複しています');
  if (item.schemaVersion !== 1 || !Number.isSafeInteger(item.checkVersion) || item.checkVersion < 1 ||
      ![item.title,item.purpose,item.expected,item.target,item.origin?.summary].every(text) ||
      !strings(item.steps) || !strings(item.related) || !['llm','free-mode','user-request'].includes(item.origin.type) ||
      (item.kind === 'scenario' ? !item.scenario : item.kind !== 'checklist' || 'scenario' in item))
    throw Error('キューの種別・版・必須項目を確認してください');
}

function createQueueUI(root, items, prepare, start, access) {
  function node(tag,text) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function button(label,fn) {
    const b = node('button',label);
    b.className = 'btn small';
    b.onclick = fn;
    return b;
  }
  let busy = false;
  function lock(value) {
    busy = value;
    root.inert = value || !access.allowed();
  }
  let store, tasks, errors, panel, output;
  const current = s => s && s === store && access.allowed();

  function share(text) {
    if (!current(store)) return;
    output.value = text;
    output.hidden = false;
    output.focus();
    output.select();
    copyPlainText(text,'コピーしました。共有前にメモの内容をご確認ください。');
  }
  function finish(item) {
    const s = store;
    if (!current(s)) return;
    const task = tasks?.find(t=>t.item === item);
    if (!task) return;
    const memo = node('textarea');
    memo.placeholder = '問題があれば実際の挙動を記入（個人情報・秘密情報は入力しない）';
    memo.maxLength = 2000;
    memo.setAttribute('aria-label','確認メモ');
    const message = node('p');
    message.role = 'alert';
    async function record(status) {
      if (!current(s) || busy) return;
      lock(true);
      try {
        if (await s.save(item,task.hash,status,memo.value) && current(s)) render();
      } catch(e) {
        message.textContent = e.message;
      } finally { if (s===store) lock(false); }
    }
    panel.replaceChildren(node('strong',item.title),node('p','期待結果　'+item.expected),memo,message,
      button('問題なし',()=>record('ok')),button('問題あり',()=>record('ng')),
      button('記録せず終了',()=>panel.replaceChildren()));
    panel.scrollIntoView({block:'nearest'});
  }
  function render() {
    const s = store;
    if (!current(s)) return;
    const totals = {pending:0,ng:0,ok:0,unknown:0};
    const list = node('div'), done = node('details');
    const summary = node('summary');
    done.append(summary);
    const lines = [];
    const order = t => s.status(t.item,t.hash)==='pending' ? 0 : 1;
    for (const {item,hash,info} of tasks.slice().sort((a,b)=>order(a)-order(b))) {
      const status = s.status(item,hash);
      totals[status]++;
      const row = node('article');
      (status==='ok'?done:list).append(row);
      const title = s.labels[status]+' ｜ '+item.title+' ('+item.id+')';
      row.append(node('strong',title),node('p',item.purpose));
      const steps = node('ol');
      item.steps.forEach(step=>steps.append(node('li',step)));
      row.append(steps,node('p','期待結果　'+item.expected));
      if (info.length) row.append(node('small',info.join(' ／ ')));
      if (item.kind==='scenario') row.append(button('キューから開始',()=>start(item)));
      else row.append(button('確認結果を記録',()=>finish(item)));
      row.append(button('手順をコピー',()=>share([title,...item.steps,item.expected].join('\n'))));
      lines.push('',title,'版 '+item.checkVersion+' ／ 定義 '+hash,'関連 '+item.related.join('、'));
      const history = node('details');
      const rows = s.history(item);
      history.append(node('summary','実行履歴（'+rows.length+'件）'));
      for (const r of rows) {
        const line = (hash===r.definition_hash?'':'旧定義 ｜ ')+s.describe(r);
        history.append(node('p',line));
        lines.push('- '+line);
      }
      if (rows.length) row.append(history);
    }
    const counts = Object.keys(totals).map(k=>s.labels[k]+' '+totals[k]+'件').join(' ／ ');
    summary.textContent = '完了した項目（'+totals.ok+'件）';
    panel = node('div');
    output = node('textarea');
    output.hidden = output.readOnly = true;
    output.rows = 7;
    output.setAttribute('aria-label','共有用テキスト（手動コピー可）');
    const actions = node('div');
    actions.append(button('再送・再取得',async()=>{
      if (!current(s)) return;
      lock(true);
      try {
        await s.retry();
        if (current(s)) render();
      } finally { if (s===store) lock(false); }
    }));
    actions.append(button('キュー結果をコピー',()=>share(['## キュー実機確認',counts,s.notice,...lines].join('\n'))));
    root.replaceChildren(node('h2','実機確認キュー'),node('strong',counts),
      node('p','判定とメモは本人用の結果表に同期します。対戦履歴には入りません。'),
      node('p',s.notice),actions,output,panel,...errors.map(e=>node('p',e)),list,done);
  }
  async function open() {
    const s = store = access.queueResults();
    if (!s) return;
    root.replaceChildren(node('p','キューを確認中…'));
    await s.refresh();
    if (s!==store) return;
    const valid = [], invalid = [];
    for (const item of items) {
      try {
        validateQueueItem(item,items);
        const info = item.kind === 'scenario' ? prepare(item.scenario).warnings : [];
        valid.push({item,info,hash:await queueHash(item,CATALOG_SNAPSHOT.contentHash)});
      } catch(e) {
        invalid.push((item?.id || '項目')+'　'+e.message);
      }
    }
    if (s!==store) return;
    tasks = valid;
    errors = invalid;
    if (current(s)) render();
    else if (access.status==='checking') {
      const resume = () => {
        if (access.status==='checking') return;
        window.removeEventListener('verify-access',resume);
        if (current(s)) render();
      };
      window.addEventListener('verify-access',resume);
    }
  }
  function clear() {
    busy = false;
    store = panel = output = null;
    root.replaceChildren();
  }
  return {open,clear,finish,get busy(){return busy;}};
}
