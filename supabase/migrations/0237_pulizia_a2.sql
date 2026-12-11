-- 0237_pulizia_a2.sql (2026-12-11): azione A2 del piano di audit di dicembre, parte piccola (CASI_APERTI n.67 e; finding
-- db_schema-9, data_integrity-8, ordini-7, magazzino-11). Chiesta da Dan in chat l'11-12 ("Si', falle ora").
--
-- 1) ai_compila_log: drop. 0 righe dalla nascita (0144, 23-09); la edge ai-compila e lo strato AI della pagina Materiali
--    sono stati tolti l'08-12 (#248); mat-api smette di scriverci nello stesso PR (aiEsito e azione ai_esito tolti).
--    Nessuna vista, funzione o cron la legge (pg_depend e prosrc letti l'11-12). Se ha righe la migrazione si ferma.
-- 2) app_flags: via ai_compila_enabled (nessun lettore: v_mat_settings filtra per chiave e semplicemente non la mostra piu')
--    e i tre cs_ntfy_topic_* (ale, benny, ginevra), topic ntfy dell'Assistenza sostituiti dalle push native (push-eventi);
--    nessun codice del repo li legge. Una riga di change_log per chiave, col valore di prima (rollback = reinsert).
-- 3) product_aliases: 14 shopify_name_norm doppi, tutti dall'ETL del 01-07 e tutti con lo STESSO codice (letto
--    l'11-12). Resta la riga piu' vecchia (created_at, poi id); le altre si cancellano con una riga di change_log ciascuna.
--    Se un nome doppio puntasse a codici diversi la migrazione si ferma: lo deve decidere una persona.
--    Poi UNIQUE su shopify_name_norm (indice product_aliases_name_uq), che sostituisce il vecchio indice non univoco
--    product_aliases_name_idx (0001). Scrittori della tabella: solo migrazioni con "where not exists" sul norm (0055) e il
--    rename a cascata di write-api, che cambia il codice e non il nome: nessuno inserisce un doppione. Fuori dal vivo:
--    lo script legacy etl/load.mjs (reseed dal Foglio, da cui vengono i 14 doppioni) inserisce PRODUCT_MAP a blocchi
--    di 500 e con l'UNIQUE perderebbe un blocco intero; non si usa dal 01-07 e va deduplicato prima di un riuso.
--    I lettori (ads-sync, ce-guard, cs-assist, qromo-webhook, shopify-stock, shopify-sync) costruiscono una Map
--    nome -> codice: con i doppioni allo stesso codice la Map era gia' identica, la prova sotto lo verifica.
-- Nessuna edge, cron o vista cambia. Rollback: supabase/snippets/0237_rollback.sql (tabella vuota, flag dal change_log,
-- alias dal change_log, indice). Le altre voci di A2 (viste morte, norm_codice, _bak_*) restano al giro di gennaio.
begin;

-- 0) letture iniziali
do $$
declare
  v_righe int;
  v_conflitti int;
begin
  if to_regclass('public.ai_compila_log') is not null then
    execute 'select count(*) from public.ai_compila_log' into v_righe;
    if v_righe > 0 then
      raise exception '0237: ai_compila_log ha % righe, nessun drop', v_righe;
    end if;
  end if;
  select count(*) into v_conflitti from (
    select shopify_name_norm from public.product_aliases group by 1 having count(distinct codice) > 1) x;
  if v_conflitti > 0 then
    raise exception '0237: % nomi in product_aliases puntano a codici diversi, nessuna scrittura', v_conflitti;
  end if;
  perform set_config('amimi.a2_mappa_prima',
    (select md5(coalesce(string_agg(shopify_name_norm || '=' || codice, '|' order by shopify_name_norm), ''))
       from (select distinct shopify_name_norm, codice from public.product_aliases) m), true);
  perform set_config('amimi.a2_alias_prima', (select count(*)::text from public.product_aliases), true);
  perform set_config('amimi.a2_doppi_prima',
    (select coalesce(sum(n - 1), 0)::text from (select count(*) as n from public.product_aliases group by shopify_name_norm having count(*) > 1) d), true);
end $$;

-- 1) registro AI dei materiali
drop table if exists public.ai_compila_log;

-- 2) flag senza lettori
with via as (
  delete from public.app_flags
   where key in ('ai_compila_enabled', 'cs_ntfy_topic_ale', 'cs_ntfy_topic_benny', 'cs_ntfy_topic_ginevra')
  returning key, value
)
insert into public.change_log (tbl, row_id, op, before, after, chi, source)
select 'app_flags', key, 'flag_delete', jsonb_build_object('value', value), '{"migr":"0237_pulizia_a2"}'::jsonb,
       'claude-code', 'migrazione (piano audit A2)'
  from via;

-- 3) alias doppi: resta la riga piu' vecchia di ogni nome
with ordinati as (
  select id, row_number() over (partition by shopify_name_norm order by created_at, id) as rn
    from public.product_aliases
), via as (
  delete from public.product_aliases a
   using ordinati o
   where a.id = o.id and o.rn > 1
  returning a.id, a.shopify_name, a.shopify_name_norm, a.codice, a.source, a.created_at
)
insert into public.change_log (tbl, row_id, op, before, after, chi, source)
select 'product_aliases', id::text, 'alias_doppio_delete',
       jsonb_build_object('shopify_name', shopify_name, 'shopify_name_norm', shopify_name_norm, 'codice', codice,
                          'source', source, 'created_at', created_at),
       '{"migr":"0237_pulizia_a2"}'::jsonb, 'claude-code', 'migrazione (piano audit A2)'
  from via;

create unique index if not exists product_aliases_name_uq on public.product_aliases (shopify_name_norm);
drop index if exists public.product_aliases_name_idx;

-- 4) prova dentro la stessa transazione
do $$
declare
  v_doppi int := current_setting('amimi.a2_doppi_prima', true)::int;
  v_alias_prima int := current_setting('amimi.a2_alias_prima', true)::int;
begin
  if to_regclass('public.ai_compila_log') is not null then
    raise exception '0237: ai_compila_log esiste ancora';
  end if;
  if exists (select 1 from public.app_flags where key in ('ai_compila_enabled', 'cs_ntfy_topic_ale', 'cs_ntfy_topic_benny', 'cs_ntfy_topic_ginevra')) then
    raise exception '0237: flag ancora presenti';
  end if;
  if exists (select 1 from public.product_aliases group by shopify_name_norm having count(*) > 1) then
    raise exception '0237: alias ancora doppi';
  end if;
  if (select count(*) from public.product_aliases) <> v_alias_prima - v_doppi then
    raise exception '0237: cancellati alias diversi dai doppioni (prima %, doppioni %, dopo %)', v_alias_prima, v_doppi, (select count(*) from public.product_aliases);
  end if;
  if (select md5(coalesce(string_agg(shopify_name_norm || '=' || codice, '|' order by shopify_name_norm), ''))
        from public.product_aliases) is distinct from current_setting('amimi.a2_mappa_prima', true) then
    raise exception '0237: la mappa nome -> codice e'' cambiata';
  end if;
  if (select count(*) from public.change_log where tbl = 'product_aliases' and op = 'alias_doppio_delete' and after->>'migr' = '0237_pulizia_a2') < v_doppi then
    raise exception '0237: mancano righe di change_log degli alias';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'product_aliases_name_uq' and indexdef ilike 'create unique index%') then
    raise exception '0237: manca l''indice univoco';
  end if;
end $$;

commit;
