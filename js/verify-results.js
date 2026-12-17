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
function createQueueResults(owner, valid, authorize, table, generation) {
  const [stage,commit] = (document.querySelector('meta[name=verify-build]')?.content || 'unknown unknown').split(' ');
  const environment = stage + ':' + location.origin;
  const prefix = 'pokeka_queue_v1:'+environment+':'+owner+':';
  const rows = new Map();
  let warning = '', readFailed = false, sendFailed = false;
  const unsent = new Set();
  let localFailed = false;
  const labels = {ok:'問題なし',ng:'問題あり',pending:'未実行',unknown:'取得失敗'};
  function history(item) {
    return Array.from(rows.values()).filter(r=>r.item_id===item.id)
      .sort((a,b)=>b.executed_at.localeCompare(a.executed_at) || b.execution_id.localeCompare(a.execution_id));
  }
  function status(item,hash) {
    return history(item).find(r=>r.definition_hash===hash)?.status ?? (readFailed || localFailed ? 'unknown' : 'pending');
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
          unsent.add(r.execution_id);
        } catch { localFailed = true; warning = '破損した退避結果を読み込めませんでした。'; }
      }
    } catch { localFailed = true; warning = 'このブラウザでは退避結果を取得できません。'; }
  }
  async function save(item,hash,status,note) {
    if (!['ok','ng'].includes(status) || (status==='ng' && !note.trim())) throw Error('問題の内容を入力してください。');
    if ((owner.length >= 8 && note.includes(owner)) || /[\w.+-]+@[\w.-]+|bearer\s+|eyJ[\w-]+\.|sb_(secret|publishable)_/i.test(note))
      throw Error('メモから個人情報・認証情報を除いてください。');
    if (!valid() || !await authorize() || !valid()) return false;
    const last = history(item)[0];
    const r = {
      execution_id:crypto.randomUUID(), user_id:owner, environment, item_id:item.id,
      definition_hash:hash, check_version:item.checkVersion, status, result_note:note.trim(),
      executed_at:new Date(Math.max(Date.now(),last ? Date.parse(last.executed_at)+1 : 0)).toISOString(),
      app_commit:commit, catalog_hash:CATALOG_SNAPSHOT.contentHash
    };
    rows.set(r.execution_id,r);
    unsent.add(r.execution_id);
    try { localStorage.setItem(prefix+r.execution_id,JSON.stringify(r)); }
    catch { warning = '端末に保存できません。未送信結果は画面を閉じる前にコピーしてください。'; }
    if (table) await send(r);
    return valid();
  }

  // 応答喪失後は同じ実行IDを照合。端末側を消すのは内容の一致まで確認した場合だけ。
  function acknowledge(row) {
    const id = row.execution_id;
    const normalized = {...row,executed_at:new Date(row.executed_at).toISOString()};
    if (row.user_id !== owner || row.environment !== environment) throw Error();
    if (unsent.has(id)) {
      const local = rows.get(id);
      if (Object.keys(local).some(k=>normalized[k]!==local[k])) throw Error();
      unsent.delete(id);
      try { localStorage.removeItem(prefix+id); }
      catch { warning = '同期済みの退避データを端末から削除できません。'; }
    }
    rows.set(id,normalized);
  }
  async function request(query) {
    let timer;
    try {
      const timeout = new Promise((_,reject)=>{ timer = setTimeout(()=>reject(Error()),10000); });
      const result = await Promise.race([query,timeout]);
      if (!result || result.error) throw result?.error || Error();
      return result.data;
    } finally { clearTimeout(timer); }
  }
  const own = () => table().select('*').eq('user_id',owner).eq('environment',environment);
  async function handleDenied(error) {
    if (valid() && ['42501','PGRST301','PGRST303'].includes(error?.code)) await authorize();
  }
  async function refresh() {
    if (!valid()) return;
    const ticket = generation();
    let cursor;
    readFailed = true;
    try {
      while (valid() && ticket===generation()) {
        let q = own().order('execution_id').limit(200);
        if (cursor) q = q.gt('execution_id',cursor);
        const data = await request(q);
        if (!valid() || ticket!==generation()) return;
        if (!data.length) { readFailed = false; break; }
        for (const r of data) acknowledge(r);
        if (cursor && data.at(-1).execution_id<=cursor) throw Error();
        cursor = data.at(-1).execution_id;
      }
    } catch(e) {
      if (ticket===generation()) await handleDenied(e);
    }
  }
  async function send(row) {
    const ticket = generation();
    const current = () => valid() && ticket===generation();
    try {
      try {
        await request(table().insert(row));
        if (current()) acknowledge(row);
      } catch(e) {
        if (e.code!=='23505' || !current()) throw e;
        const existing = await request(own().eq('execution_id',row.execution_id).single());
        if (current()) acknowledge(existing);
      }
    } catch(e) {
      if (current()) {
        sendFailed = true;
        await handleDenied(e);
      }
    }
  }
  async function retry() {
    sendFailed = false;
    for (const id of Array.from(unsent)) {
      if (!valid() || !await authorize() || !valid()) return;
      await send(rows.get(id));
      if (sendFailed) break;
    }
    if (valid()) await refresh();
  }
  function describe(r) {
    return [r.executed_at,labels[r.status],unsent.has(r.execution_id)?'未送信':'同期済み','版 '+r.check_version,'定義 '+r.definition_hash,
      '環境 '+stage,'アプリ '+r.app_commit,'カード '+r.catalog_hash,'メモ '+JSON.stringify(r.result_note)].join(' ／ ');
  }
  restore();
  return {history,status,labels,save,describe,refresh,retry,
    get notice(){
      return [warning,readFailed?'取得失敗。表示中の履歴は一部の可能性があります。':'',
        sendFailed && unsent.size?'送信失敗。再送してください。':'',
        '未送信 '+unsent.size+'件'].filter(Boolean).join(' ');
    }
  };
}
