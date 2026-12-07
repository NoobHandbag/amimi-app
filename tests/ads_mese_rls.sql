-- tests/ads_mese_rls.sql: prova VIVA della migr 0223 (card "Il mese contro il mese prima" della pagina Ads), da lanciare
-- DOPO l'apply. Stampo di tests/beh_canali_rls.sql: un unico blocco DO che alla fine alza SEMPRE un'eccezione, quindi
-- righe di prova e cambi di ruolo tornano indietro.
--   esito buono: ERROR P0001 'TEST_OK: ... (rollback voluto)'; qualunque altro errore = KO, col motivo.
-- Nessuna variabile col nome di una colonna letta (in produzione plpgsql.variable_conflict = 'error').
-- Cosa prova:
--   D  al team: un mese chiuso contro il mese prima intero, il mese in corso contro gli stessi giorni; spesa, fatturato del
--      CE (uguale a v_ce_totale.online_lordo), acquisti Meta, ordini toccati dalle ads contati qui in modo indipendente;
--      una riga senza la parte da click contata in righe_senza_click (mai uno zero); mesi non validi = 22023
--   U  un account fuori dal team = 42501; anon non esegue ads_mese; nessun ruolo dell'app esegue ads_mese_periodo
do $t$
declare
  r name;
  st text;
  v_j jsonb;
  v_n numeric;
  v_m numeric;
  v_oggi date := (now() at time zone 'Europe/Rome')::date;
  v_mese date;
  v_prima date;
begin
  v_mese := (date_trunc('month', v_oggi) - interval '1 month')::date;   -- l'ultimo mese chiuso
  v_prima := (v_mese - interval '1 month')::date;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'email', 'prova.0223@telaioconsulting.com')::text, true);
  v_j := public.ads_mese(v_mese + 10);
  reset role;
  if v_j ->> 'state' <> 'on' or (v_j ->> 'intero')::boolean is distinct from true
     or (v_j -> 'cur' ->> 'from')::date <> v_mese or (v_j -> 'cur' ->> 'to')::date <> (v_mese + interval '1 month')::date - 1
     or (v_j -> 'prev' ->> 'from')::date <> v_prima or (v_j -> 'prev' ->> 'to')::date <> v_mese - 1 then
    raise exception 'KO D1: periodi del mese chiuso % (cur % .. %, prev % .. %)', v_mese, v_j -> 'cur' -> 'from', v_j -> 'cur' -> 'to', v_j -> 'prev' -> 'from', v_j -> 'prev' -> 'to';
  end if;
  select coalesce(round(sum(spend), 2), 0) into v_n from meta_ads_creative_daily where date between v_mese and (v_mese + interval '1 month')::date - 1;
  if (v_j -> 'cur' ->> 'spesa')::numeric <> v_n then raise exception 'KO D2: spesa % contro % contata qui', v_j -> 'cur' -> 'spesa', v_n; end if;
  select coalesce(online_lordo, 0) into v_n from v_ce_totale where year = extract(year from v_mese) and month = extract(month from v_mese);
  if round((v_j -> 'cur' ->> 'fatturato_lordo')::numeric, 2) <> round(v_n, 2) then
    raise exception 'KO D3: fatturato % contro online_lordo del CE %', v_j -> 'cur' -> 'fatturato_lordo', v_n;
  end if;
  select coalesce(sum(purchases), 0) into v_n from meta_ads_creative_daily where date between v_prima and v_mese - 1;
  if (v_j -> 'prev' -> 'meta' ->> 'acquisti')::numeric <> v_n then raise exception 'KO D4: acquisti Meta del mese prima % contro %', v_j -> 'prev' -> 'meta' -> 'acquisti', v_n; end if;
  select count(*) into v_n from beh_order_origin b
   where b.canale = 'online_store' and not b.is_test and not b.is_cancelled and b.ready and b.day between v_mese and (v_mese + interval '1 month')::date - 1
     and (b.first_src = 'paid_social' or b.last_src = 'paid_social');
  select count(*) into v_m from beh_order_origin b
   where b.canale = 'online_store' and not b.is_test and not b.is_cancelled and b.ready and b.day between v_mese and (v_mese + interval '1 month')::date - 1
     and b.last_src = 'paid_social';
  if (v_j -> 'cur' -> 'shopify' ->> 'toccati')::numeric <> v_n or (v_j -> 'cur' -> 'shopify' ->> 'ultima')::numeric <> v_m then
    raise exception 'KO D5: toccati % e ultima % contro % e % contati qui', v_j -> 'cur' -> 'shopify' -> 'toccati', v_j -> 'cur' -> 'shopify' -> 'ultima', v_n, v_m;
  end if;
  if (select coalesce(sum((x ->> 'spesa')::numeric), 0) from jsonb_array_elements(v_j -> 'cur' -> 'campagne') x) <> (v_j -> 'cur' ->> 'spesa')::numeric then
    raise exception 'KO D6: le campagne non sommano la spesa del mese';
  end if;

  -- una riga senza la parte da click (letta prima della v1.6) si conta, e la parte da click non diventa uno zero muto
  update meta_ads_creative_daily set purchases_click = null
   where id = (select id from meta_ads_creative_daily where date between v_mese and (v_mese + interval '1 month')::date - 1 order by date limit 1);
  perform set_config('role', 'authenticated', true);
  v_j := public.ads_mese(v_mese);
  if (v_j -> 'cur' -> 'meta' ->> 'righe_senza_click')::int < 1 then raise exception 'KO D7: una riga senza click non e'' contata in righe_senza_click'; end if;

  -- mese in corso contro gli stessi giorni del mese prima (dal giorno 2: il primo del mese non ha un giorno chiuso)
  if extract(day from v_oggi) >= 2 then
    v_j := public.ads_mese(v_oggi);
    -- il periodo finisce a ieri, o all'ultimo giorno con la spesa Meta letta se e' prima (mattina presto, cron fermo)
    if (v_j ->> 'intero')::boolean or (v_j -> 'cur' ->> 'to')::date <> least(v_oggi - 1, (select max(date) from meta_ads_creative_daily))
       or (v_j -> 'prev' ->> 'to')::date <> least(v_mese + ((v_j -> 'cur' ->> 'to')::date - date_trunc('month', v_oggi)::date), date_trunc('month', v_oggi)::date - 1) then
      raise exception 'KO D8: mese in corso cur fino a %, prev fino a %', v_j -> 'cur' -> 'to', v_j -> 'prev' -> 'to';
    end if;
  end if;
  foreach st in array array['2026-06-01', '2026-07-01', (date_trunc('month', v_oggi) + interval '1 month')::date::text] loop
    begin
      perform public.ads_mese(st::date);
      raise exception 'KO D9: nessun errore sul mese %', st;
    exception when others then
      if sqlerrm like 'KO D9%' then raise; end if;
      if sqlstate <> '22023' then raise exception 'KO D9: mese % = % (atteso 22023)', st, sqlstate; end if;
    end;
  end loop;

  -- U: fuori dal team, anon, e il calcolo per periodo che salterebbe il cancello
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'email', 'estraneo@gmail.com')::text, true);
  st := 'ok';
  begin perform public.ads_mese(v_mese); exception when others then st := sqlstate; end;
  if st <> '42501' then raise exception 'KO U1: un account fuori dal team ha letto ads_mese (%)', st; end if;
  st := 'ok';
  begin perform public.ads_mese_periodo(v_mese, v_mese + 5); exception when others then st := sqlstate; end;
  if st <> '42501' then raise exception 'KO U2: authenticated esegue ads_mese_periodo (%)', st; end if;
  reset role;
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  foreach r in array array['ads_mese', 'ads_mese_periodo'] loop
    st := 'ok';
    begin
      if r = 'ads_mese' then perform public.ads_mese(v_mese); else perform public.ads_mese_periodo(v_mese, v_mese + 5); end if;
    exception when others then st := sqlstate; end;
    if st <> '42501' then raise exception 'KO U3: anon esegue % (%)', r, st; end if;
  end loop;
  reset role;

  raise exception 'TEST_OK: D U verdi sul mese % (rollback voluto)', v_mese;
end $t$;
