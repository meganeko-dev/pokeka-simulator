-- ============================================================
-- ポケカ 1人回しシミュレーター: カードマスター適用後の検証（読み取り専用）
-- 使い方: card-master-schema.sql → catalog-seed-v1.sql を実行した後に、
--         このファイル全体を SQL Editor に貼り付けて Run してください。
--         全行 pass = true なら、release 2026.12.1 が draft のまま
--         （未公開で）正しく投入されています。公開は行いません。
-- 期待値の出典: catalog-seed-v1.sql ヘッダー
--   printings 69 / definitions 84 / definition_revisions 84 /
--   action_revisions 106 / release_items 84
--   catalog_hash 20fa6871cb40742dd776060de178631688d6e9f418618a6d0a7a2d7c0784dd62
-- ============================================================

select check_name, expected, actual, (expected = actual) as pass
from (
  select 'card_printings 件数' as check_name, '69' as expected,
         (select count(*)::text from public.card_printings) as actual
  union all
  select 'card_definitions 件数', '84',
         (select count(*)::text from public.card_definitions)
  union all
  select 'card_definition_revisions 件数', '84',
         (select count(*)::text from public.card_definition_revisions)
  union all
  select 'card_action_revisions 件数', '106',
         (select count(*)::text from public.card_action_revisions)
  union all
  select 'release_items 件数 (2026.12.1)', '84',
         (select count(*)::text from public.card_catalog_release_items
           where release_id = '2026.12.1')
  union all
  select 'release definition_count', '84',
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
         '20fa6871cb40742dd776060de178631688d6e9f418618a6d0a7a2d7c0784dd62',
         coalesce((select catalog_hash from public.card_catalog_releases
                    where id = '2026.12.1'), '(release 行なし)')
) as checks;
