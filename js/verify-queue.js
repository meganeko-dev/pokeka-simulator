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
      '未ログインのホームには検証入口が表示されない。','screenHome')
  ];
})();
