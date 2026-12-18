// 認証情報は cloud-sync 内に留める。画面には状態と再確認だけを公開する。
function createVerifyAccess(client, currentUser, notify) {
  let generation = 0;
  let sessionGeneration = 0;
  let owner = null;
  let status = 'checking';
  const enabled = () => new URLSearchParams(location.search).get('verify') === '1';
  const allowed = () => enabled() && status === 'allowed' && owner && owner === currentUser();

  function publish(value) {
    status = value;
    notify();
  }

  async function check() {
    const id = owner;
    const ticket = ++generation;
    if (!enabled() || !id || id !== currentUser()) {
      publish('denied');
      return false;
    }
    publish('checking');
    let timer;
    let ok = false;
    try {
      // Auth のイベント処理内で Supabase の問い合わせを待たない。
      const query = Promise.resolve().then(() => client.from('verify_allowed_users')
        .select('user_id').eq('user_id', id).maybeSingle());
      const result = await Promise.race([query, new Promise(resolve => {
        timer = setTimeout(() => resolve(null), 8000);
      })]);
      ok = !!result && !result.error && result.data?.user_id === id;
    } catch (_) {
      // 未作成・通信エラーを含め、許可を確認できない場合は拒否する。
    } finally {
      clearTimeout(timer);
    }
    if (ticket !== generation) return false;
    ok = ok && enabled() && id === currentUser() && id === owner;
    publish(ok ? 'allowed' : 'denied');
    return ok;
  }

  function changed(recovery) {
    const id = currentUser();
    if (owner !== id || recovery || !id) {
      ++generation;
      ++sessionGeneration;
      owner = null;
      publish(recovery ? 'denied' : id ? 'changed' : 'guest');
    }
    if (id && !recovery) {
      owner = id;
      check();
    }
  }

  // 同一ブラウザ内で本人ごとに分離。ユーザー識別子は一覧やコピーに渡さない。
  const checkKey = def => 'pokeka_verify_checks_v1:'+owner+':'+def.id;
  const revision = def => JSON.stringify([CATALOG_SNAPSHOT.contentHash,def]);
  function checkedAt(def) {
    if (!allowed()) return null;
    try {
      const saved = JSON.parse(localStorage.getItem(checkKey(def)));
      if (saved?.revision === revision(def) && typeof saved.date === 'string' &&
          new Date(saved.date).toISOString() === saved.date) return saved.date;
    } catch (_) { /* 未保存・破損・読み取り不可は未確認 */ }
    return null;
  }
  function saveCheck(def,date) {
    if (!allowed()) throw new Error('検証モードの利用許可がありません');
    if (date === null) localStorage.removeItem(checkKey(def));
    else localStorage.setItem(checkKey(def),JSON.stringify({revision:revision(def),date}));
  }

  return {
    changed,
    view: Object.freeze({
      get status() { return status; },
      allowed,
      checkedAt, saveCheck,
      boardLibrary() {
        if (!allowed()) return null;
        const user = owner, session = sessionGeneration;
        return createVerifyLibrary('pokeka_verify_board_v1:'+user+':',
          ()=>session === sessionGeneration && user === owner && allowed(),boardSummary,true);
      },
      freeLibrary() {
        if (!allowed()) return null;
        const user = owner, session = sessionGeneration;
        return createFreeLibrary(user,()=>session === sessionGeneration && user === owner && allowed());
      },
      queueResults() {
        if (!allowed()) return null;
        const user = owner, session = sessionGeneration;
        const valid = () => session === sessionGeneration && user === owner && allowed();
        return createQueueResults(user,valid,async()=>valid() && await check() && valid(),
          ()=>client.from('verify_queue_results'),()=>generation);
      },
      recheck: () => allowed() ? check() : Promise.resolve(false)
    })
  };
}
