# ポケカシミュレーター カード定義・仮裁定 独立監査報告書

- 作成日　2026-12-16
- 作成者　Codex（独立監査）
- 対象　[meganeko-dev/pokeka-simulator](https://github.com/meganeko-dev/pokeka-simulator)
- 監査対象コミット　`bb6b29ecb3f511ef24576f17c4280c2a212cb2e2`
- 監査方法　読み取り専用。コード、カード定義、テストは変更していない。

## 1. 結論の要約

### 1.1 仮実装30件の判定

|判定|件数|対象番号|
|---|---:|---|
|一致|22|1、2、4、5、6、7、8、9、10、12、14、15、16、17、18、19、24、25、27、28、29、30|
|不一致|3|13、20、23|
|公式で確認できなかった|5|3、11、21、22、26|
|合計|30|全項目を調査|

依頼の番号単位で集計した。複数の論点を含み、主要な論点に未確認部分が残るものは項目全体を保留とした。依頼時の説明と現行コードが異なる場合は監査対象コミットで判定した。

8番のジャンボアイスは依頼文の「カード枚数」で判定すると誤りになる。現行コードではすでにエネルギーの個数を使っている。23番の「枚数で数える」という解釈は正しいが、該当するイレイザーボールの追加ダメージが処理されないため実装は不一致とした。

### 1.2 監査範囲と主な指摘

seed全321種から、ポケモン25種、トレーナーズ15種、特殊エネルギー4種の計44種をフィールド照合した。残り277種は対象外。判定30件とフィールド別の指摘12件は一部が重複するため合算しない。

|優先度|対象|指摘|
|---|---|---|
|高|ミステリーガーデン|引けないときにエネルギーだけを捨てられる。公式Q&Aと矛盾|
|高|ロケット団のミュウツーex|パワーセーバーの攻撃制限とイレイザーボールの追加処理が欠落|
|高|エネルギーリサイクル、ジプソ|対象があるときに使用後の選択を0枚で確定できる|
|中|マツバの確信|相手ベンチ0匹での使用可否を直接確認できず、優先2デッキに影響|
|中|出典情報|4種で公式カードIDと収録番号が不整合|
|低|スグリ|ポケモンVへの適用が欠落。現行321種には該当カードなし|

### 1.3 評価プール候補デッキ

`tools/selfplay/decks/` の代表リストと今回の照合対象との重複を示す。

|優先順|デッキ|照合対象|結果|
|---:|---|---|---|
|1|タケルライコex|タケルライコex|きょくらいごうの枚数計算、基本情報、コストは一致|
|2|メガレックウザex|マツバの確信|相手ベンチ0匹は保留|
|3|フーディン（しんじゅ型）|マツバの確信、ふしぎなアメ、ユンゲラー、フーディン|アメ進化とサイコドローは一致。マツバの確信は保留|
|4|バシャーモドラパルト|ふしぎなアメ|手札からの進化として扱うことを確認|
|5|メガルカリオZex|メガルカリオZex、ゲノセクトex、タケシのスカウト、ファイトアリーナ|今回の条件に不一致なし|

## 2. 仮実装30件の項目別監査

[公式カード検索](https://www.pokemon-card.com/card-search/)、[公式Q&A](https://www.pokemon-card.com/rules/faq/)、[上級プレイヤー用ルールガイド Ver.3.4](https://www.pokemon-card.com/assets/document/advanced_manual.pdf)を使用した。ガイドのページは本文の印刷ページ。以下のカード名は公式のカード詳細にリンクする。

公式本文・直接裁定・適用可能な一般ルールで裏付けられれば「一致」、矛盾や必要な処理の欠落があれば「不一致」、一般ルールで確定できず直接裁定も見つからない場合は「公式で確認できなかった」とした。

|番号|対象カード|現行実装の読み|公式の根拠・該当箇所|判定|正しい読み・影響範囲|
|---:|---|---|---|---|---|
|1|[メガシャンデラex](https://www.pokemon-card.com/card-search/details.php/card/50255)|ファントムメイズは変更後のにげるコストを参照|[Q&A・ファントムメイズ](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ファントムメイズ) [ガイドp.47](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=47) D-13|一致|スカイラインが働くラティアスexには追加なし。0にする効果が増減に優先|
|2|[おいしいおむすび](https://www.pokemon-card.com/card-search/details.php/card/50401)|ダメカンのないバトルポケモンには使用不可|[ガイドp.9](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=9) グッズ使用手順、[ガイドp.27](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=27) HP回復|一致|回復以外の効果がなく、状況が変わらないため使用不可|
|3|[マツバの確信](https://www.pokemon-card.com/card-search/details.php/card/45215)|相手ベンチ0匹でも手札1枚を捨てて0枚引ける|[Q&A・マツバの確信](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=マツバの確信) [ガイドp.10](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=10) サポート使用手順|公式で確認できなかった|使用条件のトラッシュだけで成立するか未確認。優先2デッキに影響|
|4|ダメージ計算全般|基本値・式→攻撃側補正→弱点→抵抗力→防御側補正|[ガイドp.5](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=5) pp.5–6 ダメージ計算の手順|一致|攻撃側増減は弱点前、防御側増減は抵抗力後。途中で0以下になれば計算終了|
|5|[メガスターミーex](https://www.pokemon-card.com/card-search/details.php/card/49654)、[とくちゅうチョッキ](https://www.pokemon-card.com/card-search/details.php/card/50403)|ネビュラビームはチョッキの軽減を無視|[ガイドp.20](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=20) B-07|一致|防御側のダメージ変更効果を計算しないため－60も除外|
|6|[オリーヴァex](https://www.pokemon-card.com/card-search/details.php/card/48787)|オイルマシンガンは対象ごとに加算・軽減を1回|[Q&A・オイルマシンガン](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=オイルマシンガン) グレンアルマexとマキシマムベルト|一致|6回同じ対象なら120を基本値とし、－80で40、＋50で170|
|7|[オーガポン いしずえのめんex](https://www.pokemon-card.com/card-search/details.php/card/45756)、[ノクタス](https://www.pokemon-card.com/card-search/details.php/card/50343)|特性がなくなっているポケモンは特性なしと数える|[ガイドp.47](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=47) D-13 監視塔とデンチュラのふくがんの例|一致|いしずえのかまえ、パニッシュニードルに同じ条件を適用。特性の使用禁止とは区別|
|8|[ジャンボアイス](https://www.pokemon-card.com/card-search/details.php/card/48413)|ダメカンが必要。エネルギー3個ぶんで判定|[Q&A・ジャンボアイス](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ジャンボアイス) [ガイドp.9](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=9) グッズ使用手順|一致|進化ポケモンのイグニッション1枚でも可。現行コードは依頼文の枚数判定から変更済み|
|9|[ミカルゲ](https://www.pokemon-card.com/card-search/details.php/card/50252)|たましいエンドは相手の場が1匹なら1匹選ぶ|[ガイドp.17](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=17) 指定数不足、[ガイドp.41](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=41) D-04|一致|可能な数を選ぶ。2匹以上いるときに任意で1匹だけにはできない|
|10|[パモ](https://www.pokemon-card.com/card-search/details.php/card/48372)、[チコリータ](https://www.pokemon-card.com/card-search/details.php/card/48732)|なきごえはベンチへのダメージも減らす|[Q&A・なきごえ](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=なきごえ) ポッポの同名ワザの例|一致|攻撃するポケモン自身への補正。パモは－30、チコリータは－20|
|11|[プリズムタワー](https://www.pokemon-card.com/card-search/details.php/card/50212)、[ミステリーガーデン](https://www.pokemon-card.com/card-search/details.php/card/48709)、[ロケット団のファクトリー](https://www.pokemon-card.com/card-search/details.php/card/47490)|山札0枚では使用不可|[Q&A・ミステリーガーデン](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ミステリーガーデン) [ガイドp.11](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=11) スタジアム、[ガイドp.66](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=66) E-30|公式で確認できなかった|ガーデンは直接確認。ファクトリーはドローのみで一般ルールと一致。タワーはとりひきからの類推|
|12|[ファイトアリーナ](https://www.pokemon-card.com/card-search/details.php/card/50933)|回復可能な対象がいない場合は使用不可|[ガイドp.11](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=11) スタジアムの効果を使う手順|一致|ルールを持たない自分のポケモンにダメカンが必要|
|13|[ミステリーガーデン](https://www.pokemon-card.com/card-search/details.php/card/48709)|引けなくてもエネルギーだけを捨てられる|[Q&A・ミステリーガーデン](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ミステリーガーデン) 超6匹・手札7枚、超0匹の例|**不一致**|捨てた後に1枚以上引ける必要がある。手札調整、使用済み判定、CPUの合法手に影響|
|14|[ロケット団のファクトリー](https://www.pokemon-card.com/card-search/details.php/card/47490)|場に出す前に使ったサポートも数える|公式本文の「この番」の条件|一致|その番に手札から使用した対象サポートを参照。スタジアムが先に場にある必要はない|
|15|[ロケット団のレシーバー](https://www.pokemon-card.com/card-search/details.php/card/47483)、[プレシャスキャリー](https://www.pokemon-card.com/card-search/details.php/card/46220)、[タケシのスカウト](https://www.pokemon-card.com/card-search/details.php/card/47104)、[ゲノセクトex](https://www.pokemon-card.com/card-search/details.php/card/47605)、[メガルカリオZex](https://www.pokemon-card.com/card-search/details.php/card/50912)、[ダイゴのメタグロスex](https://www.pokemon-card.com/card-search/details.php/card/47278)|山札0枚で検索3枚とメタルシグナル、ハドウシーカー、エクスブートは使用不可|[ガイドp.7](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=7) 特性、[ガイドp.9](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=9) グッズ、[ガイドp.10](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=10) サポート、[ガイドp.16](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=16) 山札、[ガイドp.41](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=41) D-04・05|一致|空の山札からは状況を変えられない。山札があって対象が見つからない場合と区別|
|16|[エネルギーリサイクル](https://www.pokemon-card.com/card-search/details.php/card/50068)|トラッシュに基本エネルギーがなければ使用不可|[ガイドp.41](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=41) D-05|一致|宣言条件は一致。使用後の0枚確定はF09|
|17|[プレシャスキャリー](https://www.pokemon-card.com/card-search/details.php/card/46220)|ベンチが満員なら使用不可|[ガイドp.31](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=31) ベンチに出す、[Q&A・ネストボール](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ネストボール)|一致|トレーナーズによるベンチ展開の一般ルールに明記|
|18|[ジプソ](https://www.pokemon-card.com/card-search/details.php/card/50160)|場に鋼ポケモンがいないかトラッシュに基本鋼がないと使用不可|[ガイドp.10](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=10) サポート、[ガイドp.41](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=41) D-05|一致|宣言条件は一致。使用後の0枚確定はF10|
|19|[スグリ](https://www.pokemon-card.com/card-search/details.php/card/49429)|＋30は弱点前。ベンチなしで入れ替えは選択不可|[Q&A・スグリ](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=スグリ) [ガイドp.5](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=5) pp.5–6|一致|選択不可は直接裁定。攻撃側補正は弱点前|
|20|[スグリ](https://www.pokemon-card.com/card-search/details.php/card/49429)|加算対象はポケモンexのみ|カード本文の下側の選択肢|**不一致**|相手のバトル場のex・Vが対象。現行321種にVはなく、将来追加時に過小|
|21|[ロケット団エネルギー](https://www.pokemon-card.com/card-search/details.php/card/47491)|超超・悪悪・超悪のいずれでも払える|[Q&A・ロケット団エネルギー](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ロケット団エネルギー) [公式商品解説](https://www.pokemon-card.com/ex/sv10/cardtopics/index.html)|公式で確認できなかった|超・悪の2タイプで2個ぶんは確認。3通りの明示例は未確認|
|22|[ゲッコウガex](https://www.pokemon-card.com/card-search/details.php/card/45621)、[イグニッションエネルギー](https://www.pokemon-card.com/card-search/details.php/card/47708)|2個トラッシュを2個ぶん又は3個ぶんの1枚で払える|[ガイドp.24](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=24) イグニッションのFAQ、[Q&A・ダブルドラゴンエネルギー](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ダブルドラゴンエネルギー)|公式で確認できなかった|複数個ぶんを1枚で払う原則は確認。3個ぶんで2個要求の直接例は未確認|
|23|[タケルライコex](https://www.pokemon-card.com/card-search/details.php/card/45199)、[メガリザードンXex](https://www.pokemon-card.com/card-search/details.php/card/48353)、[ロケット団のミュウツーex](https://www.pokemon-card.com/card-search/details.php/card/48585)|「枚」はカード単位。イレイザーボールの追加効果は未接続|[Q&A・ロケット団エネルギー](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ロケット団エネルギー) イレイザーボールの直接例|**不一致**|枚数の解釈は正しい。ミュウツーexは160＋60×枚数にならず最大120過小|
|24|[イグニッションエネルギー](https://www.pokemon-card.com/card-search/details.php/card/47708)|自分の番の終了時、ポケモンチェック前に捨てる|[ガイドp.62](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=62) E-21 番の終わり|一致|ついている側の番の終わりに処理|
|25|[スパイクエネルギー](https://www.pokemon-card.com/card-search/details.php/card/47108)|2枚なら両方発動。ダメージ0では発動しない|[ガイドp.51](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=51) pp.51–52 E-03 スパイクの例|一致|10以上のワザのダメージで各カード発動。2枚ならダメカン4個。きぜつする場合も発動|
|26|[ブーメランエネルギー](https://www.pokemon-card.com/card-search/details.php/card/45639)|きぜつ・サイド処理後、元のポケモンが残れば再装着|[Q&A・ブーメランエネルギー](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ブーメランエネルギー) [ガイドp.5](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=5) ワザの手順、[ガイドp.12](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=12) きぜつ|公式で確認できなかった|元のポケモンに戻すことは確認。きぜつ・サイドとの厳密な前後関係は未確認|
|27|[ふしぎなアメ](https://www.pokemon-card.com/card-search/details.php/card/48468)、[フーディン](https://www.pokemon-card.com/card-search/details.php/card/47834)、[マリィのオーロンゲex](https://www.pokemon-card.com/card-search/details.php/card/47259)|アメで手札から進化した場合も進化時特性を使える|[ガイドp.53](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=53) ふしぎなアメFAQ|一致|手札から出して進化させた扱い。条件を満たす2進化に適用|
|28|[サマヨール](https://www.pokemon-card.com/card-search/details.php/card/45894)、[ヨノワール](https://www.pokemon-card.com/card-search/details.php/card/45895)|カースドボムはダメカンをのせて双方のきぜつをまとめて扱う|[Q&A・カースドボム](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=カースドボム&page=2) [ガイドp.12](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=12) きぜつ|一致|サマヨールの同時きぜつの裁定あり。双方のバトルポケモンがきぜつした場合は相手から出す|
|29|[コノヨザル](https://www.pokemon-card.com/card-search/details.php/card/46402)|みちづれファイトで相手が効果を受けなくても自分はきぜつ|[Q&A・みちづれファイト](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=みちづれファイト) ミストエネルギーの例|一致|相手がきぜつしなくてもコノヨザルはきぜつ|
|30|[メガアブソルex](https://www.pokemon-card.com/card-search/details.php/card/47771)|デスピリオドはワザの効果として防げる|[Q&A・デスピリオド](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=デスピリオド) [ガイドp.34](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=34) C-17|一致|ダメカン6個ちょうどで効果きぜつ。ダメージのみを防ぐ効果では防げない|

### 2.1 ジャンボアイスの個数判定

公式Q&Aは、おいしげるが働くメガニウムに基本草2枚、または進化ポケモンにイグニッション1枚のいずれも使用可能としている。`js/catalog-engine.js` の `minAttachedEnergy` は `energyUnits(...).length` を使う。ダメージ90のメガルカリオZexにイグニッション1枚の盤面でも80回復し、残りダメージ10を確認した。

### 2.2 ミステリーガーデンの境界条件

手札は捨てるエネルギーを含む。山札が十分あり、手札にエネルギーがある場合を示す。

|使用前の手札|超ポケモン数|捨てた場合の手札|使用可否|
|---:|---:|---:|---|
|7|6|6|不可|
|6|6|5|可。1枚引く|
|5|6|4|可。2枚引く|
|1|0|0|不可|

現行コードは手札のエネルギーと山札の存在だけを確認する。`card-db/test/extension-2c-stadiums.test.mjs` にも、手札が多い場合にトラッシュだけを認める期待値がある。

### 2.3 エネルギーの枚数

イレイザーボールは0枚で160、ロケット団エネルギー1枚なら2個ぶんでも220、2枚なら280。きょくらいごうは選択した基本エネルギーカードの枚数を使う。一方イレイザーボールは `damage.base = 160`、`damage.formula = null`、`effectProgram = null` で追加処理がない。

## 3. カード定義のフィールド照合

### 3.1 不一致一覧

|ID|対象|フィールド・現状|公式の内容・影響|
|---|---|---|---|
|F01|スパイクエネルギー|verificationSources の47252 / SV9-100|[47252は132](https://www.pokemon-card.com/card-search/details.php/card/47252)。[100は47108](https://www.pokemon-card.com/card-search/details.php/card/47108)|
|F02|メガスターミーex|50062 / M3-021|[50062は095](https://www.pokemon-card.com/card-search/details.php/card/50062)。[021は49654](https://www.pokemon-card.com/card-search/details.php/card/49654)|
|F03|ゲッコウガex|45678 / SV5a-045|[45678は083](https://www.pokemon-card.com/card-search/details.php/card/45678)。[045は45621](https://www.pokemon-card.com/card-search/details.php/card/45621)|
|F04|メガリザードンXex|48500 / M2-013|[48500は094](https://www.pokemon-card.com/card-search/details.php/card/48500)。[013は48353](https://www.pokemon-card.com/card-search/details.php/card/48353)|
|F05|オーガポン いしずえのめんex|name がオーガポンex（いしずえのめん）|公式名と相違。完全一致検索や外部リスト照合に影響し得る|
|F06|ブーメランエネルギー|officialText のタイプ表記が欠落|無色1個。types と供給処理は一致|
|F07|ミステリーガーデン|continuousEffects の宣言条件不足|引けないときの手札廃棄を許している。13番参照|
|F08|スグリ|defenderFilter が isPokemonEx のみ|Vも対象。20番参照|
|F09|エネルギーリサイクル|選択下限0|対象があれば1〜5枚。グッズだけを消費できる|
|F10|ジプソ|選択下限0|対象があれば1〜2枚。サポートだけを消費できる|
|F11|ロケット団のミュウツーex|パワーセーバーの使用制限なし|自分の場のロケット団のポケモン4匹以上が必要。条件未達でも攻撃できる|
|F12|ロケット団のミュウツーex|イレイザーボールが160固定|ベンチから2枚まで、1枚につき60追加。220、280を選べない|

F01〜F04は出典レコード内のカードIDと番号の矛盾。両版の対戦性能に差は確認されなかった。

### 3.2 使用後の0枚選択

[ガイドp.41、D-05](https://www.pokemon-card.com/assets/document/advanced_manual.pdf#page=41)では「まで選ぶ」の原則を定めている。ワザや非公開領域の手札・山札については別の規定がある。F09とF10は公開領域のトラッシュから選ぶトレーナーズに該当する。

基本鋼エネルギー2枚がトラッシュにある状態で、両カードとも選択画面の `min` が0で空配列を受け付けた。ジプソは鋼の付け先を選択後に再現。`js/catalog-engine.js` の2683行付近の `chooseCards` が `upTo` と `optional` の下限を0にしている。ほかのカードへの影響は未検証。

### 3.3 アプリ採用版と検証出典版の違い

以下の5種は各版の番号とカードIDがそれぞれ整合し、対戦性能も同じだった。出典の誤りとして集計していない。

|対象・採用版へのリンク|採用版|検証出典版|判定|
|---|---|---|---|
|[マツバの確信](https://www.pokemon-card.com/card-search/details.php/card/45215)|SV5K-069|[SV5K-092](https://www.pokemon-card.com/card-search/details.php/card/45535)|一致|
|[ゲノセクトex](https://www.pokemon-card.com/card-search/details.php/card/47605)|SV11B-069|[SV11B-172](https://www.pokemon-card.com/card-search/details.php/card/47996)|一致|
|[サマヨール](https://www.pokemon-card.com/card-search/details.php/card/45894)|SV6a-019|[MC-309](https://www.pokemon-card.com/card-search/details.php/card/49025)|一致|
|[プレシャスキャリー](https://www.pokemon-card.com/card-search/details.php/card/46220)|SVLN-015|[MC-658](https://www.pokemon-card.com/card-search/details.php/card/49374)|一致|
|[ブリジュラスex](https://www.pokemon-card.com/card-search/details.php/card/46266)|SV7a-037|[SV7a-088](https://www.pokemon-card.com/card-search/details.php/card/46334)|一致|

### 3.4 ポケモン25種の基本フィールド

弱点は×2、抵抗力は－30。「－」は該当なし。逃はにげる個数、取は通常のきぜつで相手が取るサイド枚数。25種のHP、タイプ、進化段階、弱点、抵抗力、にげるコスト、サイド枚数に不一致はなかった。

|カード・公式出典|収録版|HP|タイプ|段階|進化元|弱点|抵抗|逃|取|
|---|---|---:|---|---|---|---|---|---:|---:|
|[タケルライコex](https://www.pokemon-card.com/card-search/details.php/card/45199)|SV5K-053|240|竜|たね|－|－|－|3|2|
|[ユンゲラー](https://www.pokemon-card.com/card-search/details.php/card/47833)|M1S-037|80|超|1進化|ケーシィ|悪|闘|1|1|
|[フーディン](https://www.pokemon-card.com/card-search/details.php/card/47834)|M1S-038|140|超|2進化|ユンゲラー|悪|闘|1|1|
|[メガルカリオZex](https://www.pokemon-card.com/card-search/details.php/card/50912)|M7-057|330|鋼|1進化|リオル|炎|草|2|3|
|[ゲノセクトex](https://www.pokemon-card.com/card-search/details.php/card/47605)|SV11B-069|220|鋼|たね|－|炎|草|2|2|
|[オーガポン いしずえのめんex](https://www.pokemon-card.com/card-search/details.php/card/45756)|SV6-065|210|闘|たね|－|草|－|1|2|
|[メガシャンデラex](https://www.pokemon-card.com/card-search/details.php/card/50255)|M5-036|350|超|2進化|ランプラー|悪|闘|2|3|
|[メガスターミーex](https://www.pokemon-card.com/card-search/details.php/card/49654)|M3-021|330|水|1進化|ヒトデマン|雷|－|2|3|
|[オリーヴァex](https://www.pokemon-card.com/card-search/details.php/card/48787)|MC-071|310|草|2進化|オリーニョ|炎|－|2|2|
|[ノクタス](https://www.pokemon-card.com/card-search/details.php/card/50343)|M6-005|130|草|1進化|サボネア|炎|－|2|1|
|[ミカルゲ](https://www.pokemon-card.com/card-search/details.php/card/50252)|M5-033|60|超|たね|－|悪|闘|1|1|
|[パモ](https://www.pokemon-card.com/card-search/details.php/card/48372)|M2-032|60|雷|たね|－|闘|－|1|1|
|[チコリータ](https://www.pokemon-card.com/card-search/details.php/card/48732)|MC-016|70|草|たね|－|炎|－|1|1|
|[メガニウム](https://www.pokemon-card.com/card-search/details.php/card/47801)|M1S-005|160|草|2進化|ベイリーフ|炎|－|2|1|
|[ゲッコウガex](https://www.pokemon-card.com/card-search/details.php/card/45621)|SV5a-045|310|闘|2進化|ゲコガシラ|超|－|1|2|
|[メガリザードンXex](https://www.pokemon-card.com/card-search/details.php/card/48353)|M2-013|360|炎|2進化|リザード|水|－|2|3|
|[ロケット団のミュウツーex](https://www.pokemon-card.com/card-search/details.php/card/48585)|M2a-063|280|超|たね|－|悪|闘|3|2|
|[ダイゴのメタグロスex](https://www.pokemon-card.com/card-search/details.php/card/47278)|SVOD-007|340|鋼|2進化|ダイゴのメタング|炎|草|3|2|
|[サマヨール](https://www.pokemon-card.com/card-search/details.php/card/45894)|SV6a-019|90|超|1進化|ヨマワル|悪|闘|2|1|
|[ヨノワール](https://www.pokemon-card.com/card-search/details.php/card/45895)|SV6a-020|160|超|2進化|サマヨール|悪|闘|3|1|
|[コノヨザル](https://www.pokemon-card.com/card-search/details.php/card/46402)|SV8-062|140|闘|2進化|オコリザル|超|－|2|1|
|[メガアブソルex](https://www.pokemon-card.com/card-search/details.php/card/47771)|M1L-038|280|悪|たね|－|草|－|2|3|
|[ハリテヤマ](https://www.pokemon-card.com/card-search/details.php/card/50779)|M-P-167|150|闘|1進化|マクノシタ|超|－|3|1|
|[ブリジュラスex](https://www.pokemon-card.com/card-search/details.php/card/46266)|SV7a-037|300|鋼|1進化|ジュラルドン|炎|草|2|2|
|[マリィのオーロンゲex](https://www.pokemon-card.com/card-search/details.php/card/47259)|SVOM-007|320|悪|2進化|マリィのギモー|草|－|2|2|

### 3.5 特性・ワザ・発動条件

出典は3.4と共通。「無」は無色1個。効果は特性、ワザの記載順に示す。結果欄のF番号は3.1の指摘を参照。

|カード|特性|ワザとコスト|発動条件・ダメージ・効果|照合結果|
|---|---|---|---|---|
|タケルライコex|なし|はじけるほうこう・無／きょくらいごう・雷闘|手札を全て捨て6枚引く／基本エネルギーの廃棄枚数×70|一致|
|ユンゲラー|サイコドロー|ちょうねんりき・超|手札から進化時1回、2枚引く／30|一致|
|フーディン|サイコドロー|ハンドパワー・超|手札から進化時1回、3枚引く／手札枚数×2個のダメカン|一致|
|メガルカリオZex|ハドウシーカー|ダンシングフィスト・鋼鋼|バトル場で自分の番に1回、サポート1枚検索／120＋相手バトルポケモンがexなら120|一致|
|ゲノセクトex|メタルシグナル|プロテクトチャージ・鋼鋼無|自分の番に1回、鋼の進化2枚まで検索／150、次の相手の番に受けるダメージ－30|一致|
|オーガポン いしずえのめんex|いしずえのかまえ|ぶちやぶる・闘無無|特性を持つ相手のワザのダメージ無効／140、弱点・抵抗力・防御側効果無視。テラスタル|F05|
|メガシャンデラex|じゅばくのほのお|ファントムメイズ・超超|相手バトルポケモンのにげるコスト＋1／130＋にげるコスト×50|一致|
|メガスターミーex|なし|ジェットブロー・水／ネビュラビーム・無無無|120とベンチ50／210、弱点・抵抗力・防御側効果無視|F02|
|オリーヴァex|なし|オイルマシンガン・草／アロマシュート・無無無|6回選択、対象ごとに回数×20、弱点・抵抗力なし／160、自身の特殊状態を全回復|一致|
|ノクタス|なし|ちょくげきだん・無／パニッシュニードル・草|相手1匹に30／10＋相手の場の特性を持つポケモン数×50|一致|
|ミカルゲ|なし|たましいエンド・超|トラッシュにばけがくれ持ち13枚以上で相手2匹のダメカンを4倍に|一致|
|パモ|なし|なきごえ・雷／プチでんき・雷|次の相手の番に－30／10|一致|
|チコリータ|なし|なきごえ・無／タネばくだん・草草|次の相手の番に－20／30|一致|
|メガニウム|おいしげる|ソーラービーム・草草無無|自分の基本草を2個ぶんにする。重複なし／140|一致|
|ゲッコウガex|なし|しのびのやいば・水／ぶんしんれんだ・水無無|170、任意で1枚検索／2個捨て相手2匹に各120。テラスタル。22番保留|F03|
|メガリザードンXex|なし|インフェルノX・炎炎|捨てた炎エネルギーカード枚数×90|F04|
|ロケット団のミュウツーex|パワーセーバー|イレイザーボール・超超無|自分の場にロケット団のポケモン4匹以上必要／160＋ベンチのエネルギー2枚まで1枚につき60|F11・F12|
|ダイゴのメタグロスex|エクスブート|メタルスタンプ・鋼無無|自分の番に1回、基本超・鋼を各1枚まで検索し超・鋼に付ける／200|一致|
|サマヨール|カースドボム|おにび・超超|自分の番に1回、自己きぜつと相手1匹にダメカン5個／50|一致|
|ヨノワール|カースドボム|かげしばり・超超無|自分の番に1回、自己きぜつと相手1匹にダメカン13個／150、次の相手の番ににげられない|一致|
|コノヨザル|なし|あばれまわる・闘／みちづれファイト・闘無|130、自身こんらん／双方のバトルポケモンをきぜつ|一致|
|メガアブソルex|なし|デスピリオド・悪無／あくのかぎづめ・悪悪無|ダメカン6個ちょうどで相手きぜつ／200、相手の手札1枚を選んで捨てる|一致|
|ハリテヤマ|どすこいキャッチャー|ワイルドプレス・闘闘闘|手札から進化時1回、相手ベンチ1匹を呼ぶ／210、自身にも70|一致|
|ブリジュラスex|ごうきんビルド|メタルディフェンダー・鋼鋼鋼|手札から進化時1回、トラッシュの基本鋼2枚までを鋼に付ける／220、次の相手の番は弱点なし|一致|
|マリィのオーロンゲex|パンクアップ|シャドーバレット・悪悪|手札から進化時1回、基本悪5枚まで検索しマリィのポケモンに付ける／180とベンチ30|一致|

### 3.6 トレーナーズ15種・特殊エネルギー4種

HP、進化、にげる、弱点、抵抗力、サイド枚数は適用対象外。

|カード・公式出典|収録版|分類|効果・条件|照合結果|
|---|---|---|---|---|
|[マツバの確信](https://www.pokemon-card.com/card-search/details.php/card/45215)|SV5K-069|サポート|手札1枚を捨て、相手のベンチ数ぶん引く|本文一致・3番保留|
|[ふしぎなアメ](https://www.pokemon-card.com/card-search/details.php/card/48468)|M1S-082|グッズ|手札の2進化を対応するたねに重ねる。最初の自分の番・出したばかりは不可|一致|
|[タケシのスカウト](https://www.pokemon-card.com/card-search/details.php/card/47104)|SV9-096|サポート|たね2枚までまたは進化1枚を検索|一致|
|[ファイトアリーナ](https://www.pokemon-card.com/card-search/details.php/card/50933)|M7-078|スタジアム|各自の番に1回、ルールを持たない自分のポケモン全員を20回復|一致|
|[おいしいおむすび](https://www.pokemon-card.com/card-search/details.php/card/50401)|M6-063|グッズ|バトルポケモン30回復。トラッシュの同名1枚につき30追加、自身を除く|一致|
|[ジャンボアイス](https://www.pokemon-card.com/card-search/details.php/card/48413)|M2-073|グッズ|エネルギー3個以上のバトルポケモンを80回復|一致|
|[とくちゅうチョッキ](https://www.pokemon-card.com/card-search/details.php/card/50403)|M6-065|ポケモンのどうぐ|メガシンカex以外の装着者が相手のメガシンカexから受けるワザのダメージ－60|一致|
|[プリズムタワー](https://www.pokemon-card.com/card-search/details.php/card/50212)|M4-113|スタジアム|各自の番に1回、手札2枚を捨て1枚引く|本文一致・11番保留|
|[ミステリーガーデン](https://www.pokemon-card.com/card-search/details.php/card/48709)|M2a-187|スタジアム|各自の番に1回、手札のエネルギー1枚を捨て場の超ポケモン数まで引く|F07|
|[ロケット団のファクトリー](https://www.pokemon-card.com/card-search/details.php/card/47490)|SV10-097|スタジアム|各自の番に1回、この番に手札からロケット団のサポート使用済みなら2枚引く|一致|
|[ロケット団のレシーバー](https://www.pokemon-card.com/card-search/details.php/card/47483)|SV10-090|グッズ|名前にロケット団を含むサポート1枚検索|一致|
|[プレシャスキャリー](https://www.pokemon-card.com/card-search/details.php/card/46220)|SVLN-015|グッズ|ACE SPEC。山札のたねを好きなだけベンチへ|一致|
|[エネルギーリサイクル](https://www.pokemon-card.com/card-search/details.php/card/50068)|M3-101|グッズ|トラッシュの基本エネルギー5枚まで公開し山札に戻す|F09|
|[ジプソ](https://www.pokemon-card.com/card-search/details.php/card/50160)|M4-076|サポート|トラッシュの基本鋼2枚までを鋼1匹に付ける|F10|
|[スグリ](https://www.pokemon-card.com/card-search/details.php/card/49429)|MC-713|サポート|入れ替え、またはこの番相手バトル場のex・Vへ＋30|F08|
|[ロケット団エネルギー](https://www.pokemon-card.com/card-search/details.php/card/47491)|SV10-098|特殊エネルギー|超・悪2個ぶん。ロケット団のポケモン専用、適用外なら捨てる|本文一致・21番保留|
|[イグニッションエネルギー](https://www.pokemon-card.com/card-search/details.php/card/47708)|SV11W-086|特殊エネルギー|無色1個、進化なら3個。自分の番の終わりに捨てる|一致|
|[スパイクエネルギー](https://www.pokemon-card.com/card-search/details.php/card/47108)|SV9-100|特殊エネルギー|無色1個。バトル場で相手のワザのダメージを受けると攻撃者にダメカン2個|F01|
|[ブーメランエネルギー](https://www.pokemon-card.com/card-search/details.php/card/45639)|SV5a-066|特殊エネルギー|無色1個。装着者自身のワザで捨てた場合に元のポケモンに付け直す|F06・順序保留|

### 3.7 fieldStatus の監査記録

既存の fieldStatus は変更していない。confirmed-tcgdex、verified-tcgdex、confirmed-app-behavior 等の記録は公式確認の根拠に含めていない。

|フィールド|独立監査での状態|
|---|---|
|name|公式照合済み。F05に表記差|
|verificationSources.cardId、set、localId|公式照合済み。F01〜F04に不整合|
|hp、stage、evolvesFrom、weakness、resistance、retreatCost、prizeValue|対象ポケモン25種で不一致なし|
|types|ポケモン25種と特殊エネルギー4種で一致。公式タイプアイコンを確認|
|ability、costs、damage|テキストとワザコストを照合。F11・F12の処理欠落あり|
|officialText、subCategory|分類一致。F06に無色の欠落|
|declaration、effectProgram、continuousEffects|F07〜F12に指摘。未確定部分は2章参照|
|energyEffect|21・22・26番の未確定部分を除き確認|

## 4. 監査できなかった範囲と理由

### 4.1 公式で確認できなかった5項目

- **3 マツバの確信**　相手ベンチ0匹で使用条件の手札廃棄だけを行えるか、直接の裁定が見つからなかった。
- **11 プリズムタワー**　ガイドE-30のNのゾロアークex「とりひき」は山札0枚で使用できない。手札を捨てて引く構造から同様と類推したが、スタジアム固有の直接裁定は未確認。
- **21 ロケット団エネルギー**　[ダブルドラゴンエネルギーのQ&A](https://www.pokemon-card.com/rules/faq/search.php?regulation_faq=all&freeword=ダブルドラゴンエネルギー)にカイリューのドラゴンウェーブで1枚を異なるタイプ2個ぶんにする例がある。混色支払いの類推にとどまり、3通りを個別には確認できなかった。
- **22 3個ぶんで2個要求**　ガイドp.24はイグニッションエネルギー1枚で3個要求と1個要求を満たす例を示す。2個要求も同様と類推できるが直接例は未確認。
- **26 ブーメランエネルギー**　ワザのダメージや効果の後という記載はある。きぜつ・サイド取得との厳密な前後関係を示す裁定を確認できなかった。

### 4.2 対象外

残り277種、優先5デッキの全構成カードの網羅監査、Basic Boxを含む全デッキの性能評価、全収録版・レギュレーション・大会使用可否、全組み合わせの処理順・勝敗判定、CPUの戦略評価、Supabase公開済みカタログとの完全比較は対象外とした。

### 4.3 確認資料・実行検証

- `card-db/seed/decks-3-seed.json` の定義・アクション・fieldStatus・出典
- `js/catalog-snapshot.js` の採用版と定義、`js/catalog-engine.js` と `index.html` の実行処理
- `tools/selfplay/decks/` の優先5リスト
- スナップショットの content_hash は `3444098e89b959d63337cdbd8e59976b2fe58e55eb542b6b75a3f59aa468e8ec`

```text
node --test card-db/test/extension-2*.test.mjs card-db/test/extension-3*.test.mjs
tests 150
pass 150
fail 0
cancelled 0
skipped 0
todo 0
```

既存の盤面生成機能をメモリ上で使用し、次の挙動を追加確認した。

|盤面|観測結果|
|---|---|
|マツバの確信、相手ベンチ0匹|使用成功。手札1枚を捨ててドロー0枚|
|ジャンボアイス、進化ポケモンにイグニッション1枚|使用成功。80回復|
|ミステリーガーデン、超6匹・手札7枚|使用成功。エネルギーを捨てドロー0枚。公式と不一致|
|エネルギーリサイクル、対象あり|0枚で確定可能|
|ジプソ、対象あり|0枚で確定可能|
|ロケット団のミュウツーex、ロケット団1匹|攻撃可能。特性条件と不一致|
|ロケット団のミュウツーex、ロケット団4匹|追加選択なしで160ダメージ。追加効果欠落|

既存テスト150件の合格はテストの期待値との一致を示す。ミステリーガーデンでは期待値自体が公式裁定と異なる。

### 4.4 監査終了時の状態

監査時点では作業ツリーに変更なし。既存コード・定義・テストを変更せず、監査後の依頼により本文書のみを専用ブランチに追加した。
