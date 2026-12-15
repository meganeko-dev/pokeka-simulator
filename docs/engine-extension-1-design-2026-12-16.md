# 設計メモ: エンジン拡張 第1弾（ゲートA用）

作成: Claude Code（2026-12-16）。依頼: `docs/engine-extension-request-2026-12-16.md`、前提: `docs/engine-extension-priorities-2026-12-16.md`（どちらもブランチ `cards/mega-lucario-z-metang`、commit `4421c85`）。

ゲートA: **条件付き承認**（`docs/engine-extension-1-gatea-review-2026-12-16.md`、commit `13a2f39`）。条件への対応は末尾の「ゲートAの反映」に書いた。

状態: **設計のみ。エンジン・seed は未変更。** 「確認済み」と書いた点は、`4421c85` のエンジンを画面なしで動かして確かめた。ほかはコードを読んだ結果である。

## 結論

- 第1弾の4拡張で **21行動** を解消できる見込み（attackCost 3、条件評価 7、計算しないダメージ 7、全量 4）。依頼の合計22との差は「しっぷうづき」で、別の仕組みが要るため第1弾から外すことを提案する（質問1）。
- タケルライコexは attackCost だけでは揃わない。**ツールスクラッパーはホワイトリストに登録しても何も起きない**（確認済み）。下の「5」の修正まで含めて1セットにする。
- 条件評価を既存の `evalDeclaration` に単純に置き換えると、**Basic Box のコライドンexが壊れる**。置き換え方を「2」に書いた。

## 1. attackCost 継続修正（3行動）

`continuousEffects` の `modify.field` に `attackCost` を足す。

| 行動 | appliesTo | operation | value |
|---|---|---|---|
| `bloodmoon-ursaluna-ex#a1` ろうれんのわざ | `$self` | `reduce` | `{attackName:"ブラッドムーン", energyType:"colorless", count:{kind:"prizesTaken", side:"opponent"}}` |
| `kyurem#a1` アンチプラズマ | `$self` | `set` | `{attackName:"トライフロスト", energyTypes:["colorless"]}`。`condition` は `hasCardInZone`（相手・discard・`nameIncludes:"アクロマ"`） |
| `nighttime-mine#a1` 夜の鉱山 | 両者の場、`filter:{isTerastal:true}` | `add` | `{energyTypes:["colorless"]}` |

- 実効コストを返す関数 `catalogAttackCost(state, sideKey, poke, atk)` を1つ作る。reduce は指定タイプの分だけを減らし、0未満にしない。
- 夜の鉱山とほかの2つが重なる場合は想定しない（ユーザー決定、2026-12-16）。夜の鉱山の対象はテラスタルだけで、キュレムもガチグマ アカツキexもテラスタルではないため。コード上の適用順は set → add → reduce に固定するが、裁定に基づくものではない。重なるカードが増えたら確認する。
- `prizesTaken` は「6 − その側の残りサイド」。第2弾の可変count（イライラバースト等）と同じ名前・形にする。
- 特性由来の効果は、特性がなくなっている間（ロケット団の監視塔など、`abilityNegatedIn`）は効かない。
- 印刷コスト `atk.cost` を直接読む場所をすべて実効コストに替える。
  - 使用可否: `energySufficient` と、その呼び出し6か所（`legalMoves`、`execAttack`、`execCpuAttack`、`updateStuck`、`cpuSwitchDecision`、`catalogAttackEntry`）
  - CPU: `cpuDeficit`、`cpuAttackDeficit`、`cpuAttachedEnergyGiveScore`、`cpuChooseCardsAuto`、先読みの脅威の見積もり（`cpu-lookahead.js`）
  - 表示: 必要エネルギーの文言とカード詳細。カード詳細は印刷コストのまま残し、ワザの選択画面は実効コストにする。
- 参照するのは残りサイドの枚数、トラッシュ、スタジアムだけで、すべて公開情報である。

## 2. 条件の汎用評価（7行動）

いまの `addIfCondition` は、`exists`／バトル場なら **filter を見ずに「exかどうか」だけ** を判定し、`not` も無視する。宣言だけ足すと逆の結果になる（確認済み）。

| 行動 | 盤面 | 正しい値 | いまの値 |
|---|---|---:|---:|
| ハングリージョー | 自分にダメカンなし | 120 | 270 |
| ビッグバイト（基本30＋230の形） | 相手（ex）にダメカンなし | 260 | 30 |
| ジュエルブレイク | 相手がテラスタルでないex | 100 | 330 |

`evalDeclaration` に一本化する。ただし、先に次の4点を直す。

1. **きぜつの原因 `cause` を渡す。** いまは捨てている。このまま一本化すると、コライドンex「ひひいろのキバ」（Basic Box）が、ワザのダメージ以外のきぜつでも+120になる。
2. **`exists` と件数を、実物のポケモンで判定する。** いまは名前だけを `cardMatchesFilter` に渡すので、`hasDamage` と `stage` が無視されて「一致」になる（`hasDamage` は確認済み）。`pokeMatchesFilter` に替え、そこに無い `isTerastal` を足す。
3. **`attachedEnergy` に `who:"source"` を実装する。** ヒトカゲの宣言に既にある形だが、エンジンは見ていない。いまは自分の場全体を数え、`filter.name` も無視する。
4. **`attachedEnergy` に `overAttackCost: n` を足す**（`atLeast` とどちらか一方）。「コストより2個多く」は「1」の実効コストを基準にする。

| 行動 | 条件 |
|---|---|
| `mega-sharpedo-ex#a2` ハングリージョー | 自分のバトル場、`hasDamage` |
| `regigigas#a1` ジュエルブレイク | 相手のバトル場、`isTerastal` |
| `paldean-tauros#a2` きあいタックル | 相手のバトル場、`stage:"stage1"` |
| `team-rockets-articuno#a2` ダークフロスト | `attachedEnergy`、`who:"source"`、名前「ロケット団エネルギー」、1個以上 |
| `mega-excadrill-ex#a2` マキシマムドリル／`jellicent-ex#a2` パワープレス | `attachedEnergy`、`who:"source"`、`overAttackCost:2` |
| `mega-mawile-ex#a2` ビッグバイト | 相手のバトル場、`hasDamage`。式は新しい `setIfCondition {value:30}` |

- ビッグバイトは「基本30＋230」ではなく `setIfCondition` を勧める。基本値を30にすると、印刷値260を使う表示とCPUの評価がずれるため（質問2）。
- CPUの見積もり `cpuEstDamage` には別の条件判定が写してあり、カード名に「ex」が入るかで判定している。同じ評価関数を呼ぶ形に替える。副作用として、メレシー「カウンタージュエル」の+100が見積もりに入り、メレシー入りデッキではCPUの判断が変わりうる（いまは漏れている）。Basic Box／ドラパルトにメレシーは入っていない（確認済み）。

## 3. 計算しないダメージ（7行動）

`damage` に真偽値を3つ足す: `ignoreWeakness`、`ignoreResistance`、`ignoreEffectsOnDefender`。既存の `ignoreWeaknessResistance`（ソルロック）は「弱点と抵抗力の両方」としてそのまま残す。

| 行動 | フラグ |
|---|---|
| `crustle#a2` グレートシザー／`ns-zekrom#a1` ひきさく／`mega-lopunny-ex#a2` スパイクホッパー | `ignoreEffectsOnDefender` |
| `ogerpon-cornerstone-mask-ex#a2` ぶちやぶる／`mega-starmie-ex#a2` ネビュラビーム | `ignoreWeaknessResistance`＋`ignoreEffectsOnDefender` |
| `cynthias-gible#a1` いわとばし | `ignoreResistance` |
| `arboliva-ex#a1` オイルマシンガン | `damage` **ステップ** 側に `ignoreWeaknessResistance` |

- `ignoreEffectsOnDefender` は、相手の **バトルポケモン** への置換・予防効果（`attackDamage` と、`attackDamageOrEffect` のダメージ部分）を飛ばす。ワザの追加効果への予防は飛ばさない。第2弾の被ダメージ軽減も、このフラグで飛ばす前提で作る。
- 直す場所は `calcAttackDamage`（本体と差し替え側）、`damageAgainstTarget`、`damage` ステップ、`cpuEstDamage`。
- オイルマシンガンは `repeat` 6回 × 20ダメージで書く。いまは正しいが、被ダメージ軽減が入ると20ごとに軽減されてしまう。第2弾でまとめて1回のダメージにする（質問3）。
- 「シロナのミカルゲ」は `ignoreWeakness` を使えるが、可変countも要るので第2弾で解消する。優先順位文書の「9行動」の残り1つは、`sourceNote` からは特定できなかった（質問4）。

## 4. `count:"all"`（4行動）

- `chooseCards` の `all` を「候補の全量を強制」と定める。選ぶ余地が無いので選択画面は出さず、そのまま束縛する。`countVal` は `all` で `Infinity` を返す。いまは0枚になる（確認済み）。
- 対象は `kyurem#a2`、`ns-darmanitan#a2`、`cynthias-garchomp-ex#a2`、`ceruledge-ex#a2`。どれも `from` は `attached`／`attachedTo:"source"`、filter は energy。
- 既存の `moveCards`／`discard` に `zone:"attached"` を直接書く方法は使わない。`attachedTo:"source"` のとき **filter が無視され、どうぐまで動く** ため（確認済み）。この不具合は収集ブランチの `mega-skarmory-ex#a1`（エネルギーを山札にもどす）に既に影響している。filter が効くよう、エンジンを同時に直す。**この修正とテスト（エネルギーだけが山札にもどり、どうぐは残る）は第1弾の完了条件に含める。**

## 5. タケルライコexの仕上げ

未登録3種のうち、ハイパーボールとシアノは本体側の実装で動く。残るツールスクラッパーは、次の5点が要る。

1. `CAT_TRAINER_PROGRAMS` に登録する。
2. どうぐの分類が seed で「どうぐ」3種と「ポケモンのどうぐ」5種に割れている。ツールスクラッパーの filter は後者なので、ふうせん・ヒーローマントが候補に出ない（確認済み）。**seed は触らず**、エンジンの `normSub` で同じ分類とみなす。
3. `attachedItems` の `owner:"both"` が自分側しか見ない（確認済み）。両側を見るように直す。
4. CPUの自動選択は、自分のどうぐも捨ててしまう（確認済み）。相手のどうぐだけを選ぶようにする。
5. ヒーローマントを外すと最大HPは下がる（確認済み）が、トレーナーズの後にきぜつの判定を呼ぶ箇所がコード上に見当たらない。実装時に再現テストを書き、必要なら判定を足す。

どうぐが1枚も無いときは使えないよう、`hasCardInZone` に `zone:"attached"` を足して宣言要件にする。この修正は、ツールスクラッパーが入っているほかの5デッキにも効く。

## 既存デッキへの影響

- Basic Box／ドラパルトに、attackCost・3つのフラグ・`all`・`owner:"both"` を使うカードは無い。触れる経路は、コライドンexとファイヤーの `addIfCondition`、ファイアローex・ガラスのラッパなどの `exists`、マシマシラの `attachedEnergy`。
- **目標は既存2デッキのログの完全一致。** 基準の1,200戦を `--compare-logs` で比べ、1試合でも違えば原因を説明するまで先へ進まない。
- 判断が同じでも **`engineSourceHash` は必ず変わる**。`catalog_hash` は、エンジン側では不変、seed の宣言を足した収集ブランチで変わる。AI実験の対照は、マージ時に新しいハッシュで取り直す。実験を並行して回す場合、その途中でこのエンジンを取り込まない。

## 実装場所と順番

1. `main` から `engine/extension-1` を切り、エンジン・検証器・テストだけを変える。カードがまだ無いので、テスト用の行動を差し込んで確かめる。起点は、フェアリーゾーンを直して基準を取り直した後の `main` とする。ここで既存2デッキの回帰をとると、差はエンジン由来だけになる。
2. 収集ブランチに `engine/extension-1` を取り込み、seed の宣言21件と `UNIMPLEMENTED` からの削除、スナップショットの再生成を行う。Supabase には再投入しない。
3. コミットは拡張ごとに分ける。順番は 2 → 1 → 3 → 4 → 5（`overAttackCost` は 1 の後に足す）。

テストは、21行動それぞれに「条件が成立する盤面」と「しない盤面」を付ける。ほかに、コライドンexの原因判定、全経路の実効コスト、特性がなくなったときのコスト、相手の手札や山札を入れ替えてもCPUの判断が変わらないことを確かめる。

## 範囲外（記録だけ）

- `damage` ステップは、パワープロテイン等の加算と、メレシーの「ダブルタイプ」を計算に入れない。
- `cpuEstDamage` は、相手の予防効果（イワパレス等）を見ない。
- テツノイバラex・ハバタクカミの「特性をなくす」宣言は、エンジンに未接続。
- 第1弾の後も、同名別文面の問題と未接続の継続効果は残る。タケルライコexがゼロになっても、それだけで対戦評価可能とは言わない。

## ゲートAの反映（2026-12-16）

必須の修正:

1. **フェアリーゾーンを先に単独で直す。** 順番は「フェアリーゾーンの修正 → 基準1,200戦の取り直し → 第1弾」。内容は下の「既存の不具合」に書いた。
2. **`cpuEstDamage` の差し替えで既存デッキのログが一致しなかったとき。** 差し替えは単独のコミットにし、その前後で1,200戦を比べる。1試合でも違えば差し替えを第1弾から外し、別の変更として扱う。「原因を説明できたので進む」とはしない。既存2デッキで条件付きダメージを使うのはコライドンexとファイヤーだけで、一致する見込みである。
3. **メガエアームドexの filter 不具合** は、修正とテストを第1弾の完了条件に入れた（「4」）。

提案:

- `setIfCondition` は `addIfCondition` と対の形にする: `{op:"setIfCondition", value:30, condition:{…}}` と `{op:"addIfCondition", amount:150, condition:{…}}`。
- オイルマシンガンは `UNIMPLEMENTED` から消えるので、seed の `sourceNote` とテストの注記の両方に「第2弾で1回のダメージにまとめる」と残す。
- 印刷コストを読む場所は grep で洗い出した（`main` の `1389c86`）。`cpu-policy.js` と `tools/selfplay/` には無い。

| 場所 | 行 | 扱い |
|---|---|---|
| `index.html` `energySufficient` | 4163 | 実効コストに替える（呼び出しは 3120、4209、4223、4245、4453 と `catalog-engine.js` 2643） |
| `index.html` `legalMoves`／`execAttack` の文言 | 3121、4209 | 実効コストに替える |
| `index.html` `cpuDeficit` | 4289 | 実効コストに替える |
| `index.html` `renderCmdSheet`（ワザの選択） | 3860 | 実効コストに替える |
| `index.html` `cardDetailTextHTML`（カード詳細） | 1952 | 印刷コストのまま |
| `catalog-engine.js` CPUの補助4か所 | 1538、1619、1624、1705 | 実効コストに替える |
| `cpu-lookahead.js` 脅威の見積もり | 122 | 実効コストに替える |

  取り漏らしを防ぐため、`.cost` を直接読む場所が許可した一覧だけであることを調べるテストを付ける。

質問の結果:

1. しっぷうづきは第1弾から外す。単独の小さな拡張にする。
2. `setIfCondition` を足す。
3. オイルマシンガンは20×6回で解消扱いにする。
4. 集計の内訳は **特定できないまま進める**（museも特定できなかった）。`sourceNote` を再確認した範囲では、条件評価に当たるのは本メモの7行動としっぷうづき、計算しないダメージに当たるのは7行動とシロナのミカルゲである。
5. フェアリーゾーンが「相手のバトルポケモンにかかっている効果」に含まれるかは **未確認**。弱点を計算する形で仮実装する。

## 既存の不具合（第1弾とは別件。2026-12-16 に修正）

> `fix/fairy-zone` で直した（`5864d68` ダメージ計算、`a633d54` CPUの見積もり。`main` には未マージ）。結果は作業ログ第24節と台帳「修正: フェアリーゾーンの向き」にある。以下は直す前の記録。

**フェアリーゾーンの向きが逆。** 現在の `main` にあり、Basic Box 対ドラパルトの基準対戦に直接かかわる。

- 文面: TCGdex SV9-033 は「相手の場の{N}ポケモン全員の弱点は、すべて{P}タイプになる」。`{N}` はドラゴンの記号。seed の officialText と宣言では、この記号が抜けて「相手の場のポケモン全員」になっている。公式カードDBでの再照合はまだ。
- 実装: `catalogWeaknessOverrideType` は、**攻撃側** がドラゴンで、**防御側** の場にピッピexがいるときに、攻撃のタイプを超とみなす。
- 確認済みの結果（100ダメージのワザ、`main` の `1389c86`）:
  - ピッピex → タケルライコex: 100（文面どおりなら200）
  - タケルライコex → コライドンex（防御側のベンチにピッピex）: 200（文面どおりなら100）
- 影響しうるもの: ドラパルトexもドラゴンなので、基準の1,200戦と、P3-01〜P3-07の測定値。とくにP3-06A（ピッピ先行）。影響の大きさは未測定。
- CPUの見積もり `cpuEstDamage` は、フェアリーゾーンをまったく見ていない。

基準の2デッキで影響する組み合わせ（リストで確認）。どちらも Basic Box に不利な方向である。

- Basic Box の超タイプ（ピッピex、ラティアスex）→ ドラパルト側のドラゴン（ドラメシヤ、ドロンチ、ドラパルトex）: 2倍になるべきなのに、ならない。
- ドラパルト側のドラゴン → Basic Box のコライドンex（超弱点）: ピッピexが場にいると、誤って2倍になる。

修正の進め方:

1. ダメージ計算を直す。**防御側** がドラゴンで、**攻撃側** の場にピッピexがいるとき、防御側の弱点を超にする。`calcAttackDamage`、`damageAgainstTarget`、`damage` ステップの3経路で同じ関数を使う。
2. `cpuEstDamage` も同じ関数を使う。CPUが2倍を知らないままだと、ピッピexの打点を見誤るため。ダメージ計算とは別のコミットにし、影響を分けて測る。
3. 基準1,200戦を取り直し、台帳に新しい指紋を残す。museの指定どおり、**ピッピexが場に出た試合の割合** と **弱点の変更が結果を変えた試合の割合** を数える。後者は、同じシードで修正前後の勝者を比べて数える。
4. P3-06A の測り直しは、この数字を見てから決める。

seed の officialText と宣言にドラゴンの記号を戻す作業は、カード収集側が担当する（museの回答）。エンジンは宣言ではなくコードで判定しているので、この修正は seed の訂正を待たずに進められる。
