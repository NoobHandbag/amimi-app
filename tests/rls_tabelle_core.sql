-- tests/rls_tabelle_core.sql: prova VIVA della migr 0243 (RLS sulle tabelle core), da lanciare DOPO l'apply.
-- Un unico blocco DO che alla fine alza SEMPRE un'eccezione: i cambi di ruolo e di claim tornano indietro.
--   esito buono: ERROR P0001 'TEST_OK: ... (rollback voluto)'; qualunque altro errore = KO, col motivo.
-- Cosa prova, per ognuna delle 25 tabelle:
--   A  anon: niente lettura (insufficient_privilege, come dalla 0228)
--   T  authenticated con email del team: vede tutte le righe che vede postgres
--   E  authenticated con email fuori dal team: 0 righe
--   R  ask_ro: vede tutte le righe (count(*) basta anche dove ha grant solo per colonna)
--   S  nessuna tabella di public senza RLS
do $t$
declare
  t text;
  v_tot bigint;
  v_n bigint;
begin
  foreach t in array array[
    'alert_rules', 'b2b_movements', 'ce_compensi_soci', 'ce_snapshots', 'ce_totale_manual', 'ce_totale_monthly',
    'counts', 'expenses', 'gifts_offline', 'health_log', 'meta_ads_daily', 'negozi', 'non_product_codici',
    'product_aliases', 'products', 'purchases', 'qromo_sales', 'returns', 'shopify_catalog', 'shopify_line_items',
    'shopify_orders', 'shopify_stock', 'stock_adjustments', 'supplier_orders', 'suppliers'
  ] loop
    execute format('select count(*) from public.%I', t) into v_tot;

    set local role anon;
    begin
      execute format('select count(*) from public.%I', t) into v_n;
      raise exception 'KO A: anon legge %', t;
    exception when insufficient_privilege then null;
    end;
    reset role;

    perform set_config('request.jwt.claims', '{"role":"authenticated","email":"info@amimi.it"}', true);
    set local role authenticated;
    execute format('select count(*) from public.%I', t) into v_n;
    reset role;
    if v_n <> v_tot then
      raise exception 'KO T: il team vede % righe di % su %', v_n, t, v_tot;
    end if;

    perform set_config('request.jwt.claims', '{"role":"authenticated","email":"estranea@example.com"}', true);
    set local role authenticated;
    execute format('select count(*) from public.%I', t) into v_n;
    reset role;
    if v_n <> 0 then
      raise exception 'KO E: un login fuori dal team vede % righe di %', v_n, t;
    end if;

    set local role ask_ro;
    execute format('select count(*) from public.%I', t) into v_n;
    reset role;
    if v_n <> v_tot then
      raise exception 'KO R: ask_ro vede % righe di % su %', v_n, t, v_tot;
    end if;
  end loop;

  select count(*) into v_n
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity;
  if v_n > 0 then
    raise exception 'KO S: % tabelle di public senza RLS', v_n;
  end if;

  raise exception 'TEST_OK: 25 tabelle, anon fuori, team e ask_ro dentro, estranei a 0 (rollback voluto)';
end $t$;
