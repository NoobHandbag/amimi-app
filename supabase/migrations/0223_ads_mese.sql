-- 0223_ads_mese.sql (2026-12-07): card "Il mese contro il mese prima" della pagina Ads, dietro il login del team.
-- Regola di Dan del 07-12 (CONOSCENZA sez. 5): le ads Meta si giudicano ogni mese, contro il mese prima, con MER
-- (fatturato online del CE diviso spesa Meta), spesa sul fatturato, ROAS di Meta contando solo i click e ROAS degli
-- ordini Shopify toccati dalle ads. Il ROAS "dichiarato" di Meta resta, accanto, con la quota di acquisti solo visti.
--
-- meta_ads_creative_daily: due colonne nuove, scritte da ads-sync v1.6 (insights con action_attribution_windows):
--   purchases_click e purchase_value_click = la parte da click entro 7 giorni degli acquisti di Meta; il resto del
--   totale e' "solo visto" (visualizzazione entro 1 giorno, l'impostazione delle campagne al 07-12). Null = riga letta
--   prima della v1.6: la RPC le conta e dice "n.d." invece di uno zero. Va applicata PRIMA del deploy di ads-sync v1.6
--   (senza le colonne l'upsert del daily fallisce con PGRST204 e il giro scrive warn, come alla v1.4).
-- ads_mese(p_mese): un mese di calendario contro il mese prima. Mese chiuso = mese intero contro mese intero; mese in
--   corso = dal primo a ieri contro gli stessi giorni del mese prima (Regola: "per il mese in corso gli stessi giorni").
--   Cancello email_del_team (42501), come beh_dashboard; solo aggregati. Il calcolo per periodo e' in
--   ads_mese_periodo, che non e' eseguibile da nessun ruolo dell'app.
-- Fonti: spesa e acquisti Meta da meta_ads_creative_daily; fatturato online dal CE (v_ce_drill_sales canale online,
--   per giorno: somma = v_ce_totale.online_lordo del mese, verificato il 07-12 su ottobre, novembre e dicembre);
--   ordini toccati dalle ads da beh_order_origin (prima o ultima visita paid_social, ordini del sito con attribuzione
--   finita, non di prova e non cancellati) col lordo di shopify_orders, come la card "Traffico e ordini per canale".
-- Rollback: la pagina Ads torna a non mostrare la card se la RPC manca; le colonne restano (null o valori veri).
begin;

alter table meta_ads_creative_daily add column if not exists purchases_click numeric;
alter table meta_ads_creative_daily add column if not exists purchase_value_click numeric;
comment on column meta_ads_creative_daily.purchases_click is 'Acquisti attribuiti a un click entro 7 giorni (finestra 7d_click); il resto di purchases e'' "solo visto" (1 giorno). Null = riga letta prima di ads-sync v1.6 (migr 0223).';
comment on column meta_ads_creative_daily.purchase_value_click is 'Valore degli acquisti da click entro 7 giorni (action_values, finestra 7d_click). Null = riga letta prima di ads-sync v1.6 (migr 0223).';

create or replace function public.ads_mese_periodo(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path to 'public' as $fn$
  with m as (
    select * from meta_ads_creative_daily where date between p_from and p_to
  ), o as (
    select b.first_src, b.last_src, b.ready, s.gross_total
      from beh_order_origin b
      left join shopify_orders s on s.order_id = b.order_name
     where b.canale = 'online_store' and not b.is_test and not b.is_cancelled and b.day between p_from and p_to
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'giorni', p_to - p_from + 1,
    'spesa', (select round(coalesce(sum(spend), 0), 2) from m),
    -- giorni di calendario senza nessuna riga di spesa: ads ferme o giorno non letto, lo dice la pagina
    'giorni_senza_spesa', (select count(*) from generate_series(p_from, p_to, interval '1 day') g(d)
                            where not exists (select 1 from m where m.date = g.d::date)),
    'fatturato_lordo', (select round(coalesce(sum(lordo), 0), 2) from v_ce_drill_sales where canale = 'online' and data between p_from and p_to),
    'meta', (select jsonb_build_object(
               'acquisti', coalesce(sum(purchases), 0), 'valore', round(coalesce(sum(purchase_value), 0), 2),
               'acquisti_click', coalesce(sum(purchases_click), 0), 'valore_click', round(coalesce(sum(purchase_value_click), 0), 2),
               'righe', count(*), 'righe_senza_click', count(*) filter (where purchases_click is null or purchase_value_click is null))
             from m),
    'shopify', (select jsonb_build_object(
                  'ordini_sito', count(*),
                  'in_attribuzione', count(*) filter (where not ready),
                  'toccati', count(*) filter (where ready and (first_src = 'paid_social' or last_src = 'paid_social')),
                  'lordo_toccati', round(coalesce(sum(gross_total) filter (where ready and (first_src = 'paid_social' or last_src = 'paid_social')), 0), 2),
                  'ultima', count(*) filter (where ready and last_src = 'paid_social'),
                  'lordo_ultima', round(coalesce(sum(gross_total) filter (where ready and last_src = 'paid_social'), 0), 2))
                from o),
    'campagne', (select coalesce(jsonb_agg(jsonb_build_object('campagna', c.campagna, 'spesa', c.spesa, 'acquisti', c.acq, 'valore', c.val,
                                                              'acquisti_click', c.acq_click, 'valore_click', c.val_click, 'righe_senza_click', c.senza)
                                           order by c.spesa desc, c.campagna), '[]'::jsonb)
                   from (select coalesce(campaign_name, '?') as campagna, round(sum(spend), 2) as spesa, coalesce(sum(purchases), 0) as acq,
                                round(coalesce(sum(purchase_value), 0), 2) as val, coalesce(sum(purchases_click), 0) as acq_click,
                                round(coalesce(sum(purchase_value_click), 0), 2) as val_click,
                                count(*) filter (where purchases_click is null or purchase_value_click is null) as senza
                           from m group by 1) c)
  )
$fn$;
revoke all on function public.ads_mese_periodo(date, date) from public, anon, authenticated;

create or replace function public.ads_mese(p_mese date) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $fn$
declare
  v_email  text := coalesce(auth.jwt() ->> 'email', '');
  v_today  date := (now() at time zone 'Europe/Rome')::date;
  v_m      date;
  v_fine   date;
  v_to     date;
  v_pfrom  date;
  v_pto    date;
  v_intero boolean;
  v_meta_al date;
begin
  if not public.email_del_team(v_email) then
    raise exception 'ads_mese: riservato agli account del team' using errcode = '42501';
  end if;
  v_m := date_trunc('month', p_mese)::date;
  -- la spesa per annuncio parte dal 20-06-2026: giugno e' a meta', quindi agosto e' il primo mese con un mese prima
  -- intero da confrontare (Gate 2 del 07-12: luglio contro 11 giorni di giugno dava variazioni senza senso)
  if p_mese is null or v_m < date '2026-08-01' or v_m > date_trunc('month', v_today)::date then
    raise exception 'ads_mese: mese non valido (%): da agosto 2026 al mese in corso', p_mese using errcode = '22023';
  end if;
  v_fine := (v_m + interval '1 month')::date - 1;
  -- mai oggi: le fonti arrivano a lotti giornalieri, il giorno in corso non e' chiuso. E mai oltre l'ultimo giorno con
  -- la spesa Meta letta (Gate 2 del 07-12: prima delle 06:07 UTC ieri ha gia' ordini e fatturato ma non la spesa)
  select max(date) into v_meta_al from meta_ads_creative_daily;
  v_to := least(v_fine, v_today - 1, coalesce(v_meta_al, v_today - 1));
  if v_to < v_m then
    raise exception 'ads_mese: il mese % non ha ancora un giorno chiuso', v_m using errcode = '22023';
  end if;
  v_intero := v_to = v_fine;
  v_pfrom := (v_m - interval '1 month')::date;
  -- mese intero contro mese intero; mese in corso contro gli stessi giorni del mese prima (mai oltre la sua fine)
  v_pto := case when v_intero then v_m - 1 else least(v_pfrom + (v_to - v_m), v_m - 1) end;
  return jsonb_build_object(
    'state', 'on', 'mese', v_m, 'intero', v_intero, 'oggi', v_today,
    'meta_dati_al', v_meta_al,
    'ordini_dati_al', (select max(synced_at) from beh_order_origin),
    'cur', public.ads_mese_periodo(v_m, v_to),
    'prev', public.ads_mese_periodo(v_pfrom, v_pto));
end $fn$;
revoke all on function public.ads_mese(date) from public, anon;
grant execute on function public.ads_mese(date) to authenticated;

do $$
declare
  r name;
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'meta_ads_creative_daily' and column_name = 'purchases_click')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'meta_ads_creative_daily' and column_name = 'purchase_value_click') then
    raise exception '0223: colonne purchases_click / purchase_value_click mancanti';
  end if;
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, 'public.ads_mese_periodo(date, date)', 'execute') then
      raise exception '0223: % puo'' eseguire ads_mese_periodo (salta il cancello del team)', r;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.ads_mese(date)', 'execute') then
    raise exception '0223: anon puo'' eseguire ads_mese';
  end if;
  if not has_function_privilege('authenticated', 'public.ads_mese(date)', 'execute') then
    raise exception '0223: authenticated non puo'' eseguire ads_mese (la pagina Ads non funzionerebbe)';
  end if;
end $$;

commit;
