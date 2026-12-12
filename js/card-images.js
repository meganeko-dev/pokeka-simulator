/* カード画像マッピング（アプリ側の静的データ。カタログ／seed 本体とは分離し、
   catalog_hash に影響させない）。
   値は TCGdex 画像ベースURLで、表示時に /low.webp（小）または /high.webp（大）を付ける。
   画像は TCGdex CDN からの実行時読み込みで、自前ホスティングではない。
   画像の権利はポケモン／任天堂等に帰属する。公開範囲を広げる際は権利面の確認が要る。
   収集: 2026-12-12、TCGdex API（ja）で定義63件中48件を特定・到達確認済み。
   未収録15件（主にMシリーズでTCGdexに画像が無い）はテキストタイル表示にフォールバックする。 */
window.CARD_IMAGE_BASE={
 "ラティアスex":"https://assets.tcgdex.net/ja/SV/SV7a/019" /* SV7a-019 */,
 "リーリエのピッピex":"https://assets.tcgdex.net/ja/SV/SV9/033" /* SV9-033 */,
 "オーガポンex（みどりのめん）":"https://assets.tcgdex.net/ja/SV/SV6/016" /* SV6-016 */,
 "オーガポンex（いどのめん）":"https://assets.tcgdex.net/ja/SV/SV6/038" /* SV6-038 */,
 "コライドンex":"https://assets.tcgdex.net/ja/SV/SV1S/050" /* SV1S-050 */,
 "タケルライコex":"https://assets.tcgdex.net/ja/SV/SV5K/053" /* SV5K-053 */,
 "キチキギスex":"https://assets.tcgdex.net/ja/SV/SV6a/038" /* SV6a-038 */,
 "パオジアン":"https://assets.tcgdex.net/ja/SV/SV8/032" /* SV8-032 */,
 "カプ・コケコex":"https://assets.tcgdex.net/ja/SV/SV3a/019" /* SV3a-019 */,
 "テツノイサハex":"https://assets.tcgdex.net/ja/SV/SV8a/016" /* SV8a-016 */,
 "ナミイルカ":"https://assets.tcgdex.net/ja/SV/SV6/034" /* SV6-034 */,
 "イルカマン（変化）":"https://assets.tcgdex.net/ja/SV/SV6/035" /* SV6-035 */,
 "イルカマン":"https://assets.tcgdex.net/ja/SV/SV5K/023" /* SV5K-023 */,
 "イルカマンex":"https://assets.tcgdex.net/ja/SV/SV6/036" /* SV6-036 */,
 "ノコッチ":"https://assets.tcgdex.net/ja/SV/SV5K/056" /* SV5K-056 */,
 "ノココッチ":"https://assets.tcgdex.net/ja/SV/SV5K/057" /* SV5K-057 */,
 "スボミー":"https://assets.tcgdex.net/ja/SV/SV8a/001" /* SV8a-001 */,
 "ドロンチ":"https://assets.tcgdex.net/ja/SV/SV6/080" /* SV6-080 */,
 "ドラメシヤ":"https://assets.tcgdex.net/ja/SV/SV6/079" /* SV6-079 */,
 "ドラパルトex":"https://assets.tcgdex.net/ja/SV/SV6/081" /* SV6-081 */,
 "モモワロウ":"https://assets.tcgdex.net/ja/SV/SV8/075" /* SV8-075 */,
 "マシマシラ":"https://assets.tcgdex.net/ja/SV/SV6/055" /* SV6-055 */,
 "ファイヤー":"https://assets.tcgdex.net/ja/S/S9/018" /* S9-018 */,
 "アカマツ":"https://assets.tcgdex.net/ja/SV/SV7/097" /* SV7-097 */,
 "シアノ":"https://assets.tcgdex.net/ja/SV/SV8/102" /* SV8-102 */,
 "ボスの指令":"https://assets.tcgdex.net/ja/SV/SVK/039" /* SVK-039 */,
 "暗号マニアの解読":"https://assets.tcgdex.net/ja/SV/SV8a/165" /* SV8a-165 */,
 "ハイパーボール":"https://assets.tcgdex.net/ja/SV/SV1V/070" /* SV1V-070 */,
 "エネルギーつけかえ":"https://assets.tcgdex.net/ja/S/S11a/059" /* S11a-059 */,
 "夜のタンカ":"https://assets.tcgdex.net/ja/SV/SV6a/056" /* SV6a-056 */,
 "ガラスのラッパ":"https://assets.tcgdex.net/ja/SV/SV7/089" /* SV7-089 */,
 "アンフェアスタンプ":"https://assets.tcgdex.net/ja/SV/SV5a/053" /* SV5a-053 */,
 "なかよしポフィン":"https://assets.tcgdex.net/ja/SV/SV6/133" /* SV6-133 */,
 "ハイダイ":"https://assets.tcgdex.net/ja/SV/SV7/099" /* SV7-099 */,
 "ゼロの大空洞":"https://assets.tcgdex.net/ja/SV/SV7/102" /* SV7-102 */,
 "ともだちてちょう":"https://assets.tcgdex.net/ja/SV/SV1S/069" /* SV1S-069 */,
 "ジャッジマン":"https://assets.tcgdex.net/ja/SV/SV9a/062" /* SV9a-062 */,
 "カウンターキャッチャー":"https://assets.tcgdex.net/ja/SV/SV4M/059" /* SV4M-059 */,
 "ロケット団の監視塔":"https://assets.tcgdex.net/ja/SV/SV10/096" /* SV10-096 */,
 "基本草エネルギー":"https://assets.tcgdex.net/ja/SV/SV2D/099" /* SV2D-099 */,
 "基本超エネルギー":"https://assets.tcgdex.net/ja/SV/SV2a/210" /* SV2a-210 */,
 "基本闘エネルギー":"https://assets.tcgdex.net/ja/SV/SV1S/108" /* SV1S-108 */,
 "基本雷エネルギー":"https://assets.tcgdex.net/ja/SV/SV1V/108" /* SV1V-108 */,
 "基本水エネルギー":"https://assets.tcgdex.net/ja/SV/SV2P/099" /* SV2P-099 */,
 "基本炎エネルギー":"https://assets.tcgdex.net/ja/SV/SV3/141" /* SV3-141 */,
 "基本悪エネルギー":"https://assets.tcgdex.net/ja/SV/SV4K/095" /* SV4K-095 */,
 "ヤヤコマ":"https://assets.tcgdex.net/ja/SV/SV7/083" /* SV7-083 */,
 "ヒノヤコマ":"https://assets.tcgdex.net/ja/SV/SV7/084" /* SV7-084 */
};
/* 保存済みデッキ等に残る旧名からのエイリアス */
window.CARD_IMAGE_ALIAS={'ケイコウオ':'ナミイルカ','ノココッチ（進化）':'ノココッチ'};
