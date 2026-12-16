// 認証情報は cloud-sync 内に留める。画面には状態と再確認だけを公開する。
function createVerifyAccess(client, currentUser, notify) {
  let generation = 0;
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
      owner = null;
      publish(recovery ? 'denied' : id ? 'changed' : 'guest');
    }
    if (id && !recovery) {
      owner = id;
      check();
    }
  }

  return {
    changed,
    view: Object.freeze({
      get status() { return status; },
      allowed,
      recheck: () => allowed() ? check() : Promise.resolve(false)
    })
  };
}
