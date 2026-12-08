-- 0233 (2026-12-08, piano dell'audit di dicembre, azione A8): Salute che informa. Il banner di Ale e' stato rosso 90 giorni
-- su 90 e la pagina Salute arancio tutti i giorni: una parte delle righe erano doppioni o code di lavoro.
-- Tre cose, una transazione:
--   1. v_health senza i doppioni veri (corpo di partenza: la vista viva letta il 08-12 con pg_get_viewdef, uguale alla
--      0219):
--        dup_codice    non puo' scattare: l'indice unico products_codice_norm_uq lo impedisce per costruzione;
--        ce_drift_live stesso filtro di ce_drift_mesi_chiusi di ce-guard (v_ce_drift, delta_netto o delta_mc2 oltre 0,01),
--                      che resta; in health_log non arrivava mai (ce-guard la pota) e il banner aveva un caso speciale;
--        lost_sales    stesso filtro di sales_esaurito_pubblicato di sales-guard (v_sku_availability pubblicato_esaurito,
--                      via v_sales_anomalie), che resta, gia' 'info'.
--      stock_neg RESTA: e' un doppione di ce_giacenze_negative, ma la guardia G16 del Site Auditor
--      (Cowork12/tools/site-audit-autofix.mjs, repo hub) la legge da v_health per fermare le correzioni automatiche sul
--      negozio. Si toglie solo dopo che quella guardia legge un'altra fonte.
--      todo_products passa a 'info': e' una coda di lavoro, non un guasto. Il resto identico (12 righe, colonne uguali,
--      create or replace view conserva i privilegi: anon non legge, dalla 0228).
--   2. alert_rules: sales_low_stock passa a 'info' (sales-guard prende la gravita' da qui, nessun deploy).
--   3. refresh_health_log() senza delete: un upsert su (day,k) delle sole righe di v_health. Prima cancellava ogni mattina
--      le righe di oggi degli altri scrittori (cs_sync, shopify_sync, push_eventi...) e un secondo lancio nello stesso
--      giorno poteva fallire sull'indice unico. Le chiavi di v_health non iniziano per ce_ o sales_ e non sono
--      shipping_status: l'upsert non tocca mai le righe di ce-guard, sales-guard o del sync spedizioni.
-- Rollback: corpo della 0219 per v_health, alert_rules sales_low_stock a 'warn', refresh_health_log della 0087 (nel
-- testo della PR).

begin;

create or replace view v_health as
with checks as (
  select 'img_missing'::text as k, 'Prodotti online senza immagine'::text as label,
    (select count(*) from v_inventory where on_shopify and image_url is null) as n
  union all
  select 'stock_neg', 'Prodotti con giacenza negativa',
    (select count(*) from v_inventory where giacenza_attuale < 0::numeric)
  union all
  select 'cogs_missing', 'Prodotti venduti senza COGS',
    (select count(*) from v_inventory where (coalesce(shopify_sold,0::numeric)+coalesce(qromo_sold,0::numeric)+coalesce(b2b_venduto,0::numeric)) > 0::numeric and coalesce(cogs,0::numeric) = 0::numeric)
  union all
  select 'price_missing', 'Prodotti su Shopify senza prezzo',
    (select count(*) from v_inventory where on_shopify and coalesce(retail_price,0::numeric) = 0::numeric)
  union all
  select 'orders_orphan', 'Righe ordine con codice non in anagrafica',
    (select count(*) from supplier_orders so where coalesce(so.codice,''::text) <> ''::text and not exists (select 1 from products p where p.codice_norm = upper(regexp_replace(so.codice,'\s+'::text,'_'::text,'g'::text))))
  union all
  select 'todo_products', 'Prodotti da completare',
    (select count(*) from v_products_todo)
  union all
  select 'shopify_orphan', 'Vendite Shopify non agganciate a un prodotto (ricavo con COGS 0, stock non scalato)',
    (select count(*) from shopify_line_items where coalesce(lineitem_name,''::text) <> ''::text and codice is null)
  union all
  select 'qromo_orphan', 'Vendite Qromo con codice non in anagrafica (ricavo sì, stock no)',
    (select count(*) from qromo_sales q where coalesce(q.codice,''::text) <> ''::text
        and not exists (select 1 from products p where p.codice_norm = q.codice_norm)
        and not exists (select 1 from non_product_codici n where upper(regexp_replace(n.codice,'\s+'::text,'_'::text,'g'::text)) = q.codice_norm))
  union all
  select 'period_mismatch', 'Righe col mese/anno diverso dalla data (finiscono nel CE del mese sbagliato)',
    (
      (select count(*) from qromo_sales   where data is not null      and (year is distinct from extract(year from data)::int      or month is distinct from extract(month from data)::int))
    + (select count(*) from expenses      where date_paid is not null and (year is distinct from extract(year from date_paid)::int or month is distinct from extract(month from date_paid)::int))
    + (select count(*) from returns       where data is not null      and (year is distinct from extract(year from data)::int      or month is distinct from extract(month from data)::int))
    + (select count(*) from gifts_offline where data is not null      and (year is distinct from extract(year from data)::int      or month is distinct from extract(month from data)::int))
    + (select count(*) from b2b_movements where data is not null      and (year is distinct from extract(year from data)::int      or month is distinct from extract(month from data)::int))
    )
  union all
  select 'storage_mb', 'Storage usato, MB (avviso da 50000: il piano Pro ne include 100 GB)',
    (select round(coalesce(sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::numeric else 0::numeric end), 0::numeric) / 1048576)::bigint
       from storage.objects o)
  union all
  select 'db_mb', 'Database usato, MB (avviso da 4000: il disco del progetto sul Pro e'' di 8 GB)',
    round(pg_database_size(current_database())::numeric / 1048576)::bigint
  union all
  select 'stock_fermo', 'Prodotti con pezzi a magazzino non in vendita sul sito da almeno 30 giorni',
    (select count(*) from v_stock_fermo)
)
select k, label, n,
  case
    when k = 'storage_mb'::text then case when n >= 50000 then 'warn'::text else 'ok'::text end
    when k = 'db_mb'::text then case when n >= 4000 then 'warn'::text else 'ok'::text end
    when n = 0 then 'ok'::text
    when k = 'todo_products'::text then 'info'::text
    when k = any (array['stock_neg'::text,'cogs_missing'::text,'price_missing'::text,'orders_orphan'::text,'shopify_orphan'::text,'qromo_orphan'::text,'period_mismatch'::text,'stock_fermo'::text]) then 'bad'::text
    else 'warn'::text
  end as severity
from checks;

update alert_rules set severity = 'info' where metrica = 'sales_low_stock' and severity <> 'info';

create or replace function public.refresh_health_log()
 returns void
 language plpgsql
 set search_path to 'public'
as $function$
begin
  insert into health_log (day, k, label, n, severity, created_at)
    select current_date, k, label, n, severity, now() from v_health
  on conflict (day, k) do update
    set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;
end; $function$;

-- prova dentro la stessa transazione
do $$
declare
  r name;
begin
  if (select count(*) from v_health) <> 12 then
    raise exception '0233: v_health non ha 12 righe';
  end if;
  if exists (select 1 from v_health where k in ('dup_codice', 'ce_drift_live', 'lost_sales')) then
    raise exception '0233: un doppione e'' ancora in v_health';
  end if;
  if (select count(*) from v_health where k in ('img_missing', 'stock_neg', 'cogs_missing', 'price_missing', 'orders_orphan',
        'todo_products', 'shopify_orphan', 'qromo_orphan', 'period_mismatch', 'storage_mb', 'db_mb', 'stock_fermo')) <> 12 then
    raise exception '0233: manca una delle 12 righe che restano';
  end if;
  if exists (select 1 from v_health where k like 'ce\_%' or k like 'sales\_%' or k = 'shipping_status') then
    raise exception '0233: una chiave di v_health e'' di un altro scrittore';
  end if;
  if (select severity from v_health where k = 'todo_products') not in ('ok', 'info') then
    raise exception '0233: todo_products non e'' info';
  end if;
  if (select count(*) from alert_rules where metrica = 'sales_low_stock' and severity = 'info') <> 1 then
    raise exception '0233: sales_low_stock non e'' info in alert_rules';
  end if;
  if has_table_privilege('anon', 'public.v_health', 'select') then
    raise exception '0233: anon legge v_health';
  end if;
  foreach r in array array['authenticated', 'ask_ro']::name[] loop
    if not has_table_privilege(r, 'public.v_health', 'select') then
      raise exception '0233: % non legge piu'' v_health', r;
    end if;
  end loop;
  if pg_get_functiondef('public.refresh_health_log'::regproc) ~* 'delete' then
    raise exception '0233: refresh_health_log cancella ancora';
  end if;
  if has_function_privilege('anon', 'public.refresh_health_log()', 'execute')
     or has_function_privilege('authenticated', 'public.refresh_health_log()', 'execute') then
    raise exception '0233: refresh_health_log eseguibile da anon o authenticated';
  end if;
end $$;

commit;
