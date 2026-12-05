-- ============================================================
-- ポケカ 1人回しシミュレーター: Supabase スキーマ
-- 使い方: Supabase ダッシュボード → SQL Editor にこのファイル全体を
--         貼り付けて Run するだけで実行できます（再実行しても安全な冪等構成）。
-- ============================================================

-- ---------- matches: 対戦ログ（ユーザーごと） ----------
create table if not exists public.matches (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  played_at    timestamptz not null default now(),
  mode         text,                                  -- 'cpu' | 'solo'
  my_deck      text,
  my_version   text,
  opp_deck     text,
  opp_version  text,
  first_player text,                                  -- 'you' | 'cpu' などアプリ側の表記
  result       text check (result in ('win','lose','draw','unfinished')),
  had_tiebreak boolean not null default false,
  log_text     text not null,                         -- actions.txt と同一の完全プレイログ全文
  package      jsonb,                                 -- 再現パッケージ（MatchSeriesExport 等）
  created_at   timestamptz not null default now()
);

create index if not exists matches_user_played_idx
  on public.matches (user_id, played_at desc);

alter table public.matches enable row level security;

-- 本人のみ select / insert / delete 可能
drop policy if exists "matches_select_own" on public.matches;
create policy "matches_select_own" on public.matches
  for select using (auth.uid() = user_id);

drop policy if exists "matches_insert_own" on public.matches;
create policy "matches_insert_own" on public.matches
  for insert with check (auth.uid() = user_id);

drop policy if exists "matches_delete_own" on public.matches;
create policy "matches_delete_own" on public.matches
  for delete using (auth.uid() = user_id);

-- ---------- feedback: 改善点の収集 ----------
create table if not exists public.feedback (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users(id) on delete set null,  -- 未ログイン投稿も可
  category   text,                                  -- 例: 'bug' | 'ui' | 'cpu' | 'other'
  body       text not null,
  created_at timestamptz not null default now()
);

alter table public.feedback enable row level security;

-- insert は誰でも可（未ログインでも投稿できる。ログイン中は自分の user_id のみ許可される下のポリシーと併用）
drop policy if exists "feedback_insert_any" on public.feedback;
create policy "feedback_insert_any" on public.feedback
  for insert with check (user_id is null or auth.uid() = user_id);

-- select は自分の分のみ（運営者が全件見る場合はダッシュボードの Table Editor / service_role で確認する）
drop policy if exists "feedback_select_own" on public.feedback;
create policy "feedback_select_own" on public.feedback
  for select using (auth.uid() = user_id);
