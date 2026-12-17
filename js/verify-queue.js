// 公開データのみ。IDの再利用は禁止。再確認が必要な修正では checkVersion を上げる。
// 登録時には verification-mode.test.mjs の前提確認も更新する。
window.VERIFY_QUEUE = (() => {
  const board = id => JSON.parse(JSON.stringify(window.VERIFY_SCENARIOS.find(d => d.id === id) ?? null));
  const candy = board('candy');
  if (candy) candy.you.active.enteredTurnOffset = 0;
  const task = (id,title,purpose,steps,expected,target,scenario) => ({
    schemaVersion:1, id:'vq-20261217-'+id, checkVersion:1, title, purpose, steps, expected, target,
    origin:{type:'llm',summary:purpose}, related:['PR #4','検証モード設計 §11.3'],
    ...(scenario === undefined ? {kind:'checklist'} : {kind:'scenario',scenario})
  });
  return [
    task('01','ユンゲラーの任意効果を断る','使用可能な特性の選択画面を確認する',
      ['ケーシィをユンゲラーに進化する','サイコドローで「使わない」を選ぶ'],
      'カードを引かず、次の操作に進める。','kadabra-decline',board('kadabra')),
    task('02','登場した番のふしぎなアメ','この番に場に出たケーシィの進化制限を確認する',
      ['手札のふしぎなアメを確認する','ケーシィを進化対象にできるか調べる'],
      'このケーシィをフーディンに進化できない。','candy-blocked',candy),
    task('03','ハイパーボールからシアノへ','連続する検索で選択画面が切り替わることを確認する',
      ['ハイパーボールで基本エネルギー2枚を捨てる','ポケモンを1枚選ぶ','シアノを使う'],
      'シアノで残りのポケモンexを選べる。','search-chain',board('search')),
    task('04','ログアウト時の入口','ホームの検証入口の表示条件を確認する',
      ['手順をコピーする','同じURLを未ログインの別ウィンドウで開く','許可アカウントの画面に戻り、この項目で結果を記録する'],
      '未ログインのホームには検証入口が表示されない。','screenHome'),
    {
      schemaVersion:1, id:'vq-20261218-01', kind:'checklist', checkVersion:1,
      title:'自由検証の保存とキュー下書き', target:'screenVerify',
      purpose:'自由検証で作った定義を再利用し、公開前に共有内容を確認できるか調べる',
      steps:['手順をコピーし、自由検証でユンゲラーの例に識別用のタイトルを付けて新規保存する',
        '同じページを再読み込みし、検証モードを開き直す。保存一覧からそのタイトルを選び、内容を読み込む',
        '開始とやり直しを試して自由検証へ戻る。「キュー下書きを作成」を押し、下書き本文で手順・期待結果・警告を確認し、端末の保存キーが含まれないことを確かめる',
        '入力と保存一覧を表示したまま、同じブラウザの別タブで同じサイトからログアウトし、元のタブで入力と一覧が消えることを確認する',
        '元のアカウントで再ログインし、?verify=1 で保存した定義を読み込む。別タブで別アカウントに切り替え、元のタブに前の入力と保存一覧が残らないことを確認する',
        '元のアカウントに戻り、元のタブで必要ならページを再読み込みして ?verify=1 で検証画面を開き直す。自由検証で今回の定義を読み込んでからその保存データだけを削除する。入力欄を確認し、この項目で結果を記録する'],
      expected:'再読み込み後も保存した盤面を再現でき、下書きに端末の保存キーが含まれない。ログアウト・切替で前の利用者の入力と一覧が消え、保存データの削除後は入力欄に定義が残る。',
      origin:{type:'llm',summary:'第3段階Aの実機確認'}, related:['PR #8','検証モード設計 §11.2・§11.3']
    }
  ];
})();
