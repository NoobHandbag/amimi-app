-- 0243: RLS accesa sulle ultime tabelle di public che non l'avevano (2026-12-18, advisor rls_disabled_in_public).
-- Dalla 0228 anon non le legge gia' (niente grant): la 0243 non cambia chi legge cosa, chiude solo la porta anche a
-- livello di riga, cosi' un grant ridato per sbaglio non riapre niente e l'advisor smette di segnalarle.
-- Chi legge oggi e continua a leggere:
--   - authenticated (PWA col login del team): policy SELECT su email_del_team, come cs_sends e shipping_status;
--   - ask_ro (ask_select, SQL dell'assistente): policy SELECT using (true); i suoi grant per colonna (migr 0226)
--     restano il vero limite su nomi ed email;
--   - postgres (viste security definer, cron, funzioni definer) e service_role (edge, backup): bypassano la RLS.
-- Nessuna policy di scrittura: le scritture passano solo da service_role (write-api e sync), Regola 13.
-- app_config e i due _bak_*_2026_09_13 non hanno grant fuori da service_role: RLS accesa senza policy.
begin;

do $$
declare
  t text;
begin
  foreach t in array array[
    'alert_rules', 'b2b_movements', 'ce_compensi_soci', 'ce_snapshots', 'ce_totale_manual', 'ce_totale_monthly',
    'counts', 'expenses', 'gifts_offline', 'health_log', 'meta_ads_daily', 'negozi', 'non_product_codici',
    'product_aliases', 'products', 'purchases', 'qromo_sales', 'returns', 'shopify_catalog', 'shopify_line_items',
    'shopify_orders', 'shopify_stock', 'stock_adjustments', 'supplier_orders', 'suppliers'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_team_sel', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select public.email_del_team(auth.jwt() ->> ''email'')))',
      t || '_team_sel', t);
    execute format('drop policy if exists %I on public.%I', t || '_ask_ro', t);
    execute format('create policy %I on public.%I for select to ask_ro using (true)', t || '_ask_ro', t);
  end loop;

  foreach t in array array['app_config', '_bak_shopify_orders_2026_09_13', '_bak_shopify_line_items_2026_09_13'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

do $$
declare
  v_n int;
begin
  select count(*) into v_n
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity;
  if v_n > 0 then
    raise exception '0243: restano % tabelle di public senza RLS', v_n;
  end if;
end $$;

commit;
