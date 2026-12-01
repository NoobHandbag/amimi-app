-- tests/beh_canali_rls.sql: prova VIVA della migr 0217 (passo sessioni e RPC beh_canali del modulo beh_*), da lanciare
-- DOPO l'apply. Stampo di tests/beh_rls.sql: si incolla in UNA chiamata execute_sql (o psql), e' un unico blocco DO che
-- alla fine alza SEMPRE un'eccezione, quindi le righe di prova, i flag cambiati e i cambi di ruolo tornano indietro.
--   esito buono: ERROR P0001 'TEST_OK: ... (rollback voluto)'; qualunque altro errore = KO, col motivo.
-- Nessuna variabile col nome di una colonna letta (in produzione plpgsql.variable_conflict = 'error').
-- Cosa prova:
--   V  beh_sessioni_sostituisci: scrive i giorni della finestra; rileggendo, una combinazione sparita dalla fonte sparisce;
--      un giorno senza righe, una riga fuori finestra, una finestra rovesciata o troppo lunga e una classe non ammessa
--      fanno errore SENZA toccare le righe gia' scritte
--   D  beh_canali: 'off' a flag spento, 42501 a un account fuori dal team, periodo che arriva a oggi rifiutato; al team
--      gli stessi numeri contati qui in modo indipendente (visite per classe, ordini coperti, ordini per ultima e prima
--      visita); giorno senza visite contato in giorni_mancanti; ordini coperti solo nei giorni coperti dalle visite
--   U  authenticated e anon: niente select, insert, update, delete sulla tabella, niente EXECUTE della sostituzione
do $t$
declare
  r name;
  q text;
  st text;
  v_n int;
  v_m int;
  v_j jsonb;
  v_da date;
  v_a date;
  v_oggi date := (now() at time zone 'Europe/Rome')::date;
  vietate constant text[] := array[
    'select count(*) from public.beh_shop_sessions_daily',
    'insert into public.beh_shop_sessions_daily (day, src) values (current_date, ''direct'')',
    'update public.beh_shop_sessions_daily set sessions = 0',
    'delete from public.beh_shop_sessions_daily',
    'select public.beh_sessioni_sostituisci(current_date - 2, current_date - 1, ''[{"day":"2000-01-01","src":"direct"}]''::jsonb)'
  ];
begin
  -- V: due giorni di prova lontani da ogni dato vero (2001), poi la rilettura
  v_n := public.beh_sessioni_sostituisci('2001-01-01', '2001-01-03',
    '[{"day":"2001-01-01","referrer_source":"direct","src":"direct","sessions":5,"completed_sessions":1},
      {"day":"2001-01-02","referrer_source":"direct","utm_source":"Klaviyo","utm_medium":"email","utm_campaign":"NL prova","src":"email","sessions":2}]'::jsonb);
  if v_n <> 2 or (select count(*) from beh_shop_sessions_daily where day between '2001-01-01' and '2001-01-02') <> 2 then
    raise exception 'KO V1: scritte % righe, attese 2', v_n;
  end if;
  v_n := public.beh_sessioni_sostituisci('2001-01-01', '2001-01-03',
    '[{"day":"2001-01-01","referrer_source":"direct","src":"direct","sessions":6},{"day":"2001-01-02","referrer_source":"direct","src":"direct","sessions":1}]'::jsonb);
  if exists (select 1 from beh_shop_sessions_daily where day = '2001-01-02' and src = 'email')
     or (select sessions from beh_shop_sessions_daily where day = '2001-01-01') <> 6 then
    raise exception 'KO V2: rilettura: la combinazione email sparita dalla fonte e'' rimasta, o il 01-01 non e'' stato riscritto';
  end if;
  foreach q in array array[
    'select public.beh_sessioni_sostituisci(''2001-01-01'', ''2001-01-04'', ''[{"day":"2001-01-01","src":"direct","sessions":9},{"day":"2001-01-02","src":"direct","sessions":9}]''::jsonb)',
    'select public.beh_sessioni_sostituisci(''2001-01-01'', ''2001-01-02'', ''[{"day":"2001-01-01","src":"direct","sessions":9},{"day":"2001-01-05","src":"direct","sessions":9}]''::jsonb)',
    'select public.beh_sessioni_sostituisci(''2001-01-03'', ''2001-01-01'', ''[]''::jsonb)',
    'select public.beh_sessioni_sostituisci(''2001-01-01'', ''2001-03-15'', ''[]''::jsonb)',
    'select public.beh_sessioni_sostituisci(''2001-01-01'', ''2001-01-02'', ''[{"day":"2001-01-01","src":"none","sessions":9}]''::jsonb)',
    'select public.beh_sessioni_sostituisci(''2001-01-01'', ''2001-01-02'', ''{"day":"2001-01-01"}''::jsonb)'] loop
    st := 'ok';
    begin execute q; exception when others then st := sqlstate; end;
    if st = 'ok' then raise exception 'KO V3: nessun errore su %', q; end if;
  end loop;
  if (select sessions from beh_shop_sessions_daily where day = '2001-01-01') <> 6 or (select sessions from beh_shop_sessions_daily where day = '2001-01-02') <> 1 then
    raise exception 'KO V3: una sostituzione rifiutata ha toccato le righe gia'' scritte';
  end if;

  -- D: visite finte sugli ultimi 10 giorni chiusi, tolte le vere, con un giorno vuoto; ordini veri
  v_a := v_oggi - 1;
  v_da := v_oggi - 10;
  delete from beh_shop_sessions_daily where day >= v_da;
  insert into beh_shop_sessions_daily (day, referrer_source, utm_source, utm_medium, utm_campaign, src, sessions, cart_sessions, checkout_sessions, completed_sessions)
  select g.d::date, 'direct', '', '', '', 'direct', 100, 5, 4, 2 from generate_series(v_da, v_a, interval '1 day') g(d) where g.d::date <> v_da + 3
  union all
  select g.d::date, 'direct', 'FacebookAds', 'cpm', 'COLD', 'paid_social', 30, 1, 0, 0 from generate_series(v_da, v_a, interval '1 day') g(d) where g.d::date <> v_da + 3;
  update app_flags set value = 'true' where key = 'beh_enabled';
  update app_flags set value = 'ordini,meta,sessioni' where key = 'beh_steps';

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'email', 'prova.0217@telaioconsulting.com')::text, true);
  v_j := public.beh_canali(v_da - 20, v_a);
  reset role;
  if v_j ->> 'state' <> 'on' or (v_j -> 'visite' ->> 'passo_acceso')::boolean is distinct from true then
    raise exception 'KO D1: stato % passo_acceso %', v_j ->> 'state', v_j -> 'visite' -> 'passo_acceso';
  end if;
  -- le visite vere prima di v_da restano: coperte_dal e' il primo giorno della tabella o l'inizio del periodo
  if (v_j -> 'visite' ->> 'coperte_dal')::date is distinct from greatest(v_da - 20, (select min(day) from beh_shop_sessions_daily))
     or (v_j -> 'visite' ->> 'coperte_al')::date is distinct from v_a then
    raise exception 'KO D2: giorni coperti % .. %', v_j -> 'visite' -> 'coperte_dal', v_j -> 'visite' -> 'coperte_al';
  end if;
  select count(*) into v_n from generate_series((v_j -> 'visite' ->> 'coperte_dal')::date, v_a, interval '1 day') g(d)
   where not exists (select 1 from beh_shop_sessions_daily s where s.day = g.d::date);
  if (v_j -> 'visite' ->> 'giorni_mancanti')::int <> v_n or v_n < 1 or (v_j -> 'visite' ->> 'ultimo_giorno_mancante')::date is null then
    raise exception 'KO D3: giorni_mancanti % (contati qui %), ultimo %', v_j -> 'visite' -> 'giorni_mancanti', v_n, v_j -> 'visite' -> 'ultimo_giorno_mancante';
  end if;
  select coalesce(sum(sessions), 0) into v_n from beh_shop_sessions_daily
   where src = 'paid_social' and day between (v_j -> 'visite' ->> 'coperte_dal')::date and v_a;
  if coalesce((v_j -> 'visite' -> 'per_classe' -> 'paid_social' ->> 'sessioni')::int, 0) <> v_n then
    raise exception 'KO D4: visite paid_social % contro % contate qui', v_j -> 'visite' -> 'per_classe' -> 'paid_social' -> 'sessioni', v_n;
  end if;
  if (v_j -> 'visite' -> 'voci' -> 'paid_social' -> 0 ->> 'voce') is distinct from 'COLD' and v_n > 0 then
    raise exception 'KO D4: la prima voce delle visite paid_social e'' % (attesa COLD)', v_j -> 'visite' -> 'voci' -> 'paid_social' -> 0;
  end if;
  -- ordini: stessi filtri della card "Da dove arrivano gli ordini", contati qui, nei soli giorni con visite (il giorno
  -- vuoto v_da + 3 resta fuori)
  select count(*) into v_n from beh_order_origin o
   where o.canale = 'online_store' and not o.is_test and not o.is_cancelled and o.ready and o.day between (v_j -> 'visite' ->> 'coperte_dal')::date and v_a and o.last_src = 'direct'
     and exists (select 1 from beh_shop_sessions_daily s where s.day = o.day);
  if coalesce((v_j -> 'visite' -> 'ordini_coperti' ->> 'direct')::int, 0) <> v_n then
    raise exception 'KO D5: ordini_coperti.direct % contro % contati qui', v_j -> 'visite' -> 'ordini_coperti' -> 'direct', v_n;
  end if;
  select count(*), count(*) filter (where o.first_src = 'search') into v_n, v_m from beh_order_origin o
   where o.canale = 'online_store' and not o.is_test and not o.is_cancelled and o.ready and o.day between v_da - 20 and v_a;
  if (select coalesce(sum((x.value ->> 'ordini')::int), 0) from jsonb_each(v_j -> 'ordini' -> 'ultima') x) <> v_n
     or (select coalesce(sum((x.value ->> 'ordini')::int), 0) from jsonb_each(v_j -> 'ordini' -> 'prima') x) <> v_n
     or coalesce((v_j -> 'ordini' -> 'prima' -> 'search' ->> 'ordini')::int, 0) <> v_m then
    raise exception 'KO D6: ordini per classe che non sommano a % (o prima visita search % contro %)', v_n, v_j -> 'ordini' -> 'prima' -> 'search' -> 'ordini', v_m;
  end if;
  if exists (select 1 from jsonb_each(v_j -> 'ordini' -> 'ultima') x
              where (x.value ->> 'nuovi')::int > (x.value ->> 'con_email')::int or (x.value ->> 'con_email')::int > (x.value ->> 'ordini')::int) then
    raise exception 'KO D7: nuovi oltre gli ordini con email, o ordini con email oltre gli ordini';
  end if;

  -- D: periodo fino a oggi rifiutato, account fuori dal team 42501, flag spento 'off'
  perform set_config('role', 'authenticated', true);
  st := 'ok';
  begin perform public.beh_canali(v_oggi - 5, v_oggi); exception when others then st := sqlstate; end;
  if st <> '22023' then raise exception 'KO D8: periodo che arriva a oggi = % (atteso 22023)', st; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'email', 'estraneo@gmail.com')::text, true);
  st := 'ok';
  begin perform public.beh_canali(v_da, v_a); exception when others then st := sqlstate; end;
  if st <> '42501' then raise exception 'KO D9: un account fuori dal team ha letto beh_canali (%)', st; end if;
  reset role;
  update app_flags set value = 'false' where key = 'beh_enabled';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'email', 'prova.0217@telaioconsulting.com')::text, true);
  v_j := public.beh_canali(v_da, v_a);
  reset role;
  if v_j ->> 'state' <> 'off' then raise exception 'KO D10: a flag spento beh_canali risponde %', v_j ->> 'state'; end if;

  -- U e N
  foreach r in array array['authenticated', 'anon'] loop
    perform set_config('role', r, true);
    perform set_config('request.jwt.claims', case when r = 'anon' then json_build_object('role', 'anon')
                                                  else json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'email', 'prova.0217@amimi.it') end::text, true);
    foreach q in array vietate loop
      st := 'ok';
      begin execute q; exception when others then st := sqlstate; end;
      if st <> '42501' then raise exception 'KO %: "%" = % (atteso 42501)', r, q, st; end if;
    end loop;
    if r = 'anon' then
      st := 'ok';
      begin perform public.beh_canali(v_da, v_a); exception when others then st := sqlstate; end;
      if st <> '42501' then raise exception 'KO N: anon esegue beh_canali (%)', st; end if;
    end if;
    reset role;
  end loop;

  raise exception 'TEST_OK: V D U N verdi, % comandi vietati provati per ruolo (rollback voluto)', array_length(vietate, 1);
end $t$;
