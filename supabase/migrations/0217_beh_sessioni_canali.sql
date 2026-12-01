-- 0217_beh_sessioni_canali.sql (2026-12-01): modulo beh_*, passo 4 della Fase 3 in forma ridotta: visite del sito per
-- canale (ShopifyQL, tabella sessions) e dettaglio degli ordini per canale. Richiesta di Dan del 27-11: "un po' di dettaglio
-- per ognuno dei canali degli ordini" e "paragonare i canali fra traffico e ordini". Disegno: 04_DESIGN_ECOSISTEMA.md
-- sez. 3 (punto 3, conversione su visitatori tracciati), 4.4 e 4.8; scostamenti dichiarati qui sotto.
--
-- beh_shop_sessions_daily: una riga per giorno di Roma e combinazione di referrer_source, referrer_name, utm_source,
--   utm_medium e utm_campaign, con sessioni, sessioni con carrello, arrivate al checkout e completate. La classe `src` la
--   calcola la edge (PURE:beh-sessioni) con le stesse famiglie di beh_order_origin.last_src. Scostamento dal disegno 4.4:
--   niente device ne' landing_page_type (non servono al confronto per canale) e niente beh_shop_day (il totale del giorno
--   e' la somma delle righe: `sessions` e' sommabile, i visitatori unici non servono qui).
-- beh_sessioni_sostituisci: la sostituzione atomica per giorno della sez. 4.8, solo per questa tabella. ShopifyQL
--   rilegge 7 giorni e una combinazione puo' sparire dalla fonte, quindi niente upsert: si cancellano i giorni della
--   finestra e si riscrivono, in una transazione, e si fallisce se un giorno della finestra non ha righe (un giorno non
--   letto non diventa mai un giorno vuoto; amimi.it non ha mai un giorno senza visite).
-- beh_canali(p_from, p_to): RPC della card "Traffico e ordini per canale" e del dettaglio di "Da dove arrivano gli
--   ordini". Riceve il periodo che beh_dashboard ha gia' calcolato (cosi' le due risposte parlano degli stessi giorni,
--   senza copiare la logica del periodo), stesso cancello email_del_team (42501) e stesso flag; solo aggregati.
-- Rollback: togliere 'sessioni' da app_flags.beh_steps (il giro risponde skipped, la card dice "passo spento"), o
--   beh_enabled a 'false' (la RPC risponde {state:'off'} e il cron non chiama la edge).
begin;

do $$ begin
  perform set_config('amimi.beh_cron_sessioni_nato_qui', (not exists (select 1 from cron.job where jobname = 'beh-sync-sessioni'))::text, true);
end $$;

create table if not exists beh_shop_sessions_daily (
  day                 date not null,                -- giorno del negozio (ShopifyQL lavora nel fuso del negozio, Europe/Rome)
  referrer_source     text not null default '',     -- direct, search, social, email, unknown o vuoto, come lo da' Shopify
  referrer_name       text not null default '',     -- instagram, google, gmail, ...
  utm_source          text not null default '',
  utm_medium          text not null default '',
  utm_campaign        text not null default '',     -- tagliati a 100 caratteri dalla edge, che somma le righe che coincidono dopo il taglio
  src                 text not null,                -- classe del canale, calcolata dalla edge (PURE:beh-sessioni)
  sessions            int not null default 0,
  cart_sessions       int not null default 0,       -- sessions_with_cart_additions
  checkout_sessions   int not null default 0,       -- sessions_that_reached_checkout
  completed_sessions  int not null default 0,       -- sessions_that_completed_checkout
  synced_at           timestamptz not null default now(),
  constraint beh_shop_sessions_daily_pk primary key (day, referrer_source, referrer_name, utm_source, utm_medium, utm_campaign),
  constraint beh_shop_sessions_daily_src_ck check (src in ('direct', 'search', 'social', 'email', 'paid_social', 'paid_search', 'referral', 'unknown')),
  constraint beh_shop_sessions_daily_num_ck check (sessions >= 0 and cart_sessions >= 0 and checkout_sessions >= 0 and completed_sessions >= 0)
);
comment on table beh_shop_sessions_daily is 'Modulo beh_*: visite del sito per giorno e canale (ShopifyQL sessions), sostituite per giorno da beh_sessioni_sostituisci. Solo service_role.';

alter table beh_shop_sessions_daily enable row level security;
revoke all on beh_shop_sessions_daily from public, anon, authenticated;
grant select, insert, update, delete on beh_shop_sessions_daily to service_role;

-- sostituzione atomica dei giorni [p_from, p_to): tutto o niente (una funzione e' una transazione)
create or replace function public.beh_sessioni_sostituisci(p_from date, p_to date, p_rows jsonb) returns integer
language plpgsql security definer set search_path to 'public' as $fn$
declare
  v_scritte int;
  v_fuori int;
  v_buco date;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > 62 then
    raise exception 'beh_sessioni_sostituisci: finestra non valida (% .. %), da 1 a 62 giorni', p_from, p_to using errcode = '22023';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'beh_sessioni_sostituisci: p_rows deve essere un array' using errcode = '22023';
  end if;
  select count(*) into v_fuori from jsonb_to_recordset(p_rows) as x(day date) where x.day is null or x.day < p_from or x.day >= p_to;
  if v_fuori > 0 then
    raise exception 'beh_sessioni_sostituisci: % righe fuori dalla finestra % .. %', v_fuori, p_from, p_to using errcode = '22023';
  end if;
  select min(g.d::date) into v_buco
    from generate_series(p_from, p_to - 1, interval '1 day') g(d)
   where not exists (select 1 from jsonb_to_recordset(p_rows) as x(day date) where x.day = g.d::date);
  if v_buco is not null then
    raise exception 'beh_sessioni_sostituisci: il % non ha righe, niente sostituzione (un giorno non letto non diventa vuoto)', v_buco using errcode = '22023';
  end if;
  delete from beh_shop_sessions_daily where day >= p_from and day < p_to;
  insert into beh_shop_sessions_daily (day, referrer_source, referrer_name, utm_source, utm_medium, utm_campaign, src,
                                       sessions, cart_sessions, checkout_sessions, completed_sessions, synced_at)
  select x.day, coalesce(x.referrer_source, ''), coalesce(x.referrer_name, ''), coalesce(x.utm_source, ''), coalesce(x.utm_medium, ''),
         coalesce(x.utm_campaign, ''), x.src, coalesce(x.sessions, 0), coalesce(x.cart_sessions, 0), coalesce(x.checkout_sessions, 0),
         coalesce(x.completed_sessions, 0), now()
    from jsonb_to_recordset(p_rows) as x(day date, referrer_source text, referrer_name text, utm_source text, utm_medium text,
                                         utm_campaign text, src text, sessions int, cart_sessions int, checkout_sessions int, completed_sessions int);
  get diagnostics v_scritte = row_count;
  return v_scritte;
end $fn$;
revoke all on function public.beh_sessioni_sostituisci(date, date, jsonb) from public, anon, authenticated;
grant execute on function public.beh_sessioni_sostituisci(date, date, jsonb) to service_role;

-- RPC: visite per canale e dettaglio degli ordini per canale sul periodo [p_from, p_to] dato da beh_dashboard.
-- Ordini = ordini del sito con attribuzione finita, non di prova e non cancellati (le stesse di "Da dove arrivano gli
-- ordini"). Il confronto con le visite conta gli ordini dei soli giorni che hanno visite lette (`ordini_coperti`), cosi'
-- la conversione non mette ordini di giorni senza visite sopra visite di meno giorni. "Clienti al primo ordine" guarda
-- tutto shopify_orders: un ordine precedente annullato fa contare la cliente come gia' vista (dichiarato nella pagina).
create or replace function public.beh_canali(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $fn$
declare
  v_email   text := coalesce(auth.jwt() ->> 'email', '');
  v_today   date := (now() at time zone 'Europe/Rome')::date;
  v_dal     date;
  v_al      date;
  v_vfrom   date;
  v_vto     date;
  v_buchi   int := 0;
  v_buco    date;
  v_acceso  boolean;
  v_out     jsonb;
begin
  if not public.email_del_team(v_email) then
    raise exception 'beh_canali: riservato agli account del team' using errcode = '42501';
  end if;
  if not exists (select 1 from app_flags where key = 'beh_enabled' and lower(btrim(value, E' \t\r\n')) = 'true') then
    return jsonb_build_object('state', 'off');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 365 or p_to >= v_today then
    raise exception 'beh_canali: periodo non valido (% .. %): al massimo 366 giorni, mai oggi', p_from, p_to using errcode = '22023';
  end if;
  v_acceso := exists (select 1 from regexp_split_to_table(coalesce((select value from app_flags where key = 'beh_steps'), ''), ',') as x
                       where lower(btrim(x, E' \t\r\n')) = 'sessioni');
  select min(day), max(day) into v_dal, v_al from beh_shop_sessions_daily;
  -- giorni del periodo coperti dalle visite: dal primo giorno della tabella all'ultimo, dentro il periodo
  v_vfrom := greatest(p_from, v_dal);
  v_vto   := least(p_to, v_al);
  if v_vfrom is not null and v_vto is not null and v_vfrom <= v_vto then
    select count(*), max(g.d::date) into v_buchi, v_buco
      from generate_series(v_vfrom, v_vto, interval '1 day') g(d)
     where not exists (select 1 from beh_shop_sessions_daily s where s.day = g.d::date);
  else
    v_vfrom := null; v_vto := null;
  end if;

  with o as (
    select b.day, b.last_src, b.first_src, b.days_to_conv,
           coalesce(nullif(b.last_utm_campaign, ''), nullif(b.last_utm_source, ''), nullif(b.last_ref_host, ''), '') as voce_ultima,
           coalesce(nullif(b.first_utm_campaign, ''), nullif(b.first_utm_source, ''), nullif(b.first_ref_host, ''), '') as voce_prima,
           b.last_landing, b.first_landing,
           s.gross_total,
           nullif(lower(btrim(s.email)), '') as email_n,
           s.created_at_shop
      from beh_order_origin b
      left join shopify_orders s on s.order_id = b.order_name
     where b.canale = 'online_store' and not b.is_test and not b.is_cancelled and b.ready and b.day between p_from and p_to
  ), primi as (
    select lower(btrim(p.email)) as email_n, min(p.created_at_shop) as primo
      from shopify_orders p where nullif(btrim(p.email), '') is not null group by 1
  ), o2 as (
    -- nuovo cliente = nessun ordine Shopify precedente con la stessa email (tutta la storia); senza email non si sa
    select o.*, case when o.email_n is null or o.created_at_shop is null then null else o.created_at_shop <= pr.primo end as nuovo
      from o left join primi pr on pr.email_n = o.email_n
  ), vis as (
    select v.src, v.sessions, v.cart_sessions, v.checkout_sessions, v.completed_sessions,
           coalesce(nullif(v.utm_campaign, ''), nullif(v.utm_source, ''), nullif(v.referrer_name, ''), '') as voce
      from beh_shop_sessions_daily v
     where v_vfrom is not null and v.day between v_vfrom and v_vto
  )
  select jsonb_build_object(
    'state', 'on', 'from', p_from, 'to', p_to,
    'fonte', 'Shopify: visite da ShopifyQL (beh_shop_sessions_daily), ordini del sito da beh_order_origin',
    'visite', jsonb_build_object(
        'passo_acceso', v_acceso,
        'dal', v_dal, 'al', v_al,
        'coperte_dal', v_vfrom, 'coperte_al', v_vto,
        'giorni_mancanti', coalesce(v_buchi, 0), 'ultimo_giorno_mancante', v_buco,
        'per_classe', (select coalesce(jsonb_object_agg(c.src, jsonb_build_object('sessioni', c.s, 'carrello', c.c, 'checkout', c.k, 'completate', c.z)), '{}'::jsonb)
                         from (select src, sum(sessions) as s, sum(cart_sessions) as c, sum(checkout_sessions) as k, sum(completed_sessions) as z
                                 from vis group by src) c),
        'voci', (select coalesce(jsonb_object_agg(t.src, t.righe), '{}'::jsonb)
                   from (select r.src, jsonb_agg(jsonb_build_object('voce', r.voce, 'sessioni', r.s, 'completate', r.z) order by r.s desc, r.voce) as righe
                           from (select src, voce, sum(sessions) as s, sum(completed_sessions) as z,
                                        row_number() over (partition by src order by sum(sessions) desc, voce) as rn
                                   from vis group by src, voce) r
                          where r.rn <= 6 group by r.src) t),
        -- ordini con l'ultima visita in ciascuna classe, nei soli giorni che hanno visite lette (per la conversione: un
        -- giorno senza visite non mette i suoi ordini sopra visite di meno giorni; Gate 2 del 01-12)
        'ordini_coperti', (select coalesce(jsonb_object_agg(c.last_src, c.n), '{}'::jsonb)
                             from (select last_src, count(*) as n from o
                                    where v_vfrom is not null and o.day between v_vfrom and v_vto
                                      and exists (select 1 from beh_shop_sessions_daily s where s.day = o.day)
                                    group by last_src) c)),
    'ordini', jsonb_build_object(
        'ultima', (select coalesce(jsonb_object_agg(c.src, c.dett), '{}'::jsonb) from (
            select x.last_src as src, jsonb_build_object(
                     'ordini', count(*), 'lordo', round(coalesce(sum(x.gross_total), 0), 2),
                     'con_email', count(x.nuovo), 'nuovi', count(*) filter (where x.nuovo),
                     'mediana_giorni', percentile_cont(0.5) within group (order by x.days_to_conv) filter (where x.days_to_conv is not null),
                     'voci', (select coalesce(jsonb_agg(jsonb_build_object('voce', v.voce, 'n', v.n) order by v.n desc, v.voce), '[]'::jsonb)
                                from (select o2b.voce_ultima as voce, count(*) as n from o2 o2b where o2b.last_src = x.last_src
                                       group by 1 order by 2 desc, 1 limit 6) v),
                     'landing', (select coalesce(jsonb_agg(jsonb_build_object('voce', v.voce, 'n', v.n) order by v.n desc, v.voce), '[]'::jsonb)
                                   from (select o2b.last_landing as voce, count(*) as n from o2 o2b where o2b.last_src = x.last_src and o2b.last_landing <> ''
                                          group by 1 order by 2 desc, 1 limit 5) v)) as dett
              from o2 x group by x.last_src) c),
        'prima', (select coalesce(jsonb_object_agg(c.src, c.dett), '{}'::jsonb) from (
            select x.first_src as src, jsonb_build_object(
                     'ordini', count(*), 'lordo', round(coalesce(sum(x.gross_total), 0), 2),
                     'con_email', count(x.nuovo), 'nuovi', count(*) filter (where x.nuovo),
                     'mediana_giorni', percentile_cont(0.5) within group (order by x.days_to_conv) filter (where x.days_to_conv is not null),
                     'voci', (select coalesce(jsonb_agg(jsonb_build_object('voce', v.voce, 'n', v.n) order by v.n desc, v.voce), '[]'::jsonb)
                                from (select o2b.voce_prima as voce, count(*) as n from o2 o2b where o2b.first_src = x.first_src
                                       group by 1 order by 2 desc, 1 limit 6) v),
                     'landing', (select coalesce(jsonb_agg(jsonb_build_object('voce', v.voce, 'n', v.n) order by v.n desc, v.voce), '[]'::jsonb)
                                   from (select o2b.first_landing as voce, count(*) as n from o2 o2b where o2b.first_src = x.first_src and o2b.first_landing <> ''
                                          group by 1 order by 2 desc, 1 limit 5) v)) as dett
              from o2 x group by x.first_src) c))
  ) into v_out;
  return v_out;
end $fn$;
revoke all on function public.beh_canali(date, date) from public, anon;
grant execute on function public.beh_canali(date, date) to authenticated;

-- cron alle 06:23 UTC (orario del disegno, sez. 5: dopo beh-sync-ordini delle 06:19, minuto libero il 01-12). Stesso
-- cancello sul flag della 0169: a modulo spento il cron non chiama la edge; a passo spento la edge risponde skipped.
select cron.schedule('beh-sync-sessioni', '23 6 * * *',
  $cmd$ select net.http_post(
       url := 'https://imszbjeyplaiovylhkgl.supabase.co/functions/v1/beh-sync',
       headers := '{"Content-Type":"application/json"}'::jsonb,
       body := '{"action":"run","step":"sessioni","pin":"x","source":"cron"}'::jsonb,
       timeout_milliseconds := 60000
     ) where exists (select 1 from public.app_flags where key = 'beh_enabled' and lower(btrim(value, E' \t\r\n')) = 'true') $cmd$);
insert into change_log (tbl, row_id, op, after, chi, source)
select 'cron.job', 'beh-sync-sessioni', 'cron_create',
       '{"schedule":"23 6 * * *","edge":"beh-sync","action":"run","step":"sessioni","migr":"0217_beh_sessioni_canali","gate":"app_flags.beh_enabled + beh_steps"}'::jsonb,
       'claude-code', 'beh'
 where current_setting('amimi.beh_cron_sessioni_nato_qui', true) = 'true';

do $$
declare
  r name;
  v_grant text;
begin
  if not (select cl.relrowsecurity from pg_class cl where cl.oid = 'public.beh_shop_sessions_daily'::regclass) then
    raise exception '0217: RLS spenta su beh_shop_sessions_daily';
  end if;
  if exists (select 1 from pg_policy p where p.polrelid = 'public.beh_shop_sessions_daily'::regclass) then
    raise exception '0217: beh_shop_sessions_daily ha una policy, deve restare senza';
  end if;
  foreach r in array array['anon', 'authenticated'] loop
    if has_table_privilege(r, 'public.beh_shop_sessions_daily', 'select, insert, update, delete, truncate, references, trigger')
       or has_any_column_privilege(r, 'public.beh_shop_sessions_daily', 'select, insert, update, references') then
      raise exception '0217: % ha privilegi su beh_shop_sessions_daily', r;
    end if;
    if has_function_privilege(r, 'public.beh_sessioni_sostituisci(date, date, jsonb)', 'execute') then
      raise exception '0217: % puo'' eseguire beh_sessioni_sostituisci (cancella righe)', r;
    end if;
  end loop;
  select string_agg(format('%s a %s', a.privilege_type, coalesce(g.rolname, 'PUBLIC')), ', ') into v_grant
    from pg_class cl cross join lateral aclexplode(cl.relacl) a left join pg_roles g on g.oid = a.grantee
   where cl.oid = 'public.beh_shop_sessions_daily'::regclass and (a.grantee = 0 or g.rolname in ('anon', 'authenticated'));
  if v_grant is not null then raise exception '0217: privilegi di troppo: %', v_grant; end if;
  if not has_function_privilege('service_role', 'public.beh_sessioni_sostituisci(date, date, jsonb)', 'execute') then
    raise exception '0217: service_role non esegue beh_sessioni_sostituisci (la edge non scriverebbe)';
  end if;
  if has_function_privilege('anon', 'public.beh_canali(date, date)', 'execute') then
    raise exception '0217: anon puo'' eseguire beh_canali';
  end if;
  if not has_function_privilege('authenticated', 'public.beh_canali(date, date)', 'execute') then
    raise exception '0217: authenticated non puo'' eseguire beh_canali (la tab non funzionerebbe)';
  end if;
  if not exists (select 1 from pg_constraint k where k.conname = 'beh_shop_sessions_daily_pk' and k.connamespace = 'public'::regnamespace) then
    raise exception '0217: PK di beh_shop_sessions_daily mancante';
  end if;
  if not exists (select 1 from cron.job where jobname = 'beh-sync-sessioni' and active and command like '%where exists%beh_enabled%') then
    raise exception '0217: cron beh-sync-sessioni mancante, spento o senza il cancello sul flag';
  end if;
end $$;

commit;
