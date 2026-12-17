// キーの順を固定し、盤面構築時と同じ既定値を補う。山札・手順などの配列順は保持。
async function queueHash(item, catalog) {
  function canonical(v) {
    if (Array.isArray(v)) return v.map(canonical);
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
  }
  function side(s) {
    const poke = p => ({
      enteredTurnOffset:Math.min(1,s.ownTurns-1), dmg:0, abilityUsed:false,
      energies:[], tool:null, evo:[], conditions:[], ...(typeof p==='string'?{name:p}:p)
    });
    return {...s,active:poke(s.active),bench:s.bench.map(poke),
      prizes:s.prizes ?? Array(6).fill('基本草エネルギー'),
      flags:{attachedTurn:false,supporterUsed:false,stadiumUsed:false,...s.flags}};
  }
  const {schemaVersion,kind,target,scenario:s,steps,expected,checkVersion} = item;
  const scenario = s ? {stadium:null,stadiumOwner:null,...s,you:side(s.you),cpu:side(s.cpu)} : null;
  const data = canonical({schemaVersion,kind,target,scenario,steps,expected,catalog,checkVersion});
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(data)));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

// 利用者ごとに独立。1回の実行につき1キーとし、別タブや再実行で上書きしない。
function createQueueResults(owner, valid, authorize) {
  const [stage,commit] = (document.querySelector('meta[name=verify-build]')?.content || 'unknown unknown').split(' ');
  const environment = stage + ':' + location.origin;
  const prefix = 'pokeka_queue_v1:'+environment+':'+owner+':';
  const rows = new Map();
  let warning = '';
  const labels = {ok:'問題なし',ng:'問題あり',pending:'未実行',unknown:'取得失敗'};
  function history(item) {
    return Array.from(rows.values()).filter(r=>r.item_id===item.id)
      .sort((a,b)=>b.executed_at.localeCompare(a.executed_at) || b.execution_id.localeCompare(a.execution_id));
  }
  function status(item,hash) {
    return history(item).find(r=>r.definition_hash===hash)?.status ?? 'pending';
  }
  function restore() {
    try {
      for (let i=0;i<localStorage.length;i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
          const r = JSON.parse(localStorage.getItem(key));
          if (r.user_id!==owner || r.environment!==environment || key!==prefix+r.execution_id ||
              !/^[a-f0-9-]{36}$/.test(r.execution_id) || !/^[a-f0-9]{64}$/.test(r.definition_hash) ||
              !['ok','ng'].includes(r.status) || typeof r.result_note!=='string' ||
              (r.status==='ng' && !r.result_note.trim()) || new Date(r.executed_at).toISOString()!==r.executed_at)
            throw Error();
          rows.set(r.execution_id,r);
        } catch { warning = '破損した退避結果を読み込めませんでした。'; }
      }
    } catch { warning = 'このブラウザでは退避結果を取得できません。'; }
  }
  async function save(item,hash,status,note) {
    if (!['ok','ng'].includes(status) || (status==='ng' && !note.trim())) throw Error('問題の内容を入力してください。');
    if (!valid() || !await authorize() || !valid()) return false;
    const last = history(item)[0];
    const r = {
      execution_id:crypto.randomUUID(), user_id:owner, environment, item_id:item.id,
      definition_hash:hash, check_version:item.checkVersion, status, result_note:note.trim(),
      executed_at:new Date(Math.max(Date.now(),last ? Date.parse(last.executed_at)+1 : 0)).toISOString(),
      app_commit:commit, catalog_hash:CATALOG_SNAPSHOT.contentHash
    };
    rows.set(r.execution_id,r);
    try { localStorage.setItem(prefix+r.execution_id,JSON.stringify(r)); }
    catch { warning = '端末に保存できません。未送信結果は画面を閉じる前にコピーしてください。'; }
    return true;
  }
  function describe(r) {
    return [r.executed_at,labels[r.status],'未送信','版 '+r.check_version,'定義 '+r.definition_hash,
      '環境 '+stage,'アプリ '+r.app_commit,'カード '+r.catalog_hash,'メモ '+JSON.stringify(r.result_note)].join(' ／ ');
  }
  restore();
  return {history,status,labels,save,describe,get notice(){return warning;}};
}
