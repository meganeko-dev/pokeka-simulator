# card-db 試作（第三層の最初の縦切り）

カードDB・効果処理設計書 v1.2.3 とそのレビュー指摘に基づく、最初の試作です。
目的は文書の全面改訂ではなく、8章seedを本番用として使う検証器に通し、
シアノ0枚・2枚公開、ハイパーボールのコスト支払い、旧ハンドラなしログ復元を
実際に通すことです。

依存パッケージはなく、Node標準機能だけで動く `.mjs` 実装と `node:test` テストです。
既存の `index.html`、`js/cloud-sync.js`、`js/config.js`、`supabase/schema.sql` には
触れていません。

## 構成

| ファイル | 内容 |
|---|---|
| `seed/chapter8-examples.json` | 設計書8.1〜8.5のJSON例（8.1の3例、ハイパーボール、シアノ、特性概念例、ワザ例）と、レビューで追加されたサイド取得後トリガーの登録例。選択を伴うステップには `selectionRequirement` と `skipIfNoCandidates` を明示 |
| `seed/decks-3-seed.json` | 初期登録3デッキの固有名61種の seed（性能定義61件＋行動定義69件）。設計書 v1.2.4 の形式に沿い、項目単位の確定状態（`fieldStatus`）を付す。ユーザー決定 D1〜D6（2026-12-08）を反映。検証は `validateCardSeedFile`、テストは `test/decks-seed.test.mjs`。作業報告は設計書フォルダの `seed-creation-report.md` |
| `src/validator.mjs` | 本番用検証器。`validateEffectProgram` / `validateSeedExample` / `validateSeedFile` / `validateTrigger` / `validateUsageLimit` 等。選択指定の欠落、`TargetSpec.selection` の欠落、未知op、bind重複、未束縛`$変数`、trigger type/window の不正な組み合わせを拒否。v1.2.4 で `validateDamageFormula`（D1の式の語彙検証）と `validateCardSeedFile`（カードseed全体の検証）を追加。`$self` は発生源ポケモン自身を指す予約参照として常に束縛済みとする |
| `src/selection.mjs` | 候補数と必要数の判定。コスト不足は宣言不可、解決時の不足は可能な範囲で確定（fixed 2・候補1件なら min/max=1）、候補0件＋`skipIfNoCandidates: true` は選択待ちなし、optional/upTo は0件確定可。カード・ポケモン選択結果は0件でも空リストとして束縛し、`chooseNumber` は数値、`chooseOption` は選択肢IDとして束縛する |
| `src/effect-primitives.mjs` | `attachEnergy` とドローの最小試作。`attachEnergy.toPokemon` は単一の対象IDであり、選択結果リストを直接渡すと拒否する |
| `src/search-prototype.mjs` | シアノ／ハイパーボール相当の `searchDeck` 最小試作。本人向け非公開イベントと相手向け公開イベントを分離。ハイパーボールは使用カード自身をコスト候補から除外 |
| `src/replay.mjs` | 再現パッケージの最小試作。各操作時点のスナップショット、または初期状態＋宣言的状態差分から、旧 `customHandler` が利用できない条件でも盤面と `actions.txt` を復元 |
| `src/trigger-queue.mjs` | 誘発効果の最小キュー。`on_prize_taken` / `afterPrizeTaken` の効果がサイド取得イベントの後に一度だけ実行される |
| `src/continuous-effects.mjs` | 継続効果レジストリの試作（v1.2.6）。盤面の `continuousEffects` 宣言を集約し、実効にげるコスト（add 合算／setToZero 最終値／0未満にならない）、実効ベンチ上限（condition をプレイヤーごとに判定）、付与アクション（なみのりビーチの入れ替え）を評価する。アプリ本体のエンジンには未接続 |

## 実行コマンド

リポジトリのルート（`pokeka-simulator-app/`）で実行します。

```bash
node --test card-db/test/*.test.mjs
```

テストで確認していること:

- 8章seed全件が検証器を通ること。必須指定（`selectionRequirement`、
  `skipIfNoCandidates`、`TargetSpec.selection`）を意図的に落とした例が拒否されること
- シアノ: 候補ex0枚で0枚選択と候補ex1枚で0枚選択で、本人はどちらも山札を
  確認でき、相手向け公開ログが同一（公開0枚、山札を切った）になること。
  2枚選んだ場合はその2枚の名前だけが相手に見え、選ばなかった候補は見えないこと
- ハイパーボール: 自身＋他1枚では宣言不可、自身＋他2枚ではコスト支払い後に
  サーチへ進めること。自身をコストに含める回答が拒否されること
- コスト不足と部分解決の区別: コスト fixed 2・候補1件は宣言不可、
  解決時 fixed 2・候補1件は1件で確定でき0件回答は拒否されること。
  解決効果の2枚捨ては手札1枚ならその1枚、0枚なら選択待ちなしで完了すること
- 選択結果リストと `forEach`: ベンチ0匹では空リストで後続処理0回、
  ベンチ2匹では選んだ1匹だけにダメカン2個を置く形になること。
  `variableAtLeast` を選択結果リストに使う例は検証器で拒否されること
- 8.4相当のエネルギー付着: `receivers` リストから取り出した選んだ1匹にだけ
  エネルギーが付き、その後のドローが1回だけ起きること
- `chooseNumber` の0が未回答扱いにならないこと、`chooseOption` と `branch` で
  選んだ分岐だけが1回実行対象になること
- 旧ハンドラなし復元: シアノ使用直前の両手札・残りサイド、使用後の次のドロー、
  `actions.txt` が一致すること。初期状態だけのパッケージは拒否されること
- サイド取得後トリガーが、イベントの後に一度だけ実行されること

## 未検証事項

- Supabaseへの投入（seed投入スクリプト、テーブル、RLS、公開処理）は未検証
- 第二層エンジン（`legalMoves` / `pendingSelection` 等）との実接続は未検証
- 実対戦での実行は未検証。シャッフルの乱数自体も試作範囲外で、
  公開イベントとして「山札を切った」ことだけを記録している
- カード例の公式テキストとの照合は未実施（設計書8章の概念例をそのまま収録）
