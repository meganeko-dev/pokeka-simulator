# ポケカ 1人回しシミュレーター（Web公開版プロジェクト）

ポケカの1人回し／CPU対戦シミュレーターを、GitHub + Vercel + Supabase で
公開・運用するためのプロジェクトです。ビルド不要の静的構成で、
`index.html` 単体がアプリ本体、そのまま Vercel に import できます。

## 構成

| 役割 | サービス | 備考 |
|---|---|---|
| ソース管理 | GitHub | このリポジトリ |
| 公開（ホスティング） | Vercel | 静的配信。フレームワーク: Other、ビルドなし |
| ログイン＋DB | Supabase | 認証（メール＋パスワード／Google）と Postgres。対戦ログとデッキ情報をユーザーごとに保存 |

- アプリ本体: `index.html`（単一ファイル。デッキ・対戦エンジン・ローカル保存を含む）
- クラウド連携: `js/cloud-sync.js`（本体に後付けする追加型モジュール。本体のロジックは書き換えていない）
  - ログイン中は、対戦終了時の保存（本体の `pushHistoryRecord`）に加えて Supabase の `matches` テーブルへも同じログを保存する
  - ログイン中はデッキ情報（全バージョン・練習相手設定）も `decks` テーブルと同期する（ログイン時に取得マージ、作成・編集・削除時に反映。競合は更新日時の後勝ち、バージョン履歴は和集合で保持）
  - TOP画面にはログイン状態バーと導線だけを置き、ログインは専用画面で行う。「クラウド履歴」ビューも注入する
  - `js/config.js` が未設定（空）の場合は何もせず、従来どおり端末内（localStorage）だけに保存される
- DB定義: `supabase/schema.sql`（`matches` / `decks` / `feedback` テーブルと Row Level Security）

## セットアップ手順

### 1. Supabase プロジェクトを作成する

1. [Supabase](https://supabase.com) にサインアップし、New Project でプロジェクトを作成する（リージョンは Tokyo / Northeast Asia 推奨）
2. 左メニュー **SQL Editor** を開き、`supabase/schema.sql` の内容を全部貼り付けて **Run** する
   - `matches`（対戦ログ）と `feedback`（改善点収集）テーブルと、本人のみ読み書きできる RLS ポリシーが作られる
3. 左メニュー **Authentication → Sign In / Providers → Email** を確認する（現行ダッシュボードの表記。旧表記の Providers）
   - メール確認を使う場合は "Confirm email" を有効のままにする（登録時に確認メールが送られる）
4. 次の2つを控える
   - Project URL（例: `https://xxxxxxxxxxxx.supabase.co`）。**Project Settings → API** の上部、またはダッシュボード上部の **Connect** ボタンから確認できる。ダッシュボードのURLに含まれるプロジェクトID（ref）からも組み立てられる
   - **Publishable key**（`sb_publishable_...` で始まる文字列）。**Project Settings → API Keys** にある。旧称 anon public key に相当し、アプリ側の設定ではこれを使う。**Secret keys は RLS を素通りする管理者用キーなので、アプリには絶対に入れない**
   - ※ service_role キーは秘匿用です。フロントエンドには絶対に入れないこと

### 2. 接続設定を記入する

`js/config.example.js` を参考に、`js/config.js` に URL と Publishable key を記入する。

```js
window.POKEKA_SUPABASE = {
  url: 'https://xxxxxxxxxxxx.supabase.co',
  anonKey: 'sb_publishable_...'
};
```

`js/config.js` は GitHub リポジトリに含めて push すること。Vercel は
リポジトリの内容だけを配信するので、config.js がリポジトリに無いと
公開版ではクラウド連携セクション自体が表示されず、ローカル保存のみになる。
（Publishable key はブラウザに公開される前提のキーで、実際のアクセス制御は
RLS で行う。Secret keys / service_role キーは絶対に入れない。）

### 3. GitHub に push する

```bash
git remote add origin https://github.com/<あなたのアカウント>/<リポジトリ名>.git
git branch -M main
git push -u origin main
```

### 4. Vercel で import する

1. [Vercel](https://vercel.com) で **Add New → Project** から GitHub リポジトリを選ぶ
2. Framework Preset は **Other**、Build Command / Output Directory は空（ビルドなし）のまま **Deploy**
3. 発行された URL を開き、アプリが表示されれば公開完了
   - 以後は GitHub に push するたびに自動で再デプロイされる

### 5. 動作確認

1. TOP画面下部の「クラウド連携」セクションで、新規登録 → 確認メール → ログインができること
2. ログインした状態で対戦を1試合終わらせ、「クラウド履歴」にその対戦が出ること
3. Supabase の **Table Editor → matches** にも行が増えていること
4. 別のブラウザ（またはスマホ）で同じアカウントにログインし、「クラウド履歴」に同じ対戦が見えること

## 運用メモ

### 招待制にしたい場合（知人だけに使わせる）

1. Supabase ダッシュボード → **Authentication → Sign In / Providers** で新規登録（Sign up）を無効化する
   - "Allow new users to sign up" をオフにする
2. 利用させたい人を **Authentication → Users → Add user** で手動追加する
   （メールアドレスと初期パスワードを設定し、本人に伝える）
3. 登録を無効化した後は、アプリ側の「新規登録」ボタンは使えなくなる（ログインのみ有効）

### データについて

- 対戦ログはログイン中のユーザー本人のものだけが RLS で読み書きできる
- 全ユーザーのログを運営側で確認したい場合は、Supabase の Table Editor（管理者権限）で `matches` を参照する。将来のCPUモデル育成データとして使う想定
- 改善点の収集には `feedback` テーブルを用意してある（アプリ側の投稿フォームは今後追加予定）
- 未ログイン時は従来どおり端末の localStorage にのみ保存される（対戦ログは上限50件）
- デッキ情報はログイン中にクラウドと同期される。別アカウントでログインすると、そのアカウントへ現在のローカルデッキがマージされる点に注意

### ローカルで試す場合

```bash
# 任意の静的サーバーで十分（例）
npx serve .
# または
python3 -m http.server 8000
```

ブラウザで `http://localhost:8000/` を開く。`js/config.js` が空ならクラウド連携なしで動作する。
