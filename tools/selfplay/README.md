# 画面なし自己対戦CLI

CPU同士の対戦を、ブラウザを使わずに Node.js で回す。
設計は `docs/selfplay-cli-design-2026-12-13.md`（特に第15節）を参照。

## 使い方

```bash
# デッキA と デッキB を、担当側と先攻後攻の4通りを1組として25組（100試合）回す
node tools/selfplay/run.mjs --a dragapult-fire-v2 --b basicbox-v3 --pairs 25 --swap both \
  --seed-start 10000 --seed-end 19999 --out selfplay-results/exp-001

# 記録した試合を1つ回し直す（条件が記録時と違えば止まる。--force で続行）
node tools/selfplay/run.mjs --replay selfplay-results/exp-001/games.jsonl --game g000012

# 方針X と 方針Y の結果（同じ組のシードで回したもの）を組ごとの差で比べる
# 両方の meta.json と試合ごとの条件を照合し、違えば止まる（--force で続行）
node tools/selfplay/run.mjs --compare selfplay-results/x/games.jsonl selfplay-results/y/games.jsonl

# 変更前と変更後のエンジンで、同じ条件の試合ログが全部一致するかを確かめる（リファクタの確認）
# エンジンのソースが違うことは許し、全試合のログの一致を求める。1件でも違えば終了コード1
# 比べるのは、対戦開始時の release 固定の行の snapshot_hash を伏せたログ（logHashNorm）。
# カタログを作り直すとこの行だけが変わるため（ゲートBレビュー）。伏せない logHash の一致数も参考に出る。
# 片方が CLI 1.2.0 以前の記録（logHashNorm なし）なら、伏せない logHash で判定する
node tools/selfplay/run.mjs --compare-logs before/games.jsonl after/games.jsonl
```

評価の標準のドラパルトは `dragapult-fire-v2`（2026-12-17 決定）。`dragapult-fire-v1` は、過去の結果を再現するためだけに残している。

## 実験の要約（muse が読むためのファイル）

`selfplay-results/` は git に入れないので、解釈に要る数字だけを `analyze.mjs` で JSON にし、`docs/experiments/` に置いてコミットする。ログの本文や手元のパスは含めない。

```bash
# 処置と対照（同じシード・同じデッキで方針だけが違う2本）を比べる
node tools/selfplay/analyze.mjs --treat selfplay-results/p3-01-ver-treat --ctrl selfplay-results/p3-01-ver-ctrl \
  --label "P3-01 検証" --out docs/experiments/p3-01-ver-summary.json

# 1本の実行の内訳だけ
node tools/selfplay/analyze.mjs --run selfplay-results/exp-001 --out docs/experiments/exp-001-summary.json
```

| 項目 | 内容 |
|---|---|
| `conditions` | 実験ID、エンジンのコミットとソースのハッシュ、カタログのハッシュ、カード中身のハッシュ（`contentHash`。無い記録は「中身ハッシュ不明」）、デッキ、方針（`ID@resolvedHash`）、先読み、入れ替え方式、シード範囲 |
| `comparable` / `comparabilityProblems` | 処置と対照で、方針と先読み以外の条件が同じか |
| `pairedDiff` | 組を単位にしたデッキA の勝率の差（処置 − 対照）、95%信頼区間、0を含まないか |
| `logIdentity` | 処置と対照で `logHashNorm` が一致した試合の数（全体、コインの勝者別）。処置が効かないはずの試合が一致しているかの確認に使う |
| `logDiffCauses` | ログが違った試合の内訳（処置側の記録で分ける）。実際の繰り上げで既定と違う選択があった試合 `realPromotion`、それは無いが先読みの中の繰り上げで違った試合 `lookaheadOnly`、どちらも無い試合 `other`。CLI 1.5.0 以降の記録だけ |
| `treatment` / `control` | 試合数、失敗（理由別）、引き分け、平均ターン数、デッキA の勝率（Wilson の95%区間つき）をコインの勝者別・先攻後攻別・担当側別に。`promotions` はきぜつ後の繰り上げの集計（下記） |

## 引数

| 引数 | 意味 |
|---|---|
| `--a` / `--b` | デッキのID（`tools/selfplay/decks/<ID>.json`） |
| `--pairs N` | 入れ替えの組の数。合計の試合数は「組の数 × 1組あたりの試合数」 |
| `--games N` | 入れ替えなしで回す試合数（`--pairs` と同時には使えない） |
| `--swap side\|first\|both` | 1組の作り方。`side`＝担当側だけ入れ替えた2試合、`first`＝先攻後攻だけ入れ替えた2試合、`both`＝4通り（既定） |
| `--first you\|cpu` | 先攻を固定する（コインは投げたうえで上書き）。`--swap first` / `both` とは同時に使えない。指定しなければ、コインに勝った側がその側の方針（`chooseFirst`、既定は先攻）で選ぶ |
| `--seed-start` / `--seed-end` | シードの範囲（必須。11〜900,000,010）。組ごとに1つ使う。エンジンには混ぜたシード（`engineSeedOf`、`meta.json` の `seedMapping`）を渡す。連番のまま渡すと you 側の初手が偏るため（作業ログ第8節）。用途ごとの範囲と使用済みの範囲は `docs/experiments/ledger.md` |
| `--policy-a` / `--policy-b` | 方針のID（`tools/selfplay/policies/<ID>.json`。既定 `baseline`）。下の「方針」を参照 |
| `--promo-ref` | 繰り上げと入れ替えの判断の記録（`promotions`・`lookPromotions`・`switches`・`lookSwitches` の `diffFromBaseline`）で比べる相手の方針のID。既定はエンジンの既定（`CPU_POLICY_BASELINE`）。処置が既定そのものの実験（例: 対照が `promote-front-scored`）で、処置が効いた試合を数えるのに使う。記録だけに効き、試合の進み方は変えない。`meta.json` の `promoRef` に残る。CLI 1.6.0 |
| `--lookahead-a` / `--lookahead-b` | 先読みの `on` / `off`（既定は on） |
| `--lookahead-config` | 先読みのサンプル数・マージン（両側共通）。既定は `policies/lookahead-default.json` |
| `--out` | 出力先（既定 `selfplay-results/<実験ID>`。gitには入れない） |
| `--id` | 実験ID（既定は日時） |
| `--ledger "目的"` | `docs/experiments/ledger.md`（実験台帳）に1行追記する |
| `--turnLimit` など | 停止条件の上書き（`turnLimit` `actionLimit` `turnActionLimit` `timerLimit` `timeLimitMs` `stuckPendingPumps` `maxTiebreaks`） |
| `--quiet` | 途中経過を出さない |

## 方針

- 既定の方針は、エンジンの `js/cpu-policy.js` にある `CPU_POLICY_BASELINE`（今のCPUの順序・閾値・表そのもの）。画面の対戦も同じ既定値で動く。
- 方針ファイルは既定値との差分を `rules` に書く。`extends` で別の方針を継承できる（根は `baseline`）。規則には `id` と出典の `source`（G-xxx）が要る。
  - `kind: "order"` / `"param"`: `target`（`phaseOrder`、`promote.attackKO`、`chooseFirst` など、既定の方針にある項目）を `value` で置き換える
  - `kind: "guard"`: `forbid`（`type`、`cardName` など）に当たる手を、`condition`（ビューだけで評価）を満たすとき合法手から外す。`target: "attackGate"` は攻撃してよい条件
- `scope.deck` / `scope.vsDeck` を書いた方針は、そのデッキ・相手のときだけ使える（違えば止まる）。
- 実行時に、重ねた結果（解決後の方針）を `policies/A.resolved.json` / `B.resolved.json` に保存し、そのハッシュ（`resolvedHash`）と当てた規則のIDを `meta.json` と台帳に記録する。再生は `resolvedHash` が違えば止まる。
- 例: `l02-draw-before-search`（ドローのサポートを確定サーチのグッズより先に）、`l09-retreat-zero-hold`（きぜつ後の繰り上げでにげるコスト0を先に）、`choose-second`（コインに勝ったら後攻）。
- 設計: `docs/cpu-policy-design-2026-12-13.md`

## 出力

| ファイル | 内容 |
|---|---|
| `meta.json` | 実行した引数（`argv`）、エンジンのコミット、未コミットの変更の有無、カタログとソースのハッシュ、カード中身のハッシュ（`contentHash`、CLI 1.11.0）、デッキ・方針・先読み設定のハッシュ、停止条件 |
| `policies/*.resolved.json` | 解決後の方針（A・B） |
| `games.jsonl` | 1試合1行。勝者、終わり方、ログ全体のハッシュ（`logHash`。再生で照合する）と、release 固定の行の `snapshot_hash` を伏せ `content_hash` を除いたログのハッシュ（`logHashNorm`。`--compare-logs` で使う）、コインの勝者（`coinWinner`・`coinWinnerDeck`）と先攻（`firstPlayer`）と先攻の決め方（`firstChosenBy`: `forced`＝`--first`／`policy:you` など＝コインの勝者の方針）、区間（本戦／タイブレーク）ごとの準備とサイドを取った順、行動の回数、きぜつ後の繰り上げの記録（`promotions`。デッキA・B と経路 `attackKO`／`catalogKO` ごとに、回数 `n`、ベンチに2匹以上いた回数 `multi`、既定の方針なら違うポケモンを選んでいた回数 `diffFromBaseline`。CLI 1.4.0。比べる相手はそのときの既定（`--promo-ref` を付けたときはその方針）で、2026-12-13 に保留出し（G-L09）を既定に入れてからは保留出し入りの既定。それ以前の繰り上げは方針 `promote-front-scored` で再現できる）、先読みの仮の盤面での繰り上げ（`lookPromotions`。先読みは相手の繰り上げも相手の方針で予想するので、処置が相手の判断を変える経路になる。CLI 1.5.0）、入れ替えの判断（`switches`。デッキA・B ごとに、段 `switch` の `cpuSwitchDecision` が呼ばれた回数 `n`、保留出しの直後の盤面で呼ばれた回数 `held`、比べる相手の方針なら違う判断だった回数 `diffFromBaseline`、保留出しの直後の番に「にげる」で入れ替えた回数 `heldRetreats`。先読みの中の呼び出しは `lookSwitches`。CLI 1.7.0）、攻撃開始の条件（`gate`。デッキA・B ごとに、方針の `attackGate` の条件を満たさず合法な攻撃があった回数 `closed` と、そのうち比べる相手の方針なら攻撃していた回数 `stopped`、選んだ手が違った回数 `changed`（攻撃が合法でなくなるとほかの段の判断も変わるため。`stopped` を含む）。CLI 1.8.0）、最初の攻撃の番（`firstAttack`。デッキA・B ごとに、最初に攻撃したのが自分の何番目の番か。攻撃しなければ null。CLI 1.8.0）など |
| `summary.json` | 完走率、失敗の理由、組を単位にした勝率と95%信頼区間、Wilson の区間（参考）、担当側別・先攻後攻別の勝率、古いトレーナー処理に入った回数、時間とメモリ |
| `failures/<試合ID>.json` | 失敗した試合のログと盤面 |

## 注意

- 同じシードの組は「関連のある組」であって、同一の初期条件ではない（担当側や先攻を入れ替えると乱数の進み方が変わる）。
- カードの正確性と非公開情報の確認（設計メモ 第11節・第15.5節）が終わるまで、勝率を結論として扱わない。
- 1試合は別スレッドで回し、時間上限（既定10秒）を超えたら外から止めて失敗として記録する。
- 構成: `engine-host.mjs`（実行環境）、`setup.mjs`（対戦準備）、`match.mjs`（1試合）、`worker.mjs`（子スレッド）、`stats.mjs`（集計）、`run.mjs`（CLI）
