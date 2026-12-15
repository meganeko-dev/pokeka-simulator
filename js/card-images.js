/* カード画像マッピング（アプリ側の静的データ。カタログ／seed 本体とは分離し、
   catalog_hash に影響させない）。
   値の形式契約: .jpg/.png/.webp 等の画像ファイルで終わる値はそのまま使い、
   それ以外はベースURLとして表示時に /low.webp（小）または /high.webp（大）を付ける。
   TCGdex 分はベースURL、公式（pokemon-card.com）分は large 画像ファイルURLそのまま
   （公式に small/middle サイズは無く large のみ。1枚最大約1.8MB）。
   画像は各CDNからの実行時読み込みで、自前ホスティングではない。
   画像の権利はポケモン／任天堂等に帰属する。公開範囲を広げる際は権利面の確認が要る。
   収集: 2026-12-12、TCGdex API（ja）で定義63件中48件を特定・到達確認済み。
   2026-12-12追補: 未収録15件をTCGdexで再確認（画像なしのまま）し、公式カード検索
   （pokemon-card.com）で14件の公式画像URLを取得・HTTP 200確認して追加した。
   収録版は seed の verificationSources（無いものは公式詳細でテキスト照合した版）に合わせた。
   残り1件「グレートキャッチャーネット」は公式名が「大漁ネット」と判明した（2026-12-12、
   ユーザー確認）ため、公式 M4 073/083 の画像を追加し、63件すべてに画像がある。
   あわせてカプ・コケコexを SV3a-019（別ワザ）から SVM 046/175 公式画像に差し替えた。
   2026-12-12追補2: 環境上位デッキ（ドラパルトex最新型）対応の8種を公式画像で追加し（HTTP 200確認）、71件すべてに画像がある。
   2026-12-12追補3: メガルカリオex対応の13種を公式画像で追加（伝説の溶岩洞は左右で1枚の公式画像を共用）。84件すべてに画像がある。
   2026-12-16是正: ファイヤーを S9-018（別ワザ「れっかのつばさ」）から、定義の収録版 M2-014
   （「とうしのつばさ」）の公式画像に差し替えた（HTTP 200確認）。
   2026-12-16是正2: ヤヤコマを SV7-083（別ワザ「つきかえす」）から定義の収録版 M6-060 の
   公式画像へ、ヒノヤコマを SV7-084（HP90・別ワザ「スピードひこう」）から定義の収録版
   M6-061 の公式画像へ差し替えた（公式URL到達確認）。 */
window.CARD_IMAGE_BASE={
 "メガガルーラex":"https://www.pokemon-card.com/assets/images/card_images/large/M1S/048466_P_MGARURAEX.jpg" /* M1S-080 公式 */,
 "ニャースex":"https://www.pokemon-card.com/assets/images/card_images/large/M3/049694_P_NIXYASUEX.jpg" /* M3-061 公式 */,
 "ラティアスex":"https://assets.tcgdex.net/ja/SV/SV7a/019" /* SV7a-019 */,
 "リーリエのピッピex":"https://assets.tcgdex.net/ja/SV/SV9/033" /* SV9-033 */,
 "オーガポンex（みどりのめん）":"https://assets.tcgdex.net/ja/SV/SV6/016" /* SV6-016 */,
 "オーガポンex（いどのめん）":"https://assets.tcgdex.net/ja/SV/SV6/038" /* SV6-038 */,
 "ファイアローex":"https://www.pokemon-card.com/assets/images/card_images/large/M6/050400_P_FUAIAROIEKKUSU.jpg" /* M6-062 公式 */,
 "コライドンex":"https://www.pokemon-card.com/assets/images/card_images/large/MC/049533_P_KORAIDONEX.jpg" /* MC-425 公式（2026-12-12是正。旧SV1S-050は別ワザ） */,
 "タケルライコex":"https://assets.tcgdex.net/ja/SV/SV5K/053" /* SV5K-053 */,
 "キチキギスex":"https://assets.tcgdex.net/ja/SV/SV6a/038" /* SV6a-038 */,
 "パオジアン":"https://assets.tcgdex.net/ja/SV/SV8/032" /* SV8-032 */,
 "カプ・コケコex":"https://www.pokemon-card.com/assets/images/card_images/large/SVM/046500_P_KAPUKOKEKOEX.jpg" /* SVM-046 公式 */,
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
 "ファイヤー":"https://www.pokemon-card.com/assets/images/card_images/large/M2/048354_P_FUAIYA.jpg" /* M2-014 公式（2026-12-16是正。旧S9-018は別ワザ「れっかのつばさ」） */,
 "アカマツ":"https://assets.tcgdex.net/ja/SV/SV7/097" /* SV7-097 */,
 "シアノ":"https://assets.tcgdex.net/ja/SV/SV8/102" /* SV8-102 */,
 "ボスの指令":"https://assets.tcgdex.net/ja/SV/SVK/039" /* SVK-039 */,
 "暗号マニアの解読":"https://assets.tcgdex.net/ja/SV/SV8a/165" /* SV8a-165 */,
 "ハイパーボール":"https://assets.tcgdex.net/ja/SV/SV1V/070" /* SV1V-070 */,
 "エネルギーつけかえ":"https://assets.tcgdex.net/ja/S/S11a/059" /* S11a-059 */,
 "夜のタンカ":"https://assets.tcgdex.net/ja/SV/SV6a/056" /* SV6a-056 */,
 "ガラスのラッパ":"https://assets.tcgdex.net/ja/SV/SV7/089" /* SV7-089 */,
 "スペシャルレッドカード":"https://www.pokemon-card.com/assets/images/card_images/large/M4/050156_T_SUPESHIXYARUREDDOKADO.jpg" /* M4-072 公式 */,
 "アンフェアスタンプ":"https://assets.tcgdex.net/ja/SV/SV5a/053" /* SV5a-053 */,
 "ポケパッド":"https://www.pokemon-card.com/assets/images/card_images/large/M3/049703_T_POKEPADDO.jpg" /* M3-070 公式 */,
 "なかよしポフィン":"https://assets.tcgdex.net/ja/SV/SV6/133" /* SV6-133 */,
 "ポケモンいれかえ":"https://www.pokemon-card.com/assets/images/card_images/large/M2/048508_T_POKEMONIREKAE.jpg" /* M2-102 公式 */,
 "ふうせん":"https://www.pokemon-card.com/assets/images/card_images/large/SV11B/047618_T_FUUSEN.jpg" /* SV11B-082 公式 */,
 "リーリエの決心":"https://www.pokemon-card.com/assets/images/card_images/large/M1L/047795_T_RIRIENOKESSHIN.jpg" /* M1L-062 公式 */,
 "大漁ネット":"https://www.pokemon-card.com/assets/images/card_images/large/M4/050157_T_TAIRIXYOUNETTO.jpg" /* M4-073 公式 */,
 "アチャモ":"https://www.pokemon-card.com/assets/images/card_images/large/SV10/047411_P_ACHIXYAMO.jpg" /* SV10-018 公式（2026-12-12 環境上位デッキ対応） */,
 "ワカシャモ":"https://www.pokemon-card.com/assets/images/card_images/large/SV10/047412_P_WAKASHIXYAMO.jpg" /* SV10-019 公式（2026-12-12 環境上位デッキ対応） */,
 "バシャーモex":"https://www.pokemon-card.com/assets/images/card_images/large/SVM/046470_P_BASHIXYAMOEX.jpg" /* SVM-016 公式（2026-12-12 環境上位デッキ対応） */,
 "イーユイ":"https://www.pokemon-card.com/assets/images/card_images/large/SV5a/045594_P_IYUI.jpg" /* SV5a-018 公式（2026-12-12 環境上位デッキ対応） */,
 "ふしぎなアメ":"https://www.pokemon-card.com/assets/images/card_images/large/M1S/048468_T_FUSHIGINAAME.jpg" /* M1S-082 公式（2026-12-12 環境上位デッキ対応） */,
 "シークレットボックス":"https://www.pokemon-card.com/assets/images/card_images/large/SV6/045783_T_SHIKURETTOBOKKUSU.jpg" /* SV6-092 公式（2026-12-12 環境上位デッキ対応） */,
 "リーリエのしんじゅ":"https://www.pokemon-card.com/assets/images/card_images/large/SV9/047101_T_RIRIENOSHINJIXYU.jpg" /* SV9-093 公式（2026-12-12 環境上位デッキ対応） */,
 "ジャミングタワー":"https://www.pokemon-card.com/assets/images/card_images/large/SV6/045791_T_JIXYAMINGUTAWA.jpg" /* SV6-100 公式（2026-12-12 環境上位デッキ対応） */,
 "リオル":"https://www.pokemon-card.com/assets/images/card_images/large/M1L/047761_P_RIORU.jpg" /* M1L-028 公式（2026-12-12 メガルカリオex対応） */,
 "メガルカリオex":"https://www.pokemon-card.com/assets/images/card_images/large/M1L/047762_P_MRUKARIOEX.jpg" /* M1L-029 公式（2026-12-12 メガルカリオex対応） */,
 "ソルロック":"https://www.pokemon-card.com/assets/images/card_images/large/M1L/047760_P_SORUROKKU.jpg" /* M1L-027 公式（2026-12-12 メガルカリオex対応） */,
 "ルナトーン":"https://www.pokemon-card.com/assets/images/card_images/large/M1L/047759_P_RUNATON.jpg" /* M1L-026 公式（2026-12-12 メガルカリオex対応） */,
 "メレシー":"https://www.pokemon-card.com/assets/images/card_images/large/MC/049116_P_MERESHI.jpg" /* MC-400 公式（2026-12-12 メガルカリオex対応） */,
 "ファイトゴング":"https://www.pokemon-card.com/assets/images/card_images/large/M2a/048677_T_FUAITOGONGU.jpg" /* M2a-155 公式（2026-12-12 メガルカリオex対応） */,
 "パワープロテイン":"https://www.pokemon-card.com/assets/images/card_images/large/M2a/048676_T_PAWAPUROTEIN.jpg" /* M2a-154 公式（2026-12-12 メガルカリオex対応） */,
 "ヒーローマント":"https://www.pokemon-card.com/assets/images/card_images/large/MC/049403_T_HIROMANTO.jpg" /* MC-687 公式（2026-12-12 メガルカリオex対応） */,
 "ギリー":"https://www.pokemon-card.com/assets/images/card_images/large/M6/050406_T_GIRI.jpg" /* M6-068 公式（2026-12-12 メガルカリオex対応） */,
 "ミツルの思いやり":"https://www.pokemon-card.com/assets/images/card_images/large/M1S/047856_T_MITSURUNOOMOIYARI.jpg" /* M1S-060 公式（2026-12-12 メガルカリオex対応） */,
 "グラビティーマウンテン":"https://www.pokemon-card.com/assets/images/card_images/large/SV8/046446_T_GURABITEIMAUNTEN.jpg" /* SV8-106 公式（2026-12-12 メガルカリオex対応） */,
 "伝説の溶岩洞（左）":"https://www.pokemon-card.com/assets/images/card_images/large/M6/050411_T_DENSETSUNOYOUGANDOU.jpg" /* M6-075 公式（2026-12-12 メガルカリオex対応） */,
 "伝説の溶岩洞（右）":"https://www.pokemon-card.com/assets/images/card_images/large/M6/050411_T_DENSETSUNOYOUGANDOU.jpg" /* M6-076 公式（2026-12-12 メガルカリオex対応） */,
 "トウコ":"https://www.pokemon-card.com/assets/images/card_images/large/SV11W/047707_T_TOUKO.jpg" /* SV11W-085 公式 */,
 "ハイダイ":"https://assets.tcgdex.net/ja/SV/SV7/099" /* SV7-099 */,
 "なみのりビーチ":"https://www.pokemon-card.com/assets/images/card_images/large/M4/050211_T_NAMINORIBICHI.jpg" /* M4-112 公式 */,
 "ゼロの大空洞":"https://assets.tcgdex.net/ja/SV/SV7/102" /* SV7-102 */,
 "クラッシュハンマー":"https://www.pokemon-card.com/assets/images/card_images/large/M5/050324_T_KURASSHIXYUHANMA.jpg" /* M5-104 公式 */,
 "メイのはげまし":"https://www.pokemon-card.com/assets/images/card_images/large/M3/049708_T_MEINOHAGEMASHI.jpg" /* M3-075 公式 */,
 "ともだちてちょう":"https://assets.tcgdex.net/ja/SV/SV1S/069" /* SV1S-069 */,
 "ジャッジマン":"https://assets.tcgdex.net/ja/SV/SV9a/062" /* SV9a-062 */,
 "カウンターキャッチャー":"https://assets.tcgdex.net/ja/SV/SV4M/059" /* SV4M-059 */,
 "ロケット団の監視塔":"https://assets.tcgdex.net/ja/SV/SV10/096" /* SV10-096 */,
 "危ない廃墟":"https://www.pokemon-card.com/assets/images/card_images/large/M1L/047796_T_ABUNAIHAIKIXYO.jpg" /* M1L-063 公式 */,
 "基本草エネルギー":"https://assets.tcgdex.net/ja/SV/SV2D/099" /* SV2D-099 */,
 "基本超エネルギー":"https://assets.tcgdex.net/ja/SV/SV2a/210" /* SV2a-210 */,
 "基本闘エネルギー":"https://assets.tcgdex.net/ja/SV/SV1S/108" /* SV1S-108 */,
 "基本雷エネルギー":"https://assets.tcgdex.net/ja/SV/SV1V/108" /* SV1V-108 */,
 "基本水エネルギー":"https://assets.tcgdex.net/ja/SV/SV2P/099" /* SV2P-099 */,
 "基本炎エネルギー":"https://assets.tcgdex.net/ja/SV/SV3/141" /* SV3-141 */,
 "基本悪エネルギー":"https://assets.tcgdex.net/ja/SV/SV4K/095" /* SV4K-095 */,
 "バブル水エネルギー":"https://www.pokemon-card.com/assets/images/card_images/large/M4/050166_E_BABURUMIZUENERUGI.jpg" /* M4-082 公式 */,
 "ヤヤコマ":"https://www.pokemon-card.com/assets/images/card_images/large/M6/050398_P_YAYAKOMA.jpg" /* M6-060 公式（2026-12-16是正。旧SV7-083は別ワザ「つきかえす」） */,
 "ヒノヤコマ":"https://www.pokemon-card.com/assets/images/card_images/large/M6/050399_P_HINOYAKOMA.jpg" /* M6-061 公式（2026-12-16是正。旧SV7-084はHP90・別ワザ「スピードひこう」） */
};
/* 保存済みデッキ等に残る旧名からのエイリアス */
window.CARD_IMAGE_ALIAS={'ケイコウオ':'ナミイルカ','ノココッチ（進化）':'ノココッチ','スイッチ':'ポケモンいれかえ'};
/* カード背面画像（山札・サイド表示用）。公式 pokemon-card.com と TCGdex には
   背面画像の公開URLが無かったため、pokemontcg.io の画像CDNが返す背面画像を
   実行時読み込みする（英語版デザイン。日本語版の金枠背面の公開URLは未確認）。
   読み込み失敗時は従来の色面表示にフォールバックする。 */
window.CARD_BACK_IMAGE='https://images.pokemontcg.io/cardback.png';
