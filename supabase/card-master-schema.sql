-- ============================================================
-- ポケカ 1人回しシミュレーター: カードマスター スキーマ（第3層）
-- 使い方: Supabase ダッシュボード → SQL Editor にこのファイル全体を
--         貼り付けて Run するだけで実行できます（再実行しても安全な冪等構成）。
--         投入データは catalog-seed-v1.sql を、このファイルの後に貼ってください。
-- 設計: pokeka-card-db-effect-design.md（v1.2.6）3章・2.2・2.3 に準拠。
--   - 収録版（printings）と性能定義（definitions）を分離し、定義・行動は
--     論理ID＋不変リビジョンで管理する（作成後に更新しない）。
--   - 公開は card_catalog_releases のポインタ切替のみで行い、公開中の
--     リビジョンや対応表は書き換えない。
-- RLS方針（設計書 3.7）:
--   - カードマスターは公開情報のため SELECT は全員可（未ログイン含む）。
--   - INSERT / UPDATE / DELETE のポリシーは作らない。RLS有効時はポリシーが
--     無い操作はクライアントから拒否されるため、書き込みは SQL Editor /
--     service_role（RLSをバイパスする管理側）からの投入だけが可能になる。
-- 既存 schema.sql（matches / feedback）とは独立しており、そちらは変更しない。
-- ============================================================

-- ---------- card_printings: 収録版 ----------
create table if not exists public.card_printings (
  id                      text primary key,             -- 例: 'SV6-034'（セットコード-番号）
  set_code                text not null,                -- 例: 'SV6'
  set_name                text,                         -- 表示用
  collector_number        text not null,                -- 番号表記は元の文字列のまま保持する
  regulation_mark         text,
  rarity                  text,
  image_url               text,                         -- 画像対応は後回しのため空でもよい
  printed_name            text,                         -- 収録時の表記名。定義名と異なる場合のみ使う
  source_playable_card_id text,                         -- 移行元の参考キー。定義の決定には使わない
  unique (set_code, collector_number)
);

-- ---------- card_definitions: 性能定義の論理ID ----------
create table if not exists public.card_definitions (
  id text primary key                                   -- 内容に依存しない安定した論理ID（slug）
);

-- ---------- card_definition_revisions: 性能定義の不変リビジョン ----------
create table if not exists public.card_definition_revisions (
  definition_id         text not null references public.card_definitions(id),
  revision              integer not null,
  name                  text not null,                  -- 日本語名を正とする
  category              text not null check (category in ('pokemon','trainer','energy')),
  sub_category          text,                           -- 例: グッズ / サポート / スタジアム / どうぐ / 基本エネルギー / 特殊エネルギー
  stage                 text,                           -- ポケモンのみ。'basic' / 'stage1' / 'stage2' 等
  hp                    integer,                        -- ポケモンのみ
  types                 text[] not null default '{}',   -- ポケモンのタイプ
  evolves_from          text,                           -- 進化元ポケモンの名前。進化ポケモンのみ
  retreat_cost          integer,                        -- にげるために必要なエネルギーの個数
  prize_value           integer,                        -- きぜつ時に相手が取るサイド枚数
  weakness              jsonb,                          -- { "type": "...", "modifier": "x2" }。なしは null
  resistance            jsonb,                          -- { "type": "...", "amount": -30 }。なしは null
  is_pokemon_ex         boolean not null default false,
  is_basic_pokemon      boolean not null default false, -- たねポケモンかどうか
  is_ace_spec           boolean not null default false,
  deck_limit            integer,                        -- null は通常ルール（同名4枚まで、基本エネルギーは無制限）
  fingerprint           text not null,                  -- 性能の正規化フィンガープリント（同一なら性能として同一）
  implementation_status text not null check (implementation_status in ('verified','draft','placeholder','custom')),
  source_note           text,                           -- 出典・照合メモ
  verified_at           timestamptz,                    -- 最終照合日時
  content_hash          text not null,                  -- このリビジョン＋対応する行動リビジョン群の正規化ハッシュ
  field_status          jsonb,                          -- seed の項目別 確定/未確認 状態（出典管理用に保持）
  verification_sources  jsonb,                          -- seed の照合出典（公式DB / TCGdex 等）
  created_at            timestamptz not null default now(),
  primary key (definition_id, revision)
);

-- ---------- card_action_revisions: 行動定義の不変リビジョン ----------
create table if not exists public.card_action_revisions (
  id                      text not null,                -- '<definition_id>#<連番>' 形式
  revision                integer not null,
  definition_id           text not null references public.card_definitions(id),
  kind                    text not null check (kind in ('ability','attack','trainer_effect','stadium_effect','tool_effect','energy_effect')),
  name                    text,                         -- 特性名・ワザ名など。効果のみの行動は null 可
  official_text           text,                         -- 公式テキスト。照合用に保持し、実行には使わない
  trigger                 jsonb,                        -- 発動・誘発のタイミングと解決窓
  usage_limit             jsonb,                        -- 使用回数ルール { max, period, scope }。無制限は null（max: null と混同しない）
  declaration             jsonb,                        -- 宣言に必須の条件。満たさなければ合法手に現れない
  costs                   jsonb,                        -- コスト定義（ワザのエネルギーコスト等）
  damage                  jsonb,                        -- { "base": 120, "formula": null } 形式
  effect_program          jsonb,                        -- 効果AST。効果がない行動は空のステップ列
  continuous_effects      jsonb,                        -- 継続効果・置換効果の宣言。通常の行動は null
  custom_handler          text,                         -- 専用ハンドラ名。通常は null
  custom_handler_version  text,                         -- ハンドラの版／実装ハッシュ。custom_handler がある場合は必須
  ends_turn               boolean not null default false, -- true の場合、その行動の解決後に番が終わる
  sort_order              integer,                      -- 同一カード内の表示・処理順
  effect_status           text,                         -- seed の効果実装状態（draft / placeholder 等。出典管理用に保持）
  source_note             text,
  created_at              timestamptz not null default now(),
  primary key (id, revision),
  check (custom_handler is null or custom_handler_version is not null)
);

create index if not exists card_action_revisions_definition_idx
  on public.card_action_revisions (definition_id);

-- ---------- card_catalog_releases: カタログの公開版 ----------
create table if not exists public.card_catalog_releases (
  id               text primary key,                    -- 例: '2026.12.1'
  catalog_hash     text not null,                       -- この版のマニフェスト全件に対する SHA-256
  definition_count integer not null,                    -- 対応表に含まれる定義リビジョン数
  status           text not null check (status in ('draft','published','retired')),
  released_at      timestamptz,                         -- 公開日時。draft は null
  is_current       boolean not null default false,      -- 現在配布中の版。同時に true は1件だけ（下の部分ユニークインデックスで保証）
  note             text,                                -- 変更概要
  created_at       timestamptz not null default now()
);

create unique index if not exists card_catalog_releases_one_current_idx
  on public.card_catalog_releases (is_current) where is_current;

-- ---------- card_catalog_release_items: リリース対応表（不変） ----------
-- 設計書 3.5 では主キーを (release_id, printing_id) としているが、今回の seed には
-- 収録版情報が未確定の定義が含まれるため、printing_id は null を許容し、
-- 代替として (release_id, coalesce(printing_id,''), definition_id) の一意制約で
-- 重複を防ぐ。収録版が確定した定義は、将来のリリースで printing_id 付きの行に置き換える。
create table if not exists public.card_catalog_release_items (
  id                  bigint generated always as identity primary key,
  release_id          text not null references public.card_catalog_releases(id),
  printing_id         text references public.card_printings(id),  -- 収録版未確定の定義は null
  definition_id       text not null references public.card_definitions(id),
  definition_revision integer not null,
  action_revisions    jsonb not null,                   -- その定義に属する行動の { action_id, revision } の列（正規化済み）
  foreign key (definition_id, definition_revision)
    references public.card_definition_revisions (definition_id, revision)
);

create unique index if not exists card_catalog_release_items_unique_idx
  on public.card_catalog_release_items (release_id, coalesce(printing_id, ''), definition_id);

create index if not exists card_catalog_release_items_release_idx
  on public.card_catalog_release_items (release_id);

-- ---------- 不変性の強制（リビジョンと対応表は作成後に更新・削除しない） ----------
create or replace function public.reject_card_master_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'card master revisions are immutable (% on %): create a new revision/release instead',
    tg_op, tg_table_name;
end;
$$;

drop trigger if exists card_definition_revisions_immutable on public.card_definition_revisions;
create trigger card_definition_revisions_immutable
  before update or delete on public.card_definition_revisions
  for each row execute function public.reject_card_master_mutation();

drop trigger if exists card_action_revisions_immutable on public.card_action_revisions;
create trigger card_action_revisions_immutable
  before update or delete on public.card_action_revisions
  for each row execute function public.reject_card_master_mutation();

drop trigger if exists card_catalog_release_items_immutable on public.card_catalog_release_items;
create trigger card_catalog_release_items_immutable
  before update or delete on public.card_catalog_release_items
  for each row execute function public.reject_card_master_mutation();

-- ---------- 公開ポインタの切替（単一トランザクション） ----------
-- 検証済みの draft リリースを公開する。旧 current を外す処理と同一関数内
-- （＝同一トランザクション）で実行されるため、部分的に切り替わった状態は生じない。
-- 実行は SQL Editor / service_role から行うこと（クライアントからは RLS で書き込み不可）。
create or replace function public.publish_catalog_release(p_release_id text)
returns public.card_catalog_releases
language plpgsql
as $$
declare
  v_release public.card_catalog_releases;
begin
  select * into v_release
    from public.card_catalog_releases
   where id = p_release_id
   for update;
  if not found then
    raise exception 'catalog release % not found', p_release_id;
  end if;
  if v_release.status <> 'draft' then
    raise exception 'catalog release % is not draft (status = %)', p_release_id, v_release.status;
  end if;

  update public.card_catalog_releases
     set is_current = false, status = 'retired'
   where is_current;

  update public.card_catalog_releases
     set status = 'published', is_current = true, released_at = now()
   where id = p_release_id
   returning * into v_release;

  return v_release;
end;
$$;

-- ---------- RLS: 公開読み取りのみ ----------
alter table public.card_printings             enable row level security;
alter table public.card_definitions           enable row level security;
alter table public.card_definition_revisions  enable row level security;
alter table public.card_action_revisions      enable row level security;
alter table public.card_catalog_releases      enable row level security;
alter table public.card_catalog_release_items enable row level security;

-- SELECT は全員可（未ログイン含む）。INSERT / UPDATE / DELETE のポリシーは作らない
-- （ポリシーが無い操作はクライアントから拒否され、投入は管理側のみ可能になる）。
drop policy if exists "card_master_select_all" on public.card_printings;
create policy "card_master_select_all" on public.card_printings
  for select using (true);

drop policy if exists "card_master_select_all" on public.card_definitions;
create policy "card_master_select_all" on public.card_definitions
  for select using (true);

drop policy if exists "card_master_select_all" on public.card_definition_revisions;
create policy "card_master_select_all" on public.card_definition_revisions
  for select using (true);

drop policy if exists "card_master_select_all" on public.card_action_revisions;
create policy "card_master_select_all" on public.card_action_revisions
  for select using (true);

drop policy if exists "card_master_select_all" on public.card_catalog_releases;
create policy "card_master_select_all" on public.card_catalog_releases
  for select using (true);

drop policy if exists "card_master_select_all" on public.card_catalog_release_items;
create policy "card_master_select_all" on public.card_catalog_release_items
  for select using (true);
