-- tests/storico_rls.sql: prova VIVA della migr 0224 (modulo storico), da lanciare DOPO l'apply. Stampo di
-- tests/beh_canali_rls.sql: si incolla in UNA chiamata execute_sql (o psql), e' un unico blocco DO che alla fine alza
-- SEMPRE un'eccezione, quindi le righe di prova, il flag cambiato e i cambi di ruolo tornano indietro.
--   esito buono: ERROR P0001 'TEST_OK: ... (rollback voluto)'; qualunque altro errore = KO, col motivo.
-- Vale anche dopo il caricamento dei dati veri: i numeri attesi si contano qui in modo indipendente, non si scrivono.
-- Nessuna variabile col nome di una colonna letta (in produzione plpgsql.variable_conflict = 'error').
-- Cosa prova:
--   U  anon e authenticated: niente lettura ne' scrittura su clienti_storico, niente scrittura su ce_storico; leggono
--      v_clienti_rfm, v_clienti_coorti e v_ce_anno_prima (che girano col proprietario e il flag in security definer)
--   F  una cliente di prova del vecchio store (hash dell'email di una cliente vera dell'app con UN ordine, nel periodo):
--      a flag spento non cambia niente; a flag acceso in v_clienti_rfm ha frequency 2, ordini_vecchio_store 1, il primo
--      ordine del 2025 e la spesa sommata; in v_clienti_coorti il totale delle clienti = email dell'app + clienti del solo
--      vecchio store, e la coorte del suo primo ordine la contiene; in beh_canali i "nuovi" scendono esattamente di quante
--      clienti del periodo stanno in clienti_storico (contate qui a parte)
--   C  v_ce_anno_prima: novembre 2026 ha come anno prima la riga di novembre 2025 di ce_storico (vera o di prova);
--      gennaio 2026 online e' un confronto parziale senza delta
-- Gate 2 del 07-12: C3 (a flag spento e con una riga presente le due viste clienti restano identiche, md5) e C4
-- (beh_canali accesa e conteggi non nulli, altrimenti i confronti passerebbero a vuoto).
do $t$
declare
  r name;
  v_md5_rfm text;
  v_md5_coorti text;
  v_n int;
  v_m int;
  v_email text;
  v_freq bigint;
  v_mon numeric;
  v_vs int;
  v_primo date;
  v_seg text;
  v_j jsonb;
  v_nuovi_off int;
  v_nuovi_on int;
  v_attesi int;
  v_ce numeric;
  v_ap numeric;
  v_fap text;
begin
  -- U ------------------------------------------------------------------------------------------------------------------
  foreach r in array array['anon', 'authenticated'] loop
    execute format('set local role %I', r);
    begin
      execute 'select count(*) from public.clienti_storico';
      raise exception 'KO U: % legge clienti_storico', r;
    exception when insufficient_privilege then null;
    end;
    begin
      execute 'insert into public.ce_storico (year, month, voce, importo, fonte) values (2024, 1, ''mc2'', 1, ''prova'')';
      raise exception 'KO U: % scrive ce_storico', r;
    exception when insufficient_privilege then null;
    end;
    execute 'select count(*) from public.v_clienti_rfm' into v_n;
    execute 'select count(*) from public.v_clienti_coorti' into v_n;
    execute 'select count(*) from public.v_ce_anno_prima' into v_n;
    reset role;
  end loop;

  -- F ------------------------------------------------------------------------------------------------------------------
  update public.app_flags set value = 'false' where key = 'clienti_storico_enabled';
  perform set_config('request.jwt.claims', '{"email":"prova-storico@amimi.it"}', true);
  select lower(s.email) into v_email
    from public.shopify_orders s
    join public.beh_order_origin b on b.order_name = s.order_id
   where b.canale = 'online_store' and not b.is_test and not b.is_cancelled and b.ready
     and b.day between date '2026-10-01' and date '2026-11-30'
     and nullif(btrim(s.email), '') is not null and s.email = btrim(s.email)
     and (select count(*) from public.shopify_orders x where lower(x.email) = lower(s.email)) = 1
     and not exists (select 1 from public.clienti_storico c where c.email_hash = public.clienti_storico_hash(s.email))
   order by s.created_at_shop
   limit 1;
  if v_email is null then raise exception 'KO F: nessuna cliente adatta alla prova (un ordine, nel periodo, non nello storico)'; end if;

  -- beh_canali deve essere acceso: a modulo spento risponde {'state':'off'} e i confronti sotto passerebbero a vuoto (C4)
  v_j := public.beh_canali(date '2026-10-01', date '2026-11-30');
  if v_j ->> 'state' is distinct from 'on' then raise exception 'KO F: beh_canali risponde % (beh_enabled spento?)', v_j ->> 'state'; end if;
  select sum((x.value ->> 'nuovi')::int) into v_nuovi_off from jsonb_each(v_j -> 'ordini' -> 'ultima') x;
  if v_nuovi_off is null then raise exception 'KO F: beh_canali senza ordini nel periodo: la prova sarebbe a vuoto'; end if;
  -- fotografia a flag spento delle due viste clienti (colonne di prima di v_clienti_rfm), prima della riga di prova
  select md5(coalesce(string_agg(t::text, '|' order by t.email), '')) into v_md5_rfm
    from (select email, primo_ordine, ultimo_ordine, recency_giorni, frequency, monetary, aov, segmento from public.v_clienti_rfm) t;
  select md5(coalesce(string_agg(t::text, '|' order by t.coorte), '')) into v_md5_coorti from public.v_clienti_coorti t;

  insert into public.clienti_storico (email_hash, primo_ordine, secondo_ordine, ultimo_ordine, n_ordini, n_ordini_validi, lordo, fonte, chi)
  values (public.clienti_storico_hash(v_email), date '2025-06-10', null, date '2025-06-10', 1, 1, 100, 'prova storico_rls', 'test');

  -- a flag spento la riga di prova non conta da nessuna parte: e' il flag a fare da cancello, non la tabella vuota (C3)
  select frequency, ordini_vecchio_store into v_freq, v_vs from public.v_clienti_rfm where email = v_email;
  if v_freq <> 1 or v_vs <> 0 then raise exception 'KO F: a flag spento v_clienti_rfm vede lo storico (frequency %, vecchio store %)', v_freq, v_vs; end if;
  if (select md5(coalesce(string_agg(t::text, '|' order by t.email), ''))
        from (select email, primo_ordine, ultimo_ordine, recency_giorni, frequency, monetary, aov, segmento from public.v_clienti_rfm) t) <> v_md5_rfm then
    raise exception 'KO F: a flag spento v_clienti_rfm cambia con una riga di storico';
  end if;
  if (select md5(coalesce(string_agg(t::text, '|' order by t.coorte), '')) from public.v_clienti_coorti t) <> v_md5_coorti then
    raise exception 'KO F: a flag spento v_clienti_coorti cambia con una riga di storico';
  end if;
  select sum((x.value ->> 'nuovi')::int) into v_n
    from jsonb_each(public.beh_canali(date '2026-10-01', date '2026-11-30') -> 'ordini' -> 'ultima') x;
  if v_n is distinct from v_nuovi_off then raise exception 'KO F: a flag spento beh_canali vede lo storico (% contro %)', v_n, v_nuovi_off; end if;

  select monetary into v_mon from public.v_clienti_rfm where email = v_email;
  update public.app_flags set value = 'true' where key = 'clienti_storico_enabled';
  if not public.clienti_storico_attivo() then raise exception 'KO F: flag acceso ma clienti_storico_attivo() falso'; end if;

  select frequency, ordini_vecchio_store, primo_ordine, segmento into v_freq, v_vs, v_primo, v_seg
    from public.v_clienti_rfm where email = v_email;
  if v_freq <> 2 or v_vs <> 1 or v_primo <> date '2025-06-10' or v_seg not in ('ripetuto', 'top') then
    raise exception 'KO F: v_clienti_rfm a flag acceso: frequency %, vecchio store %, primo %, segmento %', v_freq, v_vs, v_primo, v_seg;
  end if;
  if (select monetary from public.v_clienti_rfm where email = v_email) <> v_mon + 100 then
    raise exception 'KO F: monetary non somma la spesa del vecchio store';
  end if;

  -- coorti: clienti totali = email distinte dell'app + clienti del solo vecchio store (contati qui a parte)
  select count(*) into v_n from (
    select public.clienti_storico_hash(o.email) as h from public.shopify_orders o where o.email is not null and o.email <> '' group by 1
    union
    select c.email_hash from public.clienti_storico c) u;
  select coalesce(sum(clienti), 0) into v_m from public.v_clienti_coorti;
  if v_m <> v_n then raise exception 'KO F: v_clienti_coorti conta % clienti, attese %', v_m, v_n; end if;
  select clienti into v_m from public.v_clienti_coorti where coorte = date '2025-06-01';
  if coalesce(v_m, 0) < 1 or v_m <> (select count(*) from public.clienti_storico where date_trunc('month', primo_ordine) = date '2025-06-01') then
    raise exception 'KO F: la coorte 2025-06 non contiene le clienti del vecchio store di quel mese (%)', v_m;
  end if;

  -- beh_canali: i nuovi scendono di quante clienti del periodo (al primo ordine sull'app) stanno nello storico
  select count(*) into v_attesi
    from public.beh_order_origin b
    join public.shopify_orders s on s.order_id = b.order_name
   where b.canale = 'online_store' and not b.is_test and not b.is_cancelled and b.ready
     and b.day between date '2026-10-01' and date '2026-11-30'
     and nullif(lower(btrim(s.email)), '') is not null
     and s.created_at_shop <= (select min(p.created_at_shop) from public.shopify_orders p where lower(btrim(p.email)) = lower(btrim(s.email)))
     and exists (select 1 from public.clienti_storico c where c.email_hash = public.clienti_storico_hash(s.email));
  select sum((x.value ->> 'nuovi')::int) into v_nuovi_on
    from jsonb_each(public.beh_canali(date '2026-10-01', date '2026-11-30') -> 'ordini' -> 'ultima') x;
  if v_attesi < 1 or v_nuovi_on <> v_nuovi_off - v_attesi then
    raise exception 'KO F: beh_canali a flag acceso: nuovi % (spento %, attesi in meno %)', v_nuovi_on, v_nuovi_off, v_attesi;
  end if;

  -- C ------------------------------------------------------------------------------------------------------------------
  select importo into v_ce from public.ce_storico where year = 2025 and month = 11 and voce = 'online_ordini';
  if v_ce is null then
    insert into public.ce_storico (year, month, voce, importo, fonte, chi) values (2025, 11, 'online_ordini', 92, 'prova storico_rls', 'test');
    v_ce := 92;
  end if;
  select anno_prima, fonte_anno_prima into v_ap, v_fap from public.v_ce_anno_prima where year = 2026 and month = 11 and voce = 'online_ordini';
  if v_ap is distinct from v_ce or v_fap is distinct from 'ce_storico' then
    raise exception 'KO C: v_ce_anno_prima novembre 2026: anno prima % da % (atteso % da ce_storico)', v_ap, v_fap, v_ce;
  end if;
  select count(*) into v_n from (select year, month, voce from public.v_ce_anno_prima group by 1, 2, 3 having count(*) > 1) d;
  if v_n <> 0 then raise exception 'KO C: v_ce_anno_prima ha % chiavi doppie', v_n; end if;
  -- gennaio 2026 online: l'app non ha il vecchio store di quel mese, quindi niente delta anche con il 2025 caricato (B1)
  if not exists (select 1 from public.v_ce_anno_prima where year = 2026 and month = 1 and voce = 'online_lordo'
                   and confronto_parziale and delta is null and delta_pct is null) then
    raise exception 'KO C: gennaio 2026 online_lordo non e'' un confronto parziale senza delta';
  end if;

  raise exception 'TEST_OK: storico 0224 (accessi, flag spento e acceso su rfm, coorti e beh_canali, anno prima; nuovi % -> %, % in meno) (rollback voluto)', v_nuovi_off, v_nuovi_on, v_attesi
    using errcode = 'P0001';
end $t$;
