-- シナリオ検証の利用許可。登録・削除は管理者が別途行う。
begin;
create table if not exists public.verify_allowed_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.verify_allowed_users enable row level security;
revoke all on public.verify_allowed_users from public, anon, authenticated;
grant select (user_id) on public.verify_allowed_users to authenticated;
drop policy if exists verify_allowed_select_own on public.verify_allowed_users;
create policy verify_allowed_select_own on public.verify_allowed_users
  for select to authenticated using (auth.uid() = user_id);
commit;
