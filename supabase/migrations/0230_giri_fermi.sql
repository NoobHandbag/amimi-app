-- 0230_giri_fermi.sql (2026-12-08): azione B15 del piano di audit di dicembre (finding gap7-3, spedizioni-1, hub_legacy-14,
-- mod_lead-11). Due giri che girano FUORI da pg_cron, il trigger orario Apps Script che spinge gli stati TWS verso
-- shipping-status-sync e sales-guard (una volta al giorno alle 05:45 UTC), se si fermano non scrivono niente e Salute
-- non lo dice: il 07-12 il battito delle spedizioni si e' fermato alle 19:10 UTC e nessuna riga e' cambiata.
-- push_eventi_salute() (live dalla 0185, cron push-eventi-salute alle :03 e :33) scrive in piu' la riga health_log
-- k = 'giri_fermi':
--   - warn se la riga health_log piu' recente con k = 'shipping_status' ha created_at di oltre 135 minuti fa (il giro e'
--     orario al minuto :10, quindi due giri persi) o non esiste;
--   - warn se sales-guard e' acceso (flag sales_guard_enabled) e la riga sales_* piu' recente ha created_at di oltre
--     26 ore fa (o non esiste);
--   - ok altrimenti. n = giri fermi. Label in italiano: quale giro e' fermo e da quando (ora di Roma).
-- Solo VISIBILE in Salute (righe health_log generiche), nessuna push: push_eventi_salute() non ha mai mandato push e una
-- push nuova vorrebbe un evento di push-eventi con il suo deploy; si aggiunge solo dopo aver visto che la chiave non da'
-- falsi allarmi (finding gap7-3). Osservatore in SOLA LETTURA: legge solo health_log e il flag di sales-guard; non legge
-- ne' scrive shipping_status, non chiama nessuna edge, nessun net.http_post.
-- La riga giri_fermi sta FUORI dal blocco dei flag push: non e' telemetria del modulo push e deve vedersi anche a push
-- spente. Il resto della funzione (push_eventi_fresh e push_iscritti) e' quello della 0185, riga per riga.
-- refresh_health_log() delle 06:00 UTC cancella la riga del giorno: torna alle 06:03.
-- Rollback: supabase/snippets/0230_rollback_push_eventi_salute.sql (definizione viva di prima, md5
-- 741e2347908542715c38a573a8c38b03 letto l'08-12); la riga giri_fermi la toglie refresh_health_log il mattino dopo.
-- Nessun flag, tabella o cron cambiano. Rieseguibile (create or replace). Variabili v_* (plpgsql.variable_conflict).
begin;

-- 0) cio' che la migrazione NON deve cambiare
do $$ begin
  perform set_config('amimi.giri_fermi_cron_prima', coalesce((select schedule || ' ' || command from cron.job where jobname = 'push-eventi-salute'), '<assente>'), true);
end $$;

create or replace function public.push_eventi_salute() returns void
language plpgsql security definer set search_path to 'public' as $fn$
declare
  v_attivi int;
  v_n int;
  v_fermi text;
  v_mai text;
  v_senza text;
  v_perse int;
  v_perse_ev text;
  v_temi_ko int;
  v_ship_ultimo timestamptz;
  v_sales_ultimo timestamptz;
  v_sales_acceso boolean;
  v_ship_fermo boolean;
  v_sales_fermo boolean;
begin
  if exists (select 1 from app_flags where key = 'push_eventi_enabled' and lower(btrim(value, E' \t\r\n')) = 'true')
     and exists (select 1 from app_flags where key = 'push_enabled' and lower(btrim(value, E' \t\r\n')) = 'true') then
    select count(*) filter (where e.attivo),
           count(*) filter (where e.attivo and (e.ultimo_giro_at is null or e.ultimo_giro_at < now() - interval '30 minutes')),
           string_agg(e.evento, ', ' order by e.evento) filter (where e.attivo and e.ultimo_giro_at < now() - interval '30 minutes'),
           string_agg(e.evento, ', ' order by e.evento) filter (where e.attivo and e.ultimo_giro_at is null)
      into v_attivi, v_n, v_fermi, v_mai
      from push_eventi e;
    insert into health_log (day, k, label, n, severity, created_at)
    values (current_date, 'push_eventi_fresh',
            case when v_fermi is not null then 'giro fermo da oltre 30 minuti: ' || v_fermi || coalesce('; accesi e mai girati: ' || v_mai, '')
                 when v_mai is not null then 'accesi e mai girati: ' || v_mai
                 else 'eventi accesi: ' || v_attivi || ', giro visto negli ultimi 30 minuti' end,
            v_n,
            case when v_fermi is not null then 'error' when v_mai is not null then 'warn' else 'ok' end,
            now())
    on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;

    -- 0185: temi degli eventi accesi senza un telefono che li riceva (come push-api: tema attivo in push_temi e almeno un
    -- telefono con quel tema), e push `nessun_iscritto` delle ultime 24 ore per evento
    with senza as (
      select x.tema from (select distinct e.tema from push_eventi e where e.attivo) x
       where not exists (select 1 from push_temi t where t.key = x.tema and t.attivo)
          or not exists (select 1 from push_subscriptions s where x.tema = any(s.temi))),
    perse as (
      select i.evento, e.tema, count(*)::int as quante
        from push_eventi_inviati i join push_eventi e on e.evento = i.evento
       where i.stato = 'nessun_iscritto' and i.updated_at >= now() - interval '24 hours'
       group by i.evento, e.tema)
    select (select string_agg(s.tema, ', ' order by s.tema) from senza s),
           (select coalesce(sum(p.quante), 0)::int from perse p),
           (select string_agg(p.evento || ' ' || p.quante, ', ' order by p.evento) from perse p),
           (select count(*)::int from (select s.tema from senza s union select p.tema from perse p) z)
      into v_senza, v_perse, v_perse_ev, v_temi_ko;
    insert into health_log (day, k, label, n, severity, created_at)
    values (current_date, 'push_iscritti',
            left(case when v_temi_ko = 0 then 'ogni tema degli eventi accesi arriva a un telefono; nessuna push senza destinatari nelle ultime 24 ore'
                      else concat_ws('; ',
                             case when v_senza is not null then 'temi senza telefoni: ' || v_senza end,
                             case when v_perse > 0 then 'push senza destinatari nelle ultime 24 ore: ' || v_perse || ' (' || v_perse_ev || ')' end) end, 500),
            v_temi_ko,
            case when v_temi_ko > 0 then 'error' else 'ok' end,
            now())
    on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;
  end if;

  -- 0230: giri esterni fermi. Si guarda l'ultima riga scritta dal giro (created_at), non shipping_status.updated_at, che si
  -- muove solo quando uno stato cambia e darebbe falsi allarmi la sera e nel weekend.
  select max(h.created_at) into v_ship_ultimo from health_log h where h.k = 'shipping_status';
  select max(h.created_at) into v_sales_ultimo from health_log h where h.k like 'sales\_%';
  v_sales_acceso := exists (select 1 from app_flags where key = 'sales_guard_enabled' and lower(btrim(value, E' \t\r\n')) = 'true');
  v_ship_fermo := v_ship_ultimo is null or v_ship_ultimo < now() - interval '135 minutes';
  v_sales_fermo := v_sales_acceso and (v_sales_ultimo is null or v_sales_ultimo < now() - interval '26 hours');
  insert into health_log (day, k, label, n, severity, created_at)
  values (current_date, 'giri_fermi',
          left(case when v_ship_fermo or v_sales_fermo then
                 concat_ws('; ',
                   case when v_ship_fermo then 'giro spedizioni TWS (shipping_status) fermo '
                        || coalesce('dal ' || to_char(v_ship_ultimo at time zone 'Europe/Rome', 'DD-MM HH24:MI') || ' ora di Roma, da '
                                    || floor(extract(epoch from now() - v_ship_ultimo) / 3600)::int || ' ore', ': nessun giro mai visto') end,
                   case when v_sales_fermo then 'sales-guard fermo '
                        || coalesce('dal ' || to_char(v_sales_ultimo at time zone 'Europe/Rome', 'DD-MM HH24:MI') || ' ora di Roma, da '
                                    || floor(extract(epoch from now() - v_sales_ultimo) / 3600)::int || ' ore', ': nessun giro mai visto') end)
               else 'giri esterni vivi: spedizioni TWS (shipping_status) alle ' || to_char(v_ship_ultimo at time zone 'Europe/Rome', 'DD-MM HH24:MI')
                    || ', sales-guard ' || case when v_sales_acceso then 'alle ' || to_char(v_sales_ultimo at time zone 'Europe/Rome', 'DD-MM HH24:MI')
                                                else 'spento' end
                    || ' (ora di Roma)' end, 500),
          (case when v_ship_fermo then 1 else 0 end) + (case when v_sales_fermo then 1 else 0 end),
          case when v_ship_fermo or v_sales_fermo then 'warn' else 'ok' end,
          now())
  on conflict (day, k) do update set label = excluded.label, n = excluded.n, severity = excluded.severity, created_at = excluded.created_at;
end $fn$;
revoke all on function public.push_eventi_salute() from public, anon, authenticated;
grant execute on function public.push_eventi_salute() to service_role;

-- prova dentro la stessa transazione (nessuna esecuzione della funzione: solo definizione, privilegi e cron)
do $$
declare
  v_def text := pg_get_functiondef('public.push_eventi_salute()'::regprocedure);
begin
  if current_setting('amimi.giri_fermi_cron_prima', true) is null then
    raise exception '0230: manca la lettura iniziale del cron';
  end if;
  if position('''push_eventi_fresh''' in v_def) = 0 or position('''push_iscritti''' in v_def) = 0 or position('''giri_fermi''' in v_def) = 0 then
    raise exception '0230: push_eventi_salute() non scrive le tre righe push_eventi_fresh, push_iscritti e giri_fermi';
  end if;
  if not exists (select 1 from pg_proc where oid = 'public.push_eventi_salute()'::regprocedure and prosecdef)
     or not has_function_privilege('service_role', 'public.push_eventi_salute()', 'execute')
     or has_function_privilege('anon', 'public.push_eventi_salute()', 'execute')
     or has_function_privilege('authenticated', 'public.push_eventi_salute()', 'execute') then
    raise exception '0230: push_eventi_salute() non e'' security definer o la eseguono ruoli diversi dal solo service_role';
  end if;
  if coalesce((select schedule || ' ' || command from cron.job where jobname = 'push-eventi-salute'), '<assente>') is distinct from current_setting('amimi.giri_fermi_cron_prima', true) then
    raise exception '0230: il cron push-eventi-salute e'' cambiato';
  end if;
end $$;

commit;
