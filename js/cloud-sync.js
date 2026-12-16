/* ============================================================
 * ポケカ 1人回しシミュレーター: クラウド連携（Supabase）
 * - 追加型モジュール。アプリ本体（index.html のインラインスクリプト）は
 *   一切書き換えず、グローバルの pushHistoryRecord をラップして
 *   ログイン中だけ対戦ログを Supabase の matches テーブルへ送る。
 * - デッキ情報もログイン中に Supabase の decks テーブルと同期する
 *   （ログイン時に取得マージ、作成・編集・削除時に反映。競合は後勝ち、
 *   バージョン履歴は和集合で保持する）。
 * - ログインUIはTOP画面（デッキ選択）から切り離し、専用の
 *   ログイン画面（#screenLogin）として注入する。TOPにはログイン
 *   状態の表示と導線（ログイン／クラウド履歴／ログアウト）だけを置く。
 * - js/config.js の window.POKEKA_SUPABASE が空なら何もしない
 *   （従来どおりローカル動作）。
 * - クラウド送信が失敗してもローカル保存・対戦進行は止めない。
 * ============================================================ */
(function () {
  'use strict';

  var cfg = window.POKEKA_SUPABASE || {};
  if (!cfg.url || !cfg.anonKey) return;               // 未設定: ローカル動作のみ
  if (!window.supabase || !window.supabase.createClient) return;

  /* 認証リダイレクト（Googleログイン／メール確認／パスワード再設定）で
   * 戻ってきたURLのパラメータは、supabase-js がハッシュを処理して
   * 消す前に捕まえておく。 */
  function parseParams(s) {
    var out = {};
    try {
      new URLSearchParams((s || '').replace(/^[#?]/, '')).forEach(function (v, k) { out[k] = v; });
    } catch (e) { /* 無視 */ }
    return out;
  }
  var returnParams = parseParams(window.location.hash || '');
  var queryParams = parseParams(window.location.search || '');
  var authReturnError = returnParams.error_description || returnParams.error ||
    queryParams.error_description || queryParams.error || '';
  var authReturnType = returnParams.type || queryParams.type || '';
  var isOAuthReturn = !!(returnParams.access_token || queryParams.code);
  // パスワード再設定リンク（#...&type=recovery）で戻ってきた状態。
  // supabase-js がハッシュを処理してセッションを張り、PASSWORD_RECOVERY
  // イベントも発火する。どちらでもログイン画面の再設定欄を出す。
  var passwordRecovery = authReturnType === 'recovery';

  var client = window.supabase.createClient(cfg.url, cfg.anonKey);
  var session = null;
  var authRevision = 0;
  var verifyAccess = null;
  if (queryParams.verify === '1' && typeof createVerifyAccess === 'function') {
    verifyAccess = createVerifyAccess(client,
      function () { return !passwordRecovery && session && session.user && session.user.id; },
      function () { window.dispatchEvent(new CustomEvent('verify-access')); });
    window.POKEKA_VERIFY_ACCESS = verifyAccess.view;
  }
  function setSession(value) {
    authRevision++;
    session = value;
    if (verifyAccess) verifyAccess.changed(passwordRecovery);
  }
  var lastSyncMsg = '';
  var loginNotice = '';       // TOPの状態欄に添える一時的なお知らせ
  var loginOpen = false;
  var deckSyncMsg = '';       // デッキ同期の状態（TOPの状態バーに表示）

  /* ---------------- ユーティリティ ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function copyText(txt, done) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        done(ok);
      } catch (e) { done(false); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { done(true); }, fallback);
    } else { fallback(); }
  }
  function redirectUrl() {
    return window.location.origin + window.location.pathname;
  }
  function cleanAuthUrl() {
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) { /* 無視 */ }
  }

  var home = document.getElementById('screenHome');
  if (!home) return;

  /* ---------------- TOP画面: 状態表示と導線のみ ---------------- */
  var bar = document.createElement('div');
  bar.id = 'cloudBar';
  bar.className = 'panelbox';
  bar.style.cssText = 'margin-top:14px;padding:10px 14px;display:flex;align-items:center;gap:8px;flex-wrap:wrap';
  bar.innerHTML =
    '<span id="cloudTopStatus" style="font-size:13px;font-weight:700">クラウド連携：状態を確認中…</span>' +
    '<span id="cloudTopSync" style="font-size:12.5px;color:var(--muted)"></span>' +
    '<span style="flex:1"></span>' +
    '<button class="btn primary" id="cloudTopLoginBtn" type="button" style="min-height:44px">ログイン</button>' +
    '<button class="btn primary hidden" id="cloudTopHistoryBtn" type="button" style="min-height:44px">クラウド履歴</button>' +
    '<button class="btn hidden" id="cloudTopLogoutBtn" type="button" style="min-height:44px">ログアウト</button>';
  var hero = home.querySelector('.home-hero');
  if (hero && hero.nextSibling) home.insertBefore(bar, hero.nextSibling);
  else home.appendChild(bar);

  /* ---------------- 専用ログイン画面 ---------------- */
  var inputStyle = 'width:100%;box-sizing:border-box;min-height:46px;padding:9px 11px;border-radius:10px;' +
    'border:1px solid var(--line);background:var(--panel,#fff);color:inherit;font-size:15px';
  var googleG =
    '<svg width="19" height="19" viewBox="0 0 48 48" aria-hidden="true" style="flex:none">' +
    '<path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/>' +
    '<path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>' +
    '<path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>' +
    '<path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>';

  var loginScreen = document.createElement('div');
  loginScreen.id = 'screenLogin';
  loginScreen.className = 'screen hidden';
  loginScreen.innerHTML =
    '<div class="screen-head">' +
      '<button class="btn small" id="cloudBackBtn" type="button">← デッキ一覧へ</button>' +
      '<h2 class="rounded">ログイン</h2>' +
    '</div>' +
    '<div class="panelbox" style="max-width:520px;margin:0 auto">' +
      '<p style="margin:0 0 6px;font-size:13.5px">ログインすると、デッキ情報がクラウドと同期され、対戦終了時にログも自動でクラウドに保存されます。別の端末で同じアカウントにログインすれば、同じデッキ一覧とクラウド履歴が見られます。未ログインでも対戦とこの端末への保存は今までどおり使えます。</p>' +
      '<p id="cloudStatus" role="status" style="margin:0 0 12px;font-size:13px;font-weight:700;color:var(--accent)"></p>' +

      '<div id="cloudLoggedOut">' +
        '<button class="btn" id="cloudGoogleBtn" type="button" ' +
          'style="width:100%;min-height:48px;display:flex;align-items:center;justify-content:center;gap:10px;font-size:15px">' +
          googleG + '<span>Googleでログイン</span></button>' +
        '<div style="display:flex;align-items:center;gap:10px;margin:16px 0">' +
          '<span style="flex:1;border-top:1px solid var(--line)"></span>' +
          '<span style="font-size:12px;color:var(--muted)">またはメールアドレスで</span>' +
          '<span style="flex:1;border-top:1px solid var(--line)"></span>' +
        '</div>' +
        '<form id="cloudLoginForm">' +
          '<div class="field-row">' +
            '<label for="cloudEmail">メールアドレス</label>' +
            '<input type="email" id="cloudEmail" placeholder="メールアドレス" autocomplete="email" style="' + inputStyle + '">' +
          '</div>' +
          '<div class="field-row">' +
            '<label for="cloudPassword">パスワード</label>' +
            '<input type="password" id="cloudPassword" placeholder="パスワード" autocomplete="current-password" style="' + inputStyle + '">' +
          '</div>' +
          '<button class="btn primary" id="cloudLoginBtn" type="submit" style="width:100%;min-height:48px;font-size:15px">ログイン</button>' +
        '</form>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
          '<button class="btn" id="cloudSignupBtn" type="button" style="flex:1;min-height:44px">新規登録</button>' +
          '<button class="btn" id="cloudResetBtn" type="button" style="flex:1;min-height:44px">パスワードを忘れた場合</button>' +
        '</div>' +
        '<p style="margin:10px 0 0;font-size:12.5px;color:var(--muted)">新規登録はメール確認が必要です（Supabase 側の設定に従います）。パスワードを忘れた場合は、メールアドレスを入力して「パスワードを忘れた場合」を押すと再設定メールが届きます。</p>' +
      '</div>' +

      '<div id="cloudRecovery" class="hidden">' +
        '<p style="margin:0 0 10px;font-size:13.5px">パスワード再設定リンクから戻りました。新しいパスワードを入力してください。</p>' +
        '<div class="field-row">' +
          '<label for="cloudNewPassword">新しいパスワード</label>' +
          '<input type="password" id="cloudNewPassword" placeholder="新しいパスワード" autocomplete="new-password" style="' + inputStyle + '">' +
        '</div>' +
        '<button class="btn primary" id="cloudSetPasswordBtn" type="button" style="width:100%;min-height:48px;font-size:15px">パスワードを設定する</button>' +
        '<p style="margin:10px 0 0;font-size:12.5px;color:var(--muted)">パスワードの長さ等の要件は Supabase 側の設定に従います（既定では6文字以上）。</p>' +
      '</div>' +

      '<div id="cloudLoggedIn" class="hidden">' +
        '<p id="cloudLoggedInNote" style="margin:0 0 12px;font-size:13.5px"></p>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
          '<button class="btn primary" id="cloudHistoryBtn" type="button" style="flex:1;min-height:44px">クラウド履歴</button>' +
          '<button class="btn" id="cloudLogoutBtn" type="button" style="flex:1;min-height:44px">ログアウト</button>' +
        '</div>' +
        '<button class="btn" id="cloudToHomeBtn" type="button" style="width:100%;min-height:44px;margin-top:10px">デッキ一覧へ戻る</button>' +
      '</div>' +
    '</div>';
  if (home.parentNode) home.parentNode.insertBefore(loginScreen, home.nextSibling);
  else document.body.appendChild(loginScreen);

  var topStatusEl = document.getElementById('cloudTopStatus');
  var topSyncEl = document.getElementById('cloudTopSync');
  var topLoginBtn = document.getElementById('cloudTopLoginBtn');
  var topHistoryBtn = document.getElementById('cloudTopHistoryBtn');
  var topLogoutBtn = document.getElementById('cloudTopLogoutBtn');
  var statusEl = document.getElementById('cloudStatus');
  var loggedOutEl = document.getElementById('cloudLoggedOut');
  var loggedInEl = document.getElementById('cloudLoggedIn');
  var loggedInNoteEl = document.getElementById('cloudLoggedInNote');
  var recoveryEl = document.getElementById('cloudRecovery');

  function setAuthMsg(text) { statusEl.textContent = text || ''; }

  /* ---------------- 画面遷移 ----------------
   * 本体の showScreen はログイン画面を知らないため、ラップして
   * 本体側の画面遷移ではログイン画面を必ず閉じる。 */
  if (typeof window.showScreen === 'function') {
    var origShowScreen = window.showScreen;
    window.showScreen = function (id) {
      loginScreen.classList.add('hidden');
      loginOpen = false;
      return origShowScreen.apply(this, arguments);
    };
  }
  function openLoginScreen() {
    document.querySelectorAll('.screen').forEach(function (el) { el.classList.add('hidden'); });
    loginScreen.classList.remove('hidden');
    loginOpen = true;
    document.body.classList.remove('in-battle');
    if (window.scrollTo) window.scrollTo(0, 0);
    var emailEl = document.getElementById('cloudEmail');
    if (emailEl && !passwordRecovery && !(session && session.user)) {
      try { emailEl.focus({ preventScroll: true }); } catch (e) { /* 無視 */ }
    }
  }
  function closeLoginScreen() {
    if (typeof window.showScreen === 'function') window.showScreen('screenHome');
    else { loginScreen.classList.add('hidden'); home.classList.remove('hidden'); loginOpen = false; }
  }
  topLoginBtn.addEventListener('click', function () { setAuthMsg(''); openLoginScreen(); });
  document.getElementById('cloudBackBtn').addEventListener('click', closeLoginScreen);
  document.getElementById('cloudToHomeBtn').addEventListener('click', closeLoginScreen);

  /* ---------------- 状態表示 ---------------- */
  function renderAuth() {
    var user = session && session.user;
    if (passwordRecovery) {
      topStatusEl.textContent = 'クラウド連携：パスワード再設定中';
      topSyncEl.textContent = '';
      topLoginBtn.classList.remove('hidden');
      topHistoryBtn.classList.add('hidden');
      topLogoutBtn.classList.add('hidden');
      loggedOutEl.classList.add('hidden');
      loggedInEl.classList.add('hidden');
      recoveryEl.classList.remove('hidden');
      return;
    }
    recoveryEl.classList.add('hidden');
    if (user) {
      topStatusEl.textContent = 'ログイン中：' + (user.email || user.id);
      topSyncEl.textContent = [deckSyncMsg, loginNotice || lastSyncMsg].filter(Boolean).join(' ') ||
        'デッキはクラウドと同期され、対戦ログもクラウドに保存されます。';
      topLoginBtn.classList.add('hidden');
      topHistoryBtn.classList.remove('hidden');
      topLogoutBtn.classList.remove('hidden');
      loggedOutEl.classList.add('hidden');
      loggedInEl.classList.remove('hidden');
      loggedInNoteEl.textContent = 'ログイン中：' + (user.email || user.id) +
        '。デッキはクラウドと同期され、対戦ログもクラウドに保存されます。' +
        (deckSyncMsg ? ' ' + deckSyncMsg : '');
    } else {
      topStatusEl.textContent = '未ログイン（デッキと対戦ログはこの端末にのみ保存されます）';
      topSyncEl.textContent = loginNotice || '';
      topLoginBtn.classList.remove('hidden');
      topHistoryBtn.classList.add('hidden');
      topLogoutBtn.classList.add('hidden');
      loggedOutEl.classList.remove('hidden');
      loggedInEl.classList.add('hidden');
    }
  }

  /* ---------------- 認証 ---------------- */
  var authButtons = ['cloudLoginBtn', 'cloudSignupBtn', 'cloudGoogleBtn', 'cloudResetBtn', 'cloudSetPasswordBtn']
    .map(function (id) { return document.getElementById(id); });
  function setBusy(busy) {
    authButtons.forEach(function (b) { if (b) b.disabled = !!busy; });
  }
  function creds() {
    return {
      email: (document.getElementById('cloudEmail').value || '').trim(),
      password: document.getElementById('cloudPassword').value || ''
    };
  }
  function onLoggedIn(notice) {
    loginNotice = notice || 'ログインしました。';
    renderAuth();
    closeLoginScreen();
    maybeSyncDecks();
  }
  function providerHint(message) {
    if (/provider.*not enabled|unsupported provider|provider is not enabled/i.test(message || '')) {
      return '（Supabase ダッシュボードの Authentication → Providers で Google を有効化し、クライアントID／シークレットを登録してください）';
    }
    return '';
  }

  document.getElementById('cloudLoginForm').addEventListener('submit', function (e) {
    if (e && e.preventDefault) e.preventDefault();
    var c = creds();
    if (!c.email || !c.password) { setAuthMsg('メールアドレスとパスワードを入力してください。'); return; }
    setBusy(true);
    setAuthMsg('ログイン中…');
    var revision = authRevision;
    client.auth.signInWithPassword(c).then(function (res) {
      setBusy(false);
      if (res.error) { setAuthMsg('ログイン失敗：' + res.error.message); return; }
      if (revision === authRevision) setSession(res.data.session);
      else if (!session || session.user.id !== res.data.session.user.id) return;
      onLoggedIn('ログインしました。');
    }, function (err) {
      setBusy(false);
      setAuthMsg('ログイン失敗：' + (err && err.message ? err.message : 'network error'));
    });
  });
  document.getElementById('cloudSignupBtn').addEventListener('click', function () {
    var c = creds();
    if (!c.email || !c.password) { setAuthMsg('メールアドレスとパスワードを入力してください。'); return; }
    setBusy(true);
    setAuthMsg('登録中…');
    var revision = authRevision;
    client.auth.signUp({
      email: c.email,
      password: c.password,
      options: { emailRedirectTo: redirectUrl() }
    }).then(function (res) {
      setBusy(false);
      if (res.error) { setAuthMsg('登録失敗：' + res.error.message); return; }
      if (res.data.session) {
        if (revision === authRevision) setSession(res.data.session);
        else if (!session || session.user.id !== res.data.session.user.id) return;
        onLoggedIn('登録してログインしました。');
      } else {
        setAuthMsg('確認メールを送信しました。メール内のリンクを開いてからログインしてください。');
        renderAuth();
      }
    }, function (err) {
      setBusy(false);
      setAuthMsg('登録失敗：' + (err && err.message ? err.message : 'network error'));
    });
  });
  document.getElementById('cloudGoogleBtn').addEventListener('click', function () {
    setBusy(true);
    setAuthMsg('Googleのログイン画面へ移動します…');
    client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: redirectUrl() }
    }).then(function (res) {
      // 成功時はブラウザがGoogleへ遷移するため、ここに戻るのは失敗時だけ。
      setBusy(false);
      if (res && res.error) {
        setAuthMsg('Googleログイン失敗：' + res.error.message + providerHint(res.error.message));
      }
    }, function (err) {
      setBusy(false);
      var message = err && err.message ? err.message : 'network error';
      setAuthMsg('Googleログイン失敗：' + message + providerHint(message));
    });
  });
  document.getElementById('cloudResetBtn').addEventListener('click', function () {
    var email = creds().email;
    if (!email) { setAuthMsg('再設定メールを送るため、メールアドレスを入力してください。'); return; }
    setBusy(true);
    setAuthMsg('再設定メールを送信中…');
    client.auth.resetPasswordForEmail(email, {
      redirectTo: redirectUrl()
    }).then(function (res) {
      setBusy(false);
      if (res.error) { setAuthMsg('再設定メールの送信に失敗しました：' + res.error.message); return; }
      setAuthMsg('再設定メールを送信しました。メール内のリンクを開くと、この画面で新しいパスワードを設定できます。');
    }, function (err) {
      setBusy(false);
      setAuthMsg('再設定メールの送信に失敗しました：' + (err && err.message ? err.message : 'network error'));
    });
  });
  document.getElementById('cloudSetPasswordBtn').addEventListener('click', function () {
    var pw = document.getElementById('cloudNewPassword').value || '';
    if (!pw) { setAuthMsg('新しいパスワードを入力してください。'); return; }
    if (!session || !session.user) {
      setAuthMsg('再設定セッションが確認できません。再設定メールのリンクを開き直してください。');
      return;
    }
    setBusy(true);
    setAuthMsg('パスワードを設定中…');
    client.auth.updateUser({ password: pw }).then(function (res) {
      setBusy(false);
      if (res.error) {
        setAuthMsg('パスワードの設定に失敗しました：' + res.error.message +
          '（長さ等の要件を満たしているか確認してください）');
        return;
      }
      passwordRecovery = false;
      document.getElementById('cloudNewPassword').value = '';
      // 再設定用トークンをURLハッシュに残さない
      cleanAuthUrl();
      loginNotice = 'パスワードを設定しました。';
      renderAuth();
      setAuthMsg('パスワードを設定しました。ログイン中：' +
        (session && session.user ? (session.user.email || session.user.id) : ''));
    }, function (err) {
      setBusy(false);
      setAuthMsg('パスワードの設定に失敗しました：' + (err && err.message ? err.message : 'network error'));
    });
  });
  function doLogout() {
    if (verifyAccess) setSession(null);
    client.auth.signOut().then(function () {
      setSession(null);
      lastSyncMsg = '';
      deckSyncMsg = '';
      deckSyncedUserId = null;
      loginNotice = '';
      renderAuth();
      setAuthMsg('ログアウトしました。');
    }, function () {
      setSession(null);
      lastSyncMsg = '';
      deckSyncMsg = '';
      deckSyncedUserId = null;
      loginNotice = '';
      renderAuth();
      setAuthMsg('ログアウトしました。');
    });
  }
  document.getElementById('cloudLogoutBtn').addEventListener('click', doLogout);
  topLogoutBtn.addEventListener('click', doLogout);

  var initialRevision = authRevision;
  client.auth.getSession().then(function (res) {
    if (initialRevision !== authRevision) return;
    setSession(!res.error && res.data && res.data.session || null);
    if (isOAuthReturn && session && session.user && !passwordRecovery) {
      loginNotice = 'ログインしました。';
      cleanAuthUrl();
    }
    renderAuth();
    maybeSyncDecks();
  }, function () {
    if (initialRevision === authRevision) setSession(null);
  });
  client.auth.onAuthStateChange(function (event, s) {
    if (event === 'PASSWORD_RECOVERY') {
      passwordRecovery = true;
      setSession(s || session);
      renderAuth();
      setAuthMsg('パスワードの再設定中です。新しいパスワードを設定してください。');
      openLoginScreen();
      return;
    }
    setSession(s || null);
    if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session && isOAuthReturn && !passwordRecovery) {
      loginNotice = 'ログインしました。';
      cleanAuthUrl();
    }
    if (event === 'SIGNED_OUT') { deckSyncMsg = ''; deckSyncedUserId = null; }
    renderAuth();
    if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') maybeSyncDecks();
  });

  /* 認証リダイレクトのエラー・再設定・メール確認で戻ってきた場合の初期表示 */
  if (authReturnError) {
    renderAuth();
    setAuthMsg('ログインに失敗しました：' + authReturnError + providerHint(authReturnError));
    openLoginScreen();
    cleanAuthUrl();
  } else if (passwordRecovery) {
    renderAuth();
    setAuthMsg('パスワードの再設定中です。新しいパスワードを設定してください。');
    openLoginScreen();
  } else if (authReturnType === 'signup' || authReturnType === 'email_change') {
    loginNotice = 'メール確認が完了しました。';
    renderAuth();
    cleanAuthUrl();
  } else {
    renderAuth();
  }


  /* ---------------- デッキのクラウド同期 ----------------
   * 本体の store（window.store）の decks / practice を、ログイン中だけ
   * Supabase の decks テーブル（1デッキ=1行、payload JSON）と同期する。
   * - ログイン時: クラウドを取得してローカルとマージし、差分をアップロード
   *   （初回ログイン時はローカルの既存デッキがそのまま上がる）。
   * - 作成・編集・削除時: 本体の saveStore をラップして変更を検知し反映。
   * - 競合: デッキ単位の updatedAt で後勝ち（名前・メモ・練習相手設定）。
   *   バージョン履歴は和集合で保持し、同じ ver 番号で内容が食い違う場合は
   *   新しい側をその ver に残し、古い側を末尾の新 ver として退避する
   *   （履歴を失わないため。退避分は内容キーで重複判定し増殖しない）。
   * - 削除は墓標（deleted=true）で他端末へ伝播する。
   * - 同期失敗は状態バーに表示するだけで、編集・対戦は止めない。 */
  var deckSyncing = false;
  var deckSyncPending = false;
  var deckSyncedUserId = null;
  var applyingRemoteDecks = false;
  var knownDeckHashes = {};   // deckId -> 内容ハッシュ（updatedAt を除く）

  function deckStore() {
    var st = window.store;
    return (st && Array.isArray(st.decks)) ? st : null;
  }
  function cloneJson(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
  /* キー順に依存しない JSON 文字列。Supabase の jsonb はオブジェクトの
   * キーを並べ替えて返す（例: {name,count,kind} → {kind,name,count}）ため、
   * そのまま JSON.stringify で比べると同じ内容でも別物と判定してしまう。 */
  function stableStringify(x) {
    if (x === undefined) return 'null';
    if (x === null || typeof x !== 'object') return JSON.stringify(x);
    if (Array.isArray(x)) return '[' + x.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(x).filter(function (k) { return x[k] !== undefined; }).sort()
      .map(function (k) { return JSON.stringify(k) + ':' + stableStringify(x[k]); }).join(',') + '}';
  }
  function deckContentHash(deck, practice) {
    var d = cloneJson(deck) || {};
    delete d.updatedAt;
    return stableStringify({ deck: d, practice: practice || null });
  }
  function snapshotDeckHashes() {
    var st = deckStore(); knownDeckHashes = {};
    if (!st) return;
    st.decks.forEach(function (d) {
      knownDeckHashes[d.id] = deckContentHash(d, st.practice && st.practice[d.id]);
    });
  }
  snapshotDeckHashes();

  function versionKey(v) {
    var memo = String((v && v.memo) || '').replace(/（同期競合で退避）$/, '');
    return (v && v.createdAt || '') + '|' + memo + '|' + stableStringify((v && v.cards) || []);
  }
  function mergeVersions(localVers, cloudVers, localNewer) {
    var byVer = {};
    function add(v, side) {
      if (!v || typeof v.ver !== 'number') return;
      (byVer[v.ver] = byVer[v.ver] || []).push({ v: v, side: side, key: versionKey(v) });
    }
    (localVers || []).forEach(function (v) { add(v, 'local'); });
    (cloudVers || []).forEach(function (v) { add(v, 'cloud'); });
    var vers = Object.keys(byVer).map(Number).sort(function (a, b) { return a - b; });
    var seenKeys = {}, out = [], displaced = [];
    vers.forEach(function (ver) {
      var cands = byVer[ver];
      var uniq = [];
      cands.forEach(function (c) {
        if (!uniq.some(function (u) { return u.key === c.key; })) uniq.push(c);
      });
      if (uniq.length === 1) {
        if (!seenKeys[uniq[0].key]) { seenKeys[uniq[0].key] = 1; out.push(cloneJson(uniq[0].v)); }
        return;
      }
      // 同じ ver 番号で内容が食い違う: 新しい側を残し、他方は末尾へ退避
      var primary = uniq.filter(function (c) { return c.side === (localNewer ? 'local' : 'cloud'); })[0] || uniq[0];
      uniq.forEach(function (c) {
        if (c === primary) {
          if (!seenKeys[c.key]) { seenKeys[c.key] = 1; out.push(cloneJson(c.v)); }
        } else if (!seenKeys[c.key]) {
          seenKeys[c.key] = 1; displaced.push(cloneJson(c.v));
        }
      });
    });
    var maxVer = out.reduce(function (m, v) { return Math.max(m, v.ver); }, 0);
    displaced.forEach(function (v) {
      maxVer += 1;
      v.ver = maxVer;
      v.memo = String(v.memo || '') + '（同期競合で退避）';
      out.push(v);
    });
    out.sort(function (a, b) { return a.ver - b.ver; });
    return out;
  }

  /* 本体の normalizeStoreCardNames と同じ規則で、バージョン内の旧カード名
   * （スイッチ／グレートキャッチャーネットなど）を公式名へ直す（同名は合算）。
   * 端末側は読み込み時に正規化済みなので、クラウドに旧名が残っていると
   * カード名だけ違う同じバージョンを競合と判定してしまうため、マージ前に揃える。 */
  function normalizeDeckCards(deck) {
    var norm = window.normalizeCardName, kindOf = window.kindOfName;
    if (!deck || !Array.isArray(deck.versions) || typeof norm !== 'function') return deck;
    deck.versions.forEach(function (v) {
      if (!v || !Array.isArray(v.cards)) return;
      var merged = {}, order = [];
      v.cards.forEach(function (c) {
        var n = norm(c.name);
        if (!merged[n]) {
          merged[n] = { name: n, count: 0,
            kind: c.kind || (typeof kindOf === 'function' ? kindOf(n) : undefined) };
          order.push(n);
        }
        merged[n].count += c.count;
      });
      v.cards = order.map(function (n) { return merged[n]; });
    });
    return deck;
  }

  /* ローカルとクラウド行をマージする純関数。
   * 戻り値: { decks, practice, uploads:[{deck_id,payload,updated_at,deleted}] } */
  function mergeDecks(localDecks, localPractice, cloudRows) {
    var localById = {}, cloudById = {}, order = [];
    (localDecks || []).forEach(function (d) { localById[d.id] = d; order.push(d.id); });
    (cloudRows || []).forEach(function (r) {
      cloudById[r.deck_id] = r;
      if (!localById[r.deck_id]) order.push(r.deck_id);
    });
    var decks = [], practice = {}, uploads = [];
    order.forEach(function (id) {
      var local = localById[id] ? normalizeDeckCards(cloneJson(localById[id])) : null;
      var row = cloudById[id] || null;
      var rawCloudDeck = row && !row.deleted && row.payload ? row.payload.deck : null;
      var cloudDeck = rawCloudDeck ? normalizeDeckCards(cloneJson(rawCloudDeck)) : null;
      var cloudPractice = row && !row.deleted && row.payload ? row.payload.practice : null;
      var localPracticeFor = (localPractice && localPractice[id]) || null;
      var localAt = (local && local.updatedAt) || '';
      var cloudAt = (row && (row.updated_at || (cloudDeck && cloudDeck.updatedAt))) || '';

      if (row && row.deleted) {
        // 墓標: ローカルが墓標より新しければ復活（アップロード）、そうでなければ削除を受け入れる
        if (local && localAt > cloudAt) {
          decks.push(cloneJson(local));
          if (localPracticeFor) practice[id] = cloneJson(localPracticeFor);
          uploads.push({ deck_id: id, payload: { deck: cloneJson(local), practice: cloneJson(localPracticeFor) },
            updated_at: localAt, deleted: false });
        }
        return;
      }
      if (local && !row) {
        // クラウドに無いローカルデッキ（初回ログイン・新規作成）: アップロード
        var up = cloneJson(local);
        if (!up.updatedAt) up.updatedAt = new Date().toISOString();
        decks.push(up);
        if (localPracticeFor) practice[id] = cloneJson(localPracticeFor);
        uploads.push({ deck_id: id, payload: { deck: cloneJson(up), practice: cloneJson(localPracticeFor) },
          updated_at: up.updatedAt, deleted: false });
        return;
      }
      if (!local && cloudDeck) {
        var down = cloneJson(cloudDeck);
        down.updatedAt = cloudAt || down.updatedAt || '';
        decks.push(down);
        if (cloudPractice) practice[id] = cloneJson(cloudPractice);
        return;
      }
      if (!local || !cloudDeck) return;
      // 両方にある: 後勝ち（同点はクラウド優先）＋バージョン和集合
      var localNewer = localAt > cloudAt;
      var newer = localNewer ? local : cloudDeck;
      var older = localNewer ? cloudDeck : local;
      var merged = Object.assign({}, cloneJson(older), cloneJson(newer));
      merged.id = id;
      merged.versions = mergeVersions(local.versions, cloudDeck.versions, localNewer);
      merged.updatedAt = localNewer ? localAt : cloudAt;
      var mergedPractice = (localNewer ? localPracticeFor : cloudPractice) ||
        (localNewer ? cloudPractice : localPracticeFor) || null;
      decks.push(merged);
      if (mergedPractice) practice[id] = cloneJson(mergedPractice);
      var mergedHash = deckContentHash(merged, mergedPractice);
      var cloudHash = deckContentHash(rawCloudDeck, cloudPractice);   // 正規化で変わった分も送り直す
      if (mergedHash !== cloudHash) {
        uploads.push({ deck_id: id, payload: { deck: cloneJson(merged), practice: cloneJson(mergedPractice) },
          updated_at: merged.updatedAt || new Date().toISOString(), deleted: false });
      }
    });
    return { decks: decks, practice: practice, uploads: uploads };
  }

  function setDeckSyncMsg(msg) { deckSyncMsg = msg || ''; renderAuth(); }
  function deckSyncErrorText(err) {
    var m = (err && err.message) || String(err || '');
    if (/decks|relation|schema cache|does not exist/i.test(m)) {
      return 'デッキ同期に失敗しました（Supabase に decks テーブルが無い可能性があります。schema.sql の実行を確認してください）：' + m;
    }
    return 'デッキ同期に失敗しました（この端末には保存済み）：' + m;
  }
  function upsertDeckRows(rows) {
    if (!rows.length) return Promise.resolve(null);
    var userId = session && session.user && session.user.id;
    var body = rows.map(function (r) {
      return { user_id: userId, deck_id: r.deck_id, payload: r.payload,
        deleted: !!r.deleted, updated_at: r.updated_at };
    });
    return client.from('decks').upsert(body, { onConflict: 'user_id,deck_id' })
      .then(function (res) { return res && res.error ? res.error : null; },
            function (err) { return err; });
  }

  function syncDecks() {
    if (!session || !session.user || passwordRecovery) return;
    if (deckSyncing) { deckSyncPending = true; return; }
    var st = deckStore();
    if (!st) return;
    deckSyncing = true;
    var userId = session.user.id;
    deckSyncedUserId = userId;   // 失敗時は下で戻して再試行可能にする
    setDeckSyncMsg('デッキを同期中…');
    client.from('decks')
      .select('deck_id,payload,updated_at,deleted')
      .eq('user_id', userId)
      .then(function (res) {
        if (res.error) throw res.error;
        if (!session || !session.user || session.user.id !== userId) return null;
        var merged = mergeDecks(st.decks, st.practice || {}, res.data || []);
        applyingRemoteDecks = true;
        try {
          st.decks = merged.decks;
          st.practice = merged.practice;
          snapshotDeckHashes();
          if (typeof window.saveStore === 'function') window.saveStore();
        } finally { applyingRemoteDecks = false; }
        snapshotDeckHashes();
        if (typeof window.renderDeckList === 'function') window.renderDeckList();
        var deckScreen = document.getElementById('screenDeck');
        if (deckScreen && !deckScreen.classList.contains('hidden') &&
            typeof window.renderDeckDetail === 'function') window.renderDeckDetail();
        return upsertDeckRows(merged.uploads);
      })
      .then(function (err) {
        deckSyncing = false;
        if (err) { deckSyncedUserId = null; setDeckSyncMsg(deckSyncErrorText(err)); return; }
        if (session && session.user && session.user.id === userId) {
          deckSyncedUserId = userId;
          setDeckSyncMsg('デッキ同期済み（' + new Date().toLocaleString('ja-JP') + '）。');
        }
        if (deckSyncPending) { deckSyncPending = false; syncDecks(); }
      }, function (err) {
        deckSyncing = false;
        deckSyncedUserId = null;
        setDeckSyncMsg(deckSyncErrorText(err));
        if (deckSyncPending) { deckSyncPending = false; syncDecks(); }
      });
  }

  /* 作成・編集・削除の反映: 本体の saveStore をラップし、変更デッキに
   * updatedAt を打ってから、ログイン中ならクラウドへ送る。 */
  if (typeof window.saveStore === 'function') {
    var origSaveStore = window.saveStore;
    window.saveStore = function () {
      var changed = [], removed = [];
      var st = deckStore();
      if (st && !applyingRemoteDecks) {
        var now = new Date().toISOString();
        var seen = {};
        st.decks.forEach(function (d) {
          seen[d.id] = 1;
          var h = deckContentHash(d, st.practice && st.practice[d.id]);
          if (knownDeckHashes[d.id] !== h) {
            d.updatedAt = now;
            changed.push(d.id);
          }
        });
        Object.keys(knownDeckHashes).forEach(function (id) {
          if (!seen[id]) removed.push(id);
        });
      }
      var ret = origSaveStore.apply(this, arguments);
      snapshotDeckHashes();
      if ((changed.length || removed.length) && session && session.user && !passwordRecovery) {
        if (deckSyncing) { deckSyncPending = true; return ret; }
        var rows = [];
        changed.forEach(function (id) {
          var d = st.decks.filter(function (x) { return x.id === id; })[0];
          if (d) rows.push({ deck_id: id,
            payload: { deck: cloneJson(d), practice: cloneJson((st.practice && st.practice[id]) || null) },
            updated_at: d.updatedAt, deleted: false });
        });
        removed.forEach(function (id) {
          rows.push({ deck_id: id, payload: null,
            updated_at: new Date().toISOString(), deleted: true });
        });
        setDeckSyncMsg('デッキを同期中…');
        upsertDeckRows(rows).then(function (err) {
          if (err) setDeckSyncMsg(deckSyncErrorText(err));
          else setDeckSyncMsg('デッキ同期済み（' + new Date().toLocaleString('ja-JP') + '）。');
        });
      }
      return ret;
    };
  }

  /* ログイン確定時に同期する（同一ユーザーで済んでいれば再実行しない） */
  function maybeSyncDecks() {
    if (!session || !session.user || passwordRecovery) return;
    if (deckSyncedUserId === session.user.id && !deckSyncPending) return;
    syncDecks();
  }
  window.__deckSync = { mergeDecks: mergeDecks, syncDecks: syncDecks, stableStringify: stableStringify };

  /* ---------------- 対戦ログのクラウド保存 ----------------
   * pushHistoryRecord は本体スクリプトのトップレベル function 宣言
   * （＝ window のプロパティ）であり、本体側の呼び出しもグローバル
   * バインディング経由で解決されるため、ここでの差し替えが効く。 */
  function resultOf(rec) {
    if (!rec.finished) return 'unfinished';
    if (rec.winner === 'you') return 'win';
    if (rec.winner === 'opp' || rec.winner === 'cpu') return 'lose';
    return 'draw';
  }
  function packageOf(rec) {
    // fullText 末尾の再現パッケージ（# match-series-export 以降の JSON）を優先
    try {
      if (rec.fullText) {
        var marker = '# match-series-export';
        var ix = rec.fullText.indexOf(marker);
        if (ix >= 0) return JSON.parse(rec.fullText.slice(ix + marker.length).trim());
      }
    } catch (e) { /* フォールバックへ */ }
    return {
      matchId: rec.matchId || null,
      seriesId: rec.seriesId || null,
      matchPhase: rec.matchPhase || null,
      parentMatchId: rec.parentMatchId || null,
      rngSeed: rec.rngSeed != null ? rec.rngSeed : null,
      moves: rec.moves || [],
      events: rec.events || []
    };
  }
  function uploadRecord(rec) {
    if (rec.verify || rec.matchPhase === 'verify') return;
    if (!session || !session.user) return;
    var logText = rec.fullText || rec.log || '';
    if (!logText) return;
    var row = {
      user_id: session.user.id,
      played_at: rec.date || new Date().toISOString(),
      mode: rec.mode || null,
      my_deck: rec.myDeckName || null,
      my_version: rec.myVer != null ? String(rec.myVer) : null,
      opp_deck: rec.oppDeckName || null,
      opp_version: rec.oppVer != null ? String(rec.oppVer) : null,
      first_player: rec.firstPlayer || null,
      result: resultOf(rec),
      had_tiebreak: !!rec.hadTiebreak,
      log_text: logText,
      package: packageOf(rec)
    };
    client.from('matches').insert(row).then(function (res) {
      if (res.error) {
        lastSyncMsg = 'クラウド保存に失敗しました（この端末には保存済み）：' + res.error.message;
      } else {
        lastSyncMsg = '最終同期：' + new Date().toLocaleString('ja-JP') + ' にクラウド保存しました。';
      }
      loginNotice = '';
      renderAuth();
    }, function (err) {
      lastSyncMsg = 'クラウド保存に失敗しました（この端末には保存済み）：' + (err && err.message ? err.message : 'network error');
      loginNotice = '';
      renderAuth();
    });
  }

  if (typeof window.pushHistoryRecord === 'function') {
    var origPush = window.pushHistoryRecord;
    window.pushHistoryRecord = function (rec) {
      var ret = origPush.apply(this, arguments);   // ローカル保存（従来動作）を先に実行
      try { uploadRecord(rec); } catch (e) { /* クラウド失敗で本体を止めない */ }
      return ret;
    };
  }

  /* ---------------- クラウド履歴ビュー（モーダル） ---------------- */
  var overlay = document.createElement('div');
  overlay.id = 'cloudHistoryOverlay';
  overlay.className = 'hidden';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:16px';
  overlay.innerHTML =
    '<div style="background:var(--bg,#101613);color:inherit;border:1px solid var(--line);border-radius:14px;max-width:860px;width:100%;padding:16px;margin:auto">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<h3 class="rounded" style="margin:0;font-size:17px">クラウド履歴（自分の対戦ログ）</h3>' +
        '<span style="flex:1"></span>' +
        '<button class="btn small" id="cloudHistoryClose" type="button">閉じる</button>' +
      '</div>' +
      '<p id="cloudHistoryMsg" style="font-size:13px;color:var(--muted);margin:8px 0">読み込み中…</p>' +
      '<div id="cloudHistoryList" style="display:flex;flex-direction:column;gap:8px"></div>' +
      '<div id="cloudHistoryDetail" class="hidden" style="margin-top:12px">' +
        '<p id="cloudHistoryMeta" style="margin:0 0 8px;font-size:13px;font-weight:700"></p>' +
        '<textarea id="cloudHistoryText" readonly rows="16" aria-label="クラウド保存された完全プレイログ" ' +
          'style="width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;padding:10px;border-radius:10px;border:1px solid var(--line)"></textarea>' +
        '<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">' +
          '<button class="btn primary" id="cloudHistoryCopy" type="button">全文をコピー</button>' +
          '<button class="btn" id="cloudHistoryBack" type="button">一覧に戻る</button>' +
        '</div>' +
        '<p id="cloudHistoryCopyMsg" style="font-size:12.5px;color:var(--muted);margin:8px 0 0"></p>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);

  var histMsg = document.getElementById('cloudHistoryMsg');
  var histList = document.getElementById('cloudHistoryList');
  var histDetail = document.getElementById('cloudHistoryDetail');
  var histMeta = document.getElementById('cloudHistoryMeta');
  var histText = document.getElementById('cloudHistoryText');
  var histCopyMsg = document.getElementById('cloudHistoryCopyMsg');
  var currentRows = [];

  function resultLabel(r) {
    if (r === 'win') return '勝ち';
    if (r === 'lose') return '負け';
    if (r === 'draw') return '引き分け';
    return '中断';
  }
  function openCloudHistory() {
    overlay.classList.remove('hidden');
    histDetail.classList.add('hidden');
    histList.classList.remove('hidden');
    histMsg.textContent = '読み込み中…';
    histList.innerHTML = '';
    if (!session || !session.user) { histMsg.textContent = 'ログインが必要です。'; return; }
    client.from('matches')
      .select('id,played_at,mode,my_deck,my_version,opp_deck,opp_version,first_player,result,had_tiebreak,log_text')
      .order('played_at', { ascending: false })
      .limit(200)
      .then(function (res) {
        if (res.error) { histMsg.textContent = '取得に失敗しました：' + res.error.message; return; }
        currentRows = res.data || [];
        if (!currentRows.length) { histMsg.textContent = 'クラウドに保存された対戦ログはまだありません。'; return; }
        histMsg.textContent = currentRows.length + ' 件（新しい順）';
        histList.innerHTML = currentRows.map(function (r, i) {
          var d = r.played_at ? new Date(r.played_at).toLocaleString('ja-JP') : '';
          return '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;border:1px solid var(--line);border-radius:10px;padding:8px 10px">' +
            '<span style="font-size:13px">' + esc(d) + ' ｜ ' + (r.mode === 'cpu' ? 'CPU対戦' : '1人回し') +
            ' ｜ ' + esc(r.my_deck || '') + ' ver.' + esc(r.my_version || '') +
            ' vs ' + esc(r.opp_deck || '') + ' ver.' + esc(r.opp_version || '') +
            ' ｜ ' + resultLabel(r.result) + (r.had_tiebreak ? '（タイブレーク）' : '') + '</span>' +
            '<span style="flex:1"></span>' +
            '<button class="btn small" type="button" data-cloud-idx="' + i + '">全文を見る</button></div>';
        }).join('');
        histList.querySelectorAll('[data-cloud-idx]').forEach(function (b) {
          b.addEventListener('click', function () {
            var r = currentRows[parseInt(b.getAttribute('data-cloud-idx'), 10)];
            if (!r) return;
            histMeta.textContent = (r.played_at ? new Date(r.played_at).toLocaleString('ja-JP') : '') +
              ' ｜ ' + esc(r.my_deck || '') + ' vs ' + esc(r.opp_deck || '') + ' ｜ ' + resultLabel(r.result);
            histText.value = r.log_text || '';
            histCopyMsg.textContent = '';
            histList.classList.add('hidden');
            histDetail.classList.remove('hidden');
          });
        });
      });
  }
  document.getElementById('cloudHistoryBtn').addEventListener('click', openCloudHistory);
  topHistoryBtn.addEventListener('click', openCloudHistory);
  document.getElementById('cloudHistoryClose').addEventListener('click', function () {
    overlay.classList.add('hidden');
  });
  overlay.addEventListener('click', function (e) { if (e.target === overlay) overlay.classList.add('hidden'); });
  document.getElementById('cloudHistoryBack').addEventListener('click', function () {
    histDetail.classList.add('hidden');
    histList.classList.remove('hidden');
  });
  document.getElementById('cloudHistoryCopy').addEventListener('click', function () {
    copyText(histText.value, function (ok) {
      histCopyMsg.textContent = ok ? 'コピーしました。' : 'コピーできませんでした。テキストエリアを長押し／右クリックで選択してコピーしてください。';
    });
  });
})();
