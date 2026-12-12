/* ============================================================
 * ポケカ 1人回しシミュレーター: クラウド連携（Supabase）
 * - 追加型モジュール。アプリ本体（index.html のインラインスクリプト）は
 *   一切書き換えず、グローバルの pushHistoryRecord をラップして
 *   ログイン中だけ対戦ログを Supabase の matches テーブルへ送る。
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
  var lastSyncMsg = '';
  var loginNotice = '';       // TOPの状態欄に添える一時的なお知らせ
  var loginOpen = false;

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
      '<p style="margin:0 0 6px;font-size:13.5px">ログインすると、対戦終了時にログが自動でクラウドにも保存され、別の端末からもクラウド履歴を見られます。未ログインでも対戦とこの端末への保存は今までどおり使えます。</p>' +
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
      topSyncEl.textContent = loginNotice || lastSyncMsg ||
        '対戦が終わると、ログがこの端末とクラウドの両方に保存されます。';
      topLoginBtn.classList.add('hidden');
      topHistoryBtn.classList.remove('hidden');
      topLogoutBtn.classList.remove('hidden');
      loggedOutEl.classList.add('hidden');
      loggedInEl.classList.remove('hidden');
      loggedInNoteEl.textContent = 'ログイン中：' + (user.email || user.id) +
        '。対戦が終わると、ログがこの端末とクラウドの両方に保存されます。';
    } else {
      topStatusEl.textContent = '未ログイン（対戦ログはこの端末にのみ保存されます）';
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
    client.auth.signInWithPassword(c).then(function (res) {
      setBusy(false);
      if (res.error) { setAuthMsg('ログイン失敗：' + res.error.message); return; }
      session = res.data.session;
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
    client.auth.signUp({
      email: c.email,
      password: c.password,
      options: { emailRedirectTo: redirectUrl() }
    }).then(function (res) {
      setBusy(false);
      if (res.error) { setAuthMsg('登録失敗：' + res.error.message); return; }
      if (res.data.session) {
        session = res.data.session;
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
    client.auth.signOut().then(function () {
      session = null;
      lastSyncMsg = '';
      loginNotice = '';
      renderAuth();
      setAuthMsg('ログアウトしました。');
    }, function () {
      session = null;
      lastSyncMsg = '';
      loginNotice = '';
      renderAuth();
      setAuthMsg('ログアウトしました。');
    });
  }
  document.getElementById('cloudLogoutBtn').addEventListener('click', doLogout);
  topLogoutBtn.addEventListener('click', doLogout);

  client.auth.getSession().then(function (res) {
    session = (res.data && res.data.session) || null;
    if (isOAuthReturn && session && session.user && !passwordRecovery) {
      loginNotice = 'ログインしました。';
      cleanAuthUrl();
    }
    renderAuth();
  });
  client.auth.onAuthStateChange(function (event, s) {
    if (event === 'PASSWORD_RECOVERY') {
      passwordRecovery = true;
      session = s || session;
      renderAuth();
      setAuthMsg('パスワードの再設定中です。新しいパスワードを設定してください。');
      openLoginScreen();
      return;
    }
    session = s || null;
    if (event === 'SIGNED_IN' && isOAuthReturn && !passwordRecovery) {
      loginNotice = 'ログインしました。';
      cleanAuthUrl();
    }
    renderAuth();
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
