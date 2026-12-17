// 山札は上から順。prizes[0] は画面の「サイド位置 1」。番開始ドロー後の盤面。
window.VERIFY_SCENARIOS = (() => {
  const psy = '基本超エネルギー', steel = '基本鋼エネルギー', fight = '基本闘エネルギー';
  const side = (active, more = {}) => ({
    ownTurns: 3, active, bench: ['メガガルーラex'], hand: [], trash: [],
    deckTop: [], deckRest: {基本草エネルギー: 8, 基本水エネルギー: 4}, ...more
  });
  function scenario(id, title, checks, you, cpu = side('メガガルーラex', {bench:['ドラメシヤ']})) {
    return {schemaVersion:1, id, title, checks, mode:'solo', phase:'you', turn:3,
      firstPlayer:'cpu', rngSeed:12345, you, cpu};
  }
  return [
    scenario('kadabra', 'ユンゲラー「サイコドロー」',
      ['ケーシィを進化。「使う」で基本超エネルギー、ハイパーボールの順に引く。','やり直して「使わない」では引かない。'],
      side('ケーシィ', {hand:['ユンゲラー'], deckTop:[psy,'ハイパーボール']})),
    scenario('archaludon', 'ブリジュラスex「ごうきんビルド」',
      ['ベンチのジュラルドンを進化。基本鋼エネルギーを1枚ずつ配る。','枚数表示、同じ対象と別の対象、途中終了を確認。'],
      side({name:'メタング',evo:['ダンバル']}, {bench:['ジュラルドン','ダンバル'], hand:['ブリジュラスex'], trash:[steel,steel]})),
    scenario('bomb', 'サマヨール「カースドボム」',
      ['相手のバトル場にダメカンを5個のせ、両者のきぜつ・サイド・繰り上げを確認。','やり直してベンチを選んだ場合と比較。'],
      side({name:'サマヨール',evo:['ヨマワル']}, {bench:['ドラメシヤ','ケーシィ'],prizes:[psy,fight]}),
      side({name:'ドラメシヤ',dmg:20}, {bench:['ケーシィ','メガガルーラex'],prizes:[psy,fight]})),
    scenario('rock', 'ロック闘エネルギー',
      ['サケブシッポexの「かみくだく」を使う。','相手のメガルカリオexはダメージを受け、ロック闘エネルギーは残る。'],
      side({name:'サケブシッポex',energies:[psy,psy,psy]}),
      side({name:'メガルカリオex',evo:['リオル'],energies:['ロック闘エネルギー']})),
    scenario('boomerang', 'ブーメランエネルギー',
      ['シロナのガブリアスexの「リューノバスター」を使う。','基本闘エネルギーはトラッシュへ。ブーメランエネルギーだけが元のポケモンに戻る。'],
      side({name:'シロナのガブリアスex',evo:['シロナのフカマル','シロナのガバイト'],energies:[fight,fight,'ブーメランエネルギー']})),
    scenario('candy', 'ふしぎなアメ＋フーディン',
      ['ふしぎなアメでケーシィを進化。サイコドローで基本超、ハイパーボール、基本闘の順に引く。','アメ経由の特性は仮実装（公式裁定未確認）。'],
      side({name:'ケーシィ',enteredTurnOffset:1}, {hand:['ふしぎなアメ','フーディン'],deckTop:[psy,'ハイパーボール',fight]})),
    scenario('search', 'ハイパーボール／シアノ',
      ['ハイパーボールで基本エネルギー2枚を捨て、ポケモンを選ぶ。','シアノで残ったexを選び、手札と山札を確認。代表リストの通し対戦とは別の確認。'],
      side('タケルライコex', {hand:['ハイパーボール','シアノ',fight,'基本雷エネルギー'],
        deckTop:['タケルライコex','オーガポンex（みどりのめん）','ニャースex','ラティアスex']}))
  ];
})();
