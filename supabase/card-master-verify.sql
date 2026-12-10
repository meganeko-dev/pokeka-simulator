-- ============================================================
-- ポケカ 1人回しシミュレーター: カードマスター適用後の検証（読み取り専用）
-- 使い方: card-master-schema.sql → catalog-seed-v1.sql を実行した後に、
--         このファイル全体を SQL Editor に貼り付けて Run してください。
--         全行 pass = true なら、release 2026.12.1 が draft のまま
--         （未公開で）正しく投入されています。公開は行いません。
-- 期待値の出典: catalog-seed-v1.sql ヘッダー
--   printings 45 / definitions 63 / definition_revisions 63 /
--   action_revisions 77 / release_items 63
--   catalog_hash 7f4d6b10874fe09d8ff30b3e5d28e302191f576249d94906c16c8ef7b496104e
-- ============================================================

select check_name, expected, actual, (expected = actual) as pass
from (
  select 'card_printings 件数' as check_name, '45' as expected,
         (select count(*)::text from public.card_printings) as actual
  union all
  select 'card_definitions 件数', '63',
         (select count(*)::text from public.card_definitions)
  union all
  select 'card_definition_revisions 件数', '63',
         (select count(*)::text from public.card_definition_revisions)
  union all
  select 'card_action_revisions 件数', '77',
         (select count(*)::text from public.card_action_revisions)
  union all
  select 'release_items 件数 (2026.12.1)', '63',
         (select count(*)::text from public.card_catalog_release_items
           where release_id = '2026.12.1')
  union all
  select 'release definition_count', '63',
         coalesce((select definition_count::text
                     from public.card_catalog_releases
                    where id = '2026.12.1'), '(release 行なし)')
  union all
  select 'release status（未公開のはず）', 'draft',
         coalesce((select status from public.card_catalog_releases
                    where id = '2026.12.1'), '(release 行なし)')
  union all
  select 'release is_current（未公開のはず）', 'false',
         coalesce((select is_current::text
                     from public.card_catalog_releases
                    where id = '2026.12.1'), '(release 行なし)')
  union all
  select 'catalog_hash',
         '7f4d6b10874fe09d8ff30b3e5d28e302191f576249d94906c16c8ef7b496104e',
         coalesce((select catalog_hash from public.card_catalog_releases
                    where id = '2026.12.1'), '(release 行なし)')
) as checks;
