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
  function render() {
    root.replaceChildren(node('h2','実機確認キュー'));
    for (const item of items) {
      const row = node('article');
      root.append(row);
      try {
        validateQueueItem(item,items);
        const info = item.kind === 'scenario' ? prepare(item.scenario).warnings : [];
        row.append(node('strong',item.title),node('p',item.purpose));
        const steps = node('ol');
        item.steps.forEach(step=>steps.append(node('li',step)));
        row.append(steps,node('p','期待結果　'+item.expected));
        if (info.length) row.append(node('small',info.join(' ／ ')));
        if (item.kind === 'scenario') row.append(button('キューから開始',()=>start(item)));
      } catch (e) {
        row.append(node('p',(item?.id || '項目')+'　'+e.message));
      }
    }
  }
  return {open:render, clear:()=>root.replaceChildren()};
}
