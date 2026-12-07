-- 0224_storico_clienti_ce_2025.sql (2026-12-07, richiesta di Dan in chat: "costruisci la tabella clienti_storico come
-- proposto, anche per ce 2025 storico per fare paragoni con anno precedente").
--
-- L'app e lo store attuale partono dal 16-02-2026: lo storico del vecchio store ami-milano.com (ordini dal 03-08-2024
-- al 12-02-2026) e il CE consuntivo del 2025 non sono mai entrati. Risultato: le clienti del vecchio store contano come
-- "nuove" e un mese del 2026 non si confronta con lo stesso mese del 2025. Analisi, file d'origine e prova sui numeri:
-- repo hub, Cowork12/projects/Clienti_Ricorrenti_Storico_2026-12/01_DATI_VECCHIO_STORE.md.
--
-- MODULO "storico", ADDITIVO (Regola Ferrea 19):
--   * due tabelle nuove: clienti_storico (una riga per cliente del vecchio store, email SOLO in hash sha256) e ce_storico
--     (consuntivo mensile per voce del CE, solo mesi fino al 12-2025);
--   * due funzioni nuove: clienti_storico_hash (la normalizzazione dell'email in un posto solo) e clienti_storico_attivo
--     (il flag, leggibile da chi legge le viste senza aprire app_flags);
--   * una vista nuova: v_ce_anno_prima (ogni voce del CE di un mese accanto allo stesso mese dell'anno prima);
--   * tre letture del "primo ordine" riscritte (v_clienti_rfm, v_clienti_coorti, beh_canali): guardano lo storico SOLO
--     a flag acceso. A flag spento danno gli stessi identici numeri di prima, e la migrazione lo verifica qui sotto
--     (md5 delle viste e jsonb di beh_canali prima e dopo). Flag nato SPENTO; rollback = flag a 'false'.
-- I DATI non stanno qui: amimi-app e' un repo pubblico, e un hash di email senza sale si indovina da un'email nota.
-- Li carica la write-api v32 (azioni clienti_storico_load e ce_storico_load, dry_run di default, change_log).
-- Core in sola lettura: nessuna colonna aggiunta a tabelle esistenti, nessuna vista del CE toccata (pin md5 sotto).

-- 0. Pre-check: oggetti nuovi assenti; fotografia del "prima" per le prove di identita' a flag spento.
do $$
begin
  if to_regclass('public.clienti_storico') is not null or to_regclass('public.ce_storico') is not null
     or to_regclass('public.v_ce_anno_prima') is not null then
    raise exception '0224: oggetti del modulo storico gia'' presenti';
  end if;
  if exists (select 1 from public.app_flags where key = 'clienti_storico_enabled') then
    raise exception '0224: il flag clienti_storico_enabled esiste gia''';
  end if;
end $$;

-- beh_canali chiede un account del team (auth.jwt()): qui lo si simula per la sola transazione (set_config locale),
-- e se ne fotografa la risposta su ottobre e novembre 2026
select set_config('request.jwt.claims', '{"email":"migrazione-0224@amimi.it"}', true);
create temp table _prima_0224 on commit drop as
select (select md5(coalesce(string_agg(t::text, '|' order by t.email), '')) from public.v_clienti_rfm t) as rfm,
       (select md5(coalesce(string_agg(t::text, '|' order by t.coorte), '')) from public.v_clienti_coorti t) as coorti,
       (select md5(coalesce(string_agg(t::text, '|' order by t.year, t.month), '')) from public.v_ce_totale_summary t) as ce_totale,
       (select md5(coalesce(string_agg(t::text, '|' order by t.year, t.month), '')) from public.v_ce_amimi_summary t) as ce_amimi,
       (select coalesce(sum(t.giacenza_attuale), 0) from public.v_inventory t) as giacenze,
       public.beh_canali(date '2026-10-01', date '2026-11-30') as beh;

-- 1. Hash dell'email: l'UNICO posto con la normalizzazione (lower(btrim)), lo stesso che usa il caricatore in Python
--    (email.strip(' ').lower(), poi sha256 esadecimale). NULL per un'email vuota.
create function public.clienti_storico_hash(p_email text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case when nullif(pg_catalog.btrim(p_email), '') is null then null
              else pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.lower(pg_catalog.btrim(p_email)), 'UTF8')), 'hex') end
$$;
revoke all on function public.clienti_storico_hash(text) from public;
grant execute on function public.clienti_storico_hash(text) to anon, authenticated, ask_ro, service_role;

-- 2. Clienti del vecchio store: una riga per email (in hash), aggregati degli ordini. Nessuna email in chiaro, nessun nome,
--    nessun indirizzo. Conteggi come v_clienti_rfm: n_ordini = tutti gli ordini con quell'email, n_ordini_validi e lordo
--    = senza gli ordini rimborsati per intero (lordo = colonna Total dell'export, IVA e spedizione comprese).
--    secondo_ordine serve alle coorti (riacquisto entro 30/60/90 giorni anche a cavallo dei due store).
create table public.clienti_storico (
  email_hash      text primary key check (email_hash ~ '^[0-9a-f]{64}$'),
  primo_ordine    date not null,
  secondo_ordine  date,
  ultimo_ordine   date not null,
  n_ordini        int not null check (n_ordini >= 1),
  n_ordini_validi int not null check (n_ordini_validi >= 0 and n_ordini_validi <= n_ordini),
  lordo           numeric(12,2) not null check (lordo >= 0),
  fonte           text not null check (length(btrim(fonte)) between 3 and 200),
  chi             text,
  caricato_at     timestamptz not null default now(),
  -- dal 2024 (il vecchio store apre ad agosto 2024) al 15-02-2026, il giorno prima del primo ordine dell'app: lo storico
  -- precede SEMPRE l'app, e le coorti e beh_canali lo danno per scontato (Gate 2 C6). Ordini del vecchio store dal 16 al
  -- 22-02-2026, se mai ritrovati, non entrano cosi': vanno fusi data per data.
  constraint clienti_storico_date check (primo_ordine >= date '2024-01-01' and ultimo_ordine >= primo_ordine and ultimo_ordine <= date '2026-02-15'),
  constraint clienti_storico_secondo check (
    (n_ordini = 1 and secondo_ordine is null)
    or (n_ordini >= 2 and secondo_ordine is not null and secondo_ordine between primo_ordine and ultimo_ordine))
);
comment on table public.clienti_storico is 'Modulo storico (migr 0224): clienti del vecchio store ami-milano.com, email in hash (clienti_storico_hash). Scritta solo da write-api clienti_storico_load. Letta dalle viste clienti a flag clienti_storico_enabled acceso.';
alter table public.clienti_storico enable row level security;
revoke all on public.clienti_storico from public, anon, authenticated, ask_ro;
grant select, insert, update, delete on public.clienti_storico to service_role;

-- 3. CE consuntivo per mese e voce, prima che esistesse l'app. Le voci sono i nomi delle colonne di v_ce_totale (stessi
--    segni: costi negativi), piu' online_ordini. Solo mesi fino al 12-2025: dal 01-2026 il CE e' vivo nell'app.
create table public.ce_storico (
  year        int not null,
  month       int not null check (month between 1 and 12),
  voce        text not null check (voce in (
                'online_ordini', 'online_pezzi', 'online_lordo', 'online_netto',
                'offline_pezzi', 'offline_lordo', 'offline_netto',
                'b2b_pezzi', 'b2b_lordo', 'b2b_netto', 'omni_netto',
                'cogs', 'packaging', 'commissioni', 'logistica_var', 'resi',
                'salari', 'tasse', 'logistica_mag', 'opex', 'eventi', 'marketing',
                'mc1', 'mc2', 'compenso_soci')),
  importo     numeric(14,2) not null,
  fonte       text not null check (length(btrim(fonte)) between 3 and 200),
  chi         text,
  caricato_at timestamptz not null default now(),
  primary key (year, month, voce),
  constraint ce_storico_prima_app check (year >= 2024 and year * 100 + month <= 202512)
);
comment on table public.ce_storico is 'Modulo storico (migr 0224): CE consuntivo per mese e voce prima dell''app (2025 dal file di chiusura). Scritta solo da write-api ce_storico_load. Letta da v_ce_anno_prima.';
alter table public.ce_storico enable row level security;
create policy ce_storico_lettura on public.ce_storico for select to anon, authenticated, ask_ro using (true);
revoke all on public.ce_storico from public, anon, authenticated;
grant select on public.ce_storico to anon, authenticated, ask_ro;
grant select, insert, update, delete on public.ce_storico to service_role;

-- 4. Flag (nato spento) e la sua lettura. SECURITY DEFINER perche' chi legge le viste (anon dal web) non vede app_flags;
--    restituisce solo un booleano, come v_ops_flags.
insert into public.app_flags (key, value) values ('clienti_storico_enabled', 'false');

create function public.clienti_storico_attivo() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_flags where key = 'clienti_storico_enabled' and pg_catalog.lower(pg_catalog.btrim(value, E' \t\r\n')) = 'true')
$$;
revoke all on function public.clienti_storico_attivo() from public;
grant execute on function public.clienti_storico_attivo() to anon, authenticated, ask_ro, service_role;

-- 5. v_clienti_rfm: a flag spento il ramo "prima" e' la 0088 parola per parola; a flag acceso primo_ordine, frequency,
--    monetary e aov contano anche il vecchio store (una cliente del 2025 al primo ordine sul nuovo diventa "ripetuto").
--    Le righe restano le email dell'app (lo storico non ha email da mostrare). Due colonne nuove in coda.
create or replace view public.v_clienti_rfm as
with ord as (
  select lower(shopify_orders.email) as email, shopify_orders.order_number, shopify_orders.created_at_shop,
         shopify_orders.gross_total, shopify_orders.financial_status
    from shopify_orders
   where shopify_orders.email is not null and shopify_orders.email <> ''::text
), cli0 as (
  select ord.email,
         min(ord.created_at_shop)::date as primo_ordine,
         max(ord.created_at_shop)::date as ultimo_ordine,
         current_date - max(ord.created_at_shop)::date as recency_giorni,
         count(*) as frequency,
         round(sum(ord.gross_total) filter (where ord.financial_status <> 'refunded'::text), 2) as monetary,
         count(*) filter (where ord.financial_status <> 'refunded'::text) as ordini_validi
    from ord
   group by ord.email
), st as (
  select c.email, s.primo_ordine, s.n_ordini, s.n_ordini_validi, s.lordo
    from cli0 c
    join clienti_storico s on s.email_hash = public.clienti_storico_hash(c.email)
   where public.clienti_storico_attivo()
), cli as (
  select c.email,
         least(c.primo_ordine, st.primo_ordine) as primo_ordine,
         c.ultimo_ordine, c.recency_giorni,
         c.frequency + coalesce(st.n_ordini, 0) as frequency,
         case when st.email is null then c.monetary else coalesce(c.monetary, 0::numeric) + st.lordo end as monetary,
         c.ordini_validi + coalesce(st.n_ordini_validi, 0) as ordini_validi,
         coalesce(st.n_ordini, 0) as ordini_vecchio_store,
         st.primo_ordine as primo_ordine_vecchio_store
    from cli0 c
    left join st on st.email = c.email
), p as (
  select percentile_cont(0.9::double precision) within group (order by (cli.monetary::double precision)) as p90
    from cli
)
select c.email,
       c.primo_ordine,
       c.ultimo_ordine,
       c.recency_giorni,
       c.frequency,
       coalesce(c.monetary, 0::numeric) as monetary,
       case when c.ordini_validi > 0 then round(c.monetary / c.ordini_validi::numeric, 2) else null::numeric end as aov,
       case
         when coalesce(c.monetary, 0::numeric)::double precision >= p.p90 and p.p90 > 0::double precision then 'top'::text
         when c.frequency >= 2 then 'ripetuto'::text
         when c.recency_giorni <= 60 then 'nuovo'::text
         when c.recency_giorni > 120 then 'dormiente'::text
         else 'una_tantum'::text
       end as segmento,
       c.ordini_vecchio_store,
       c.primo_ordine_vecchio_store
  from cli c, p;

-- 6. v_clienti_coorti: a flag spento il ramo "prima" e' la 0182 parola per parola. A flag acceso ogni cliente sta nella
--    coorte del suo PRIMO acquisto in assoluto (vecchio o nuovo store): le clienti del vecchio store escono dalle coorti
--    del 2026 e le coorti 2024-2025 compaiono con tutte le clienti di allora, anche quelle mai tornate. Il secondo
--    acquisto e' il secondo in assoluto (lo storico precede sempre l'app); netto_medio_cliente somma le due spese.
create or replace view public.v_clienti_coorti as
with ord as (
  select lower(shopify_orders.email) as email, shopify_orders.created_at_shop, shopify_orders.gross_total,
         shopify_orders.financial_status
    from shopify_orders
   where shopify_orders.email is not null and shopify_orders.email <> ''::text
), primo as (
  select ord.email, min(ord.created_at_shop) as primo
    from ord
   group by ord.email
), riacquisti as (
  select p.email, date_trunc('month'::text, p.primo)::date as coorte,
         min(o.created_at_shop) filter (where o.created_at_shop > p.primo) as secondo
    from primo p
    join ord o on o.email = p.email
   group by p.email, p.primo
), mon as (
  select p.email, date_trunc('month'::text, p.primo)::date as coorte,
         sum(o.gross_total) filter (where o.financial_status <> 'refunded'::text) as spesa
    from primo p
    join ord o on o.email = p.email
   group by p.email, (date_trunc('month'::text, p.primo)::date)
), prima as (
  select r.coorte,
         current_date - r.coorte as maturita_giorni,
         count(*) as clienti,
         count(*) filter (where r.secondo is not null and r.secondo <= (((select min(o2.created_at_shop) as min from ord o2 where o2.email = r.email)) + '30 days'::interval)) as ricomprato_30gg,
         count(*) filter (where r.secondo is not null and r.secondo <= (((select min(o2.created_at_shop) as min from ord o2 where o2.email = r.email)) + '60 days'::interval)) as ricomprato_60gg,
         count(*) filter (where r.secondo is not null and r.secondo <= (((select min(o2.created_at_shop) as min from ord o2 where o2.email = r.email)) + '90 days'::interval)) as ricomprato_90gg,
         round(avg(m.spesa) / 1.22, 2) as netto_medio_cliente
    from riacquisti r
    join mon m on m.email = r.email
   where not public.clienti_storico_attivo()
   group by r.coorte
), app as (
  select r.email, public.clienti_storico_hash(r.email) as h, p.primo, r.secondo, m.spesa
    from riacquisti r
    join primo p on p.email = r.email
    join mon m on m.email = r.email
   where public.clienti_storico_attivo()
), st as (
  select s.* from clienti_storico s where public.clienti_storico_attivo()
), tutti as (
  -- lo storico precede sempre l'app (ultimo ordine del vecchio store <= 15-02-2026 per vincolo, app dal 16-02-2026):
  -- primo = primo dello storico se c'e'; secondo = secondo dello storico, o il primo sull'app per chi ne aveva uno solo
  select case when s.email_hash is not null then s.primo_ordine::timestamptz else a.primo end as primo,
         case when s.email_hash is null then a.secondo
              when s.n_ordini >= 2 then s.secondo_ordine::timestamptz
              else a.primo end as secondo,
         case when a.spesa is null and (s.email_hash is null or s.n_ordini_validi = 0) then null::numeric
              else coalesce(a.spesa, 0::numeric) + coalesce(s.lordo, 0::numeric) end as spesa
    from app a
    full join st s on s.email_hash = a.h
), dopo as (
  select date_trunc('month'::text, t.primo)::date as coorte,
         current_date - date_trunc('month'::text, t.primo)::date as maturita_giorni,
         count(*) as clienti,
         count(*) filter (where t.secondo is not null and t.secondo <= t.primo + '30 days'::interval) as ricomprato_30gg,
         count(*) filter (where t.secondo is not null and t.secondo <= t.primo + '60 days'::interval) as ricomprato_60gg,
         count(*) filter (where t.secondo is not null and t.secondo <= t.primo + '90 days'::interval) as ricomprato_90gg,
         round(avg(t.spesa) / 1.22, 2) as netto_medio_cliente
    from tutti t
   group by 1
)
select prima.coorte, prima.maturita_giorni, prima.clienti, prima.ricomprato_30gg, prima.ricomprato_60gg, prima.ricomprato_90gg, prima.netto_medio_cliente from prima
union all
select dopo.coorte, dopo.maturita_giorni, dopo.clienti, dopo.ricomprato_30gg, dopo.ricomprato_60gg, dopo.ricomprato_90gg, dopo.netto_medio_cliente from dopo
order by 1;

-- 7. beh_canali: corpo della 0217 identico (il test lo confronta riga per riga), tranne due punti: la variabile
--    v_storico e "nuovo", che a flag acceso esclude le email gia' clienti del vecchio store.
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
  v_storico boolean := public.clienti_storico_attivo();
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
    -- nuovo cliente = nessun ordine Shopify precedente con la stessa email (tutta la storia); senza email non si sa.
    -- 0224: a flag clienti_storico_enabled acceso non e' nuova nemmeno una cliente del vecchio store (clienti_storico)
    select o.*, case when o.email_n is null or o.created_at_shop is null then null
                     else o.created_at_shop <= pr.primo
                          and not (v_storico and exists (select 1 from clienti_storico cs
                                                          where cs.email_hash = public.clienti_storico_hash(o.email_n)))
                end as nuovo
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

-- 8. v_ce_anno_prima: ogni voce del CE Totale di un mese (v_ce_totale_summary, piu' online_ordini da shopify_orders) e,
--    accanto, lo stesso mese dell'anno prima: dall'app se c'e', altrimenti da ce_storico.
--    * Il lato app parte dal 01-2026 (Gate 2 C7): una riga datata 2025 in una tabella dell'app non puo' duplicare le
--      chiavi di ce_storico.
--    * online_ordini conta gli ordini NON rimborsati per intero: e' la definizione della riga "Ordini" del foglio 2025,
--      che coi Name distinti di DB Shopify torna in tutti e 12 i mesi (verificato il 07-12; Gate 2 C8).
--    * confronto_parziale (Gate 2 B1): a gennaio e febbraio 2026 l'online del vecchio store non e' in shopify_orders
--      (entra solo come netto dal blocco manuale), quindi online_lordo, online_pezzi e online_ordini di quei due mesi
--      sono parziali, nel 2026 e quando il 2027 li guarda come anno prima. Su quelle righe delta e delta_pct sono NULL.
--    * Il mese in corso e' parziale (mese_in_corso) e il 2025 ha solo il mese intero: non e' un confronto a pari giorni.
create view public.v_ce_anno_prima as
with live as (
  select x.year, x.month, x.voce, x.valore
    from (
      select t.year, t.month, v.voce, v.valore
        from v_ce_totale_summary t
       cross join lateral (values
         ('online_pezzi', t.online_pezzi), ('online_lordo', t.online_lordo), ('online_netto', t.online_netto),
         ('offline_pezzi', t.offline_pezzi), ('offline_lordo', t.offline_lordo), ('offline_netto', t.offline_netto),
         ('b2b_pezzi', t.b2b_pezzi), ('b2b_lordo', t.b2b_lordo), ('b2b_netto', t.b2b_netto), ('omni_netto', t.omni_netto),
         ('cogs', t.cogs), ('packaging', t.packaging), ('commissioni', t.commissioni), ('logistica_var', t.logistica_var),
         ('resi', t.resi), ('salari', t.salari), ('tasse', t.tasse), ('logistica_mag', t.logistica_mag), ('opex', t.opex),
         ('eventi', t.eventi), ('marketing', t.marketing), ('mc1', t.mc1), ('mc2', t.mc2), ('compenso_soci', t.compenso_soci)
       ) as v(voce, valore)
      union all
      select extract(year from (o.created_at_shop at time zone 'Europe/Rome'))::int,
             extract(month from (o.created_at_shop at time zone 'Europe/Rome'))::int,
             'online_ordini', count(*)::numeric
        from shopify_orders o
       where o.created_at_shop is not null and o.financial_status is distinct from 'refunded'
       group by 1, 2
    ) x
   where x.year * 100 + x.month > 202512
), tutto as (
  select l.year, l.month, l.voce, round(l.valore, 2) as valore, 'app'::text as fonte from live l
  union all
  select s.year, s.month, s.voce, s.importo, 'ce_storico'::text from ce_storico s
), confronti as (
  select a.year, a.month, a.voce, a.valore, a.fonte,
         p.valore as anno_prima, p.fonte as fonte_anno_prima,
         a.voce in ('online_lordo', 'online_pezzi', 'online_ordini') and a.month in (1, 2) and a.year in (2026, 2027) as confronto_parziale
    from tutto a
    left join tutto p on p.year = a.year - 1 and p.month = a.month and p.voce = a.voce
)
select c.year, c.month, c.voce, c.valore, c.fonte, c.anno_prima, c.fonte_anno_prima,
       case when c.confronto_parziale then null else c.valore - c.anno_prima end as delta,
       case when not c.confronto_parziale and c.anno_prima is not null and c.anno_prima <> 0
            then round((c.valore - c.anno_prima) / abs(c.anno_prima) * 100, 1) end as delta_pct,
       (c.year * 100 + c.month) = (extract(year from (now() at time zone 'Europe/Rome'))::int * 100
                                   + extract(month from (now() at time zone 'Europe/Rome'))::int) as mese_in_corso,
       c.confronto_parziale
  from confronti c;
revoke all on public.v_ce_anno_prima from public, anon, authenticated;
grant select on public.v_ce_anno_prima to anon, authenticated, ask_ro;

-- 9. Guardie finali: accessi del modulo, flag, hash, identita' a flag spento, core intatto.
do $$
declare
  r name;
  v_prima record;
  v_beh jsonb;
  v_n int;
begin
  -- clienti_storico chiusa: RLS accesa, nessuna policy, nessun privilegio ad anon e authenticated
  if not (select cl.relrowsecurity from pg_class cl where cl.oid = 'public.clienti_storico'::regclass) then
    raise exception '0224: RLS spenta su clienti_storico';
  end if;
  if exists (select 1 from pg_policy p where p.polrelid = 'public.clienti_storico'::regclass) then
    raise exception '0224: clienti_storico ha una policy, deve restare senza';
  end if;
  foreach r in array array['anon', 'authenticated', 'ask_ro'] loop
    if has_table_privilege(r, 'public.clienti_storico', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0224: % ha privilegi su clienti_storico', r;
    end if;
    if r <> 'ask_ro' and has_table_privilege(r, 'public.ce_storico', 'insert, update, delete, truncate') then
      raise exception '0224: % puo'' scrivere ce_storico', r;
    end if;
    if not has_function_privilege(r, 'public.clienti_storico_attivo()', 'execute') then
      raise exception '0224: % non esegue clienti_storico_attivo (le viste darebbero errore)', r;
    end if;
    if not has_table_privilege(r, 'public.v_ce_anno_prima', 'select') then
      raise exception '0224: % non legge v_ce_anno_prima', r;
    end if;
  end loop;
  if (select value from public.app_flags where key = 'clienti_storico_enabled') is distinct from 'false' then
    raise exception '0224: il flag deve nascere spento';
  end if;
  if public.clienti_storico_attivo() then raise exception '0224: clienti_storico_attivo() vero a flag spento'; end if;
  -- normalizzazione dell'hash: maiuscole e spazi ai bordi non contano; vettore noto di sha256
  if public.clienti_storico_hash('  Prova@Esempio.IT ') <> public.clienti_storico_hash('prova@esempio.it')
     or public.clienti_storico_hash('abc') <> 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
     or public.clienti_storico_hash('   ') is not null or public.clienti_storico_hash(null) is not null then
    raise exception '0224: clienti_storico_hash non normalizza come atteso';
  end if;
  -- identita' a flag spento (tabelle vuote e flag spento: stessi numeri di prima) e core del CE e delle giacenze intatto.
  -- Fotografia e controllo sono due istruzioni in READ COMMITTED: se fra le due un cron scrive (ordini, vendite, beh,
  -- giacenze) queste guardie falliscono e l'apply torna indietro tutto intero. Si riapplica (Gate 2 C5).
  -- Con le tabelle vuote queste prove dicono che la riscrittura e' fedele, non che il flag fa da cancello: quello lo
  -- prova tests/storico_rls.sql con una riga presente (Gate 2 C3).
  select * into v_prima from _prima_0224;
  if v_prima.beh ->> 'state' is distinct from 'on' then
    raise exception '0224: beh_canali risponde % (beh_enabled spento?): la prova d''identita'' sarebbe a vuoto', v_prima.beh ->> 'state';
  end if;
  if (select md5(coalesce(string_agg(t::text, '|' order by t.email), '')) from (select email, primo_ordine, ultimo_ordine, recency_giorni, frequency, monetary, aov, segmento from public.v_clienti_rfm) t) <> v_prima.rfm then
    raise exception '0224: v_clienti_rfm a flag spento non e'' piu'' quella di prima';
  end if;
  if (select count(*) from public.v_clienti_rfm where ordini_vecchio_store <> 0 or primo_ordine_vecchio_store is not null) <> 0 then
    raise exception '0224: colonne del vecchio store valorizzate a flag spento';
  end if;
  if (select md5(coalesce(string_agg(t::text, '|' order by t.coorte), '')) from public.v_clienti_coorti t) <> v_prima.coorti then
    raise exception '0224: v_clienti_coorti a flag spento non e'' piu'' quella di prima';
  end if;
  v_beh := public.beh_canali(date '2026-10-01', date '2026-11-30');
  if v_beh is distinct from v_prima.beh then
    raise exception '0224: beh_canali a flag spento non da'' piu'' gli stessi numeri';
  end if;
  if (select md5(coalesce(string_agg(t::text, '|' order by t.year, t.month), '')) from public.v_ce_totale_summary t) <> v_prima.ce_totale
     or (select md5(coalesce(string_agg(t::text, '|' order by t.year, t.month), '')) from public.v_ce_amimi_summary t) <> v_prima.ce_amimi
     or (select coalesce(sum(t.giacenza_attuale), 0) from public.v_inventory t) <> v_prima.giacenze then
    raise exception '0224: il core (CE o giacenze) si e'' mosso: il modulo non e'' isolato';
  end if;
  -- v_ce_anno_prima: una riga per mese e voce, e a ce_storico vuoto il 2026 non ha anno prima
  select count(*) into v_n from (select year, month, voce from public.v_ce_anno_prima group by 1, 2, 3 having count(*) > 1) d;
  if v_n <> 0 then raise exception '0224: v_ce_anno_prima ha % chiavi doppie', v_n; end if;
  if exists (select 1 from public.v_ce_anno_prima where year = 2026 and anno_prima is not null) then
    raise exception '0224: v_ce_anno_prima trova un 2025 che non esiste ancora';
  end if;
  -- gennaio e febbraio 2026 online: tutte segnate e senza delta (gennaio non ha online_ordini: nessun ordine nell'app)
  if exists (select 1 from public.v_ce_anno_prima where year = 2026 and month in (1, 2)
               and voce in ('online_lordo', 'online_pezzi', 'online_ordini')
               and (not confronto_parziale or delta is not null or delta_pct is not null))
     or not exists (select 1 from public.v_ce_anno_prima where year = 2026 and month = 1 and voce = 'online_lordo' and confronto_parziale)
     or exists (select 1 from public.v_ce_anno_prima where confronto_parziale and not (month in (1, 2) and year in (2026, 2027))) then
    raise exception '0224: gennaio e febbraio 2026 online non sono segnati come confronto parziale (o lo e'' un altro mese)';
  end if;
  if exists (select 1 from public.v_ce_anno_prima where year < 2026 and fonte = 'app') then
    raise exception '0224: v_ce_anno_prima ha righe dell''app prima del 2026';
  end if;
end $$;
