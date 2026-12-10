/* ============================================================
 * ポケカ 1人回しシミュレーター: クラウド連携（Supabase）
 * - 追加型モジュール。アプリ本体（index.html のインラインスクリプト）は
 *   一切書き換えず、グローバルの pushHistoryRecord をラップして
 *   ログイン中だけ対戦ログを Supabase の matches テーブルへ送る。
 * - js/config.js の window.POKEKA_SUPABASE が空なら何もしない
 *   （従来どおりローカル動作）。
 * - クラウド送信が失敗してもローカル保存・対戦進行は止めない。
 * ============================================================ */
(function () {
  'use strict';

  var cfg = window.POKEKA_SUPABASE || {};
  if (!cfg.url || !cfg.anonKey) return;               // 未設定: ローカル動作のみ
  if (!window.supabase || !window.supabase.createClient) return;

  var client = window.supabase.createClient(cfg.url, cfg.anonKey);
  var session = null;
  var lastSyncMsg = '';
  // パスワード再設定リンク（#...&type=recovery）で戻ってきた状態。
  // supabase-js がハッシュを処理してセッションを張り、PASSWORD_RECOVERY
  // イベントも発火する。どちらでも新しいパスワード設定欄を出す。
  var passwordRecovery = /(?:^|[#&])type=recovery(?:&|$)/.test(window.location.hash || '');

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

  /* ---------------- UI 注入（TOP画面） ---------------- */
  var home = document.getElementById('screenHome');
  if (!home) return;

  var sec = document.createElement('div');
  sec.id = 'cloudSection';
  sec.className = 'panelbox';
  sec.style.marginTop = '18px';
  sec.innerHTML =
    '<h2 class="rounded" style="margin:0 0 6px;font-size:17px">クラウド連携（Supabase）</h2>' +
    '<p id="cloudStatus" style="margin:0 0 10px;font-size:13px;color:var(--muted)">状態を確認中…</p>' +
    '<div id="cloudLoggedOut">' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<input type="email" id="cloudEmail" placeholder="メールアドレス" autocomplete="email" ' +
          'style="flex:1;min-width:200px;min-height:44px;padding:8px 10px;border-radius:10px;border:1px solid var(--line);background:var(--panel,#fff);color:inherit">' +
        '<input type="password" id="cloudPassword" placeholder="パスワード" autocomplete="current-password" ' +
          'style="flex:1;min-width:160px;min-height:44px;padding:8px 10px;border-radius:10px;border:1px solid var(--line);background:var(--panel,#fff);color:inherit">' +
      '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
        '<button class="btn primary" id="cloudLoginBtn" type="button" style="min-height:44px">ログイン</button>' +
        '<button class="btn" id="cloudSignupBtn" type="button" style="min-height:44px">新規登録</button>' +
        '<button class="btn" id="cloudGoogleBtn" type="button" style="min-height:44px">Googleでログイン</button>' +
        '<button class="btn" id="cloudResetBtn" type="button" style="min-height:44px">パスワードを忘れた場合</button>' +
      '</div>' +
      '<p style="margin:8px 0 0;font-size:12.5px;color:var(--muted)">新規登録はメール確認が必要です（Supabase 側の設定に従います）。ログインすると、対戦終了時にログが自動でクラウドにも保存されます。未ログインでも今までどおりこの端末に保存されます。パスワードを忘れた場合は、メールアドレスを入力して「パスワードを忘れた場合」を押すと再設定メールが届きます。</p>' +
    '</div>' +
    '<div id="cloudRecovery" class="hidden">' +
      '<p style="margin:0 0 10px;font-size:13px">パスワード再設定リンクから戻りました。新しいパスワードを入力してください。</p>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<input type="password" id="cloudNewPassword" placeholder="新しいパスワード" autocomplete="new-password" ' +
          'style="flex:1;min-width:200px;min-height:44px;padding:8px 10px;border-radius:10px;border:1px solid var(--line);background:var(--panel,#fff);color:inherit">' +
        '<button class="btn primary" id="cloudSetPasswordBtn" type="button" style="min-height:44px">パスワードを設定する</button>' +
      '</div>' +
      '<p style="margin:8px 0 0;font-size:12.5px;color:var(--muted)">パスワードの長さ等の要件は Supabase 側の設定に従います（既定では6文字以上）。</p>' +
    '</div>' +
    '<div id="cloudLoggedIn" class="hidden">' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="btn primary" id="cloudHistoryBtn" type="button" style="min-height:44px">クラウド履歴</button>' +
        '<button class="btn" id="cloudLogoutBtn" type="button" style="min-height:44px">ログアウト</button>' +
      '</div>' +
      '<p id="cloudSyncNote" style="margin:8px 0 0;font-size:12.5px;color:var(--muted)"></p>' +
    '</div>';
  var hero = home.querySelector('.home-hero');
  if (hero && hero.nextSibling) home.insertBefore(sec, hero.nextSibling);
  else home.appendChild(sec);

  var statusEl = document.getElementById('cloudStatus');
  var loggedOutEl = document.getElementById('cloudLoggedOut');
  var loggedInEl = document.getElementById('cloudLoggedIn');
  var recoveryEl = document.getElementById('cloudRecovery');
  var syncNoteEl = document.getElementById('cloudSyncNote');

  function renderAuth() {
    if (passwordRecovery) {
      statusEl.textContent = 'パスワードの再設定中です。新しいパスワードを設定してください。';
      loggedOutEl.classList.add('hidden');
      loggedInEl.classList.add('hidden');
      recoveryEl.classList.remove('hidden');
      return;
    }
    recoveryEl.classList.add('hidden');
    if (session && session.user) {
      statusEl.textContent = 'ログイン中：' + (session.user.email || session.user.id);
      loggedOutEl.classList.add('hidden');
      loggedInEl.classList.remove('hidden');
      syncNoteEl.textContent = lastSyncMsg || '対戦が終わると、ログがこの端末とクラウドの両方に保存されます。';
    } else {
      statusEl.textContent = '未ログイン（対戦ログはこの端末にのみ保存されます）';
      loggedOutEl.classList.remove('hidden');
      loggedInEl.classList.add('hidden');
    }
  }

  /* ---------------- 認証 ---------------- */
  function creds() {
    return {
      email: (document.getElementById('cloudEmail').value || '').trim(),
      password: document.getElementById('cloudPassword').value || ''
    };
  }
  document.getElementById('cloudLoginBtn').addEventListener('click', function () {
    var c = creds();
    if (!c.email || !c.password) { statusEl.textContent = 'メールアドレスとパスワードを入力してください。'; return; }
    statusEl.textContent = 'ログイン中…';
    client.auth.signInWithPassword(c).then(function (res) {
      if (res.error) { statusEl.textContent = 'ログイン失敗：' + res.error.message; return; }
      session = res.data.session;
      renderAuth();
    });
  });
  document.getElementById('cloudSignupBtn').addEventListener('click', function () {
    var c = creds();
    if (!c.email || !c.password) { statusEl.textContent = 'メールアドレスとパスワードを入力してください。'; return; }
    statusEl.textContent = '登録中…';
    client.auth.signUp(c).then(function (res) {
      if (res.error) { statusEl.textContent = '登録失敗：' + res.error.message; return; }
      if (res.data.session) {
        session = res.data.session;
        statusEl.textContent = '登録してログインしました。';
      } else {
        statusEl.textContent = '確認メールを送信しました。メール内のリンクを開いてからログインしてください。';
      }
      renderAuth();
    });
  });
  document.getElementById('cloudGoogleBtn').addEventListener('click', function () {
    statusEl.textContent = 'Googleのログイン画面へ移動します…';
    client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + window.location.pathname }
    }).then(function (res) {
      if (res.error) { statusEl.textContent = 'Googleログイン失敗：' + res.error.message; }
    });
  });
  document.getElementById('cloudResetBtn').addEventListener('click', function () {
    var email = creds().email;
    if (!email) { statusEl.textContent = '再設定メールを送るため、メールアドレスを入力してください。'; return; }
    statusEl.textContent = '再設定メールを送信中…';
    client.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname
    }).then(function (res) {
      if (res.error) { statusEl.textContent = '再設定メールの送信に失敗しました：' + res.error.message; return; }
      statusEl.textContent = '再設定メールを送信しました。メール内のリンクを開くと、この画面で新しいパスワードを設定できます。';
    }, function (err) {
      statusEl.textContent = '再設定メールの送信に失敗しました：' + (err && err.message ? err.message : 'network error');
    });
  });
  document.getElementById('cloudSetPasswordBtn').addEventListener('click', function () {
    var pw = document.getElementById('cloudNewPassword').value || '';
    if (!pw) { statusEl.textContent = '新しいパスワードを入力してください。'; return; }
    if (!session || !session.user) {
      statusEl.textContent = '再設定セッションが確認できません。再設定メールのリンクを開き直してください。';
      return;
    }
    statusEl.textContent = 'パスワードを設定中…';
    client.auth.updateUser({ password: pw }).then(function (res) {
      if (res.error) {
        statusEl.textContent = 'パスワードの設定に失敗しました：' + res.error.message +
          '（長さ等の要件を満たしているか確認してください）';
        return;
      }
      passwordRecovery = false;
      document.getElementById('cloudNewPassword').value = '';
      // 再設定用トークンをURLハッシュに残さない
      try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* 無視 */ }
      renderAuth();
      statusEl.textContent = 'パスワードを設定しました。' +
        (session && session.user ? 'ログイン中：' + (session.user.email || session.user.id) : '新しいパスワードでログインしてください。');
    }, function (err) {
      statusEl.textContent = 'パスワードの設定に失敗しました：' + (err && err.message ? err.message : 'network error');
    });
  });
  document.getElementById('cloudLogoutBtn').addEventListener('click', function () {
    client.auth.signOut().then(function () {
      session = null;
      lastSyncMsg = '';
      renderAuth();
    });
  });
  client.auth.getSession().then(function (res) {
    session = (res.data && res.data.session) || null;
    renderAuth();
  });
  client.auth.onAuthStateChange(function (event, s) {
    if (event === 'PASSWORD_RECOVERY') passwordRecovery = true;
    session = s || null;
    renderAuth();
  });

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
      renderAuth();
    }, function (err) {
      lastSyncMsg = 'クラウド保存に失敗しました（この端末には保存済み）：' + (err && err.message ? err.message : 'network error');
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

  renderAuth();
})();
