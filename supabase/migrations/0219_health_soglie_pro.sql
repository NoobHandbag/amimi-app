-- 0219 (2026-12-07, decisione di Dan del 07-12 su CASI_APERTI n.53 (h)): soglie e testi di spazio di v_health portati
-- al piano Pro (Pro per sempre dal 06-11, D-2). Prima: avviso da 700 MB di Storage e 400 MB di database, coi testi
-- "il piano Free ne ha 1 GB / 500". Ora: avviso da 50000 MB di Storage (il Pro include 100 GB per l'org) e da 4000 MB
-- di database (disco del progetto da 8 GB). La mail urgente del watchdog esterno (Apps Script app-watchdog) passa nello
-- stesso giorno a 80000 e 6000 MB; watchdog_status non cambia.
-- Il corpo della vista e' quello della 0203 (uguale alla vista viva letta il 07-12 con pg_get_viewdef): cambiano solo le
-- due etichette, le due soglie e il commento della riga. Stesse 15 righe, stesse colonne, stessi privilegi (create or
-- replace view li conserva). Nessuna scrittura.
-- Rollback: create or replace view v_health col corpo della 0203.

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
  select 'lost_sales', 'SKU pubblicati ma esauriti',
    (select count(*) from v_sku_availability where stato = 'pubblicato_esaurito'::text)
  union all
  select 'shopify_orphan', 'Vendite Shopify non agganciate a un prodotto (ricavo con COGS 0, stock non scalato)',
    (select count(*) from shopify_line_items where coalesce(lineitem_name,''::text) <> ''::text and codice is null)
  union all
  select 'qromo_orphan', 'Vendite Qromo con codice non in anagrafica (ricavo sì, stock no)',
    (select count(*) from qromo_sales q where coalesce(q.codice,''::text) <> ''::text
        and not exists (select 1 from products p where p.codice_norm = q.codice_norm)
        and not exists (select 1 from non_product_codici n where upper(regexp_replace(n.codice,'\s+'::text,'_'::text,'g'::text)) = q.codice_norm))
  union all
  select 'dup_codice', 'CODICE duplicati in anagrafica (raddoppiano giacenza/valore)',
    (select count(*) from (select codice_norm from products group by codice_norm having count(*) > 1) d)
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
  select 'ce_drift_live', 'Mesi CHIUSI i cui numeri sono cambiati (netto o utile mc2)',
    (select count(*) from v_ce_drift where abs(coalesce(delta_netto,0::numeric)) > 0.01 or abs(coalesce(delta_mc2,0::numeric)) > 0.01)
  -- === 0181, soglie e testi della 0219: spazio sul piano Pro (CASI_APERTI n.53 h) ===
  union all
  select 'storage_mb', 'Storage usato, MB (avviso da 50000: il piano Pro ne include 100 GB)',
    (select round(coalesce(sum(case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::numeric else 0::numeric end), 0::numeric) / 1048576)::bigint
       from storage.objects o)
  union all
  select 'db_mb', 'Database usato, MB (avviso da 4000: il disco del progetto sul Pro e'' di 8 GB)',
    round(pg_database_size(current_database())::numeric / 1048576)::bigint
  -- === 0190, soglia e testo della 0203: pezzi a magazzino non in vendita sul sito ===
  union all
  select 'stock_fermo', 'Prodotti con pezzi a magazzino non in vendita sul sito da almeno 30 giorni',
    (select count(*) from v_stock_fermo)
)
select k, label, n,
  case
    when k = 'storage_mb'::text then case when n >= 50000 then 'warn'::text else 'ok'::text end
    when k = 'db_mb'::text then case when n >= 4000 then 'warn'::text else 'ok'::text end
    when n = 0 then 'ok'::text
    when k = any (array['stock_neg'::text,'cogs_missing'::text,'price_missing'::text,'orders_orphan'::text,'shopify_orphan'::text,'qromo_orphan'::text,'dup_codice'::text,'period_mismatch'::text,'ce_drift_live'::text,'stock_fermo'::text]) then 'bad'::text
    else 'warn'::text
  end as severity
from checks;

-- prova dentro la stessa transazione
do $$
declare
  r name;
begin
  if (select count(*) from v_health) <> 15 then
    raise exception '0219: v_health non ha 15 righe';
  end if;
  if exists (select 1 from v_health where k in ('storage_mb', 'db_mb') and label like '%Free%') then
    raise exception '0219: etichette ancora sul piano Free';
  end if;
  if (select count(*) from v_health
       where (k = 'storage_mb' and n > 0 and severity = case when n >= 50000 then 'warn' else 'ok' end)
          or (k = 'db_mb' and n > 0 and severity = case when n >= 4000 then 'warn' else 'ok' end)) <> 2 then
    raise exception '0219: storage_mb o db_mb mancanti, a zero o con gravita'' fuori soglia';
  end if;
  foreach r in array array['anon', 'authenticated', 'ask_ro']::name[] loop
    if not has_table_privilege(r, 'public.v_health', 'select') then
      raise exception '0219: % non legge piu'' v_health', r;
    end if;
  end loop;
end $$;
