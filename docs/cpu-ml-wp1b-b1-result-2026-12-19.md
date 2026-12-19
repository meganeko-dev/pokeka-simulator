# CPU機械学習移行 WP-1B B1 結果（判断環境の骨格・判断種別の一覧）

- 日付: 2026-12-19
- ブランチ: `feat/wp1b-b1-decision-env`（土台 main `8096d7c`）
- 段階計画: `docs/cpu-ml-wp1b-stage-plan-2026-12-19.md` の B1
- 仕様書: `docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md`（第1節の棚卸し、第2節の判断APIの契約、第5節の必須シナリオ）
- 範囲外（この段階では行わない）: 判断の外部化（B2 以降）、観測の allowlist、トラッカー、モデルの学習

## 0. 要点

{{SUMMARY}}

## 1. 作ったもの

### 1.1 影の記録（エンジンの判断の点）

今の CPU が判断を決めた場所で、決めたものをそのまま `window.__decisionTap` に渡す1行を足した。
`window.__decisionTap` が無いとき（ブラウザ、普通の自己対戦）は何もしない。
渡すだけで、盤面・乱数・ログを変えない。エンジンが選ぶものも、選ぶ順も変えていない。判断の口（外の方策に選ばせる口）はまだ無い。

| 記録の点 | 場所 | 判断種別 | 棚卸しの行 |
|---|---|---|---|
| 番の行動 | `cpuRunTurn`（`cpuChooseAction` の直後。手が無いときは暗黙の STOP） | action | T-02〜T-16 |
| 進化させる相手（対象の指定が無いときの並べ替え） | `execAutoMove` の evolve | action（B2 で候補に展開） | T-04 |
| にげるコストの支払い | `payRetreatCost` | retreatPayment | T-15 |
| CPU の追加ドロー（人間のマリガンの後） | `doOwnMulligan` | extraDraw | S-04 |
| 最初のバトル場・ベンチ | `cpuPlaceSide` | setupActive、setupBench | S-06、S-07 |
| サイドの位置（バトル場・ベンチのきぜつ） | `processKOQueue`、`processOneBenchKO` | prizePosition | K-01、K-02 |
| 繰り上げ | `processKOQueue`（attackKO）、`execCatalogAbility`（catalogKO） | promote | K-03、E-16 |
| 効果の中の選択（CPU の経路） | `requestSelection`（各呼び出しに `decisionKind` を付けた） | search、lookTop、chooseCards、energyUnits、choosePokemon、chooseOption | E-01〜E-07、E-09、E-12 |
| 数を選ぶ（CPU） | `chooseNumber` の CPU の経路 | chooseNumber | E-08 |
| 任意効果（CPU）、進化したときの特性 | `optional` の手順、`catalogOnEvolve` | optional | E-10 |
| トレーナーの手札コスト（CPU） | `applyTrainer` の自動側 | handCost | E-11 |
| マイティチェンジ（CPU） | `processMightyChangeQueue` | mightyChange | E-13 |
| ベンチ上限の超過（CPU） | `processOneBenchOverflow` | benchOverflow | K-05 |
| 先攻・後攻、自己対戦の追加ドロー | `tools/selfplay/setup.mjs`（自己対戦の準備） | firstPlayer、extraDraw | S-01、S-04 |
| 暗黙の代替（照合の下地） | 手貼りの対象なし、にげる先なし、エンジンが手を拒否 | 記録だけ（note） | 仕様書 第2.6節 |

### 1.2 判断環境（`tools/decision-env/`）

| ファイル | 中身 |
|---|---|
| `env.mjs` | `createDecisionEnv`、`start`、`advanceUntilDecision`、`submit`、`stateFingerprint`、`abort`。拒否の検査（`checkSubmit`）と照合（`reconcile`） |
| `worker.mjs`、`bridge.mjs` | 試合を子スレッドで動かし、記録の点で `Atomics.wait` で止める。エンジンは判断をその場で（同期的に）決めるので、判断のところで本当に止めるための仕組み |
| `shadow.mjs` | 生の記録を判断の形（仕様書 第2.2節）にする。候補0件・1件などを自動で進める区分 |
| `fingerprint.mjs` | 状態の指紋（`S` 全体、乱数の状態、ログの行数と全文の sha256） |
| `loop-detector.mjs` | ループの検出 |
| `kinds.mjs` | 判断種別の一覧と、棚卸しの54行との対応 |
| `jobs.mjs` | 試合の設定を自己対戦 CLI と同じ作り方で作る |
| `coverage.mjs`、`coverage-table.mjs` | 判断種別ごとの到達回数を数え、網羅の表にする |

自己対戦の `tools/selfplay/match.mjs` に、無ければ何もしない口を2つ足した（`onEngine`：エンジンを作った直後、`onPump`：自動の処理を1回進めた後）。

**B1 での `submit`**: 判断の口がまだ無いので、エンジンは教師（今の CPU）の選択で進む。
そのため `submit` が受け付けるのは教師と同じ選択だけで、違う選択は `shadowOnly` で拒否する（状態は変えない）。
拒否の code は仕様書の5つ（`staleDecision`、`unknownCandidate`、`duplicate`、`masked`、`constraint`）に、この `shadowOnly` を足した6つ。

**複数選択**: 1つずつの段階に分けて出す（仕様書 第2.8節）。段階ごとに `decisionId` を新しくし、前の段階の ID は古い判断として拒否する。
`min` 以上選んだら `STOP` を候補に足す（`exact` のときは `max` ちょうどまで出さない）。

**外に出さない判断**（記録だけ。`autoResolvedReason`）:
- `empty`: 候補が0件。見るだけで選べるものが無い（`max` が0）ものを含む。
- `single`: 候補が1件。または候補を全部取るしかない。にげるコストの支払いは、名前の組み合わせが1通りのとき。
- `hiddenPositions`: サイドの位置。中身が分からない位置は判断にしない（仕様書 第2.4節）。記憶で分かる場合を判断にするのは B4。
- `teacherIllegal`: 教師が候補（`legalMoves` で `legal` の手）にない手を選んだ。エンジンがその手を拒否し、CPU が選び直す（第4.2節）。

**記録の項目**: 判断1つにつき、仕様書 第2.11節の項目（`decisionId`、`seq`、`kind`、`actor`、`legalMask`、`chosen`、`logProb`、`value`、`reward`、`done`、`truncated`、`endReason`、`overriddenBySafety`、`safetyReason`、`teacherChoice`、`autoResolvedReason`、`observationHash`、`candidatesHash`）の欄を作った。モデルの値（`logProb` など）と観測の指紋は、まだ null。

**候補ID**: B1 では仮のもので、エンジンが作った候補の並びの番号（`c0`、`c1`、…）。
山札のサーチの候補の並びは山札の並びに依ることがあるので、このままでは学習に使えない。定義ID と重複数による安定順は B3 で入れる。
観測（`observation`）は B6 で allowlist から作る。B1 では null。

### 1.3 ループの検出

仕様書 第2.9節の条件のうち、自己対戦がすでに見ている行動数の上限（`actionLimit`、`turnActionLimit`）以外を `LoopDetector` で見る。

| 理由 | 条件 | 初期値 |
|---|---|---|
| `timerLimit` | 自動の処理の回数 | 200,000 |
| `turnLimit` | 番の数 | 80 |
| `stateCycle` | 判断を挟まずに、前に出た別の状態に戻った（A→B→A） | 2回目で止める |
| `sameStateRepeat` | 判断を挟まずに、同じ指紋が続けて出た | 50回まで許す |
| `decisionCycle` | 同じ状態で同じ選択 | 50回まで許す |

仕様書は「同じ指紋が判断を挟まずに2回出たら止める」としていた。
しかし、何もしない処理（演出の待ちなど）でも同じ指紋が続けて出る。主対面4試合（シード4,100〜4,103、先読みなし）の実測では、自動の処理454回のうち83回が直前と同じ指紋で、前の状態に戻ったのは0回だった。
そこで、続けて同じ指紋は50回まで許し、前の別の状態に戻ったら止める形にした（仕様書 第2.9節にも書き足した）。
止めたときは、試合を `loopDetected` の失敗として終え、`advanceUntilDecision` は `terminal:true, truncated:true, reason:'loopDetected'` を返す。

## 2. 判断種別の一覧（B1 で確定）

判断APIの網羅率の分母にする一覧。棚卸しの54行は漏れの確認に使い、分母には使わない（仕様書 第1.6節）。

| # | 判断種別 | 棚卸しの行 | 口を付ける段階 | 複数選択 | 備考 |
|---:|---|---|---|---|---|
| 1 | firstPlayer | S-01 | B4 | いいえ | 先攻を外から決める自己対戦（--swap both）では判断にならない |
| 2 | extraDraw | S-04 | B4 | いいえ | 候補は0〜上限の枚数。人間がマリガンしたときの CPU 側も判断にする |
| 3 | setupActive | S-06 | B4 | いいえ |  |
| 4 | setupBench | S-07 | B4 | はい | 1匹ずつ選び、STOP 可。0匹も選べる |
| 5 | action | T-02、T-03、T-04、T-05、T-06、T-07、T-08、T-09、T-10、T-11、T-12、T-13、T-14、T-16 | B2 | いいえ | 番の行動。手貼り・進化・にげるは対象まで展開した1段の候補にする（仕様書 第2.3節）。暗黙の STOP は endTurn |
| 6 | retreatPayment | T-15 | B4 | はい（条件付き） | 支払いの組み合わせが2通り以上のときだけ判断にする |
| 7 | search | E-01、E-12、L-01、L-03、L-04 | B3 | はい | E-12（並べる順）は ordered の制約。L-01・L-03・L-04 は B5 でカタログへ移した後この種別になる |
| 8 | lookTop | E-02、E-12 | B3 | はい |  |
| 9 | chooseCards | E-03、E-12 | B3 | はい | 手札・トラッシュ・場のカード。スタジアムやどうぐのトラッシュも含む（発生源の効果ごとの内訳は網羅の表） |
| 10 | energyUnits | E-04 | B3 | はい | 付いているエネルギーを単位で選ぶ。足りない選び方のあと続けて選ぶときは、別の判断として出す |
| 11 | choosePokemon | E-05、E-06、E-07、L-01 | B3 | はい | E-06（繰り返しの配分）は1回ずつ別の判断（repeatIndex）。E-07（効果で付ける相手）を含む |
| 12 | chooseNumber | E-08 | B3 | いいえ |  |
| 13 | chooseOption | E-09 | B3 | いいえ |  |
| 14 | optional | E-10 | B3 | いいえ | 任意効果を使うか。進化したときの特性を使うか（onEvolve）も含む |
| 15 | handCost | E-11、L-02 | B3 | はい |  |
| 16 | mightyChange | E-13 | B3 | いいえ | 仕様書 第2.2節の kind の列に無かったので足した |
| 17 | promote | E-16、K-03 | B3/B4 | いいえ | E-16（効果のきぜつ）の口は B3、K-03（ワザ・ポケモンチェックのきぜつ）は B4 |
| 18 | prizePosition | K-01、K-02 | B4 | はい（条件付き） | 位置の中身が正当な記憶で分かるときだけ判断にする（仕様書 第2.4節）。B1 では常に非公開として自動で進める |
| 19 | benchOverflow | K-05 | B4 | はい |  |

判断にしない行（記録だけ）:

| 区分 | 行 |
|---|---|
| 強制処理 | S-03、T-01、E-15、K-04、K-06、K-07 |
| 確率処理 | S-02、S-09、E-14 |
| UI確認 | S-05、S-08 |
| 仮想（先読みの中の判断） | T-17。数えるだけ |
| 到達確認 | L-05。到達したら試験は失敗。どちらの分母にも入れない |

仕様書 第2.2節の `kind` の列からの変更:
- `mightyChange`（E-13）を足した。
- `attachTarget`・`evolveTarget`・`retreatTarget` は、別の判断ではなく `action` の候補の展開（「行動×対象」の1段、仕様書 第2.3節）に入れた。
- `order`（E-12）は、別の判断ではなく、選択の制約 `ordered` にした（選んだ順が並べる順。仕様書 第2.8節）。

この対応は `tools/decision-env/kinds.mjs` にあり、試験（`card-db/test/decision-env.test.mjs`）で、54行がすべてどれかの種別か記録だけの区分に入ること、L-05 が到達確認だけであることを確かめている。

### 2.1 内訳として確かめた項目（仕様書 第1.6節）

| 項目 | 確かめたこと | 判断種別での扱い |
|---|---|---|
| 同時に誘発する効果の処理順 | 今のエンジンには、処理順をプレイヤーに選ばせる場面が無い。`setPending` の種類（acknowledge、catalogPick、costDiscard、extraDraw、prize、promote、searchSelect、targetPokemon）に順を選ぶものは無く、誘発はコードの順（マイティチェンジの待ち行列、きぜつの待ち行列など）で処理する | 強制処理として記録だけ（シナリオ21 は「選べないので強制処理」の形で B3 に書く）。将来、順を選べる効果を入れるときは新しい判断種別にする |
| 相手に選ばせる効果（`actor` と `effectOwner` が違う） | main（`8096d7c`）には未統合（`feat/same-name-cards` の `5a5f71c`）。main では、相手に選ばせる効果も効果を出した側が選んでいる。影の記録の `effectOwner` は、今は常に `actor` と同じ（第4.1節の `effectOwnerDiffers` は0回） | 判断の形に `effectOwner` の欄を持つ。統合した後に B3 のシナリオ22 で確かめる |
| E-03〜E-05 の内訳 | 影の記録の発生源（効果の名前）で数えた（第4.1節の発生源の上位）。スタジアムやどうぐのトラッシュ、エネルギーの移動は、それぞれ chooseCards・energyUnits・choosePokemon の発生源として現れる | 種別は分けず、発生源の内訳を網羅の表の付記に残す |
| 準備の配置（両側の順、戻す、途中変更） | 配置は自分が先、相手が後の固定の順（`placeYou` → `placeCpu`）。人間は置いた配置を戻せる（`unplacePoke`）。CPU は `cpuPlaceSide` で点数の順に一度に置き、戻さない | setupActive（1回）と setupBench（1匹ずつ、STOP 可）。配置を戻す操作を候補に出すかは B4（シナリオ23） |
| サイドの位置が記憶で分かる場合 | 今の CPU は位置ID の先頭から取る（観測の位置IDだけを使い、中身は見ない）。影の記録では、全部 `hiddenPositions` として自動で進めた | prizePosition は条件付きの判断。記憶で分かる場合の判定は B4（シナリオ25） |
| 候補0件・1件 | 種別ごとに `empty`・`single` として数えた（第4.1節の表） | 外に出さず、記録だけ |
| 候補がすべて無効 | B1 では `legalMask` が常に全部真なので起きない | 安全層を入れるときに試験する（B2 のシナリオ16） |
| 選んでいる途中で条件が変わる | CPU は一度に全部選ぶ。足りない選び方のあと続けて選ぶ効果（付いているエネルギーの単位、エネルギーを1枚ずつ付ける相手）は、エンジンが続きを別の選択として聞き直す | 聞き直しは別の判断として出す（energyUnits、choosePokemon）。B3 で確かめる |

## 3. 網羅の表の形

段階ごとに、判断種別1つにつき1行で、次の列を記録する（B2〜B7 も同じ形）。表は `node tools/decision-env/coverage-table.mjs <coverage.mjs の結果…>` で作る。

| 列 | 中身 |
|---|---|
| 判断種別 | 第2節の一覧 |
| 棚卸しの行 | 対応する棚卸しの行 |
| 口を付ける段階 | B2〜B4 |
| シナリオ試験 | その種別の必須シナリオの結果（通った／失敗／保留）。B1 のシナリオ17〜19 は種別によらない受け付けの試験なので、表の外に書く |
| 自己対戦での到達 | 影の記録で、その判断の点に来た回数。主・軽い・重いの3対面×先読みあり／なし（基準14組は B7 で足す） |
| 外に出す判断 | 到達のうち、`empty`・`single`・`hiddenPositions`・`teacherIllegal` を除いた回数 |
| API で外に聞いた回数 | 判断の口を付けた種別で、外の方策に聞いた回数。B1 は口が無いので全部0。B2 以降で「外に出す判断」と一致することを確かめる（段階計画の B2 の C3） |
| 到達しない場合の扱い | 到達不能として分ける（理由を書く）／シナリオで補う |

## 4. 結果

### 4.1 B1 の網羅の表（影の記録での到達回数）

条件:
- 対面: 主（dragapult-fire-v2 vs basicbox-v3）、軽い（mega-sharpedo-v1 vs basicbox-v3）、重い（crustle-v1 vs basicbox-v3）。方針は baseline、先読みの設定は `lookahead-default.json`。
- 先読みあり／なし、それぞれ25組×4通り（`--swap both` と同じ作り方）＝100試合。6条件で計600試合。
- シード 9,100〜9,124（動作確認用の範囲。結論には使わない）。
- 各試合を判断環境で、出てきた判断に教師の選択を `submit` して最後まで進めた。
- コミット `{{COMMIT}}`、エンジンのソースのハッシュ `{{SRCHASH}}`。

{{TABLE}}

### 4.2 見つかったこと

{{FINDINGS}}

### 4.3 合格条件ごとの結果

{{CONDITIONS}}

## 5. 未確認事項

{{OPEN}}
