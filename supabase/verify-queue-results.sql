-- verify-allowed-users.sql 適用後に管理者が実行。許可取り消しは履歴を削除しない。
begin;
create table if not exists public.verify_queue_results (
  user_id uuid not null references auth.users(id) on delete cascade,
  execution_id uuid not null,
  environment text not null check (length(environment) between 1 and 512),
  item_id text not null check (item_id ~ '^[a-zA-Z0-9_-]{1,128}$'),
  definition_hash text not null check (definition_hash ~ '^[0-9a-f]{64}$'),
  check_version integer not null check (check_version > 0),
  status text not null check (status in ('ok','ng')),
  result_note text not null check (length(result_note) <= 2000 and (status <> 'ng' or result_note ~ '[^[:space:]　]')),
  executed_at timestamptz not null check (isfinite(executed_at)),
  created_at timestamptz not null default now(),
  app_commit text not null check (app_commit = 'unknown' or app_commit ~ '^[0-9a-f]{40}$'),
  catalog_hash text not null check (catalog_hash ~ '^[0-9a-f]{64}$'),
  primary key (user_id,execution_id)
);
alter table public.verify_queue_results enable row level security;
revoke all on public.verify_queue_results from public, anon, authenticated;
grant select on public.verify_queue_results to authenticated;
grant insert (user_id,execution_id,environment,item_id,definition_hash,check_version,
              status,result_note,executed_at,app_commit,catalog_hash)
  on public.verify_queue_results to authenticated;
drop policy if exists verify_results_read on public.verify_queue_results;
create policy verify_results_read on public.verify_queue_results for select to authenticated
  using (user_id = (select auth.uid()) and exists
    (select 1 from public.verify_allowed_users a where a.user_id = (select auth.uid())));
drop policy if exists verify_results_append on public.verify_queue_results;
create policy verify_results_append on public.verify_queue_results for insert to authenticated
  with check (user_id = (select auth.uid()) and exists
    (select 1 from public.verify_allowed_users a where a.user_id = (select auth.uid())));
commit;
