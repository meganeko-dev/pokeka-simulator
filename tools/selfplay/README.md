# 画面なし自己対戦CLI

CPU同士の対戦を、ブラウザを使わずに Node.js で回す。
設計は `docs/selfplay-cli-design-2026-12-13.md`（特に第15節）を参照。

## 使い方

```bash
# デッキA と デッキB を、担当側と先攻後攻の4通りを1組として25組（100試合）回す
node tools/selfplay/run.mjs --a dragapult-fire-v1 --b basicbox-v3 --pairs 25 --swap both \
  --seed-start 10000 --seed-end 19999 --out selfplay-results/exp-001

# 記録した試合を1つ回し直す（条件が記録時と違えば止まる。--force で続行）
node tools/selfplay/run.mjs --replay selfplay-results/exp-001/games.jsonl --game g000012

# 方針X と 方針Y の結果（同じ組のシードで回したもの）を組ごとの差で比べる
# 両方の meta.json と試合ごとの条件を照合し、違えば止まる（--force で続行）
node tools/selfplay/run.mjs --compare selfplay-results/x/games.jsonl selfplay-results/y/games.jsonl
```

## 引数

| 引数 | 意味 |
|---|---|
| `--a` / `--b` | デッキのID（`tools/selfplay/decks/<ID>.json`） |
| `--pairs N` | 入れ替えの組の数。合計の試合数は「組の数 × 1組あたりの試合数」 |
| `--games N` | 入れ替えなしで回す試合数（`--pairs` と同時には使えない） |
| `--swap side\|first\|both` | 1組の作り方。`side`＝担当側だけ入れ替えた2試合、`first`＝先攻後攻だけ入れ替えた2試合、`both`＝4通り（既定） |
| `--first you\|cpu` | 先攻を固定する（コインは投げたうえで上書き）。`--swap first` / `both` とは同時に使えない |
| `--seed-start` / `--seed-end` | シードの範囲（必須。11〜900,000,010）。組ごとに1つ使う。エンジンには混ぜたシード（`engineSeedOf`、`meta.json` の `seedMapping`）を渡す。連番のまま渡すと you 側の初手が偏るため（作業ログ第8節）。用途ごとの範囲と使用済みの範囲は `docs/experiments/ledger.md` |
| `--policy-a` / `--policy-b` | 方針のID（`tools/selfplay/policies/<ID>.json`）。今は `baseline` だけ |
| `--lookahead-a` / `--lookahead-b` | 先読みの `on` / `off`（既定は on） |
| `--lookahead-config` | 先読みのサンプル数・マージン（両側共通）。既定は `policies/lookahead-default.json` |
| `--out` | 出力先（既定 `selfplay-results/<実験ID>`。gitには入れない） |
| `--id` | 実験ID（既定は日時） |
| `--ledger "目的"` | `docs/experiments/ledger.md`（実験台帳）に1行追記する |
| `--turnLimit` など | 停止条件の上書き（`turnLimit` `actionLimit` `turnActionLimit` `timerLimit` `timeLimitMs` `stuckPendingPumps` `maxTiebreaks`） |
| `--quiet` | 途中経過を出さない |

## 出力

| ファイル | 内容 |
|---|---|
| `meta.json` | 実行した引数（`argv`）、エンジンのコミット、未コミットの変更の有無、カタログとソースのハッシュ、デッキ・方針・先読み設定のハッシュ、停止条件 |
| `games.jsonl` | 1試合1行。勝者、終わり方、ログ全体のハッシュ（`logHash`。再生で照合する）、区間（本戦／タイブレーク）ごとの準備とサイドを取った順、行動の回数など |
| `summary.json` | 完走率、失敗の理由、組を単位にした勝率と95%信頼区間、Wilson の区間（参考）、担当側別・先攻後攻別の勝率、古いトレーナー処理に入った回数、時間とメモリ |
| `failures/<試合ID>.json` | 失敗した試合のログと盤面 |

## 注意

- 同じシードの組は「関連のある組」であって、同一の初期条件ではない（担当側や先攻を入れ替えると乱数の進み方が変わる）。
- カードの正確性と非公開情報の確認（設計メモ 第11節・第15.5節）が終わるまで、勝率を結論として扱わない。
- 1試合は別スレッドで回し、時間上限（既定10秒）を超えたら外から止めて失敗として記録する。
- 構成: `engine-host.mjs`（実行環境）、`setup.mjs`（対戦準備）、`match.mjs`（1試合）、`worker.mjs`（子スレッド）、`stats.mjs`（集計）、`run.mjs`（CLI）
